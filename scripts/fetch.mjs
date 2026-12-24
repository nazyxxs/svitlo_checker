// Тягне графіки з API Львівобленерго і пише data/schedule.json
// Запуск: node scripts/fetch.mjs
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { parseRaw } from '../logic.js';

const API = 'https://api.loe.lviv.ua/api/menu_items/';
const ITEMS = { today: 238, tomorrow: 256 };

// Розбір графіка спільний зі сторінкою: logic.js
export { parseRaw };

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
      const html = j.rawHtml || j.rawMobileHtml || '';
      const value = parseRaw(html);
      // Групи в тексті є, а розібрати їх не вдалося: сайт змінив формат, про це треба знати
      return { ok: true, value, broken: !value && /Група/i.test(html) };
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
  let okCount = 0, broken = false;
  for (const [k, id] of Object.entries(ITEMS)) {
    const r = await getItem(id);
    if (r.broken) broken = true;
    if (r.ok) { okCount++; res[k] = r.value; }
    else res[k] = old?.[k] ?? null; // запит не вдався - лишаємо, що було
  }
  if (!okCount) throw new Error('API недоступне, старий файл не чіпаю');
  if (broken) throw new Error('Львівобленерго змінило формат графіка, старий файл не чіпаю');
  if (!res.today && !res.tomorrow) {
    // Це не помилка: коли відключень немає, Львівобленерго може не публікувати графік
    console.log('Графік не опубліковано, старий файл не чіпаю');
    return;
  }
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
