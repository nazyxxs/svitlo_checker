// Тягне графіки з API Львівобленерго і пише data/schedule.json
// Запуск: node scripts/fetch.mjs
import { writeFile, mkdir, readFile } from 'node:fs/promises';

const API = 'https://api.loe.lviv.ua/api/menu_items/';
const ITEMS = { today: 238, tomorrow: 256 };

export function parseRaw(html) {
  if (!html || !html.trim()) return null;
  const text = html
    .replace(/<\/(p|div|li)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ');
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const out = { date: null, updated: null, groups: {} };
  for (const line of lines) {
    const upd = line.match(/станом на\s*(\d{1,2}:\d{2})\s*(\d{2}\.\d{2}\.\d{4})/i);
    if (upd) { out.updated = `${upd[1]} ${upd[2]}`; continue; }
    const d = line.match(/на\s*(\d{2}\.\d{2}\.\d{4})/);
    if (d && !out.date && !/Група/.test(line)) { out.date = d[1]; continue; }
    const g = line.match(/Група\s*(\d\.\d)/);
    if (g) {
      const ranges = [...line.matchAll(/(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/g)]
        .map(m => [m[1].padStart(5, '0'), m[2].padStart(5, '0')]);
      out.groups[g[1]] = ranges; // [] = світло є весь день
    }
  }
  return Object.keys(out.groups).length ? out : null;
}

async function getItem(id) {
  const r = await fetch(API + id, {
    headers: { Accept: 'application/ld+json, application/json', 'User-Agent': 'svitlo-family/1.0' }
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} для ${id}`);
  const j = await r.json();
  return parseRaw(j.rawHtml || j.rawMobileHtml || '');
}

async function main() {
  const res = { fetchedAt: new Date().toISOString(), today: null, tomorrow: null };
  for (const [k, id] of Object.entries(ITEMS)) res[k] = await getItem(id);
  if (!res.today && !res.tomorrow) throw new Error('Порожня відповідь, старий файл не чіпаю');
  await mkdir('data', { recursive: true });
  // Не комітимо, якщо змінився лише час запиту
  try {
    const old = JSON.parse(await readFile('data/schedule.json', 'utf8'));
    const same = JSON.stringify([old.today, old.tomorrow]) === JSON.stringify([res.today, res.tomorrow]);
    if (same) { console.log('Без змін'); return; }
  } catch {}
  await writeFile('data/schedule.json', JSON.stringify(res, null, 1));
  console.log('Оновлено:', res.today?.date, res.tomorrow?.date);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
