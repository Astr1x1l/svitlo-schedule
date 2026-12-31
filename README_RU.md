# Світло — облачное обновление расписания через GitHub Actions

Этот комплект переносит **только получение HTML от Полтаваобленерго** из Cloudflare Worker в GitHub Actions. Worker по-прежнему хранит проверенные расписания в существующей D1 `svitlo-db` и отдаёт их приложению.

## Что находится в комплекте

- `worker.js` — обновлённый Worker. Добавлен защищённый `POST /api/import`.
- `.github/workflows/refresh.yml` — автоматический запуск каждые 5 минут и ручной запуск.
- `scripts/refresh.py` — запрос расписания на сегодня и завтра с GitHub runner и передача HTML в Worker.

## Настройка

1. Создайте **private** GitHub repository, например `svitlo-schedule`.
2. Загрузите в репозиторий все три элемента: `worker.js`, папку `.github/workflows/` и папку `scripts/`.
3. В Cloudflare Worker `svitlo-api` добавьте секрет `IMPORT_TOKEN` (Settings → Variables and Secrets → Add → Secret). Придумайте длинный случайный пароль и сохраните его. Не отправляйте его в чат и не публикуйте в репозитории.
4. Замените код Worker содержимым `worker.js` и нажмите Deploy. Существующее D1 binding `DB` должно остаться подключённым.
5. В GitHub repository откройте Settings → Secrets and variables → Actions.
   - В Variables добавьте `SVITLO_API_URL` = `https://svitlo-api.dyachenko-yaros.workers.dev`.
   - В Secrets добавьте `SVITLO_IMPORT_TOKEN` = тот же секрет, который добавили в Cloudflare как `IMPORT_TOKEN`.
6. Откройте Actions и разрешите workflows, если GitHub попросит. Выберите `Refresh Svitlo schedules` → Run workflow для первой проверки.

## Проверка

После успешного запуска откройте:

`https://svitlo-api.dyachenko-yaros.workers.dev/api/monitor`

В `published` должны появиться даты, для которых POE вернул полный корректный график. Если POE не опубликовал дату или HTML не содержит все 12 очередей, Worker не будет выдавать выдуманный график.

## Важно

- GitHub Actions может задерживать cron-запуски; интервал 5 минут — запрошенная частота, не гарантия точного времени.
- Существующий Worker cron trigger больше не выполняет запрос к POE; его можно удалить в Cloudflare → Worker → Settings → Triggers, чтобы не было лишних запусков.
- Не удаляйте D1 binding `DB` и базу `svitlo-db`.
- Не публикуйте `IMPORT_TOKEN`.
