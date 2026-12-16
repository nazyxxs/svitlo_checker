// Що і кому повідомити. Чиста логіка без бази й мережі, тому її легко тестувати.
import * as L from '../logic.js';

const ranges = list => list.length ? list.map(([a, b]) => `${a}-${b}`).join(', ') : '';
const dm = date => String(date || '').slice(0, 5); // "13.12.2026" -> "13.12"

// Порівнює новий графік зі збереженим і повертає події по групах.
// prev - збережений день {date, groups} або null; cur - новий день; when - 'today' | 'tomorrow'.
export function scheduleEvents(prev, cur, when) {
  if (!cur || !cur.groups) return [];
  const out = [];
  for (const g of L.GROUPS) {
    const now = cur.groups[g];
    if (!now) continue;
    const was = prev && prev.groups ? prev.groups[g] : undefined;
    if (prev && was && JSON.stringify(was) === JSON.stringify(now)) continue;
    out.push({ group: g, date: cur.date, when, isNew: !prev, intervals: now });
  }
  return out;
}

// Текст сповіщення про графік. pref - яка галочка в налаштуваннях за це відповідає.
export function scheduleMessage(e) {
  const r = ranges(e.intervals);
  const day = e.when === 'tomorrow' ? `Завтра, ${dm(e.date)}` : 'Сьогодні';
  let title;
  if (e.when === 'tomorrow') title = e.isNew ? `Графік на завтра, група ${e.group}` : `Графік на завтра змінено, група ${e.group}`;
  else title = e.isNew ? `Графік на сьогодні, група ${e.group}` : `Графік змінено, група ${e.group}`;
  return {
    pref: e.when === 'tomorrow' ? 'tomorrow' : 'change',
    msg: {
      title,
      body: r ? `${day} без світла: ${r}` : `${day} відключень немає`,
      tag: `sched-${e.when}-${e.group}`
    }
  };
}

function endText(b) {
  if (b === 1440) return '24:00';
  return L.hm(b % 1440);
}

// Відключення, про які пора нагадати: почнуться через (0; remind] хв.
// Ключ однаковий до і після півночі, щоб не нагадати двічі.
export function dueReminders(today, tomorrow, group, nowMin, remind, tomorrowDate) {
  if (!group || !remind || !today) return [];
  const out = [];
  for (const [a, b] of L.mergedIntervals(today, tomorrow, group)) {
    const left = a - nowMin;
    if (left <= 0 || left > remind) continue;
    const date = a >= 1440 ? tomorrowDate : today.date;
    const start = L.hm(a % 1440);
    out.push({
      key: `${date}@${start}`,
      msg: {
        title: `Через ${L.dur(left)} вимкнуть світло`,
        body: `Група ${group}: відключення ${start}-${endText(b)}`,
        tag: `remind-${group}`
      }
    });
  }
  return out;
}

// Аварія саме на адресі (будинок або вся вулиця)
export function accidentMessages(list, addr, now = new Date()) {
  const day = L.kyiv(now).date; // одна аварія = одне сповіщення за добу, навіть якщо змінять час відновлення
  return L.matchAccidents(list, addr).filter(a => a.level === 'house' && !a.planned).map(a => {
    const parts = [];
    if (a.street) parts.push(a.street + (a.buildings ? `, буд. ${a.buildings}` : ''));
    parts.push(a.restore ? `Орієнтовно відновлять ${L.isoWhen(a.restore, now)}.` : 'Час відновлення не вказано.');
    if (a.reason) parts.push(`Причина: ${a.reason}`);
    return {
      key: day + ':' + a.key,
      msg: { title: 'Аварійне відключення на вашій адресі', body: parts.join('. ').replace(/\.\./g, '.'), tag: 'accident' }
    };
  });
}
