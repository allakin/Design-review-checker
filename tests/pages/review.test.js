import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, closePage, connectFolder, sleep } from '../helpers/page.js';
import { MemDir } from '../helpers/fs.js';
import { makeIssue, PNG, PNG_2 } from '../helpers/env.js';
import { readFileSync } from 'node:fs';
import { resolveObjectURL } from 'node:buffer';
import * as store from '../../lib/store.js';
import * as folder from '../../lib/folder.js';
import * as videos from '../../lib/videos.js';
import { editorHtml, mountEditor } from '../../pages/md-editor.js';

after(closePage);

// Три ревью: «Альфа» (2 замечания), «Бета» (текущее, 0), «Гамма» (1). Создаются по очереди.
async function seed({ withFolder = true, permission = 'granted' } = {}) {
  const ctx = {};
  const page = await loadPage('pages/review', {
    setup: async () => {
      if (withFolder) ctx.root = await connectFolder(MemDir, { permission });
      ctx.alpha = await store.createReview({ title: 'Альфа', author: 'Анна', devTicketUrl: 'https://st.example.com/DEV-1' });
      ctx.a1 = (await store.addIssue(ctx.alpha.id, makeIssue({ title: 'Кнопка', severity: 'low', page: { url: 'https://shop.ru/cart', title: 'Корзина' } }))).issue;
      ctx.a2 = (await store.addIssue(ctx.alpha.id, makeIssue({ title: 'Шапка', severity: 'critical' }))).issue;
      await sleep(3);
      ctx.gamma = await store.createReview({ title: 'Гамма' });
      await store.addIssue(ctx.gamma.id, makeIssue({ title: 'Футер' }));
      await sleep(3);
      ctx.beta = await store.createReview({ title: 'Бета' });
    },
  });
  return { ...page, ...ctx };
}

const titles = ($$) => $$('#review-list li[data-id] .t').map((t) => t.textContent);
const openReview = async (page, review) => {
  page.$(`#review-list li[data-id="${review.id}"]`).click();
  await sleep(30);
};

describe('список ревью', () => {
  test('по умолчанию — недавно изменённые, открыто текущее ревью', async () => {
    const { $$, $ } = await seed();
    assert.deepEqual(titles($$), ['Бета', 'Гамма', 'Альфа']);
    assert.equal($('#review-list li.current .t').textContent, 'Бета');
    assert.ok($('#review-list li.current .badge'));
    assert.equal($('.title-input').value, 'Бета');
    assert.equal($('#found').textContent, 'Всего: 3');
  });

  test('сортировки: новые, старые, по названию, по числу замечаний; выбор запоминается', async () => {
    const { $, $$, window, chrome } = await seed();
    const sort = async (v) => {
      $('#sort').value = v;
      $('#sort').dispatchEvent(new window.Event('change'));
      await sleep(30);
      return titles($$);
    };
    assert.deepEqual(await sort('created-asc'), ['Альфа', 'Гамма', 'Бета']);
    assert.deepEqual(await sort('created-desc'), ['Бета', 'Гамма', 'Альфа']);
    assert.deepEqual(await sort('title-asc'), ['Альфа', 'Бета', 'Гамма']);
    assert.deepEqual(await sort('issues-desc'), ['Альфа', 'Гамма', 'Бета']);
    assert.equal(chrome.storage.local.data.get('reviewSort'), 'issues-desc');
  });

  test('сохранённая сортировка применяется при открытии', async () => {
    const page = await loadPage('pages/review', {
      setup: async (env) => {
        await env.chrome.storage.local.set({ reviewSort: 'title-asc' });
        await store.createReview({ title: 'Я' });
        await store.createReview({ title: 'А' });
      },
    });
    assert.equal(page.$('#sort').value, 'title-asc');
    assert.deepEqual(titles(page.$$), ['А', 'Я']);
  });

  test('поиск по названию, ревьюеру, тикетам, замечаниям и страницам; несколько слов; Esc очищает', async () => {
    const { $, $$, input, key } = await seed();
    const search = async (q) => {
      input($('#search'), q);
      await sleep(160);
      return titles($$);
    };
    assert.deepEqual(await search('гам'), ['Гамма']);
    assert.equal($('#found').textContent, 'Найдено: 1 из 3');
    assert.deepEqual(await search('АННА'), ['Альфа']);
    assert.deepEqual(await search('dev-1'), ['Альфа']);
    assert.deepEqual(await search('футер'), ['Гамма']);
    assert.deepEqual(await search('корзина'), ['Альфа']);
    assert.deepEqual(await search('кнопка шапка'), ['Альфа']);
    assert.deepEqual(await search('кнопка футер'), []);
    assert.equal($('#review-list .empty-list').textContent, 'Ничего не найдено');
    key($('#search'), 'Escape');
    await sleep(160);
    assert.equal($('#search').value, '');
    assert.equal(titles($$).length, 3);
  });

  test('переход по ревью меняет адрес и содержимое', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    assert.equal(page.$('.title-input').value, 'Альфа');
    assert.equal(new URL(page.window.location.href).searchParams.get('id'), page.alpha.id);
    assert.equal(page.$$('article.issue').length, 2);
  });

  test('без ревью — заглушка', async () => {
    const { $ } = await loadPage('pages/review');
    assert.equal($('#review-list .empty-list').textContent, 'Ревью пока нет');
    assert.match($('#main').textContent, /Ревью не выбрано/);
  });

  test('id из адреса открывает нужное ревью, даже если оно не текущее', async () => {
    const page = await loadPage('pages/review', {
      query: '?id=from-link',
      setup: async (env) => {
        await store.createReview({ title: 'Текущее' });
        const now = Date.now();
        await env.chrome.storage.local.set({
          'review:from-link': { id: 'from-link', title: 'Из ссылки', author: '', createdAt: now, updatedAt: now, issues: [] },
          reviewIndex: [...(await store.listReviews()), { id: 'from-link', title: 'Из ссылки', author: '', createdAt: now, updatedAt: now, issueCount: 0 }],
        });
      },
    });
    assert.equal(page.$('.title-input').value, 'Из ссылки');
    assert.ok(page.$('[data-act=activate]'));
  });
});

describe('редактирование ревью', () => {
  test('название, ревьюер и тикеты сохраняются автоматически', async () => {
    const page = await seed();
    const { $, input } = page;
    input($('.title-input'), 'Бета 2');
    input($('.author-input'), 'Олег');
    input($('[data-field=review-designTicketUrl]'), 'figma.com/file/1');
    await sleep(500);
    const r = await store.getReview(page.beta.id);
    assert.equal(r.title, 'Бета 2');
    assert.equal(r.author, 'Олег');
    assert.equal(r.designTicketUrl, 'https://figma.com/file/1');
    const open = $('[data-open=designTicketUrl]');
    assert.equal(open.hidden, false);
    assert.equal(open.href, 'https://figma.com/file/1');
  });

  test('пустое название → «Дизайн-ревью»; некорректный тикет не сохраняется и подсвечен', async () => {
    const page = await seed();
    const { $, input } = page;
    input($('.title-input'), '   ');
    input($('[data-field=review-devTicketUrl]'), 'не ссылка');
    await sleep(500);
    const r = await store.getReview(page.beta.id);
    assert.equal(r.title, 'Дизайн-ревью');
    assert.equal(r.devTicketUrl, '');
    assert.ok($('[data-field=review-devTicketUrl]').classList.contains('invalid'));
  });

  test('«Сделать текущим» переключает ревью для новых замечаний', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    page.$('[data-act=activate]').click();
    await sleep(30);
    assert.equal(await store.getActiveReviewId(), page.alpha.id);
    assert.match(page.$('.active-note').textContent, /Новые замечания попадают в это ревью/);
  });

  test('экспорт HTML/PDF открывает страницу отчёта; без замечаний кнопки неактивны', async () => {
    const page = await seed();
    assert.equal(page.$('[data-act=html]').disabled, true);
    await openReview(page, page.alpha);
    page.$('[data-act=pdf]').click();
    assert.equal(page.chrome.tabs.create.mock.calls.at(-1).arguments[0].url, page.chrome.runtime.getURL(`pages/report.html?id=${page.alpha.id}&action=pdf`));
    page.$('[data-act=html]').click();
    assert.match(page.chrome.tabs.create.mock.calls.at(-1).arguments[0].url, /action=html$/);
  });

  test('«Новое ревью» через диалог: название и ревьюер текущего', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    page.$('#btn-new').click();
    const field = page.$('#danger .danger-input');
    assert.equal(page.$('#danger').open, true);
    assert.equal(field.value, 'Дизайн-ревью');
    field.value = 'Новое из диалога';
    page.key(field, 'Enter');
    await sleep(40);
    const active = await store.getActiveReview();
    assert.equal(active.title, 'Новое из диалога');
    assert.equal(active.author, 'Анна');
    assert.equal(page.$('.title-input').value, 'Новое из диалога');
  });

  test('отмена диалога нового ревью ничего не создаёт', async () => {
    const page = await seed();
    page.$('#btn-new').click();
    page.$('#danger button[value=cancel]').click();
    await sleep(30);
    assert.equal((await store.listReviews()).length, 3);
  });
});

describe('замечания', () => {
  async function alphaPage() {
    const page = await seed();
    await openReview(page, page.alpha);
    return page;
  }
  const card = (page, issue) => page.$(`[data-issue="${issue.id}"]`);

  test('карточки: номер, поля, страница, селектор, критичность', async () => {
    const page = await alphaPage();
    const c = card(page, page.a1);
    assert.equal(c.querySelector('.num').textContent, '#1');
    assert.equal(c.querySelector('[data-field=title]').value, 'Кнопка');
    assert.equal(c.querySelector('[data-field=mockupUrl]').value, page.a1.mockupUrl);
    assert.equal(c.querySelector('[data-sev][aria-pressed=true]').dataset.sev, 'low');
    assert.equal(c.querySelector('.props a').textContent, 'Корзина');
    assert.equal(c.querySelector('.props code').textContent, 'main > .card');
    assert.equal(c.querySelector('[data-act=up]').disabled, true);
    assert.equal(card(page, page.a2).querySelector('[data-act=down]').disabled, true);
    assert.deepEqual(page.$$('.summary .chip').map((x) => x.textContent), ['Критическая: 1', 'Низкая: 1']);
  });

  test('правка полей сохраняется; некорректная ссылка на макет — нет', async () => {
    const page = await alphaPage();
    const c = card(page, page.a1);
    page.input(c.querySelector('[data-field=title]'), 'Кнопка «Купить»');
    page.input(c.querySelector('[data-field=description]'), '  Нужен отступ 16px  ');
    page.input(c.querySelector('[data-field=mockupUrl]'), 'это не ссылка');
    await sleep(500);
    const saved = (await store.getReview(page.alpha.id)).issues[0];
    assert.equal(saved.title, 'Кнопка «Купить»');
    assert.equal(saved.description, 'Нужен отступ 16px');
    assert.equal(saved.mockupUrl, page.a1.mockupUrl);
    assert.ok(c.querySelector('[data-field=mockupUrl]').classList.contains('invalid'));
    assert.ok(page.$('.saved').classList.contains('show'));
  });

  test('пустое название замечания → «Без названия»', async () => {
    const page = await alphaPage();
    page.input(card(page, page.a1).querySelector('[data-field=title]'), '');
    await sleep(500);
    assert.equal((await store.getReview(page.alpha.id)).issues[0].title, 'Без названия');
  });

  test('смена критичности', async () => {
    const page = await alphaPage();
    card(page, page.a1).querySelector('[data-sev=high]').click();
    await sleep(40);
    assert.equal((await store.getReview(page.alpha.id)).issues[0].severity, 'high');
    assert.equal(card(page, page.a1).querySelector('[data-sev][aria-pressed=true]').dataset.sev, 'high');
  });

  test('перестановка вверх/вниз', async () => {
    const page = await alphaPage();
    card(page, page.a2).querySelector('[data-act=up]').click();
    await sleep(40);
    assert.deepEqual((await store.getReview(page.alpha.id)).issues.map((i) => i.title), ['Шапка', 'Кнопка']);
    assert.equal(card(page, page.a2).querySelector('.num').textContent, '#1');
    card(page, page.a2).querySelector('[data-act=down]').click();
    await sleep(40);
    assert.deepEqual((await store.getReview(page.alpha.id)).issues.map((i) => i.title), ['Кнопка', 'Шапка']);
  });

  test('удаление замечания — только после подтверждения', async () => {
    const page = await alphaPage();
    card(page, page.a1).querySelector('[data-act=delete]').click();
    await sleep(20);
    assert.match(page.$('#danger .danger-q').textContent, /Удалить замечание «Кнопка»\?/);
    page.$('#danger button[value=cancel]').click();
    await sleep(30);
    assert.equal((await store.getReview(page.alpha.id)).issues.length, 2);
    card(page, page.a1).querySelector('[data-act=delete]').click();
    await sleep(20);
    page.$('#danger button[value=ok]').click();
    await sleep(40);
    assert.deepEqual((await store.getReview(page.alpha.id)).issues.map((i) => i.title), ['Шапка']);
    assert.equal(page.$$('article.issue').length, 1);
  });

  test('клик по скриншоту открывает его крупно, клик/Esc закрывает', async () => {
    const page = await alphaPage();
    card(page, page.a1).querySelector('[data-act=zoom]').click();
    assert.equal(page.$('#lightbox').hidden, false);
    assert.equal(page.$('#lightbox img').src, page.a1.screenshot);
    page.key(page.document, 'Escape');
    assert.equal(page.$('#lightbox').hidden, true);
  });

  test('«Заменить» ставит вместо скриншота свою картинку и убирает пометки о прежнем снимке', async () => {
    let rid, iid;
    const page = await loadPage('pages/review', {
      setup: async () => {
        const r = await store.createReview({ title: 'Своя картинка' });
        rid = r.id;
        iid = (await store.addIssue(r.id, makeIssue({ screenshotTruncated: true, screenshotNote: 'Снято частично' }))).issue.id;
      },
    });
    const c = () => page.$(`[data-issue="${iid}"]`);
    assert.match(c().querySelector('[data-act=shot-replace]').textContent, /Заменить/);
    assert.equal(c().querySelectorAll('.shot-note').length, 2);
    const input = c().querySelector('[data-shot-input]');
    assert.equal(input.multiple, false);
    const file = new page.window.File([Buffer.from(PNG_2.split(',')[1], 'base64')], 'mine.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new page.window.Event('change'));
    await sleep(80);
    const saved = (await store.getReview(rid)).issues[0];
    assert.equal(saved.screenshot, PNG_2);
    assert.equal(saved.screenshotTruncated, false);
    assert.equal(saved.screenshotNote, '');
    assert.equal(c().querySelector('.shot img').getAttribute('src'), PNG_2);
    assert.equal(c().querySelectorAll('.shot-note').length, 0);
  });

  test('«Заменить» перезаписывает файл скриншота в папке screenshots', async () => {
    const page = await alphaPage();
    await folder.writeAll(page.root, await store.getAllReviews());
    const shots = () => page.root.at(page.root.list().find((n) => n.startsWith('Альфа')) + '/screenshots');
    const name = shots().list().find((n) => n.startsWith('01 —'));
    const input = card(page, page.a1).querySelector('[data-shot-input]');
    const file = new page.window.File([Buffer.from(PNG_2.split(',')[1], 'base64')], 'mine.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new page.window.Event('change'));
    await sleep(80);
    await folder.flushUnsaved(); // то же, что делает автосохранение
    assert.deepEqual(shots().list().filter((n) => n.startsWith('01 —')), [name], 'файл тот же, лишних не появилось');
    assert.deepEqual(Buffer.from(shots().at(name).bytes), Buffer.from(PNG_2.split(',')[1], 'base64'));
  });

  test('«Заменить» с не-картинкой — сообщение, скриншот прежний', async () => {
    const page = await alphaPage();
    const input = card(page, page.a1).querySelector('[data-shot-input]');
    Object.defineProperty(input, 'files', { value: [new page.window.File(['x'], 'notes.txt', { type: 'text/plain' })], configurable: true });
    input.dispatchEvent(new page.window.Event('change'));
    await sleep(80);
    assert.equal(page.$('#danger').open, true);
    assert.match(page.$('#danger .danger-q').textContent, /Скриншот не заменён/);
    page.$('#danger button[value=ok]').click();
    assert.equal((await store.getReview(page.alpha.id)).issues[0].screenshot, page.a1.screenshot);
  });

  test('без скриншота — кнопка «Загрузить» своей картинки', async () => {
    let iid;
    const page = await loadPage('pages/review', {
      setup: async () => {
        const r = await store.createReview({ title: 'Без скриншота' });
        iid = (await store.addIssue(r.id, makeIssue({ screenshot: null }))).issue.id;
      },
    });
    const c = page.$(`[data-issue="${iid}"]`);
    assert.equal(c.querySelector('.shot'), null);
    assert.match(c.querySelector('[data-act=shot-replace]').textContent, /Загрузить/);
  });

  test('HTML в данных замечания выводится текстом', async () => {
    let rid;
    const page = await loadPage('pages/review', {
      setup: async () => {
        rid = (await store.createReview({ title: '<b>R</b>' })).id;
        await store.addIssue(rid, makeIssue({ title: '<img src=x onerror=alert(1)>', screenshotNote: '<script>x</script>', element: { selector: '<i>', width: 1, height: 1 } }));
      },
    });
    assert.equal(page.$('[data-field=title]').value, '<img src=x onerror=alert(1)>');
    assert.equal(page.document.querySelectorAll('#main img[onerror], #main script').length, 0);
    assert.equal(page.$('#main .props code').textContent, '<i>');
    assert.equal(page.$('#review-list .t').textContent, '<b>R</b>');
  });

  test('новые замечания из контент-скрипта появляются без перезагрузки', async () => {
    const page = await seed();
    await store.addIssue(page.beta.id, makeIssue({ title: 'Только что' }));
    await sleep(1100);
    await store.addIssue(page.beta.id, makeIssue({ title: 'Ещё одно' }));
    await sleep(40);
    assert.deepEqual(page.$$('article.issue [data-field=title]').map((i) => i.value), ['Только что', 'Ещё одно']);
  });
});

describe('удаление ревью', () => {
  test('из шапки: подтверждение со списком того, что удалится, включая папку на диске', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    const sub = await folder.writeReview(page.root, await store.getReview(page.alpha.id));
    page.$('[data-act=delete-review]').click();
    await sleep(30);
    const dlg = page.$('#danger');
    assert.match(dlg.querySelector('.danger-q').textContent, /Удалить ревью «Альфа»\?/);
    const items = [...dlg.querySelectorAll('.danger-alert li')].map((li) => li.textContent);
    assert.match(items[0], /^2 замечания со скриншотами/);
    assert.equal(items[1], `папка reviews-results/${sub} на диске — Отчёт.html, review.json и скриншоты`);
    dlg.querySelector('button[value=ok]').click();
    await sleep(60);
    assert.equal(await store.getReview(page.alpha.id), null);
    assert.ok(!page.root.has(sub));
    assert.deepEqual(titles(page.$$), ['Бета', 'Гамма']);
  });

  test('отмена ничего не удаляет', async () => {
    const page = await seed();
    page.$('[data-act=delete-review]').click();
    await sleep(30);
    page.$('#danger button[value=cancel]').click();
    await sleep(30);
    assert.equal((await store.listReviews()).length, 3);
  });

  test('корзина в списке удаляет ревью, не открывая его', async () => {
    const page = await seed();
    page.$(`#review-list li[data-id="${page.gamma.id}"] [data-act=delete]`).click();
    await sleep(30);
    assert.match(page.$('#danger .danger-q').textContent, /«Гамма»/);
    assert.match(page.$('#danger .danger-alert li').textContent, /^1 замечание/);
    page.$('#danger button[value=ok]').click();
    await sleep(60);
    assert.deepEqual(titles(page.$$), ['Бета', 'Альфа']);
    assert.equal(page.$('.title-input').value, 'Бета');
  });

  test('если папку на диске удалить не удалось — ревью удалено, пользователь предупреждён', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    const sub = await folder.writeReview(page.root, await store.getReview(page.alpha.id));
    page.root.removeEntry = async () => {
      throw Object.assign(new Error('Файл занят'), { name: 'NoModificationAllowedError' });
    };
    page.$('[data-act=delete-review]').click();
    await sleep(30);
    page.$('#danger button[value=ok]').click();
    await sleep(60);
    assert.equal(await store.getReview(page.alpha.id), null);
    assert.match(page.$('#danger .danger-q').textContent, /папка на диске осталась/);
    assert.match(page.$('#danger .danger-note').textContent, new RegExp(`«${sub}».*Файл занят`));
  });

  test('«Скачать отчёт» в диалоге открывает экспорт HTML', async () => {
    const page = await seed();
    await openReview(page, page.alpha);
    page.$('[data-act=delete-review]').click();
    await sleep(30);
    page.$('#danger [data-act=extra]').click();
    assert.equal(page.chrome.tabs.create.mock.calls.at(-1).arguments[0].url, page.chrome.runtime.getURL(`pages/report.html?id=${page.alpha.id}&action=html`));
  });
});

describe('сверка с папкой при открытии', () => {
  // Все ревью сохранены в папку, затем папку очистили вручную.
  async function cleared() {
    const ctx = {};
    const page = await loadPage('pages/review', {
      setup: async () => {
        ctx.root = await connectFolder(MemDir);
        ctx.alpha = await store.createReview({ title: 'Альфа' });
        await sleep(3);
        ctx.beta = await store.createReview({ title: 'Бета' });
        await folder.flushUnsaved();
        ctx.root.children.clear();
      },
    });
    return { ...page, ...ctx };
  }

  test('папку очистили — окно со списком пропавших ревью', async () => {
    const page = await cleared();
    assert.equal(page.$('#danger').open, true);
    assert.equal(page.$('.danger-q').textContent, 'Папка «reviews-results» пуста');
    assert.deepEqual(page.$$('.danger-alert li').map((li) => li.textContent).sort(), ['Альфа — 0 зам.', 'Бета — 0 зам.']);
  });

  test('«Удалить из расширения» — ревью удаляются, страница показывает пустое состояние', async () => {
    const page = await cleared();
    page.$('#danger button[value=ok]').click();
    await sleep(60);
    assert.deepEqual(await store.listReviews(), []);
    assert.match(page.$('#main .empty').textContent, /Ревью не выбрано/);
    assert.match(page.$('#review-list').textContent, /Ревью пока нет/);
  });

  test('«Сохранить заново» — ревью снова в папке', async () => {
    const page = await cleared();
    page.$('#danger [data-act=extra]').click();
    await sleep(80);
    assert.equal(page.root.list().length, 2);
    assert.equal((await store.listReviews()).length, 2);
  });

  test('«Решить позже» — ничего не меняется', async () => {
    const page = await cleared();
    page.$('#danger button[value=cancel]').click();
    await sleep(40);
    assert.equal((await store.listReviews()).length, 2);
    assert.deepEqual(page.root.list(), []);
  });

  test('папка на месте — окно не появляется', async () => {
    const page = await seed();
    assert.equal(page.$('#danger').open, false);
  });
});

describe('папка для результатов', () => {
  test('не подключена — предупреждение и кнопка выбора; выбор сохраняет все ревью', async () => {
    const page = await seed({ withFolder: false });
    const box = page.$('#folder');
    assert.ok(box.classList.contains('attention'));
    assert.match(box.textContent, /Не подключена/);
    const ext = new MemDir('Design review checker');
    ext.put('manifest.json', '{}');
    globalThis.showDirectoryPicker = async () => ext;
    try {
      box.querySelector('[data-act=pick]').click();
      await sleep(150);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.equal(ext.list('reviews-results').length, 3);
    assert.match(page.$('#folder .folder-name').textContent, /Design review checker\/reviews-results\//);
    assert.match(page.$('#folder').textContent, /Сохраняется автоматически/);
  });

  test('выбор папки подтягивает сохранённые в ней ревью и показывает итог', async () => {
    const page = await seed({ withFolder: false });
    const saved = new MemDir('reviews-results');
    await folder.writeReview(saved, { id: 'disk-1', title: 'С диска', createdAt: Date.UTC(2026, 0, 1), updatedAt: Date.UTC(2026, 0, 1), issues: [] });
    saved.put('Битое/review.json', '{');
    globalThis.showDirectoryPicker = async () => saved;
    try {
      page.$('#folder [data-act=pick]').click();
      await sleep(200);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.ok(titles(page.$$).includes('С диска'));
    assert.match(page.$('#folder .folder-state.warn').textContent, /Восстановлено ревью из папки: 1\. Не удалось прочитать review\.json в папках: Битое\./);
  });

  test('в выбранной папке нет сохранённых ревью — подсказка указать другую, пока туда ничего не записалось', async () => {
    const page = await seed({ withFolder: false });
    for (const r of [page.alpha, page.beta, page.gamma]) await store.deleteReview(r.id);
    const picked = new MemDir('reviews-results');
    globalThis.showDirectoryPicker = async () => picked;
    try {
      page.$('#folder [data-act=pick]').click();
      await sleep(150);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.match(page.$('#folder').textContent, /нет сохранённых ревью.*«Сменить»/);

    // Первое автосохранение записало ревью — подсказка устарела.
    const review = await store.createReview({ title: 'Новое' });
    await folder.writeReview(picked, review);
    await folder.setStatus({ state: 'ok', lastSyncAt: Date.now() });
    await sleep(100);
    assert.doesNotMatch(page.$('#folder').textContent, /нет сохранённых ревью/);
  });

  test('пустая папка, в которую сразу записались ревью из расширения, — без подсказки «нет сохранённых ревью»', async () => {
    const page = await seed({ withFolder: false });
    const picked = new MemDir('reviews-results');
    globalThis.showDirectoryPicker = async () => picked;
    try {
      page.$('#folder [data-act=pick]').click();
      await sleep(150);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.equal(picked.list('').length, 3);
    assert.match(page.$('#folder').textContent, /Сохраняется автоматически/);
    assert.doesNotMatch(page.$('#folder').textContent, /нет сохранённых ревью/);
  });

  test('отмена системного диалога выбора — без сообщений', async () => {
    const page = await seed({ withFolder: false });
    globalThis.showDirectoryPicker = async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    };
    try {
      page.$('#folder [data-act=pick]').click();
      await sleep(30);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.equal(page.$('#danger').open, false);
  });

  test('нет разрешения — «Разрешить доступ» запрашивает его и сохраняет ревью', async () => {
    const page = await seed({ permission: 'prompt' });
    assert.match(page.$('#folder').textContent, /Нет доступа к папке\. Кликните в любом месте страницы/);
    page.$('#folder [data-act=grant]').click();
    await sleep(100);
    assert.equal(page.root.permission, 'granted');
    assert.equal(page.root.list().length, 3);
  });

  test('нет разрешения — первый клик в любом месте страницы молча возвращает доступ и дописывает несохранённое', async () => {
    const page = await seed({ permission: 'prompt' });
    await sleep(30);
    assert.deepEqual(page.root.list(), [], 'до клика ничего не пишется и не запрашивается');
    assert.equal(page.root.permission, 'prompt');
    page.$('#main').dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
    await sleep(120);
    assert.equal(page.root.permission, 'granted');
    assert.equal(page.root.list().length, 3);
    assert.deepEqual(await folder.unsavedReviews(), []);
    assert.match(page.$('#folder').textContent, /Сохраняется автоматически/);
  });

  test('браузер не дал доступ по клику — блок папки показывает его ответ', async () => {
    const page = await seed({ permission: 'prompt' });
    page.root.grantOnRequest = false;
    await sleep(30);
    page.$('#main').dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
    await sleep(80);
    assert.match(page.$('#folder .folder-state.err').textContent, /Браузер не дал доступ по клику \(ответ: prompt\)/);
  });

  test('клик по блоку папки не запускает фоновый запрос доступа (там свои кнопки)', async () => {
    const page = await seed({ permission: 'prompt' });
    await sleep(30);
    page.$('#folder').dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
    await sleep(60);
    assert.equal(page.root.permission, 'prompt');
  });

  test('с доступом блок папки просит не закрывать страницу', async () => {
    const page = await seed();
    assert.match(page.$('#folder').textContent, /Не закрывайте эту страницу: пока она открыта, ревью сохраняются в папку/);
  });

  test('«Сохранить сейчас» пишет все ревью', async () => {
    const page = await seed();
    page.$('#folder [data-act=save]').click();
    await sleep(100);
    assert.equal(page.root.list().length, 3);
  });

  test('«Отключить» после подтверждения отвязывает папку, файлы остаются', async () => {
    const page = await seed();
    page.root.put('keep.txt', 'x');
    page.$('#folder [data-act=disconnect]').click();
    await sleep(20);
    assert.match(page.$('#danger .danger-q').textContent, /Отключить папку «reviews-results»\?/);
    page.$('#danger button[value=ok]').click();
    await sleep(60);
    assert.equal(await folder.getDir(), undefined);
    assert.ok(page.root.has('keep.txt'));
    assert.match(page.$('#folder').textContent, /Не подключена/);
  });

  test('ошибка записи показывается в блоке папки', async () => {
    const page = await seed();
    await folder.setStatus({ state: 'error', error: 'Нет места' });
    await sleep(40);
    assert.match(page.$('#folder .folder-state.err').textContent, /Ошибка записи: Нет места/);
  });

  test('блок папки — последний в боковой панели, под растягивающимся списком ревью', async () => {
    const page = await seed();
    assert.equal(page.$('.side').lastElementChild, page.$('#folder'));
    assert.equal(page.$('#folder').previousElementSibling, page.$('#list-wrap'));
    const css = readFileSync(new URL('../../pages/review.css', import.meta.url), 'utf8');
    assert.match(css, /\.side > \.list-wrap \{[^}]*flex: 1 1 auto;/);
  });

  test('боковая панель закреплена на всю высоту окна и не уезжает при прокрутке страницы', () => {
    const css = readFileSync(new URL('../../pages/review.css', import.meta.url), 'utf8');
    assert.match(css, /\.side \{[^}]*position: sticky; top: 0; height: 100vh;/);
    // sticky не выходит за родителя: body высотой в один экран увёл бы панель (и блок папки) вверх после первого экрана
    const body = css.match(/(?:^|\n)(?:html, )?body \{[^}]*\}/g).join('\n');
    assert.doesNotMatch(body, /(?<!-)height: 100%/);
    assert.match(body, /min-height: 100%/);
  });
});

describe('навигация «В этом ревью»', () => {
  async function alphaPage() {
    const page = await seed();
    await openReview(page, page.alpha);
    return page;
  }
  const card = (page, issue) => page.$(`[data-issue="${issue.id}"]`);

  test('навигация «В этом ревью»: сводка и все замечания со ссылками на карточки', async () => {
    const page = await alphaPage();
    const nav = page.$('.rv-layout > nav.r-nav');
    assert.ok(nav);
    assert.equal(nav.querySelector('.r-nav-title').textContent, 'В этом ревью:');
    const links = [...nav.querySelectorAll('a')];
    assert.deepEqual(links.map((a) => a.getAttribute('href')), ['#summary', '#issues', `#${page.a1.id}`, `#${page.a2.id}`]);
    for (const a of links) assert.ok(page.window.document.getElementById(a.getAttribute('href').slice(1)), a.getAttribute('href'));
    assert.deepEqual(links.slice(2).map((a) => a.textContent), ['#1 Кнопка', '#2 Шапка']);
    assert.equal(nav.querySelectorAll('a.active').length, 1);
  });

  test('навигация: клик подсвечивает пункт; порядок и названия следуют за замечаниями', async () => {
    const page = await alphaPage();
    const link = (issue) => [...page.$$('.r-nav a')].find((a) => a.getAttribute('href') === `#${issue.id}`);
    link(page.a2).click();
    assert.deepEqual(page.$$('.r-nav a.active').map((a) => a.getAttribute('href')), [`#${page.a2.id}`]);
    page.input(card(page, page.a1).querySelector('[data-field=title]'), 'Кнопка «Купить»');
    assert.equal(link(page.a1).textContent, '#1 Кнопка «Купить»');
    page.input(card(page, page.a1).querySelector('[data-field=title]'), '  ');
    assert.equal(link(page.a1).textContent, '#1 Без названия');
    await sleep(500);
    card(page, page.a2).querySelector('[data-act=up]').click();
    await sleep(40);
    assert.deepEqual(page.$$('.r-nav ul ul a').map((a) => a.textContent), ['#1 Шапка', '#2 Без названия']);
  });

  test('ревью без замечаний — без навигации', async () => {
    const page = await seed();
    assert.equal(page.$('.r-nav'), null);
  });

  test('навигация закреплена при прокрутке, на узком окне скрыта', () => {
    const css = readFileSync(new URL('../../pages/review.css', import.meta.url), 'utf8');
    assert.match(css, /\.r-nav-inner \{[^}]*position: sticky;/);
    assert.match(css, /@media \(max-width: 1360px\) \{ \.r-nav \{ display: none; \} \}/);
    // Прокручивающийся .main стал бы контейнером для sticky — и навигация уехала бы вместе со страницей
    assert.doesNotMatch(css.match(/\.main \{[^}]*\}/)[0], /overflow: (auto|scroll|hidden)/);
  });
});

describe('«Визуальные пояснения»', () => {
  async function alphaPage() {
    const page = await seed();
    await openReview(page, page.alpha);
    return page;
  }
  const block = (page, issue) => page.$(`[data-issue="${issue.id}"] [data-fix]`);
  const pngFile = (page, name = 'fix.png') => new page.window.File([Buffer.from(PNG.split(',')[1], 'base64')], name, { type: 'image/png' });
  const fixesOf = async (page, issue) => (await store.getReview(page.alpha.id)).issues.find((i) => i.id === issue.id).fixImages || [];
  const withData = (page, type, prop, data, target) => {
    const e = new page.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, prop, { value: data });
    target.dispatchEvent(e);
    return e;
  };

  test('без картинок — приглашение добавить', async () => {
    const page = await alphaPage();
    const b = block(page, page.a1);
    assert.ok(b.querySelector('.fix-empty[data-act=fix-add]'));
    assert.equal(page.$(`[data-issue="${page.a1.id}"] .shot-wrap .field-label`).textContent, 'Скриншот области с сайта');
    assert.equal(b.querySelector('[data-lb-group]'), null);
    assert.equal(b.querySelector('.fix-count'), null);
  });

  test('выбор файлов: картинки сохраняются и показываются, остальные файлы игнорируются', async () => {
    const page = await alphaPage();
    const input = block(page, page.a1).querySelector('[data-fix-input]');
    assert.equal(input.multiple, true);
    const text = new page.window.File(['x'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [pngFile(page, 'a.png'), text, pngFile(page, 'b.png')], configurable: true });
    input.dispatchEvent(new page.window.Event('change'));
    await sleep(80);
    const saved = await fixesOf(page, page.a1);
    assert.deepEqual(saved.map((i) => [i.name, i.src]), [['a.png', PNG], ['b.png', PNG]]);
    const b = block(page, page.a1);
    assert.equal(b.querySelector('.fix-count').textContent, '2');
    assert.equal(b.querySelectorAll('[data-lb-group] .fix-thumb img').length, 2);
    assert.ok(b.querySelector('.fix-tile-add'));
    assert.equal((await fixesOf(page, page.a2)).length, 0, 'другое замечание не задето');
  });

  test('перетаскивание файлов в блок', async () => {
    const page = await alphaPage();
    const b = block(page, page.a2);
    const dt = { types: ['Files'], files: [pngFile(page)], dropEffect: 'none' };
    withData(page, 'dragenter', 'dataTransfer', dt, b);
    assert.ok(b.classList.contains('drop'));
    const e = withData(page, 'drop', 'dataTransfer', dt, b);
    assert.equal(e.defaultPrevented, true);
    await sleep(80);
    assert.equal((await fixesOf(page, page.a2)).length, 1);
  });

  test('файл, брошенный мимо блока, не открывается вместо страницы', async () => {
    const page = await alphaPage();
    const e = withData(page, 'drop', 'dataTransfer', { types: ['Files'], files: [] }, page.$('.summary'));
    assert.equal(e.defaultPrevented, true);
  });

  test('вставка из буфера — в замечание, где стоит фокус; текст не перехватывается', async () => {
    const page = await alphaPage();
    page.$(`[data-issue="${page.a2.id}"] [data-field=title]`).focus();
    const textPaste = withData(page, 'paste', 'clipboardData', { files: [] }, page.document.activeElement);
    assert.equal(textPaste.defaultPrevented, false);
    const e = withData(page, 'paste', 'clipboardData', { files: [pngFile(page)] }, page.document.activeElement);
    assert.equal(e.defaultPrevented, true, 'отменяется сразу — иначе картинка попала бы в редактор описания');
    await sleep(80);
    assert.equal((await fixesOf(page, page.a2)).length, 1);
    assert.equal((await fixesOf(page, page.a1)).length, 0);
  });

  test('удаление картинки — только после подтверждения', async () => {
    const page = await alphaPage();
    await store.addFixImages(page.alpha.id, page.a1.id, [{ src: PNG, name: '1' }, { src: PNG, name: '2' }]);
    await sleep(1100); // запись не со страницы → перерисовка
    block(page, page.a1).querySelector('[data-act=fix-del]').click();
    await sleep(20);
    assert.match(page.$('#danger .danger-q').textContent, /Удалить картинку/);
    page.$('#danger button[value=cancel]').click();
    await sleep(30);
    assert.equal((await fixesOf(page, page.a1)).length, 2);
    block(page, page.a1).querySelector('[data-act=fix-del]').click();
    await sleep(20);
    page.$('#danger button[value=ok]').click();
    await sleep(40);
    assert.deepEqual((await fixesOf(page, page.a1)).map((i) => i.name), ['2']);
    assert.equal(block(page, page.a1).querySelectorAll('.fix-thumb').length, 1);
  });

  test('клик по картинке открывает слайдшоу по картинкам этого замечания', async () => {
    const page = await alphaPage();
    await store.addFixImages(page.alpha.id, page.a1.id, [{ src: PNG }, { src: PNG }, { src: PNG }]);
    await store.addFixImages(page.alpha.id, page.a2.id, [{ src: PNG }]);
    await sleep(1100);
    block(page, page.a1).querySelectorAll('.fix-thumb img')[1].click();
    const lb = page.$('.lb');
    assert.equal(lb.hidden, false);
    assert.equal(lb.querySelector('.lb-count').textContent, '2 / 3');
    assert.equal(lb.querySelector('.lb-cap').textContent, '#1 · Визуальные пояснения · 2 из 3');
    page.key(page.document, 'ArrowRight');
    assert.equal(lb.querySelector('.lb-count').textContent, '3 / 3');
    page.key(page.document, 'Escape');
    assert.equal(lb.hidden, true);
  });

  test('высота блока фиксирована — картинки прокручиваются внутри', () => {
    const css = readFileSync(new URL('../../pages/review.css', import.meta.url), 'utf8');
    assert.match(css, /\.fix-body \{[^}]*height: 236px;[^}]*overflow-y: auto/);
  });
});

describe('редактор описания (Markdown)', () => {
  async function alphaPage() {
    const page = await seed();
    await openReview(page, page.alpha);
    return page;
  }
  const ed = (page, issue) => page.$(`[data-issue="${issue.id}"] [data-md]`);

  test('описание показывается отформатированным; исходный Markdown — в режиме разметки', async () => {
    let rid, issue;
    const page = await loadPage('pages/review', {
      setup: async () => {
        rid = (await store.createReview({ title: 'R' })).id;
        issue = (await store.addIssue(rid, makeIssue({ description: '**Важно**\n\n- отступ 16px\n- [x] цвет' }))).issue;
      },
    });
    const e = ed(page, issue);
    assert.equal(e.dataset.mode, 'visual');
    assert.equal(e.querySelector('.md-visual strong').textContent, 'Важно');
    assert.equal(e.querySelectorAll('.md-visual li').length, 2);
    assert.equal(e.querySelector('.md-visual li.todo').dataset.checked, 'true');
    assert.equal(e.querySelector('.md-source').value, '**Важно**\n\n- отступ 16px\n- [x] цвет');
    assert.equal(e.querySelector('.md-source').hidden, true);
  });

  test('переключение «Markdown» — для всех карточек и запоминается', async () => {
    const page = await alphaPage();
    ed(page, page.a1).querySelector('[data-cmd=mode]').click();
    for (const issue of [page.a1, page.a2]) {
      assert.equal(ed(page, issue).dataset.mode, 'source');
      assert.equal(ed(page, issue).querySelector('.md-source').hidden, false);
      assert.equal(ed(page, issue).querySelector('.md-visual').hidden, true);
    }
    assert.equal(page.window.localStorage.getItem('drc-md-mode'), 'source');
    ed(page, page.a1).querySelector('[data-cmd=mode]').click();
    assert.equal(ed(page, page.a2).dataset.mode, 'visual');
  });

  test('правка в визуальном режиме сохраняется как Markdown', async () => {
    const page = await alphaPage();
    const visual = ed(page, page.a1).querySelector('.md-visual');
    visual.innerHTML = '<p>Нужен <b>отступ</b> 16px</p><ul><li>слева</li><li>справа</li></ul>';
    visual.dispatchEvent(new page.window.InputEvent('input', { bubbles: true }));
    await sleep(500);
    assert.equal((await store.getReview(page.alpha.id)).issues[0].description, 'Нужен **отступ** 16px\n\n- слева\n- справа');
    assert.equal(ed(page, page.a1).querySelector('.md-source').value, 'Нужен **отступ** 16px\n\n- слева\n- справа');
  });

  test('кнопки панели в режиме Markdown оборачивают выделение разметкой', async () => {
    const page = await alphaPage();
    const e = ed(page, page.a1);
    e.querySelector('[data-cmd=mode]').click();
    const ta = e.querySelector('.md-source');
    page.input(ta, 'сделать жирным');
    ta.setSelectionRange(8, 14);
    e.querySelector('[data-cmd=bold]').click();
    assert.equal(ta.value, 'сделать **жирным**');
    ta.setSelectionRange(0, 0);
    e.querySelector('[data-cmd=ul]').click();
    assert.equal(ta.value, '- сделать **жирным**');
    await sleep(500);
    assert.equal((await store.getReview(page.alpha.id)).issues[0].description, '- сделать **жирным**');
  });

  // Так редактор работает в форме на сайте (content/content.js): localStorage там — хранилище сайта,
  // а клавиатуру контент-скрипт перехватывает раньше редактора и передаёт через handleKeydown.
  test('rememberMode: false — режим не читается и не пишется в localStorage', async () => {
    const page = await alphaPage();
    page.window.localStorage.setItem('drc-md-mode', 'source');
    const box = page.document.createElement('div');
    box.innerHTML = editorHtml({ placeholder: 'x' });
    page.document.body.append(box);
    const root = box.firstElementChild;
    mountEditor(root, { value: 'a', rememberMode: false });
    assert.equal(root.dataset.mode, 'visual');
    root.querySelector('[data-cmd=mode]').click();
    assert.equal(root.dataset.mode, 'source');
    page.window.localStorage.removeItem('drc-md-mode');
    root.querySelector('[data-cmd=mode]').click();
    assert.equal(page.window.localStorage.getItem('drc-md-mode'), null);
  });

  test('handleKeydown: нажатие, перехваченное до редактора, обрабатывается только в визуальном поле', async () => {
    const page = await alphaPage();
    const box = page.document.createElement('div');
    box.innerHTML = editorHtml({ placeholder: 'x' });
    page.document.body.append(box);
    const asked = [];
    const editor = mountEditor(box.firstElementChild, { value: 'текст', rememberMode: false, askLink: async (url) => (asked.push(url), null) });
    // Как контент-скрипт: перехват на window в фазе захвата, дальше событие не идёт.
    const intercept = (e) => {
      e.stopImmediatePropagation();
      editor.handleKeydown(e);
    };
    page.window.addEventListener('keydown', intercept, true);
    const press = (el) => el.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
    try {
      const visual = box.querySelector('.md-visual');
      visual.focus();
      assert.equal(press(visual), false, '⌘/Ctrl+K в визуальном поле обработан');
      await sleep(5);
      assert.deepEqual(asked, ['']);
      assert.equal(press(box.querySelector('.md-source')), true, 'в режиме разметки — не трогаем');
      await sleep(5);
      assert.equal(asked.length, 1);
    } finally {
      page.window.removeEventListener('keydown', intercept, true);
    }
  });

  test('HTML в описании не исполняется', async () => {
    let issue;
    const page = await loadPage('pages/review', {
      setup: async () => {
        const rid = (await store.createReview({ title: 'R' })).id;
        issue = (await store.addIssue(rid, makeIssue({ description: '<img src=x onerror=alert(1)> [x](javascript:alert(1))' }))).issue;
      },
    });
    const visual = ed(page, issue).querySelector('.md-visual');
    assert.equal(visual.querySelectorAll('img, a').length, 0);
    assert.match(visual.textContent, /<img src=x onerror=alert\(1\)>/);
  });

  test('номер замечания — ярлык в левом верхнем углу карточки', async () => {
    const page = await alphaPage();
    const num = page.$(`[data-issue="${page.a2.id}"] > .issue-num`);
    assert.equal(num.textContent, '#2');
    const css = readFileSync(new URL('../../pages/review.css', import.meta.url), 'utf8');
    assert.match(css, /\.issue-num \{[^}]*position: absolute; top: -15px; left: 22px;/);
  });
});

describe('фоновый скрипт на старом коде', () => {
  async function pageWith(t, reply) {
    t.mock.method(globalThis, 'fetch', async () => new Response('код'));
    return loadPage('pages/review', {
      setup: async (env) => {
        await store.createReview({ title: 'R' });
        env.chrome.runtime.sendMessage = t.mock.fn(async () => reply);
        env.chrome.runtime.reload = t.mock.fn();
      },
    });
  }

  test('старый фоновый скрипт (не знает drc:codeVersion) → предупреждение с перезагрузкой', async (t) => {
    const page = await pageWith(t, { ok: false, error: 'Неизвестное сообщение: drc:codeVersion' });
    await sleep(30);
    const bar = page.$('.stale-bg');
    assert.ok(bar, 'есть предупреждение');
    assert.match(bar.textContent, /не перезагружено/);
    await page.chrome.storage.local.set({ folderSynced: { x: { at: 1, v: 2 } } });
    bar.querySelector('[data-act=reload-ext]').click();
    await sleep(20);
    assert.equal(page.chrome.runtime.reload.mock.callCount(), 1);
    assert.equal(page.chrome.storage.local.data.get('reopenAfterReload'), page.window.location.href);
    assert.equal(page.chrome.storage.local.data.has('folderSynced'), false, 'всё перезапишется новым кодом');
  });

  test('другой отпечаток кода → предупреждение; тот же → нет', async (t) => {
    let page = await pageWith(t, { ok: true, fingerprint: '0000000000000000' });
    await sleep(30);
    assert.ok(page.$('.stale-bg'));
    const { codeFingerprint } = await import('../../lib/code-version.js');
    const same = await codeFingerprint();
    page = await pageWith(t, { ok: true, fingerprint: same });
    await sleep(30);
    assert.equal(page.$('.stale-bg'), null);
  });
});

describe('«Видео»', () => {
  async function alphaPage() {
    const page = await seed();
    await openReview(page, page.alpha);
    return page;
  }
  const block = (page, issue) => page.$(`[data-issue="${issue.id}"] [data-video]`);
  const movFile = (page, text = 'видео', name = 'Запись экрана.mov', type = 'video/quicktime') => new page.window.File([text], name, { type });
  const issueOf = async (page, issue) => (await store.getReview(page.alpha.id)).issues.find((i) => i.id === issue.id);
  const choose = async (page, issue, file) => {
    const input = block(page, issue).querySelector('[data-video-input]');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new page.window.Event('change'));
    await sleep(80);
  };

  test('блок стоит между скриншотом и «Визуальными пояснениями»; без видео — приглашение добавить', async () => {
    const page = await alphaPage();
    const aside = page.$(`[data-issue="${page.a1.id}"] .aside`);
    assert.deepEqual([...aside.children].map((el) => el.className), ['shot-wrap', 'vid', 'fix']);
    const b = block(page, page.a1);
    assert.equal(b.querySelector('.field-label').textContent, 'Видео');
    assert.ok(b.querySelector('.vid-empty[data-act=video-pick]'));
    assert.equal(b.querySelector('video'), null);
    assert.match(b.querySelector('[data-video-input]').accept, /video\/\*/);
    assert.match(b.querySelector('[data-video-input]').accept, /\.mov/);
  });

  test('выбор .mov: файл — в хранилище видео, в замечании — описание; появляется плеер, «Заменить» и «Удалить»', async () => {
    const page = await alphaPage();
    const file = movFile(page, 'моё видео');
    await choose(page, page.a1, file);
    const { video } = await issueOf(page, page.a1);
    assert.equal(video.name, 'Запись экрана.mov');
    assert.equal(video.type, 'video/quicktime');
    assert.equal(video.size, file.size);
    assert.equal(await videos.getVideo(video.id), file);
    const b = block(page, page.a1);
    assert.equal(b.querySelector('video').dataset.videoId, video.id);
    assert.equal(b.querySelector('.vid-name').textContent, 'Запись экрана.mov');
    assert.match(b.querySelector('[data-act=video-pick]').textContent, /Заменить/);
    assert.ok(b.querySelector('[data-act=video-del]'));
  });

  test('замена: новое видео в замечании, прежний файл удалён из хранилища', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page, 'первое'));
    const first = (await issueOf(page, page.a1)).video;
    await choose(page, page.a1, movFile(page, 'второе', 'clip.mp4', 'video/mp4'));
    const second = (await issueOf(page, page.a1)).video;
    assert.notEqual(second.id, first.id);
    assert.equal(second.name, 'clip.mp4');
    assert.equal(await videos.getVideo(first.id), undefined);
    assert.ok(await videos.getVideo(second.id));
  });

  test('не видео — сообщение, ничего не сохраняется', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, new page.window.File(['x'], 'notes.txt', { type: 'text/plain' }));
    assert.equal(page.$('#danger').open, true);
    assert.match(page.$('#danger .danger-q').textContent, /Это не видео/);
    page.$('#danger button[value=ok]').click();
    assert.equal((await issueOf(page, page.a1)).video, undefined);
  });

  test('слишком большое видео — сообщение, ничего не сохраняется', async () => {
    const page = await alphaPage();
    const file = movFile(page);
    Object.defineProperty(file, 'size', { value: videos.MAX_VIDEO_SIZE + 1 });
    await choose(page, page.a1, file);
    assert.match(page.$('#danger .danger-q').textContent, /Видео слишком большое/);
    page.$('#danger button[value=ok]').click();
    assert.equal((await issueOf(page, page.a1)).video, undefined);
  });

  test('перетаскивание файла в блок добавляет видео', async () => {
    const page = await alphaPage();
    const b = block(page, page.a1);
    const e = new page.window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [movFile(page)] } });
    b.dispatchEvent(e);
    await sleep(80);
    assert.equal(e.defaultPrevented, true);
    assert.equal((await issueOf(page, page.a1)).video.name, 'Запись экрана.mov');
  });

  test('«Удалить» после подтверждения убирает видео из замечания и хранилища', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page));
    const { video } = await issueOf(page, page.a1);
    block(page, page.a1).querySelector('[data-act=video-del]').click();
    await sleep(10);
    assert.match(page.$('#danger .danger-q').textContent, /Удалить видео/);
    page.$('#danger button[value=ok]').click();
    await sleep(80);
    assert.equal((await issueOf(page, page.a1)).video, null);
    assert.equal(await videos.getVideo(video.id), undefined);
    assert.ok(block(page, page.a1).querySelector('.vid-empty'));
  });

  test('удаление замечания удаляет и его видео', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page));
    const { video } = await issueOf(page, page.a1);
    page.$(`[data-issue="${page.a1.id}"] [data-act=delete]`).click();
    await sleep(10);
    assert.match(page.$('#danger .danger-alert').textContent, /со скриншотом, видео, описанием/);
    page.$('#danger button[value=ok]').click();
    await sleep(80);
    assert.equal(await videos.getVideo(video.id), undefined);
  });

  test('удаление ревью удаляет видео его замечаний', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page));
    const { video } = await issueOf(page, page.a1);
    page.$('[data-act=delete-review]').click();
    await sleep(10);
    page.$('#danger button[value=ok]').click();
    await sleep(80);
    assert.equal(await store.getReview(page.alpha.id), null);
    assert.equal(await videos.getVideo(video.id), undefined);
  });

  test('переустановка расширения: видео восстанавливается из папки и снова играет, файл на диске не трогается', async () => {
    // 1. До переустановки: видео добавили на странице ревью, автосохранение записало его в папку.
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page, 'запись до переустановки'));
    const { video } = await issueOf(page, page.a1);
    await folder.flushUnsaved();
    const root = page.root;
    const sub = root.list().find((n) => n.startsWith('Альфа'));
    const [name] = root.list(`${sub}/videos`);
    const onDisk = root.at(`${sub}/videos/${name}`);
    const writes = onDisk.writes;
    assert.equal(onDisk.text(), 'запись до переустановки');

    // 2. Переустановка: chrome.storage и IndexedDB расширения пусты. На странице настройки
    //    «Восстановить» → папка открывается только для чтения.
    const setup = await loadPage('pages/setup', { query: '?restore=1' });
    assert.equal(await store.getReview(page.alpha.id), null, 'ревью в расширении нет');
    assert.equal(await videos.getVideo(video.id), undefined, 'видео в расширении нет');
    let mode;
    globalThis.showDirectoryPicker = async (o) => ((mode = o.mode), root);
    try {
      setup.$('[data-act=pick]').click();
      await sleep(150);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.equal(mode, 'read');
    assert.match(setup.$('.done h2').textContent, /Ревью восстановлены/);
    assert.doesNotMatch(setup.$('.restored').textContent, /видео/i, 'все видео восстановлены');
    const restored = (await store.getReview(page.alpha.id)).issues.find((i) => i.id === page.a1.id);
    assert.deepEqual(restored.video, video);
    assert.equal(await (await videos.getVideo(video.id)).text(), 'запись до переустановки');

    // 3. Страница ревью после восстановления: плеер получает видео из хранилища расширения.
    const review = await loadPage('pages/review', {
      query: `?id=${page.alpha.id}`,
      setup: async (env) => {
        for (const [k, v] of setup.chrome.storage.local.data) await env.chrome.storage.local.set({ [k]: v });
        for (const [n, db] of setup.indexedDB.databases) env.indexedDB.databases.set(n, db);
      },
    });
    const b = review.$(`[data-issue="${page.a1.id}"] [data-video]`);
    assert.equal(b.querySelector('.vid-name').textContent, 'Запись экрана.mov');
    assert.match(b.querySelector('video').getAttribute('src'), /^blob:/);
    assert.equal(b.querySelector('.vid-error').hidden, true);

    // 4. Дальнейшие правки сохраняются в ту же папку, видео на диске не переписывается и не удаляется.
    await store.updateIssue(page.alpha.id, page.a1.id, { title: 'Правка после восстановления' });
    await folder.flushUnsaved();
    assert.deepEqual(root.list().filter((n) => n.startsWith('Альфа')), [sub], 'дубликат папки не создаётся');
    assert.equal(root.at(`${sub}/videos/${name}`), onDisk);
    assert.equal(onDisk.writes, writes);
    assert.equal(onDisk.text(), 'запись до переустановки');
  });

  // Ревью с видео, файл которого уже лежит в хранилище (content: null — файла нет).
  async function pageWithVideo({ content = 'ролик' } = {}) {
    const ctx = {};
    const page = await loadPage('pages/review', {
      setup: async () => {
        const r = await store.createReview({ title: 'С видео' });
        ctx.video = { id: crypto.randomUUID(), name: 'clip.mp4', type: 'video/mp4', size: 5, addedAt: 1 };
        if (content !== null) await videos.putVideo(ctx.video.id, new Blob([content], { type: 'video/mp4' }));
        ctx.reviewId = r.id;
        ctx.issue = (await store.addIssue(r.id, makeIssue({ video: ctx.video }))).issue;
      },
    });
    return { ...page, ...ctx, block: () => page.$(`[data-issue="${ctx.issue.id}"] [data-video]`) };
  }

  test('плеер получает видео из хранилища; размер файла — под плеером', async () => {
    const page = await pageWithVideo({ content: 'ролик из хранилища' });
    const player = page.block().querySelector('video');
    assert.equal(await resolveObjectURL(player.getAttribute('src')).text(), 'ролик из хранилища');
    assert.ok(player.hasAttribute('controls'));
    assert.equal(page.block().querySelector('.vid-name').textContent, 'clip.mp4');
    assert.equal(page.block().querySelector('.vid-meta span:last-child').textContent, '1 КБ');
    assert.equal(page.block().querySelector('.vid-error').hidden, true);
  });

  test('файла видео нет в хранилище — подсказка добавить заново', async () => {
    const page = await pageWithVideo({ content: null });
    const error = page.block().querySelector('.vid-error');
    assert.equal(error.hidden, false);
    assert.equal(error.textContent, 'Файл видео не найден в расширении — добавьте его заново.');
    assert.equal(page.block().querySelector('video').hasAttribute('src'), false);
  });

  test('браузер не может воспроизвести файл — подсказка сохранить в MP4 (H.264)', async () => {
    const page = await pageWithVideo();
    page.block().querySelector('video').dispatchEvent(new page.window.Event('error'));
    const error = page.block().querySelector('.vid-error');
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /Браузер не может воспроизвести этот файл\. Сохраните видео в MP4 \(H\.264\)/);
  });

  test('перерисовка не создаёт новую копию видео; удалённое видео освобождается', async (t) => {
    const created = t.mock.method(URL, 'createObjectURL');
    const revoked = t.mock.method(URL, 'revokeObjectURL');
    const page = await pageWithVideo();
    const src = page.block().querySelector('video').getAttribute('src');
    page.$(`[data-issue="${page.issue.id}"] [data-sev=critical]`).click();
    await sleep(80);
    assert.equal(page.block().querySelector('video').getAttribute('src'), src);
    assert.equal(created.mock.callCount(), 1);
    assert.equal(revoked.mock.callCount(), 0);

    page.block().querySelector('[data-act=video-del]').click();
    await sleep(10);
    page.$('#danger button[value=ok]').click();
    await sleep(80);
    assert.deepEqual(revoked.mock.calls.map((c) => c.arguments[0]), [src]);
  });

  test('«Заменить» и приглашение в пустом блоке открывают выбор файла', async (t) => {
    const page = await pageWithVideo();
    const picks = t.mock.method(page.window.HTMLInputElement.prototype, 'click');
    page.block().querySelector('[data-act=video-pick]').click();
    assert.equal(picks.mock.callCount(), 1);
    assert.equal(picks.mock.calls[0].this, page.block().querySelector('[data-video-input]'));
  });

  test('«Отмена» в окне удаления оставляет видео', async () => {
    const page = await pageWithVideo();
    page.block().querySelector('[data-act=video-del]').click();
    await sleep(10);
    page.$('#danger button[value=cancel]').click();
    await sleep(80);
    const issue = (await store.getReview(page.reviewId)).issues[0];
    assert.deepEqual(issue.video, page.video);
    assert.ok(await videos.getVideo(page.video.id));
  });

  test('перетаскивание: подсветка блока только для файлов, снимается при уходе курсора', async () => {
    const page = await alphaPage();
    const b = block(page, page.a1);
    const drag = (type, types) => {
      const e = new page.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types, files: [], dropEffect: 'none' } });
      b.dispatchEvent(e);
      return e;
    };
    assert.equal(drag('dragenter', ['text/plain']).defaultPrevented, false);
    assert.equal(b.classList.contains('drop'), false);
    drag('dragenter', ['Files']);
    assert.equal(b.classList.contains('drop'), true);
    assert.equal(drag('dragover', ['Files']).defaultPrevented, true);
    drag('dragleave', ['Files']);
    assert.equal(b.classList.contains('drop'), false);
  });

  test('среди перетащенных файлов берётся видео', async () => {
    const page = await alphaPage();
    const e = new page.window.Event('drop', { bubbles: true, cancelable: true });
    const files = [new page.window.File(['x'], 'notes.txt', { type: 'text/plain' }), movFile(page, 'видео', 'clip.webm', 'video/webm')];
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files } });
    block(page, page.a1).dispatchEvent(e);
    await sleep(80);
    assert.equal((await issueOf(page, page.a1)).video.name, 'clip.webm');
    assert.equal(page.$('#danger').open, false);
  });

  test('видео, брошенное мимо блоков, не открывается браузером вместо страницы и никуда не добавляется', async () => {
    const page = await alphaPage();
    const e = new page.window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [movFile(page)] } });
    page.$('.top').dispatchEvent(e);
    await sleep(80);
    assert.equal(e.defaultPrevented, true);
    assert.equal((await issueOf(page, page.a1)).video, undefined);
  });

  test('видео, тип которого браузер не указал, принимается по расширению .mov', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page, 'mov без типа', 'Запись.mov', ''));
    const { video } = await issueOf(page, page.a1);
    assert.equal(video.name, 'Запись.mov');
    assert.equal(video.type, '');
  });

  test('выбор папки: итог восстановления сообщает о пропавших видео', async () => {
    const page = await seed({ withFolder: false });
    const saved = new MemDir('Старые ревью');
    const video = { id: crypto.randomUUID(), name: 'нет.mov', type: 'video/quicktime', size: 1, addedAt: 1 };
    await folder.writeReview(saved, { id: 'disk-v', title: 'С диска', createdAt: 1, updatedAt: 1, issues: [makeIssue({ video })] });
    globalThis.showDirectoryPicker = async () => saved;
    try {
      page.$('#folder [data-act=pick]').click();
      await sleep(200);
    } finally {
      delete globalThis.showDirectoryPicker;
    }
    assert.match(page.$('#folder .folder-state.warn').textContent, /Не удалось восстановить видео: 1/);
  });

  test('видео попадает в папку результатов при сохранении', async () => {
    const page = await alphaPage();
    await choose(page, page.a1, movFile(page, 'в папку'));
    await folder.flushUnsaved();
    const sub = page.root.list().find((n) => n.startsWith('Альфа'));
    const [name] = page.root.list(`${sub}/videos`);
    assert.match(name, /^01 — Видео — [0-9a-f]{6}\.mov$/);
    assert.equal(page.root.at(`${sub}/videos/${name}`).text(), 'в папку');
  });
});
