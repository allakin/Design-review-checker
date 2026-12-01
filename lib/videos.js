// Видео замечаний. Файлы большие (десятки мегабайт), поэтому лежат не в chrome.storage вместе с ревью —
// его целиком перечитывает и переписывает каждая правка, — а отдельно, Blob'ами в IndexedDB расширения.
// В самом замечании — только описание: issue.video = { id, name, type, size, addedAt }.
// Модуль работает и на странице ревью, и в фоновом скрипте (автосохранение в папку пишет видео на диск).

const DB_NAME = 'drc-videos';
const STORE = 'blobs';

// Ограничение — чтобы случайно не положить в ревью многогигабайтную запись экрана.
export const MAX_VIDEO_SIZE = 500 * 1024 * 1024;

const VIDEO_EXT = /\.(mov|mp4|m4v|webm|ogv)$/i;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const getVideo = (id) => (id ? idb('readonly', (s) => s.get(id)) : Promise.resolve(undefined));
export const putVideo = (id, blob) => idb('readwrite', (s) => s.put(blob, id));
export const deleteVideo = (id) => (id ? idb('readwrite', (s) => s.delete(id)) : Promise.resolve());

// Видео всех замечаний — при удалении ревью или замечаний. Ошибки не мешают удалению самого ревью.
export async function deleteVideosOf(issues = []) {
  for (const issue of issues) {
    if (issue?.video?.id) await deleteVideo(issue.video.id).catch(() => {});
  }
}

// .mov из macOS браузер отдаёт как video/quicktime, а у части файлов тип пустой — тогда смотрим на расширение.
export function isVideoFile(file) {
  return !!file && (String(file.type || '').startsWith('video/') || VIDEO_EXT.test(file.name || ''));
}

export function formatSize(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(mb >= 10 ? 0 : 1).replace('.', ',')} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

// Видео → base64 кусками (для встраивания в скачиваемый HTML). Одной строкой большое видео не собрать:
// у строк в браузере есть предел длины. Куски кратны 3 байтам — их base64 склеивается без разрывов.
const BASE64_CHUNK = 3 * 1024 * 1024;

export async function base64Parts(blob) {
  const parts = [];
  for (let offset = 0; offset < blob.size; offset += BASE64_CHUNK) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + BASE64_CHUNK).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    parts.push(btoa(bin));
  }
  return parts;
}
