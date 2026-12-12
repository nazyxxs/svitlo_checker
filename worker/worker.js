// Cloudflare Worker - маленький проксі між додатком і Львівобленерго.
//
// Навіщо: сайт Львівобленерго не дозволяє (CORS) браузеру з nazyxxs.github.io читати його API напряму,
// тому без проксі додаток бере копію з GitHub, а GitHub оновлює її рідко (буває раз на кілька годин).
// Воркер бере дані напряму і віддає їх з дозволом CORS. Він також кешує відповіді на краю Cloudflare,
// тож Львівобленерго бачить не більше ~1 запиту на хвилину на кожен графік, хоч скільки людей відкриває додаток.
//
// Як розгорнути: див. розділ "Воркер" у README.md. Після деплою встав адресу в config.js (PROXY).
//
// Маршрути (лише GET):
//   /schedule/238  - графік на сьогодні     (кеш 60 с)
//   /schedule/256  - графік на завтра       (кеш 60 с)
//   /?id=238|256   - старий формат, як було раніше
//   /power/pw_cities?name=Жовк             - пошук населеного пункту   (кеш 1 доба)
//   /power/pw_streets?city.id=268&name=...  - вулиці населеного пункту  (кеш 1 доба)
//   /power/pw_accounts?city.id=..&street.id=..&buildingName=..  - група за будинком (кеш 1 доба)
//   /power/pw_accidents?city.id=268         - поточні аварійні відключення (кеш 2 хв)

const SCHEDULE_API = 'https://api.loe.lviv.ua/api/menu_items/';
const POWER_API = 'https://power-api.loe.lviv.ua/api/';

const SCHEDULE_IDS = ['238', '256'];
const POWER = {
  pw_cities: 86400,
  pw_streets: 86400,
  pw_accounts: 86400,
  pw_accidents: 120
};
const ALLOWED_PARAMS = ['name', 'otg.id', 'city.id', 'street.id', 'buildingName', 'page', 'pagination'];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Max-Age': '86400'
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra }
  });
}

async function upstream(url, ttl) {
  const r = await fetch(url, {
    headers: { Accept: 'application/ld+json, application/json', 'User-Agent': 'svitlo-family/1.0' },
    // Кешуємо лише успішні відповіді: помилку Львівобленерго не можна тримати в кеші добу
    cf: { cacheTtlByStatus: { '200-299': ttl, '404': 60, '500-599': 0 }, cacheEverything: true }
  });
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

export async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'method' }, 405);

  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);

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

  return json({ error: 'not found', routes: ['/schedule/238', '/schedule/256', '/power/pw_cities', '/power/pw_streets', '/power/pw_accounts', '/power/pw_accidents'] }, 404);
}

export default { fetch: handle };
