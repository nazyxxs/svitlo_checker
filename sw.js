// Service worker: додаток відкривається і без інтернету (показує останній графік).
// Правила:
//  - оболонка (html/js/іконки): спершу мережа, якщо мережа не відповіла за 4 с - кеш;
//  - дані (data/*.json): ЗАВЖДИ мережа без HTTP-кешу, кеш SW лише як запасний варіант;
//  - ключ кешу без ?query, щоб кеш не роздувався від ?t=... (раніше кожен запит лягав окремим записом);
//  - старі версії кешу видаляються при активації.
const VERSION = 'svitlo-v9';
const SHELL = ['./', 'index.html', 'app.js', 'logic.js', 'festive.js', 'config.js', 'manifest.webmanifest',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable.png'];

self.addEventListener('install', e => {
  // Кожен файл окремо: якщо одного немає, решта однаково закешується
  e.waitUntil(caches.open(VERSION)
    .then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function keyOf(req) {
  const u = new URL(req.url);
  u.search = '';
  return u.href;
}

function withTimeout(p, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  // Чужі домени (API, проксі, шрифти) не чіпаємо: браузер ходить туди сам.
  if (u.origin !== location.origin) return;

  const isData = u.pathname.includes('/data/');
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const r = await withTimeout(fetch(req, { cache: isData ? 'no-store' : 'no-cache' }), isData ? 8000 : 4000);
      if (r.ok) cache.put(keyOf(req), r.clone());
      return r;
    } catch (err) {
      const hit = await cache.match(keyOf(req));
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const shell = await cache.match(new URL('index.html', self.registration.scope).href);
        if (shell) return shell;
      }
      throw err;
    }
  })());
});

// ---------- Сповіщення ----------

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Світло', {
      body: d.body || '',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      icon: 'icon-192.png',
      data: { url: d.url || self.registration.scope }
    });
    // Якщо додаток відкритий - хай одразу оновить графік
    for (const c of await clients.matchAll({ type: 'window' })) c.postMessage('refresh');
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return clients.openWindow(self.registration.scope);
  })());
});
