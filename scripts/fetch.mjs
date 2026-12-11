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

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getItem(id) {
  // Одна повторна спроба через 5 с, не більше: не навантажуємо сайт Львівобленерго
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(API + id, {
        headers: { Accept: 'application/ld+json, application/json', 'User-Agent': 'svitlo-family/1.0' },
        signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} для ${id}`);
      const j = await r.json();
      return { ok: true, value: parseRaw(j.rawHtml || j.rawMobileHtml || '') };
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await sleep(5000);
    }
  }
  console.error('Не вдалося отримати', id, lastErr?.message);
  return { ok: false, value: null };
}

export async function main() {
  let old = null;
  try { old = JSON.parse(await readFile('data/schedule.json', 'utf8')); } catch {}
  const res = { fetchedAt: new Date().toISOString(), today: null, tomorrow: null };
  let okCount = 0;
  for (const [k, id] of Object.entries(ITEMS)) {
    const r = await getItem(id);
    if (r.ok) { okCount++; res[k] = r.value; }
    else res[k] = old?.[k] ?? null; // запит не вдався - лишаємо, що було
  }
  if (!okCount) throw new Error('API недоступне, старий файл не чіпаю');
  if (!res.today && !res.tomorrow) throw new Error('Порожня відповідь, старий файл не чіпаю');
  await mkdir('data', { recursive: true });
  // Не комітимо, якщо змінився лише час запиту
  if (old && JSON.stringify([old.today, old.tomorrow]) === JSON.stringify([res.today, res.tomorrow])) {
    console.log('Без змін');
    return;
  }
  await writeFile('data/schedule.json', JSON.stringify(res, null, 1));
  console.log('Оновлено:', res.today?.date, res.today?.updated, '|', res.tomorrow?.date, res.tomorrow?.updated);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
