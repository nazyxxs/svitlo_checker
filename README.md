# Світло - графік відключень Львівобленерго

Простий додаток (PWA) для сім'ї: обираєш групу один раз, і бачиш, чи є зараз світло, скільки до ввімкнення/вимкнення, графік на сьогодні й завтра, і всі 12 груп.

## Звідки дані

Відкрите API Львівобленерго, з якого бере дані їхній сайт poweron.loe.lviv.ua:

- `https://api.loe.lviv.ua/api/menu_items/238` - сьогодні
- `https://api.loe.lviv.ua/api/menu_items/256` - завтра

Поле `rawHtml` містить рядки типу `Група 1.1. Електроенергії немає з 06:00 до 07:30, з 16:00 до 20:00.` Парсер є і в `scripts/fetch.mjs`, і в `index.html`.

Додаток пробує джерела по черзі: твій проксі (якщо задав `PROXY`) -> API напряму (спрацює, якщо API дозволяє CORS) -> `data/schedule.json` з GitHub -> остання збережена копія в телефоні.

## Запуск на GitHub Pages (безкоштовно, ~10 хв)

1. Створи публічний репозиторій, напр. `svitlo`, і завантаж туди всі файли з архіву (разом з папкою `.github`).
2. **Settings -> Actions -> General -> Workflow permissions** -> `Read and write permissions` -> Save.
3. **Actions** -> "Оновлення графіка" -> **Run workflow**. Через хвилину в репо з'явиться `data/schedule.json`.
4. **Settings -> Pages** -> Source: `Deploy from a branch`, Branch: `main` / `(root)` -> Save.
5. Відкрий `https://<нік>.github.io/svitlo/` на телефоні.
6. Встанови як додаток: iPhone - Safari -> Поділитися -> "На екран Додому"; Android - Chrome -> меню -> "Додати на головний екран".

Action запускається кожні ~20 хв (GitHub інколи запізнюється на 5-15 хв) і комітить лише коли графік реально змінився.

## Якщо Action отримує 403

Сервер ЛОЕ може блокувати IP GitHub. Тоді краще проксі на Cloudflare Workers (теж безкоштовно):

1. dash.cloudflare.com -> Workers & Pages -> Create -> Worker -> встав код з `worker/worker.js` -> Deploy.
2. Скопіюй адресу воркера в `const PROXY = '...'` в `index.html`.

Бонус: дані тоді завжди свіжі, без затримки Action.

## Перевірка локально

```
node scripts/fetch.mjs     # створить data/schedule.json
npx serve .                # або python -m http.server
```

Автор: nazyxxs
