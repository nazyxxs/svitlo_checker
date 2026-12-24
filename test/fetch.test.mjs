// Запуск: node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main } from '../scripts/fetch.mjs';

const OLD = '{"today":{"date":"23.12.2026","groups":{"1.1":[]}},"tomorrow":null}';
const GOOD = '<p>Графік погодинних відключень на 24.12.2026</p><p>Інформація станом на 10:00 24.12.2026</p><p>Група 1.1. Електроенергії немає з 18:00 до 20:00.</p>';

// Запускає скрипт у тимчасовій папці з підробленою відповіддю сайту і повертає вміст файлу після нього
async function run(t, today, tomorrow = '') {
  const dir = await mkdtemp(path.join(tmpdir(), 'svitlo-')), cwd = process.cwd();
  await mkdir(path.join(dir, 'data'));
  await writeFile(path.join(dir, 'data/schedule.json'), OLD);
  t.mock.method(globalThis, 'fetch', async url => Response.json({ rawHtml: String(url).endsWith('238') ? today : tomorrow }));
  process.chdir(dir);
  let error = null;
  try { await main(); } catch (e) { error = e; } finally { process.chdir(cwd); }
  return { error, file: await readFile(path.join(dir, 'data/schedule.json'), 'utf8') };
}

test('no schedule published: not an error, old file kept', async t => {
  for (const html of ['', '<p></p>', '<p>Графіки не застосовуються</p>']) {
    const r = await run(t, html);
    assert.equal(r.error, null, html);
    assert.equal(r.file, OLD);
    t.mock.restoreAll();
  }
});

test('unknown format with groups: error, old file kept', async t => {
  const r = await run(t, '<p>Група перша: 18-20</p>');
  assert.match(r.error.message, /формат/);
  assert.equal(r.file, OLD);
});

test('normal schedule is saved', async t => {
  const r = await run(t, GOOD);
  assert.equal(r.error, null);
  assert.deepEqual(JSON.parse(r.file).today.groups['1.1'], [['18:00', '20:00']]);
});
