// Різдвяний настрій: гірлянда, легкий сніг і пасхалка. Вмикається і вимикається сам за датою.
// Гірлянда світиться, коли є світло, і гасне разом із ним (body[data-power], ставить app.js).

const WISHES = [
  'Христос народився! Славімо Його!',
  'Щедрик, щедрик, щедрівочка, прилетіла ластівочка...',
  'Нехай у вашому домі завжди буде світло!',
  'Добрий вечір тобі, пане господарю, радуйся!',
  'Веселих свят і жодних відключень!'
];
const COLORS = ['#ffd23f', '#ff6b5e', '#5cc98a', '#6fb4ff'];
const FLAKES = 16;

// 6 грудня (Миколая) - 14 січня. Дата у форматі "ДД.ММ.РРРР" за Києвом.
export function isFestive(date) {
  const [d, m] = String(date).split('.').map(Number);
  return (m === 12 && d >= 6) || (m === 1 && d <= 14);
}

function garland() {
  const n = 6, w = 360 / n;
  let wire = 'M0 3', bulbs = '';
  for (let i = 0; i < n; i++) {
    wire += ` Q${(i + .5) * w} 19 ${(i + 1) * w} 3`;
    [.25, .5, .75].forEach((t, j) => {
      const x = (i + t) * w, y = 3 + 32 * t * (1 - t);
      const k = i * 3 + j;
      bulbs += `<g style="--c:${COLORS[k % 4]};--d:${-(k * 7 % 12) / 2}s"><circle class="halo" cx="${x}" cy="${y + 5}" r="6"/><rect x="${x - 1.2}" y="${y - .5}" width="2.4" height="3" rx=".8"/><ellipse class="lamp" cx="${x}" cy="${y + 5}" rx="2.4" ry="3.3"/></g>`;
    });
  }
  return `<svg viewBox="0 0 360 24" aria-hidden="true"><path d="${wire}"/>${bulbs}</svg>`;
}

function snow() {
  let h = '';
  for (let i = 0; i < FLAKES; i++) {
    const r = Math.random, time = 14 + r() * 12;
    h += `<i style="left:${(i + r()) / FLAKES * 100}%;--s:${(2 + r() * 3).toFixed(1)}px;--x:${(r() * 60 - 30).toFixed(0)}px;--o:${(.35 + r() * .4).toFixed(2)};animation-duration:${time.toFixed(1)}s;animation-delay:${(-r() * time).toFixed(1)}s"></i>`;
  }
  return h;
}

// Показати або прибрати прикраси. Повторний виклик з тим самим значенням нічого не робить.
let shown = false;
export function setFestive(on) {
  if (on === shown) return;
  shown = on;
  document.getElementById('garland').innerHTML = on ? garland() : '';
  document.getElementById('snow').innerHTML = on ? snow() : '';
}

// Пасхалка: 3 швидкі натискання на логотип - пролітає різдвяна зірка з побажанням
let taps = [], last = -1, timer = 0;
export function tapLogo() {
  const now = Date.now();
  taps = [...taps.filter(t => now - t < 1500), now];
  if (!shown || taps.length < 3) return;
  taps = [];
  let i;
  do i = Math.floor(Math.random() * WISHES.length); while (i === last);
  last = i;
  const star = document.getElementById('star'), wish = document.getElementById('wish');
  star.classList.remove('fly'); void star.offsetWidth; star.classList.add('fly');
  wish.textContent = WISHES[i];
  wish.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => { wish.classList.remove('show'); star.classList.remove('fly'); }, 5000);
}
