import { getReview, getActiveReview } from '../lib/store.js';
import { REPORT_CSS, buildReportBody, buildReportDocument, reportFileName, installLightbox, installToc, lightboxIcons, videoOf, escapeHtml, VIDEO_DATA_SLOT } from '../lib/report.js';
import { icon } from '../lib/icons.js';
import * as folder from '../lib/folder.js';
import { getVideo, base64Parts } from '../lib/videos.js';

const params = new URLSearchParams(location.search);
const statusEl = document.getElementById('status');
document.getElementById('btn-html').innerHTML = `${icon('download', 14)} Скачать HTML`;
document.getElementById('btn-pdf').innerHTML = `${icon('download', 14)} Сохранить в PDF`;

// Скачиваемый HTML самодостаточен: видео встраиваются в него (base64), плееры получают их при открытии файла.
// Файл собирается кусками Blob, видео — по куску base64 на <script>: большое видео не уместилось бы в одну строку.
async function reportHtmlBlob(review) {
  const found = [];
  for (const issue of review.issues) {
    const video = videoOf(issue);
    const blob = video && (await getVideo(video.id).catch(() => null));
    if (blob) found.push({ video, blob });
  }
  if (found.length) statusEl.textContent = 'Встраиваю видео в HTML…';
  const html = buildReportDocument(review, { videos: 'embed', embedded: new Set(found.map((f) => f.video.id)) });
  const [head, tail = ''] = html.split(VIDEO_DATA_SLOT);
  const parts = [head];
  for (const { video, blob } of found) {
    const open = `<script type="application/octet-stream" data-video-data="${escapeHtml(video.id)}" data-type="${escapeHtml(blob.type || video.type || '')}">`;
    for (const chunk of await base64Parts(blob)) parts.push(open, chunk, '</script>\n');
  }
  parts.push(tail);
  return { blob: new Blob(parts, { type: 'text/html;charset=utf-8' }), videos: found.length };
}

async function downloadHtml(review) {
  const { blob, videos } = await reportHtmlBlob(review);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = reportFileName(review, 'html');
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  statusEl.textContent = videos ? `HTML-файл скачан, видео встроено: ${videos}` : 'HTML-файл скачан';
}

// Если выбрана папка для результатов и доступ есть — пишем отчёт туда, иначе скачиваем файл.
async function exportHtml(review) {
  try {
    const dir = await folder.getDir();
    if (dir && (await folder.permission(dir)) === 'granted') {
      const sub = await folder.writeReview(dir, review);
      await folder.setStatus({ state: 'ok', dirName: dir.name, lastSyncAt: Date.now(), error: '' });
      statusEl.textContent = `Сохранено: ${dir.name}/${sub}/Отчёт.html`;
      return;
    }
  } catch (e) {
    statusEl.textContent = `Не удалось записать в папку (${e.message}) — скачиваю файл`;
  }
  await downloadHtml(review);
}

async function printPdf() {
  // Ждём загрузки скриншотов, иначе в PDF попадут пустые места.
  await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)))));
  statusEl.textContent = 'В окне печати выберите «Сохранить как PDF»';
  window.print();
}

// Плееры отчёта на странице расширения: видео берём из хранилища расширения.
async function showVideos() {
  for (const el of document.querySelectorAll('video[data-video-id]')) {
    const blob = await getVideo(el.dataset.videoId).catch(() => null);
    if (blob) {
      el.src = URL.createObjectURL(blob);
      continue;
    }
    const note = Object.assign(document.createElement('div'), { className: 'video-missing', textContent: 'Видео не найдено в расширении' });
    el.replaceWith(note);
  }
}

async function main() {
  const review = params.get('id') ? await getReview(params.get('id')) : await getActiveReview();
  if (!review) {
    document.getElementById('report').innerHTML = '<p style="padding:40px;text-align:center">Ревью не найдено.</p>';
    document.querySelectorAll('.tb-btn').forEach((b) => (b.disabled = true));
    return;
  }
  document.title = reportFileName(review, 'pdf').replace(/\.pdf$/, ''); // имя PDF по умолчанию берётся из title
  document.getElementById('report-style').textContent = REPORT_CSS;
  document.getElementById('report').innerHTML = buildReportBody(review, { videos: 'store' });
  showVideos();
  installLightbox(document, lightboxIcons());
  installToc(document);

  document.getElementById('btn-html').addEventListener('click', () => downloadHtml(review));
  document.getElementById('btn-pdf').addEventListener('click', printPdf);

  const action = params.get('action');
  if (action === 'html') exportHtml(review);
  else if (action === 'pdf') setTimeout(printPdf, 300);
}

main();
// Дописываем изменения, сделанные без открытой страницы; без доступа — просим его при первом клике.
folder.flushUnsaved().then(async () => {
  const dir = await folder.getDir();
  if (dir && (await folder.permission(dir).catch(() => 'prompt')) === 'prompt') folder.regainAccessOnClick(document, dir);
});
