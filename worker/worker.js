// Необов'язково. Cloudflare Worker, який віддає графік з CORS-заголовком,
// щоб додаток брав дані напряму, без затримки GitHub Actions.
// Після деплою встав адресу воркера в PROXY у index.html.
export default {
  async fetch(req) {
    const url = new URL(req.url);
    const id = url.searchParams.get('id');
    if (!['238', '256'].includes(id)) return new Response('id=238|256', { status: 400 });
    const r = await fetch('https://api.loe.lviv.ua/api/menu_items/' + id, {
      headers: { Accept: 'application/json' },
      cf: { cacheTtl: 120, cacheEverything: true }
    });
    return new Response(r.body, {
      status: r.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'max-age=120'
      }
    });
  }
};
