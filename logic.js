// Чиста логіка без DOM: розбір графіка, час за Києвом, стан "є / немає світла", група за адресою, аварії.
// Цей файл використовують і сторінка (app.js), і скрипт для GitHub Actions (scripts/fetch.mjs), і тести.

export const GROUPS = ['1.1', '1.2', '2.1', '2.2', '3.1', '3.2', '4.1', '4.2', '5.1', '5.2', '6.1', '6.2'];

// ---------- Графік ----------

// Розбирає HTML з API Львівобленерго у {date, updated, groups:{'1.1':[['09:00','12:30'],...]}}
export function parseRaw(html) {
  if (!html || !String(html).trim()) return null;
  const text = String(html)
    .replace(/<\/(p|div|li)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ');
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const out = { date: null, updated: null, groups: {} };
  for (const line of lines) {
    const upd = line.match(/станом на\s*(\d{1,2}:\d{2})\s*(\d{2}\.\d{2}\.\d{4})/i);
    if (upd) { out.updated = `${upd[1].padStart(5, '0')} ${upd[2]}`; continue; }
    const d = line.match(/на\s*(\d{2}\.\d{2}\.\d{4})/);
    if (d && !out.date && !/Група/.test(line)) { out.date = d[1]; continue; }
    const g = line.match(/Група\s*(\d\.\d)/);
    if (g) {
      out.groups[g[1]] = [...line.matchAll(/(\d{1,2}:\d{2})\s*до\s*(\d{1,2}:\d{2})/g)]
        .map(m => [m[1].padStart(5, '0'), m[2].padStart(5, '0')]); // [] = світло є весь день
    }
  }
  return Object.keys(out.groups).length ? out : null;
}

// Відповідь API -> {day, broken}. day = null і broken = false: графік не опубліковано.
// broken: групи в тексті є, а розібрати їх не вдалося, тобто сайт змінив формат.
export function readItem(j) {
  const html = (j && (j.rawHtml || j.rawMobileHtml)) || '';
  const day = parseRaw(html);
  return { day, broken: !day && /Група/i.test(html) };
}

export const mins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
// Інтервал у хвилинах. Якщо кінець не пізніше початку ("з 22:00 до 02:00"), відключення переходить через північ.
export function span(a, b) {
  const A = mins(a); let B = mins(b);
  if (B <= A) B += 1440;
  return [A, B];
}

export const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

export function dur(m) {
  m = Math.max(0, Math.round(m));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} хв`;
  return r ? `${h} год ${r} хв` : `${h} год`;
}

// "21:01 11.12.2026" -> 202612112101, щоб порівнювати, яка копія свіжіша
export function stamp(updated) {
  const m = updated && String(updated).match(/(\d{1,2}):(\d{2})\s+(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return 0;
  return Number(m[5] + m[4] + m[3] + m[1].padStart(2, '0') + m[2]);
}

// ---------- Час за Києвом (не залежить від часового поясу телефона) ----------

let kyivFmt = null;
function getFmt() {
  if (kyivFmt) return kyivFmt;
  for (const tz of ['Europe/Kyiv', 'Europe/Kiev', undefined]) {
    try {
      kyivFmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      });
      return kyivFmt;
    } catch { /* старий браузер без цього поясу */ }
  }
}

export function kyiv(d = new Date()) {
  const p = {};
  for (const x of getFmt().formatToParts(d)) p[x.type] = x.value;
  const hour = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.day}.${p.month}.${p.year}`, min: Number(hour) * 60 + Number(p.minute), hm: `${hour}:${p.minute}` };
}

export function kyivTomorrow(d = new Date()) {
  return kyiv(new Date(d.getTime() + 24 * 3600e3)).date;
}

// ---------- Вибір свіжого графіка з кількох джерел ----------

// days: масив днів з усіх джерел. Для кожної дати лишає найсвіжіший (за "станом на").
export function freshestByDate(days) {
  const map = {};
  for (const d of days) {
    if (!d || !d.date || !d.groups) continue;
    const cur = map[d.date];
    if (!cur || stamp(d.updated) > stamp(cur.updated)) map[d.date] = d;
  }
  return map;
}

// Свіжа відповідь сайту (today, tomorrow - дні або null) проти збережених днів.
// Якщо сайт прибрав графік, збережений теж прибираємо, щоб не показувати скасовані відключення.
// noSchedule: на сьогодні графіка справді немає.
export function applyLive(saved, today, tomorrow, now = new Date()) {
  const { date, min } = kyiv(now), next = kyivTomorrow(now);
  const live = freshestByDate([today, tomorrow]);
  const days = freshestByDate([...Object.values(saved), today, tomorrow]);
  // Першу годину після півночі сайт може ще переносити "завтра" в "сьогодні": збереженому віримо
  if (!today && !live[date] && min >= 60) delete days[date];
  if (!tomorrow && !live[next]) delete days[next];
  return { days, noSchedule: !today && !days[date] };
}

export function pickDays(byDate, now = new Date()) {
  const k = kyiv(now);
  return { today: byDate[k.date] || null, tomorrow: byDate[kyivTomorrow(now)] || null, nowMin: k.min, todayDate: k.date };
}

// Інтервали відключень групи на дві доби, у хвилинах від сьогоднішньої півночі, злиті
export function mergedIntervals(today, tomorrow, group) {
  const iv = [
    ...((today && today.groups[group]) || []).map(([a, b]) => span(a, b)),
    ...((tomorrow && tomorrow.groups[group]) || []).map(([a, b]) => span(a, b).map(x => x + 1440))
  ].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of iv) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

// "о 18:00", "опівночі", "завтра о 06:30"
export function whenText(m) {
  if (m === 1440) return 'опівночі';
  if (m > 1440) return 'завтра о ' + hm(m - 1440);
  return 'о ' + hm(m);
}

// Головний стан для групи
export function computeStatus(today, tomorrow, group, nowMin, noSchedule = false) {
  if (!group) return { kind: 'nogroup' };
  if (!today && noSchedule) return { kind: 'noschedule' }; // сайт відповів, але графіка на сьогодні немає
  if (!today || !today.groups[group]) return { kind: 'nodata' };
  const iv = mergedIntervals(today, tomorrow, group);
  const cur = iv.find(([a, b]) => nowMin >= a && nowMin < b);
  if (cur) {
    const [a, b] = cur;
    return {
      kind: 'off', start: a, end: b, left: b - nowMin, when: whenText(b),
      progress: (nowMin - a) / (b - a),
      // відключення до кінця доби, а графіка на завтра ще нема - можливо, продовжиться
      uncertain: b >= 1440 && !tomorrow
    };
  }
  const next = iv.find(([a]) => a > nowMin);
  if (next) return { kind: 'on', next: next[0], nextEnd: next[1], left: next[0] - nowMin, when: whenText(next[0]) };
  return { kind: 'on', next: null, tomorrowKnown: !!tomorrow };
}

// ---------- Адреса і група ----------

export function normHouse(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s"'«»]/g, '')
    .replace(/^(будинок|буд\.?|б\.)/, '')
    .replace(/a/g, 'а').replace(/b/g, 'б').replace(/v/g, 'в');
}

// Відповідь API Platform: 'hydra:member' (старі версії) або 'member' (нові)
export function members(json) {
  if (Array.isArray(json)) return json;
  return (json && (json['hydra:member'] || json.member)) || [];
}

// Особові рахунки будинку -> група. Береться найчастіша група серед точних збігів номера будинку.
export function groupFromAccounts(accounts, house) {
  const h = normHouse(house);
  const same = accounts.filter(a => normHouse(a.buildingName) === h);
  const counts = {};
  for (const a of same) {
    const g = String(a.chergGpv || '').trim();
    if (/^\d\.\d$/.test(g)) counts[g] = (counts[g] || 0) + 1;
  }
  const ranked = Object.entries(counts).sort((x, y) => y[1] - x[1]);
  if (!ranked.length) return { group: null, found: same.length, groups: [] };
  return { group: ranked[0][0], found: same.length, groups: ranked.map(r => r[0]), mixed: ranked.length > 1 };
}

// ---------- Аварійні відключення ----------

function houseInList(list, house) {
  const h = normHouse(house);
  const hn = parseInt(h, 10);
  for (const raw of String(list).split(/[,;]+/)) {
    const t = normHouse(raw);
    if (!t) continue;
    if (t === h) return true;
    const r = t.match(/^(\d+)-(\d+)$/);
    if (r && !Number.isNaN(hn) && String(hn) === h.replace(/[^\d]/g, '') && hn >= +r[1] && hn <= +r[2]) return true;
  }
  return false;
}

function idOf(x) {
  if (x == null) return null;
  if (typeof x === 'object') return x.id ?? (x['@id'] ? Number(String(x['@id']).split('/').pop()) : null);
  if (typeof x === 'string' && x.includes('/')) return Number(x.split('/').pop());
  return Number(x);
}

// ГПВ = графіки погодинних відключень, ГАВ = графіки аварійних відключень (теж планові, за чергами)
export function isPlanned(reason) {
  return /(?<!\p{L})(ГПВ|ГАВ)(?!\p{L})|графік/iu.test(String(reason || ''));
}

// Повертає аварії, що стосуються адреси: level 'house' (точно ваш будинок або вся вулиця),
// 'street' (ваша вулиця, інші будинки), 'city' (населений пункт без вулиці)
export function matchAccidents(list, addr) {
  if (!addr || !addr.cityId) return [];
  const out = [];
  for (const a of list) {
    if (idOf(a.city) !== Number(addr.cityId)) continue;
    const sid = idOf(a.street);
    const b = String(a.buildingNames || '').trim();
    let level;
    if (!sid) level = 'city';
    else if (sid !== Number(addr.streetId)) continue;
    else if (!b || (addr.house && houseInList(b, addr.house))) level = 'house';
    else level = 'street';
    out.push({
      level,
      // Ключ без id і часу: Львівобленерго буває перестворює той самий запис з новим id
      key: [sid || 0, b, String(a.koment || '').trim()].join('|'),
      // "Застосування ГПВ" - це відключення за графіком, а не аварія
      planned: isPlanned(a.koment),
      reason: String(a.koment || '').trim(),
      start: a.dateEvent || null,
      restore: a.datePlanIn || null,
      buildings: b,
      street: (a.street && a.street.name) || ''
    });
  }
  const rank = { house: 0, street: 1, city: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

// Дата ISO -> "о 18:30" / "завтра о 00:45" / "13.12 о 09:00" за Києвом
export function isoWhen(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const k = kyiv(d), t = kyiv(now);
  if (k.date === t.date) return 'о ' + k.hm;
  if (k.date === kyivTomorrow(now)) return 'завтра о ' + k.hm;
  if (k.date === kyiv(new Date(now.getTime() - 24 * 3600e3)).date) return 'вчора о ' + k.hm;
  return k.date.slice(0, 5) + ' о ' + k.hm;
}
