// Cloudflare Worker - маленький проксі між додатком і Львівобленерго, а також сповіщення.
//
// Навіщо проксі: сайт Львівобленерго не дозволяє (CORS) браузеру з nazyxxs.github.io читати його API напряму.
// Воркер бере дані напряму і віддає їх з дозволом CORS, кешуючи на краю Cloudflare.
//
// Сповіщення: щохвилини (Cron Trigger) воркер перевіряє графік і аварії і надсилає Web Push тим,
// хто підписався в додатку. Підписки зберігаються в базі D1 (прив'язка DB). Без бази проксі працює,
// а сповіщення просто вимкнені.
//
// Як розгорнути: див. README, розділ "Воркер". Деплой іде автоматично з GitHub Actions.
//
// Маршрути:
//   GET  /schedule/238 | /schedule/256              - графік на сьогодні / завтра (кеш 60 с)
//   GET  /power/pw_cities|pw_streets|pw_accounts|pw_accidents?...  - адреси, групи, аварії
//   GET  /push/key                                  - публічний ключ для підписки
//   POST /push/sub    {subscription, group, addr, prefs} - підписатися або змінити налаштування
//   POST /push/unsub  {endpoint}                    - відписатися
//   POST /push/test   {endpoint}                    - надіслати пробне сповіщення

import * as L from '../logic.js';
import { makeVapid, sendPush, okEndpoint, b64u } from './push.js';
import { scheduleEvents, scheduleMessage, dueReminders, accidentMessages } from './notify.js';

const SCHEDULE_API = 'https://api.loe.lviv.ua/api/menu_items/';
const POWER_API = 'https://power-api.loe.lviv.ua/api/';
const SUBJECT = 'https://nazyxxs.github.io/svitlo_checker/';
const UA = { Accept: 'application/ld+json, application/json', 'User-Agent': 'svitlo-family/1.0' };

const SCHEDULE_IDS = ['238', '256'];
const POWER = {
  pw_cities: 86400,
  pw_streets: 86400,
  pw_accounts: 86400,
  pw_accidents: 120
};
const ALLOWED_PARAMS = ['name', 'otg.id', 'city.id', 'street.id', 'buildingName', 'page', 'pagination'];
const REMIND_CHOICES = [0, 15, 30, 60];
const SEND_PER_RUN = 35; // безкоштовний план: до 50 зовнішніх запитів за запуск, решта йде наступної хвилини

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra }
  });
}

// Кешуємо лише успішні відповіді: помилку Львівобленерго не можна тримати в кеші добу
const cacheOpts = ttl => ({ cacheTtlByStatus: { '200-299': ttl, '404': 60, '500-599': 0 }, cacheEverything: true });

async function upstream(url, ttl) {
  const r = await fetch(url, { headers: UA, cf: cacheOpts(ttl) });
  if (!r.ok) return json({ error: 'upstream', status: r.status }, 502);
  return new Response(r.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // Браузер тримає копію недовго, щоб "Оновити" давало свіже
      'Cache-Control': `public, max-age=${Math.min(ttl, 30)}`,
      ...CORS
    }
  });
}

// ---------- База ----------

let schemaReady = false;
async function schema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS subs (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      grp TEXT, city_id INTEGER, street_id INTEGER, house TEXT,
      p_change INTEGER DEFAULT 1, p_tomorrow INTEGER DEFAULT 1, remind INTEGER DEFAULT 30, p_acc INTEGER DEFAULT 1,
      created INTEGER, updated INTEGER)`),
    db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS sent (k TEXT PRIMARY KEY, at INTEGER)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, sub_id TEXT, msg TEXT, ttl INTEGER,
      urgency TEXT, created INTEGER)`)
  ]);
  schemaReady = true;
}

async function kvGet(db, k) {
  const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first();
  return r ? JSON.parse(r.v) : null;
}
const kvPut = (db, k, v) => db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(v));

let vapidMem = null;
async function vapid(db) {
  if (vapidMem) return vapidMem;
  let v = await kvGet(db, 'vapid');
  if (!v) {
    // Перший запуск: ключі сервера створюються самі й лишаються в базі
    v = await makeVapid();
    await db.prepare('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').bind('vapid', JSON.stringify(v)).run();
    v = await kvGet(db, 'vapid');
  }
  return (vapidMem = v);
}

async function subId(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return b64u(h).slice(0, 32);
}

// Надіслати раз: ключ записується в sent, повтор з тим самим ключем ігнорується
async function once(db, key) {
  const r = await db.prepare('INSERT OR IGNORE INTO sent (k, at) VALUES (?, ?)').bind(key, Date.now()).run();
  return r.meta.changes > 0;
}

const enqueue = (db, subIdv, msg, ttl = 6 * 3600, urgency = 'high') =>
  db.prepare('INSERT INTO outbox (sub_id, msg, ttl, urgency, created) VALUES (?, ?, ?, ?, ?)')
    .bind(subIdv, JSON.stringify({ url: SUBJECT, ...msg }), ttl, urgency, Date.now());

async function runBatch(db, stmts) {
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

// ---------- Підписка (запити з додатка) ----------

const clean = (s, n) => String(s ?? '').slice(0, n);

async function readBody(req) {
  const text = await req.text();
  if (text.length > 4000) throw new Error('big');
  return JSON.parse(text);
}

async function handlePush(req, env, ctx, action) {
  if (!env.DB) return json({ error: 'push off' }, 503);
  const db = env.DB;
  await schema(db);

  if (action === 'key' && req.method === 'GET') return json({ key: (await vapid(db)).publicKey });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  let body;
  try { body = await readBody(req); } catch { return json({ error: 'body' }, 400); }

  if (action === 'sub') {
    const s = body.subscription || {};
    const keys = s.keys || {};
    if (!okEndpoint(s.endpoint) || !keys.p256dh || !keys.auth) return json({ error: 'subscription' }, 400);
    const grp = L.GROUPS.includes(body.group) ? body.group : '';
    const a = body.addr || {};
    const p = body.prefs || {};
    const remind = REMIND_CHOICES.includes(Number(p.remind)) ? Number(p.remind) : 30;
    const id = await subId(s.endpoint);
    const now = Date.now();
    await db.prepare(`INSERT INTO subs (id, endpoint, p256dh, auth, grp, city_id, street_id, house, p_change, p_tomorrow, remind, p_acc, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, grp = excluded.grp, city_id = excluded.city_id,
        street_id = excluded.street_id, house = excluded.house, p_change = excluded.p_change, p_tomorrow = excluded.p_tomorrow,
        remind = excluded.remind, p_acc = excluded.p_acc, updated = excluded.updated`)
      .bind(id, s.endpoint, clean(keys.p256dh, 200), clean(keys.auth, 100), grp,
        Number(a.cityId) || null, Number(a.streetId) || null, clean(a.house, 20) || null,
        p.change === false ? 0 : 1, p.tomorrow === false ? 0 : 1, remind, p.accident === false ? 0 : 1, now, now)
      .run();
    return json({ ok: true });
  }

  const endpoint = String(body.endpoint || '');
  const id = await subId(endpoint);

  if (action === 'unsub') {
    await db.batch([db.prepare('DELETE FROM subs WHERE id = ?').bind(id), db.prepare('DELETE FROM outbox WHERE sub_id = ?').bind(id)]);
    return json({ ok: true });
  }

  if (action === 'test') {
    const sub = await db.prepare('SELECT id FROM subs WHERE id = ?').bind(id).first();
    if (!sub) return json({ error: 'no sub' }, 404);
    if (!(await once(db, `test:${id}:${Math.floor(Date.now() / 20e3)}`))) return json({ error: 'too often' }, 429);
    await enqueue(db, id, { title: 'Сповіщення працюють', body: 'Так виглядатимуть повідомлення про світло.', tag: 'test' }, 600).run();
    ctx.waitUntil(flush(env, SEND_PER_RUN));
    return json({ ok: true });
  }

  return json({ error: 'not found' }, 404);
}

// ---------- Перевірка щохвилини ----------

async function fetchDay(id) {
  const r = await fetch(SCHEDULE_API + id, { headers: UA, cf: cacheOpts(60) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return L.parseRaw(j.rawHtml || j.rawMobileHtml || '');
}

async function checkSchedule(db, k, tomorrowDate) {
  const got = await Promise.allSettled(SCHEDULE_IDS.map(fetchDay));
  const days = L.freshestByDate(got.filter(x => x.status === 'fulfilled').map(x => x.value));
  const first = !(await kvGet(db, 'init'));
  const stmts = [];
  for (const [date, when] of [[k.date, 'today'], [tomorrowDate, 'tomorrow']]) {
    const cur = days[date];
    if (!cur) continue;
    const prev = await kvGet(db, 'sched:' + date);
    // Старіша копія (за "станом на") нічого не змінює
    if (prev && L.stamp(cur.updated) < L.stamp(prev.updated)) continue;
    if (prev && JSON.stringify(prev) === JSON.stringify(cur)) continue; // нічого нового
    stmts.push(kvPut(db, 'sched:' + date, cur));
    if (first) continue; // перший запуск: лише запам'ятовуємо, щоб не розіслати все одразу
    for (const e of scheduleEvents(prev, cur, when)) {
      const { pref, msg } = scheduleMessage(e);
      const col = pref === 'tomorrow' ? 'p_tomorrow' : 'p_change';
      const { results } = await db.prepare(`SELECT id FROM subs WHERE grp = ? AND ${col} = 1`).bind(e.group).all();
      for (const s of results) stmts.push(enqueue(db, s.id, msg, when === 'today' ? 3 * 3600 : 12 * 3600));
    }
  }
  if (first) stmts.push(kvPut(db, 'init', Date.now()));
  await runBatch(db, stmts);
}

async function checkReminders(db, k, tomorrowDate) {
  const today = await kvGet(db, 'sched:' + k.date);
  if (!today) return;
  const tomorrow = await kvGet(db, 'sched:' + tomorrowDate);
  const { results } = await db.prepare("SELECT id, grp, remind FROM subs WHERE remind > 0 AND grp != ''").all();
  const stmts = [];
  for (const s of results) {
    for (const r of dueReminders(today, tomorrow, s.grp, k.min, s.remind, tomorrowDate)) {
      if (await once(db, `rem:${s.id}:${r.key}`)) stmts.push(enqueue(db, s.id, r.msg, 15 * 60));
    }
  }
  await runBatch(db, stmts);
}

async function checkAccidents(db, budget) {
  const { results } = await db.prepare('SELECT id, city_id, street_id, house FROM subs WHERE p_acc = 1 AND city_id IS NOT NULL').all();
  const byCity = new Map();
  for (const s of results) byCity.set(s.city_id, [...(byCity.get(s.city_id) || []), s]);
  let used = 0;
  const stmts = [];
  for (const [city, subs] of byCity) {
    if (used >= budget) break;
    used++;
    let list;
    try {
      const r = await fetch(`${POWER_API}pw_accidents.jsonld?city.id=${city}&pagination=false`, { headers: UA, cf: cacheOpts(120) });
      if (!r.ok) continue;
      list = L.members(await r.json());
    } catch { continue; }
    for (const s of subs) {
      const addr = { cityId: s.city_id, streetId: s.street_id, house: s.house };
      for (const m of accidentMessages(list, addr)) {
        if (await once(db, `acc:${s.id}:${m.key}`)) stmts.push(enqueue(db, s.id, m.msg, 3 * 3600));
      }
    }
  }
  await runBatch(db, stmts);
  return used;
}

// Надсилає чергу. Підписки, які телефон уже скасував (404/410), видаляються.
async function flush(env, limit) {
  const db = env.DB;
  const v = await vapid(db);
  const { results } = await db.prepare(`SELECT o.id, o.msg, o.ttl, o.urgency, o.created, s.id AS sid, s.endpoint, s.p256dh, s.auth
    FROM outbox o LEFT JOIN subs s ON s.id = o.sub_id ORDER BY o.id LIMIT ?`).bind(limit).all();
  const stmts = [];
  for (const r of results) {
    stmts.push(db.prepare('DELETE FROM outbox WHERE id = ?').bind(r.id));
    if (!r.sid) continue;
    const left = Math.floor(r.ttl - (Date.now() - r.created) / 1000);
    if (left <= 0) continue; // запізніле нагадування вже нікому не потрібне
    try {
      const status = await sendPush(r, JSON.parse(r.msg), v, SUBJECT, { ttl: left, urgency: r.urgency || 'high' });
      if (status === 404 || status === 410) stmts.push(db.prepare('DELETE FROM subs WHERE id = ?').bind(r.sid));
      else if ((status === 429 || status >= 500) && Date.now() - r.created < 30 * 60e3) {
        stmts.push(db.prepare('INSERT INTO outbox (sub_id, msg, ttl, urgency, created) VALUES (?, ?, ?, ?, ?)')
          .bind(r.sid, r.msg, r.ttl, r.urgency, r.created)); // спробуємо наступної хвилини
      }
    } catch { /* мережа: пропускаємо це повідомлення */ }
  }
  await runBatch(db, stmts);
}

async function cron(env) {
  if (!env.DB) return;
  const db = env.DB;
  await schema(db);
  const now = new Date();
  const k = L.kyiv(now);
  const tomorrowDate = L.kyivTomorrow(now);
  let used = 2;
  try { await checkSchedule(db, k, tomorrowDate); } catch (e) { console.log('schedule', e.message); }
  try { await checkReminders(db, k, tomorrowDate); } catch (e) { console.log('remind', e.message); }
  if (now.getUTCMinutes() % 2 === 0) {
    try { used += await checkAccidents(db, 8); } catch (e) { console.log('accidents', e.message); }
  }
  try { await flush(env, Math.max(5, SEND_PER_RUN + 10 - used)); } catch (e) { console.log('flush', e.message); }
  if (now.getUTCMinutes() === 7) {
    // Раз на годину прибираємо старе
    await db.batch([
      db.prepare('DELETE FROM sent WHERE at < ?').bind(Date.now() - 3 * 86400e3),
      db.prepare("DELETE FROM kv WHERE k LIKE 'sched:%' AND k NOT IN (?, ?)").bind('sched:' + k.date, 'sched:' + tomorrowDate)
    ]);
  }
}

// ---------- Вхід ----------

export async function handle(req, env = {}, ctx = { waitUntil() {} }) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);

  if (parts[0] === 'push' && parts.length === 2) {
    try { return await handlePush(req, env, ctx, parts[1]); }
    catch (e) { console.log('push', e.message); return json({ error: 'server' }, 500); }
  }

  if (req.method !== 'GET') return json({ error: 'method' }, 405);

  // Старий формат: /?id=238
  if (!parts.length && url.searchParams.has('id')) parts.push('schedule', url.searchParams.get('id'));

  if (parts[0] === 'schedule' && parts.length === 2 && SCHEDULE_IDS.includes(parts[1])) {
    return upstream(SCHEDULE_API + parts[1], 60);
  }

  if (parts[0] === 'power' && parts.length === 2 && Object.hasOwn(POWER, parts[1])) {
    const q = new URLSearchParams();
    for (const [k, v] of url.searchParams) {
      if (!ALLOWED_PARAMS.includes(k) || v.length > 80) return json({ error: 'param', name: k }, 400);
      q.append(k, v);
    }
    // Без фільтра не віддаємо великі списки (усі будинки області тощо)
    if (parts[1] === 'pw_cities') {
      if (!q.has('name') && !q.has('otg.id')) return json({ error: 'need name' }, 400);
    } else if (!q.has('city.id')) {
      return json({ error: 'need city.id' }, 400);
    }
    q.sort(); // однаковий ключ кешу для однакових запитів
    return upstream(`${POWER_API}${parts[1]}.jsonld?${q}`, POWER[parts[1]]);
  }

  return json({ error: 'not found', routes: ['/schedule/238', '/schedule/256', '/power/pw_cities', '/power/pw_streets', '/power/pw_accounts', '/power/pw_accidents', '/push/key'] }, 404);
}

export default {
  fetch: handle,
  scheduled: (event, env, ctx) => { ctx.waitUntil(cron(env)); }
};
