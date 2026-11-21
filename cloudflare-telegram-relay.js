// Cloudflare Worker — релей Telegram Bot API.
//
// Зачем: некоторые хостеры блокируют исходящий трафик к диапазону Telegram
// (149.154.0.0/16 — api.telegram.org). Worker принимает запросы бота на своём
// адресе и пересылает их в Telegram со своих IP — блокировка хостера больше
// не мешает. Бесплатного тарифа Cloudflare с запасом хватает личному боту.
//
// Установка:
//   1. dash.cloudflare.com → Workers & Pages → Create → Create Worker
//   2. имя, например daily-planner-relay → Deploy → Edit code
//   3. заменить весь код в редакторе на этот файл → Deploy
//   4. адрес воркера: https://<имя>.<аккаунт>.workers.dev
//   5. на сервере в .env Daily Planner добавить (без слэша на конце):
//        TELEGRAM_API_ROOT=https://<имя>.<аккаунт>.workers.dev
//   6. sudo docker compose up -d --build   (пересборка с патчем v1.0.1)
//
// Проверка, что Worker жив (с сервера): curl -sS -o /dev/null -w '%{http_code}\n'
//   https://<имя>.<аккаунт>.workers.dev/  → ожидается 403 (это фильтр ниже).

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    // Проксируем только вызовы Bot API (/bot<токен>/...) и скачивание файлов
    // (/file/bot<токен>/...). Всё остальное — 403, чтобы Worker не стал
    // открытым прокси для чужих запросов.
    if (!(p.startsWith("/bot") || p.startsWith("/file/bot"))) {
      return new Response("forbidden\n", { status: 403 });
    }
    const upstream = "https://api.telegram.org" + p + url.search;
    return fetch(new Request(upstream, request));
  },
};
