// Сторінка "Світло". Логіка без DOM - у logic.js, адреса воркера - у config.js.
import { PROXY } from './config.js';
import * as L from './logic.js';
import { isFestive, setFestive, tapLogo } from './festive.js';

const SCHEDULE_API = 'https://api.loe.lviv.ua/api/menu_items/';
const POWER_API = 'https://power-api.loe.lviv.ua/api/';
// raw.githubusercontent віддає новий файл одразу після коміту, без чекання збірки GitHub Pages
const RAW_URL = 'https://raw.githubusercontent.com/nazyxxs/svitlo_checker/main/data/schedule.json';
const proxy = String(PROXY || '').replace(/\/+$/, '');

const SCHEDULE_EVERY = 2 * 60e3;   // перевірка графіка, поки додаток відкритий
const ACCIDENTS_EVERY = 3 * 60e3;  // перевірка аварій
const MIN_GAP = 30e3;              // не частіше, навіть якщо часто перемикатись між додатками
const DIRECT_PAUSE = 6 * 3600e3;   // якщо прямий запит заблоковано, не пробувати його 6 год

const BOLT = '<svg viewBox="0 0 512 512" aria-hidden="true"><path d="M286 88 150 290h92l-22 134 142-210h-94z"/></svg>';
const OFF_ICON = '<svg viewBox="0 0 512 512" aria-hidden="true"><path d="M286 88 150 290h92l-22 134 142-210h-94z" fill="#fff"/><path d="M120 120 392 392" stroke="#fff" stroke-width="40" stroke-linecap="round"/></svg>';
const SUN = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватний режим */ } },
  json(k) { try { return JSON.parse(this.get(k)); } catch { return null; } },
  put(k, v) { this.set(k, JSON.stringify(v)); }
};

// ---------- Стан ----------

const S = {
  days: store.json('svitlo-days') || migrateOld(),
  checkedAt: store.get('svitlo-checked') || null,  // коли востаннє вдалося отримати графік
  src: store.get('svitlo-src') || '',
  emptyDate: store.get('svitlo-empty') || '',      // день, на який сайт підтвердив, що графіка немає
  failed: false,                                   // остання спроба оновлення не вдалась
  group: store.get('svitlo-group') || '',
  addr: store.json('svitlo-addr'),
  acc: null,          // аварії для адреси
  accAt: 0,
  accOk: null,        // null - ще не перевіряли, false - джерело недоступне
  powerOk: null,
  tab: 0,
  theme: store.get('svitlo-theme') || 'auto',
  lastTry: 0,
  lastAccTry: 0,
  loading: false
};

// Старі версії зберігали {today, tomorrow} у 'svitlo-data'
function migrateOld() {
  const old = store.json('svitlo-data');
  return old ? L.freshestByDate([old.today, old.tomorrow]) : {};
}

// ---------- Мережа ----------

async function getJSON(url, ms = 8000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { signal: c.signal, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function fromApi(url238, url256) {
  const [a, b] = await Promise.all([getJSON(url238), getJSON(url256)]);
  const items = [L.readItem(a), L.readItem(b)];
  if (items.some(x => x.broken)) throw new Error('формат');
  return items.map(x => x.day);
}

function directPaused() {
  return Date.now() - Number(store.get('svitlo-direct-fail') || 0) < DIRECT_PAUSE;
}

async function loadSchedule(manual = false) {
  if (S.loading) return;
  if (!manual && Date.now() - S.lastTry < MIN_GAP) return;
  S.loading = true; S.lastTry = Date.now();
  $('refresh').classList.add('busy');
  try {
    let got = null, src = '';
    // 1. Наживо: воркер, або напряму (якщо колись сайт дозволить)
    if (proxy) {
      try { got = await fromApi(proxy + '/schedule/238', proxy + '/schedule/256'); src = 'live'; } catch { /* далі */ }
    }
    if (!got && !directPaused()) {
      try { got = await fromApi(SCHEDULE_API + '238', SCHEDULE_API + '256'); src = 'live'; }
      catch { store.set('svitlo-direct-fail', String(Date.now())); }
    }
    // 2. Копія з GitHub: два місця паралельно, береться свіжіше
    if (!got) {
      const t = Date.now();
      const res = await Promise.allSettled([getJSON(RAW_URL + '?t=' + t), getJSON('./data/schedule.json?t=' + t)]);
      const ok = res.filter(r => r.status === 'fulfilled').map(r => r.value);
      if (ok.length) { got = ok.flatMap(j => [j.today, j.tomorrow]); src = 'github'; }
    }
    if (!got || (src !== 'live' && !got.some(Boolean))) throw new Error('немає даних');
    let all;
    if (src === 'live') {
      const r = L.applyLive(S.days, got[0], got[1]);
      all = r.days;
      S.emptyDate = r.noSchedule ? L.kyiv().date : '';
      store.set('svitlo-empty', S.emptyDate);
    } else all = L.freshestByDate([...Object.values(S.days), ...got]);
    // зберігаємо лише 3 найновіші дати
    const keep = Object.keys(all).sort((x, y) => L.stamp('00:00 ' + y) - L.stamp('00:00 ' + x)).slice(0, 3);
    S.days = Object.fromEntries(keep.map(k => [k, all[k]]));
    S.checkedAt = new Date().toISOString(); S.src = src; S.failed = false;
    store.put('svitlo-days', S.days);
    store.set('svitlo-checked', S.checkedAt);
    store.set('svitlo-src', src);
  } catch {
    S.failed = true;
  } finally {
    S.loading = false;
    $('refresh').classList.remove('busy');
    render();
  }
}

// API адрес і аварій: через воркер або напряму
async function power(entity, params) {
  const qs = new URLSearchParams(params).toString();
  const url = proxy ? `${proxy}/power/${entity}?${qs}` : `${POWER_API}${entity}.jsonld?${qs}`;
  try {
    const j = await getJSON(url, 10000);
    S.powerOk = true;
    return j;
  } catch (e) {
    S.powerOk = false;
    throw e;
  }
}

async function loadAccidents(manual = false) {
  const a = S.addr;
  if (!a || !a.cityId) return;
  if (!manual && Date.now() - S.lastAccTry < MIN_GAP) return;
  S.lastAccTry = Date.now();
  try {
    const j = await power('pw_accidents', { 'city.id': a.cityId, pagination: 'false' });
    S.acc = L.matchAccidents(L.members(j), a);
    S.accAt = Date.now(); S.accOk = true;
  } catch {
    S.accOk = false;
    // стара інформація про аварію гірша, ніж жодної: тримаємо її не довше 15 хв
    if (Date.now() - S.accAt > 15 * 60e3) S.acc = null;
  }
  render();
}

// ---------- Малювання ----------

const noSchedule = () => S.emptyDate === L.kyiv().date;
const statusOf = p => L.computeStatus(p.today, p.tomorrow, S.group, p.nowMin, noSchedule());

const pct = m => (m / 14.4).toFixed(3) + '%';
const timeOf = iso => iso ? L.kyiv(new Date(iso)).hm : '';

function dayList() {
  const p = L.pickDays(S.days);
  const out = [];
  if (p.today) out.push({ ...p.today, label: 'Сьогодні', isToday: true });
  if (p.tomorrow) out.push({ ...p.tomorrow, label: 'Завтра', isToday: false });
  return { ...p, list: out };
}

function renderWhere() {
  const a = S.addr, g = S.group;
  if (a && a.street) {
    $('where').innerHTML = `<span class="adr"><b>${esc(a.street)}, ${esc(a.house)}</b><small>${esc(a.city)}</small></span>${g ? `<span class="g">${esc(g)}</span>` : ''}`;
  } else if (g) {
    $('where').innerHTML = `<b>Група</b><span class="g">${esc(g)}</span>`;
  } else {
    $('where').innerHTML = '<b>Вказати адресу</b>';
  }
}

function freshLine() {
  const p = L.pickDays(S.days);
  const upd = (p.tomorrow && p.tomorrow.updated) || (p.today && p.today.updated) || '';
  const checked = S.checkedAt ? L.kyiv(new Date(S.checkedAt)) : null;
  const age = S.checkedAt ? Date.now() - new Date(S.checkedAt).getTime() : Infinity;
  const cls = S.failed && age > 30 * 60e3 ? 'bad' : age > 20 * 60e3 ? 'old' : '';
  const today = L.kyiv().date;
  const checkedTxt = checked ? (checked.date === today ? checked.hm : checked.date.slice(0, 5) + ' ' + checked.hm) : '-';
  const updTxt = upd ? upd.replace(' ' + today, '').replace(/ (\d{2}\.\d{2})\.\d{4}$/, ' $1') : '';
  return `<div class="fresh"><span><i class="dot ${cls}"></i>Оновлено о ${esc(checkedTxt)}</span>` +
    (updTxt ? `<span>Графік Львівобленерго станом на ${esc(updTxt)}</span>` : '') + '</div>';
}

let heroKey = '';
function renderHero(p) {
  const hero = $('hero');
  const mine = (S.acc || []).find(x => x.level === 'house' && !x.planned);
  const st = statusOf(p);
  let cls = '', html = '';

  const head = (state) => `<div class="head"><div class="bulb">${BOLT}</div><div class="state">${state}</div></div>`;

  if (mine) {
    cls = 'alarm';
    const back = mine.restore ? L.isoWhen(mine.restore) : '';
    html = head('Аварійне відключення') +
      `<div class="when">${back ? 'Орієнтовно відновлять ' + esc(back) : 'Час відновлення не вказано'}</div>` +
      (mine.reason ? `<p class="reason">Причина: ${esc(mine.reason)}</p>` : '') +
      `<p class="sub">${mine.start ? 'Почалось ' + esc(L.isoWhen(mine.start)) + '. ' : ''}За даними Львівобленерго, перевірено о ${esc(timeOf(new Date(S.accAt).toISOString()))}.` +
      (st.kind === 'off' ? ` За графіком світла теж немає до ${esc(st.when.replace(/^о /, ''))}.` : '') + '</p>';
  } else if (st.kind === 'nogroup') {
    html = head('Вкажіть свою адресу') +
      '<p class="sub">Один раз вкажіть місто, вулицю і будинок, і тут завжди буде видно, коли є світло.</p>' +
      '<button class="cta" data-open>Вказати адресу</button>';
  } else if (st.kind === 'noschedule') {
    cls = 'on';
    html = head('Світло є') +
      '<div class="when">Графіка відключень немає</div>' +
      '<p class="sub">Львівобленерго не опублікувало графік на сьогодні, тож планових відключень не очікується.</p>';
  } else if (st.kind === 'nodata') {
    html = head('Графіка ще немає') +
      `<p class="sub">${S.failed && !Object.keys(S.days).length ? 'Немає зв’язку з інтернетом. Спробуйте пізніше.' : 'Як тільки Львівобленерго опублікує графік на сьогодні, він з’явиться тут.'}</p>`;
  } else if (st.kind === 'off') {
    cls = 'off';
    html = head('Світла немає') +
      `<div class="when">${esc(cap('буде ' + st.when))}</div>` +
      `<div class="left">ще ${esc(L.dur(st.left))}</div>` +
      `<div class="prog"><i style="width:${Math.round(st.progress * 100)}%"></i></div>` +
      (st.uncertain ? '<p class="sub">Графіка на завтра ще немає, тому вночі відключення може тривати довше.</p>' : '');
  } else {
    cls = 'on';
    html = head('Світло є') + (st.next != null
      ? `<div class="when">Вимкнуть ${esc(st.when)}</div><div class="left">через ${esc(L.dur(st.left))}</div>`
      : `<div class="when">${st.tomorrowKnown ? 'До кінця графіка відключень немає' : 'Сьогодні відключень більше немає'}</div>`);
  }
  if (st.kind !== 'nogroup') html += freshLine();
  hero.className = 'card hero ' + cls;
  document.body.dataset.power = cls; // гірлянда світиться лише при 'on'
  const key = cls + '|' + st.kind + '|' + (mine ? 1 : 0);
  if (key !== heroKey && heroKey) { hero.classList.remove('swap'); void hero.offsetWidth; hero.classList.add('swap'); }
  heroKey = key;
  hero.innerHTML = html;
}

function renderNotes() {
  const notes = [];
  for (const a of S.acc || []) {
    if (a.planned) {
      // Відключення за графіком: показуємо лише якщо за нашим графіком світло зараз мало б бути
      const p = L.pickDays(S.days);
      const st = statusOf(p);
      if (a.level === 'house' && (st.kind === 'on' || st.kind === 'noschedule')) {
        const back = a.restore ? ', орієнтовно до ' + L.isoWhen(a.restore).replace(/^о /, '') : '';
        notes.push(`<div class="note soft">За даними Львівобленерго, на вашій адресі зараз відключення за графіком${esc(back)}.</div>`);
      }
      continue;
    }
    if (a.level === 'house') continue;
    const back = a.restore ? ', орієнтовно відновлять ' + L.isoWhen(a.restore) : '';
    if (a.level === 'street') notes.push(`<div class="note">Аварія поруч: <b>${esc(a.street)}, буд. ${esc(a.buildings)}</b>${esc(back)}.${a.reason ? ' Причина: ' + esc(a.reason) + '.' : ''}</div>`);
    else notes.push(`<div class="note">Аварійне відключення в населеному пункті${esc(back)}.${a.reason ? ' Причина: ' + esc(a.reason) + '.' : ''}</div>`);
  }
  $('notes').innerHTML = notes.join('') + pushHint();
}

function trackHTML(ranges, nowMin, hours) {
  let h = '';
  if (hours) for (let i = 1; i < 24; i++) h += `<i class="hr" style="left:${pct(i * 60)}"></i>`;
  if (nowMin != null) h += `<i class="past" style="width:${pct(nowMin)}"></i>`;
  h += (ranges || []).map(([a, b], i) => {
    const [A, end] = L.span(a, b), B = Math.min(end, 1440); // на шкалі доби обрізаємо до півночі
    return `<i class="blk" style="left:${pct(A)};width:${pct(B - A)};animation-delay:${i * 60}ms" title="${esc(a)} - ${esc(b)}"></i>`;
  }).join('');
  return `<div class="track">${h}</div>`;
}

let dayKey = '';
function renderDay(d, nowMin) {
  const key = [S.tab, S.group, d && d.date, d && d.updated, noSchedule()].join('|');
  const moveNow = () => {
    const m = $('nowm'); if (m && nowMin != null) m.style.left = pct(nowMin);
    const ps = document.querySelector('.tl .past'); if (ps && nowMin != null) ps.style.width = pct(nowMin);
  };
  if (key === dayKey) { moveNow(); renderListState(d, nowMin); return; }
  dayKey = key;
  if (!d) {
    $('dayBody').innerHTML = noSchedule()
      ? `<div class="empty" style="margin-top:0">${SUN}Сьогодні відключень за графіком немає</div>`
      : '<p class="sub">Графік ще не опубліковано.</p>';
    return;
  }
  if (!S.group) { $('dayBody').innerHTML = '<p class="sub">Вкажіть адресу або групу, щоб бачити свій графік.</p>'; return; }
  const r = d.groups[S.group];
  const ticks = [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span style="left:${pct(h * 60)}">${String(h).padStart(2, '0')}</span>`).join('');
  let html = `<div class="tl">${trackHTML(r, nowMin, true)}${nowMin != null ? `<i class="nowm" id="nowm" style="left:${pct(nowMin)}"></i>` : ''}</div><div class="ticks">${ticks}</div>`;
  if (!r) html += '<p class="sub">Для цієї групи в графіку немає даних.</p>';
  else if (!r.length) html += `<div class="empty">${SUN}Цього дня відключень немає</div>`;
  else html += '<ul class="list" id="list">' + r.map(([a, b]) => `<li data-a="${L.span(a, b)[0]}" data-b="${L.span(a, b)[1]}"><span class="ic">${OFF_ICON}</span><span class="t">${esc(a)} - ${esc(b)}</span><span class="d"></span></li>`).join('') + '</ul>';
  html += '<div class="legend"><span>Світло є</span><span>Відключення</span></div>';
  $('dayBody').innerHTML = html;
  renderListState(d, nowMin);
}

function renderListState(d, nowMin) {
  for (const li of document.querySelectorAll('#list li')) {
    const A = +li.dataset.a, B = +li.dataset.b;
    const st = nowMin == null ? '' : nowMin >= B ? 'past' : nowMin >= A ? 'now' : '';
    li.className = st;
    li.querySelector('.d').textContent = st === 'now' ? 'ще ' + L.dur(B - nowMin) : st === 'past' ? 'минуло' : L.dur(B - A);
  }
}

function renderTabs(list) {
  if (S.tab >= list.length) S.tab = 0;
  let h = list.map((d, i) => `<button role="tab" aria-selected="${i === S.tab}" data-t="${i}">${esc(d.label)}</button>`).join('');
  if (list.length === 1 && list[0].isToday) h += '<button role="tab" disabled>Завтра: ще немає</button>';
  $('tabs').innerHTML = h;
  $('tabs').hidden = !list.length;
}

function renderAll(d, nowMin) {
  if (!d) { $('allBox').hidden = true; return; }
  $('allBox').hidden = false;
  $('allTitle').textContent = 'Усі групи, ' + d.label.toLowerCase();
  if (!$('allBox').open) return;
  $('all').innerHTML = L.GROUPS.filter(g => d.groups[g]).map(g =>
    `<div class="row${g === S.group ? ' me' : ''}"><span>${g}</span>${trackHTML(d.groups[g], nowMin, false)}</div>`).join('');
}

function renderMeta() {
  const src = { live: 'напряму з сайту Львівобленерго', github: 'копія з GitHub (оновлюється із затримкою)' }[S.src] || 'збережена копія';
  let h = `Джерело графіка: ${esc(src)}.`;
  if (S.failed) h += ' Зараз оновити не вдалося, показано останню збережену копію.';
  if (S.addr && S.addr.cityId) {
    h += S.accOk === false ? '<br>Аварії: зараз не вдалося перевірити.' :
      S.accOk ? `<br>Аварії перевірено о ${esc(timeOf(new Date(S.accAt).toISOString()))}.` : '';
  }
  h += '<br>Графік може змінитися протягом дня. Офіційно: <a href="https://poweron.loe.lviv.ua/" target="_blank" rel="noopener">poweron.loe.lviv.ua</a>';
  $('meta').innerHTML = h;
}

function renderFestive() {
  const season = isFestive(L.kyiv().date), on = store.get('svitlo-festive') !== 'off';
  $('festiveBox').hidden = !season;
  $('festive').checked = on;
  setFestive(season && on);
}

function render() {
  renderFestive();
  const p = dayList();
  renderWhere();
  renderHero(p);
  renderNotes();
  renderTabs(p.list);
  const d = p.list[S.tab];
  const nowMin = d && d.isToday ? p.nowMin : null;
  renderDay(d, nowMin);
  renderAll(d, nowMin);
  renderMeta();
}

// ---------- Тема ----------

function applyTheme() {
  const root = document.documentElement;
  if (S.theme === 'auto') root.removeAttribute('data-theme'); else root.dataset.theme = S.theme;
  for (const b of $('theme').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.v === S.theme));
  const dark = S.theme === 'dark' || (S.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  for (const m of document.querySelectorAll('meta[name=theme-color]')) m.setAttribute('content', dark ? '#0f1118' : '#f5f3ee');
}

// ---------- Налаштування: адреса ----------

let draft = {};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function msg(text, kind = '') { const m = $('addrMsg'); m.className = 'msg ' + kind; m.innerHTML = text; }

function unavailable() {
  msg('Пошук за адресою зараз не працює: сайт Львівобленерго не відповідає або не дозволяє цей запит. ' +
    'Оберіть групу вручну нижче.' + (proxy ? '' : '<br><small>Технічно: потрібен воркер, див. README, розділ "Воркер".</small>'), 'err');
}

function openSettings() {
  draft = {};
  $('cityQ').value = ''; $('streetQ').value = ''; $('houseQ').value = '';
  $('cityList').innerHTML = ''; $('streetList').innerHTML = '';
  $('streetStep').hidden = true; $('houseStep').hidden = true; $('saveAddr').hidden = true;
  $('cityStep').hidden = false; $('streetField').hidden = false;
  $('cityChosen').innerHTML = ''; $('streetChosen').innerHTML = '';
  msg('');
  const a = S.addr;
  $('addrNow').innerHTML = a && a.street
    ? `<div class="chosen"><span>${esc(a.city)}, ${esc(a.street)}, ${esc(a.house)}<small>Група ${esc(S.group || '-')}${a.groupSource === 'manual' ? ' (вибрано вручну)' : ''}</small></span></div><p>Щоб змінити, введіть нову адресу:</p>`
    : '';
  renderGroups();
  pushMsg(''); renderPush();
  $('sheet').hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeSettings() {
  $('sheet').hidden = true;
  document.body.style.overflow = '';
  render();
}

function renderGroups() {
  $('groups').innerHTML = L.GROUPS.map(g => `<button aria-pressed="${g === S.group}" data-g="${g}">${g}</button>`).join('');
}

function chosen(label, sub, step) {
  return `<div class="chosen"><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><button data-redo="${step}">Змінити</button></div>`;
}

const searchCities = debounce(async (q) => {
  if (q.length < 2) { $('cityList').innerHTML = ''; return; }
  try {
    const list = L.members(await power('pw_cities', { name: q })).slice(0, 12);
    if ($('cityQ').value.trim() !== q) return;
    msg(list.length ? '' : 'Нічого не знайдено. Спробуйте написати інакше, напр. без "м." чи "с.".');
    $('cityList').innerHTML = list.map(c => `<li><button data-city="${c.id}" data-name="${esc(c.name)}" data-otg="${esc(c.otg && c.otg.name || '')}">${esc(c.name)}<small>${esc(c.otg && c.otg.name ? c.otg.name + ' громада' : '')}</small></button></li>`).join('');
  } catch { unavailable(); }
}, 400);

const searchStreets = debounce(async (q) => {
  if (!draft.cityId) return;
  try {
    const params = { 'city.id': draft.cityId };
    if (q) params.name = q;
    const list = L.members(await power('pw_streets', params)).slice(0, 15);
    if ($('streetQ').value.trim() !== q) return;
    msg(list.length ? '' : 'Вулицю не знайдено. Спробуйте лише частину назви.');
    $('streetList').innerHTML = list.map(s => `<li><button data-street="${s.id}" data-name="${esc(s.name)}">${esc(s.name)}</button></li>`).join('');
  } catch { unavailable(); }
}, 400);

async function findGroup() {
  const house = $('houseQ').value.trim();
  if (!house) { msg('Введіть номер будинку.', 'err'); return; }
  draft.house = house;
  msg('Шукаю…');
  $('findGroup').disabled = true;
  try {
    let all = [];
    for (let page = 1; page <= 3; page++) {
      const j = await power('pw_accounts', { 'city.id': draft.cityId, 'street.id': draft.streetId, buildingName: house, page: String(page) });
      const m = L.members(j);
      all = all.concat(m);
      if (m.length < 30) break;
    }
    const r = L.groupFromAccounts(all, house);
    if (r.group) {
      draft.group = r.group; draft.groupSource = 'address';
      msg(`Ваша група: <b>${esc(r.group)}</b>` + (r.mixed ? `<br><small>У цьому будинку трапляються різні групи (${esc(r.groups.join(', '))}). Показано найчастішу. Якщо ваша інша, оберіть її вручну нижче.</small>` : ''), 'ok');
    } else {
      draft.group = null;
      msg(r.found ? 'Цей будинок не входить у графік погодинних відключень або групу не вказано. Адресу можна зберегти для перевірки аварій, а групу оберіть вручну нижче.'
        : 'Такого будинку не знайдено. Перевірте номер (напр. 12а замість 12-А). Адресу можна зберегти й так, а групу оберіть вручну нижче.', 'err');
    }
    $('saveAddr').hidden = false;
  } catch { unavailable(); }
  finally { $('findGroup').disabled = false; }
}

function saveAddr() {
  const a = { cityId: draft.cityId, city: draft.city, otg: draft.otg, streetId: draft.streetId, street: draft.street, house: draft.house, group: draft.group || S.group || '', groupSource: draft.group ? 'address' : 'manual', savedAt: new Date().toISOString() };
  S.addr = a; store.put('svitlo-addr', a);
  if (draft.group) { S.group = draft.group; store.set('svitlo-group', draft.group); }
  S.acc = null; S.accOk = null;
  closeSettings();
  loadAccidents(true);
  syncPush(true);
}

// ---------- Сповіщення (Web Push через воркер) ----------

const PUSH_DEFAULT = { change: true, tomorrow: true, accident: true, remind: 30 };
const P = {
  on: store.get('svitlo-push') === 'on',
  prefs: { ...PUSH_DEFAULT, ...(store.json('svitlo-push-prefs') || {}) },
  serverOk: null // null - ще не знаємо, false - воркер без бази сповіщень
};

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function pushMsg(text, kind = '') { const m = $('pushMsg'); m.className = 'msg ' + kind; m.innerHTML = text; }

function unb64u(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function pushApi(path, body) {
  const r = await fetch(`${proxy}/push/${path}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { cache: 'no-store' });
  // 503 - воркер без бази; 404 на /push/key - старий воркер без сповіщень
  if (r.status === 503 || (path === 'key' && r.status === 404)) { P.serverOk = false; throw new Error('push off'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  P.serverOk = true;
  return r.json();
}

async function currentSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

function subPayload(sub) {
  const a = S.addr || {};
  return {
    subscription: sub.toJSON(),
    group: S.group || '',
    addr: a.cityId ? { cityId: a.cityId, streetId: a.streetId, house: a.house } : null,
    prefs: P.prefs
  };
}

// Надсилає воркеру актуальні групу, адресу і галочки
async function syncPush(force = false) {
  if (!P.on || !proxy) return;
  if (!force && Date.now() - Number(store.get('svitlo-push-sync') || 0) < 12 * 3600e3) return;
  try {
    const sub = await currentSub();
    if (!sub) { P.on = false; store.set('svitlo-push', 'off'); renderPush(); return; } // дозвіл забрали в налаштуваннях
    await pushApi('sub', subPayload(sub));
    store.set('svitlo-push-sync', String(Date.now()));
  } catch { /* спробуємо наступного разу */ }
}

async function pushEnable() {
  // На iPhone дозвіл треба просити одразу після натискання, до будь-яких інших запитів
  let perm;
  try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; }
  if (perm !== 'granted') {
    pushMsg('Дозвіл на сповіщення не надано. Його можна ввімкнути в налаштуваннях телефона для цього додатка або сайту.', 'err');
    return renderPush();
  }
  $('pushOn').disabled = true;
  pushMsg('Вмикаю…');
  try {
    const { key } = await pushApi('key');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const want = unb64u(key);
    const same = sub && sub.options && sub.options.applicationServerKey &&
      new Uint8Array(sub.options.applicationServerKey).join() === want.join();
    if (sub && !same) { await sub.unsubscribe(); sub = null; } // ключ сервера змінився
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    await pushApi('sub', subPayload(sub));
    P.on = true; store.set('svitlo-push', 'on'); store.set('svitlo-push-sync', String(Date.now()));
    pushMsg('Сповіщення увімкнено.', 'ok');
  } catch {
    pushMsg(P.serverOk === false
      ? 'Сповіщення ще не налаштовані на сервері (потрібна база D1 у воркері, див. README).'
      : 'Не вдалося ввімкнути сповіщення. Перевірте інтернет і спробуйте ще раз.', 'err');
  } finally {
    $('pushOn').disabled = false;
    renderPush(); render();
  }
}

async function pushDisable() {
  try {
    const sub = await currentSub();
    if (sub) {
      await pushApi('unsub', { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch { /* все одно вимикаємо локально */ }
  P.on = false; store.set('svitlo-push', 'off');
  pushMsg('Сповіщення вимкнено.');
  renderPush(); render();
}

async function pushTest() {
  pushMsg('Надсилаю…');
  try {
    const sub = await currentSub();
    if (!sub) throw new Error('no sub');
    await pushApi('sub', subPayload(sub)); // на випадок, якщо сервер забув підписку
    await pushApi('test', { endpoint: sub.endpoint });
    pushMsg('Надіслано. Сповіщення має з’явитися за кілька секунд.', 'ok');
  } catch {
    pushMsg('Не вдалося надіслати. Спробуйте за хвилину.', 'err');
  }
}

function pushState() {
  if (!proxy) return 'noproxy';
  if (P.serverOk === false) return 'noserver';
  if (isIOS && !standalone) return 'ios-install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return P.on ? 'on' : 'off';
}

function renderPush() {
  const st = pushState();
  const info = {
    noproxy: 'Сповіщення працюють лише з воркером (див. README).',
    noserver: 'Сповіщення ще не налаштовані на сервері.',
    'ios-install': 'На iPhone сповіщення працюють, лише коли додаток додано на головний екран: у Safari натисніть «Поділитися», потім «На початковий екран». Далі відкрийте додаток з головного екрана і ввімкніть сповіщення тут.',
    unsupported: 'Цей браузер не підтримує сповіщення. На Android відкрийте сайт у Chrome.',
    denied: 'Сповіщення заборонені для цього сайту. Дозвольте їх у налаштуваннях телефона або браузера, потім поверніться сюди.',
    off: 'Додаток повідомить, коли змінять графік, опублікують графік на завтра, перед відключенням і при аварії на вашій адресі.',
    on: S.group ? `Увімкнено для групи ${esc(S.group)}.` : 'Увімкнено. Вкажіть адресу або групу, щоб отримувати сповіщення про графік.'
  }[st];
  $('pushInfo').innerHTML = info;
  $('pushOn').hidden = st !== 'off';
  $('pushPrefs').hidden = st !== 'on';
  for (const c of document.querySelectorAll('#pushPrefs [data-p]')) c.checked = !!P.prefs[c.dataset.p];
  for (const b of document.querySelectorAll('#pushRemind [data-r]')) b.setAttribute('aria-checked', String(+b.dataset.r === P.prefs.remind));
}

function setPref(k, v) {
  P.prefs[k] = v;
  store.put('svitlo-push-prefs', P.prefs);
  renderPush();
  syncPush(true);
}

// Підказка на головному екрані, поки сповіщення не ввімкнені
function pushHint() {
  if (!S.group || store.get('svitlo-push-hint') === 'no') return '';
  const st = pushState();
  if (st !== 'off' && st !== 'ios-install') return '';
  return '<div class="note soft">Хочете знати про зміни графіка і відключення одразу? Увімкніть сповіщення.' +
    '<br><button class="cta" data-push-open>Налаштувати</button> <button class="ghost" data-push-hide>Не треба</button></div>';
}

// ---------- Події ----------

function bind() {
  $('where').addEventListener('click', openSettings);
  $('openSettings').addEventListener('click', openSettings);
  $('closeSettings').addEventListener('click', closeSettings);
  $('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSettings(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sheet').hidden) closeSettings(); });
  $('hero').addEventListener('click', e => { if (e.target.closest('[data-open]')) openSettings(); });
  $('refresh').addEventListener('click', () => { loadSchedule(true); loadAccidents(true); });
  $('tabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) { S.tab = +b.dataset.t; render(); } });
  $('allBox').addEventListener('toggle', render);
  $('brand').addEventListener('click', tapLogo);
  $('festive').addEventListener('change', e => { store.set('svitlo-festive', e.target.checked ? 'on' : 'off'); renderFestive(); });

  $('cityQ').addEventListener('input', e => searchCities(e.target.value.trim()));
  $('streetQ').addEventListener('input', e => searchStreets(e.target.value.trim()));
  $('houseQ').addEventListener('keydown', e => { if (e.key === 'Enter') findGroup(); });
  $('findGroup').addEventListener('click', findGroup);
  $('saveAddr').addEventListener('click', saveAddr);

  $('pushOn').addEventListener('click', pushEnable);
  $('pushOff').addEventListener('click', pushDisable);
  $('pushTest').addEventListener('click', pushTest);
  $('pushPrefs').addEventListener('change', e => { const c = e.target.closest('[data-p]'); if (c) setPref(c.dataset.p, c.checked); });
  $('pushRemind').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) setPref('remind', +b.dataset.r); });
  $('notes').addEventListener('click', e => {
    if (e.target.closest('[data-push-open]')) { openSettings(); $('pushBox').scrollIntoView({ block: 'center' }); }
    if (e.target.closest('[data-push-hide]')) { store.set('svitlo-push-hint', 'no'); render(); }
  });
  // Сповіщення прийшло, поки додаток відкритий: одразу оновлюємо графік
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data === 'refresh') { loadSchedule(true); loadAccidents(true); }
  });

  $('sheet').addEventListener('click', e => {
    const c = e.target.closest('[data-city]');
    if (c) {
      draft = { cityId: +c.dataset.city, city: c.dataset.name, otg: c.dataset.otg };
      $('cityStep').hidden = true; $('cityList').innerHTML = '';
      $('streetStep').hidden = false;
      $('cityChosen').innerHTML = chosen(draft.city, draft.otg ? draft.otg + ' громада' : '', 'city');
      msg(''); $('streetQ').focus();
      searchStreets('');
      return;
    }
    const s = e.target.closest('[data-street]');
    if (s) {
      draft.streetId = +s.dataset.street; draft.street = s.dataset.name;
      $('streetField').hidden = true; $('streetList').innerHTML = '';
      $('houseStep').hidden = false;
      $('streetChosen').innerHTML = chosen(draft.street, '', 'street');
      msg(''); $('houseQ').focus();
      return;
    }
    const r = e.target.closest('[data-redo]');
    if (r) {
      const keepCity = r.dataset.redo === 'street' ? { cityId: draft.cityId, city: draft.city, otg: draft.otg } : null;
      openSettings();
      if (keepCity) {
        draft = keepCity;
        $('cityStep').hidden = true; $('streetStep').hidden = false;
        $('cityChosen').innerHTML = chosen(draft.city, draft.otg ? draft.otg + ' громада' : '', 'city');
        searchStreets('');
      }
      return;
    }
    const g = e.target.closest('[data-g]');
    if (g) {
      S.group = g.dataset.g; store.set('svitlo-group', S.group);
      if (S.addr) { S.addr.group = S.group; S.addr.groupSource = 'manual'; store.put('svitlo-addr', S.addr); }
      if (draft.cityId) draft.group = S.group;
      dayKey = '';
      renderGroups(); render(); renderPush();
      syncPush(true);
      return;
    }
    const t = e.target.closest('#theme [data-v]');
    if (t) { S.theme = t.dataset.v; store.set('svitlo-theme', S.theme); applyTheme(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { render(); loadSchedule(); loadAccidents(); }
  });
  addEventListener('online', () => { loadSchedule(true); loadAccidents(true); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

  setInterval(() => { if (!document.hidden) render(); }, 20e3);
  setInterval(() => { if (!document.hidden) loadSchedule(); }, SCHEDULE_EVERY);
  setInterval(() => { if (!document.hidden) loadAccidents(); }, ACCIDENTS_EVERY);
}

// ---------- Старт ----------

applyTheme();
bind();
render();
loadSchedule(true);
loadAccidents(true);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').then(() => syncPush()).catch(() => {});
