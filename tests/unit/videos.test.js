import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installEnv } from '../helpers/env.js';
import * as videos from '../../lib/videos.js';

let indexedDB;
beforeEach(() => {
  ({ indexedDB } = installEnv());
});

const file = (name, type) => ({ name, type });

describe('isVideoFile', () => {
  test('по MIME-типу video/*', () => {
    assert.equal(videos.isVideoFile(file('a.mp4', 'video/mp4')), true);
    assert.equal(videos.isVideoFile(file('Запись экрана.mov', 'video/quicktime')), true);
    assert.equal(videos.isVideoFile(file('без расширения', 'video/webm')), true);
  });

  test('тип пустой — по расширению, без учёта регистра', () => {
    for (const name of ['a.mov', 'a.MOV', 'a.mp4', 'a.m4v', 'a.webm', 'a.ogv']) assert.equal(videos.isVideoFile(file(name, '')), true, name);
  });

  test('картинки, текст, пустое — не видео', () => {
    assert.equal(videos.isVideoFile(file('a.png', 'image/png')), false);
    assert.equal(videos.isVideoFile(file('notes.txt', 'text/plain')), false);
    assert.equal(videos.isVideoFile(file('movie.mov.txt', '')), false);
    assert.equal(videos.isVideoFile(file('', '')), false);
    assert.equal(videos.isVideoFile(null), false);
    assert.equal(videos.isVideoFile(undefined), false);
  });
});

describe('formatSize', () => {
  test('килобайты: округление, не меньше 1 КБ', () => {
    assert.equal(videos.formatSize(0), '1 КБ');
    assert.equal(videos.formatSize(100), '1 КБ');
    assert.equal(videos.formatSize(1536), '2 КБ');
    assert.equal(videos.formatSize(1023 * 1024), '1023 КБ');
  });

  test('мегабайты: до 10 — с десятыми через запятую, дальше — целые', () => {
    assert.equal(videos.formatSize(1024 * 1024), '1,0 МБ');
    assert.equal(videos.formatSize(2.5 * 1024 * 1024), '2,5 МБ');
    assert.equal(videos.formatSize(46490738), '44 МБ');
    assert.equal(videos.formatSize(videos.MAX_VIDEO_SIZE), '500 МБ');
  });
});

describe('хранилище видео (IndexedDB)', () => {
  test('put / get / delete по id', async () => {
    const blob = new Blob(['ролик'], { type: 'video/mp4' });
    await videos.putVideo('v1', blob);
    assert.equal(await videos.getVideo('v1'), blob);
    assert.equal(await videos.getVideo('v2'), undefined);
    await videos.deleteVideo('v1');
    assert.equal(await videos.getVideo('v1'), undefined);
  });

  test('отдельная база drc-videos — не смешивается с дескриптором папки', async () => {
    await videos.putVideo('v1', new Blob(['x']));
    assert.ok(indexedDB.databases.get('drc-videos').get('blobs').has('v1'));
    assert.equal(indexedDB.databases.has('drc-folder'), false);
  });

  test('пустой id — без обращения к базе', async () => {
    assert.equal(await videos.getVideo(''), undefined);
    assert.equal(await videos.getVideo(undefined), undefined);
    await videos.deleteVideo(null);
    assert.equal(indexedDB.databases.has('drc-videos'), false);
  });

  test('deleteVideosOf удаляет видео замечаний и пропускает замечания без видео', async () => {
    await videos.putVideo('a', new Blob(['a']));
    await videos.putVideo('b', new Blob(['b']));
    await videos.putVideo('keep', new Blob(['k']));
    await videos.deleteVideosOf([{ video: { id: 'a' } }, { video: null }, {}, null, { video: { id: 'b' } }, { video: { id: 'нет-такого' } }]);
    assert.equal(await videos.getVideo('a'), undefined);
    assert.equal(await videos.getVideo('b'), undefined);
    assert.ok(await videos.getVideo('keep'));
  });

  test('deleteVideosOf не бросает исключений: ошибка базы не мешает удалить ревью', async () => {
    globalThis.indexedDB = {
      open() {
        const req = {};
        setTimeout(() => {
          req.error = new Error('база недоступна');
          req.onerror?.();
        }, 0);
        return req;
      },
    };
    await videos.deleteVideosOf([{ video: { id: 'a' } }]);
    await videos.deleteVideosOf(undefined);
  });
});

describe('base64Parts', () => {
  const MB3 = 3 * 1024 * 1024;
  const bytesOf = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256));

  test('пустое видео — ни одного куска', async () => {
    assert.deepEqual(await videos.base64Parts(new Blob([])), []);
  });

  test('маленькое видео — один кусок, совпадает с base64 всего файла', async () => {
    const bytes = bytesOf(1000);
    assert.deepEqual(await videos.base64Parts(new Blob([bytes])), [bytes.toString('base64')]);
  });

  test('ровно 3 МБ — один кусок; на байт больше — два', async () => {
    assert.equal((await videos.base64Parts(new Blob([bytesOf(MB3)]))).length, 1);
    assert.equal((await videos.base64Parts(new Blob([bytesOf(MB3 + 1)]))).length, 2);
  });

  test('куски склеиваются в base64 всего файла: без «=» в середине, каждый декодируется отдельно', async () => {
    const bytes = bytesOf(2 * MB3 + 5);
    const parts = await videos.base64Parts(new Blob([bytes]));
    assert.equal(parts.length, 3);
    assert.equal(parts.join(''), bytes.toString('base64'));
    for (const part of parts.slice(0, -1)) {
      assert.equal(part.length % 4, 0);
      assert.ok(!part.includes('='));
    }
    assert.deepEqual(Buffer.concat(parts.map((p) => Buffer.from(p, 'base64'))), bytes);
  });
});
