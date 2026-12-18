# Аудит миграции Supabase → Yandex Cloud / YDB
Дата аудита: 2026-12-18
Статус: предварительная инвентаризация, без изменений production.

## Границы и безопасность
- Production Supabase остаётся действующим источником истины до отдельного согласованного переключения.
- Все эксперименты с YDB выполнять только в изолированной базе `gorizont-test`.
- Не выполнять повторный импорт реальных данных без отдельного согласия.
- Не менять frontend routing и DNS до прохождения интеграционных и приёмочных тестов.
- Секреты и персональные данные в этот документ не включать.
- Ветка аудита: `feat/yandex-serverless-migration`.
- Проверенный HEAD ветки на момент начала этого этапа: `18a2f2f836354233e2ca17091f4e4d0749c3f0f1`.

## 1. Объём существующей базы
В схеме `public` обнаружено 30 таблиц:
1. `participants`
2. `staff_profiles`
3. `camp_sessions`
4. `enrollments`
5. `games`
6. `game_results`
7. `achievements`
8. `participant_achievements`
9. `point_transactions`
10. `products`
11. `orders`
12. `activity_log`
13. `game_weekly_rewards`
14. `game_daily_rewards`
15. `achievement_progress`
16. `achievement_events`
17. `friend_requests`
18. `participant_friends`
19. `nickname_blocklist`
20. `nickname_moderation_log`
21. `game_hint_sessions`
22. `game_hint_uses`
23. `stereogram_answers`
24. `site_access_settings`
25. `developer_requests`
26. `developer_request_replies`
27. `notification_preferences`
28. `notifications`
29. `push_subscriptions`
30. `password_reset_requests`

Требуется сохранить первичные ключи, внешние ключи, уникальные ограничения, CHECK-ограничения и индексы. В частности:
- дружба хранится упорядоченной парой участников;
- заявки в друзья имеют статусы pending / accepted / rejected / cancelled;
- ежедневные награды уникальны по участнику, игре и московской календарной дате;
- еженедельные награды имеют отдельную таблицу и отдельное ограничение;
- game_results использует уникальный idempotency_key;
- покупки должны сохранять цену на момент заказа и проверку total = unit_price × quantity;
- история транзакций и кошельки должны сохранять тип кошелька.

## 2. Edge Functions (20)
Обнаружены следующие активные функции:
- `gorizont-social-achievements` — достижения, прогресс, события, никнейм, поиск/списки друзей и заявки.
- `admin-moderate-nickname` — административная модерация никнейма и штраф.
- `register-user` — создание аккаунта и профиля, проверка никнейма.
- `request-participant-password-reset` — запрос восстановления пароля с ограничением частоты и уведомлением администрации.
- `complete-daily-game` — проверка результата ежедневной игры и запрос награды.
- `complete-map-hunt` — проверка 8 идентификаторов карты и подтверждение прохождения.
- `change-participant-password` — установка нового пароля после временного пароля.
- `login-user` — вход участника по username/password.
- `site-access-status` — получение режима доступа и флага сотрудника.
- `use-game-hint` — списание за подсказки в игре «Найди отличия».
- `admin-deduct-points` — административное списание горизонтиков.
- `admin-update-participant-role` — изменение роли участника / зимнего теста.
- `admin-award-points` — ручное начисление горизонтиков.
- `admin-list-participants` — список участников, роли и балансы.
- `complete-game` — проверка 16 предметов рюкзака и подтверждение прохождения.
- `send-web-push` — отправка push-уведомлений по настройкам пользователя.
- `admin-manage-site-access` — чтение и изменение режима доступа.
- `admin-reset-participant-password` — выдача временного пароля администрацией.
- `admin-list-point-transactions` — история транзакций участника.
- `developer-requests` — обращения, ответы, статусы и уведомления.

## 3. SQL-функции (19)
- `admin_deduct_points`
- `admin_get_site_access_mode`
- `admin_set_site_access_mode`
- `apply_registration_access_mode`
- `award_daily_game_reward`
- `complete_backpack_game`
- `complete_game_and_award_points`
- `complete_map_hunt_game`
- `consume_game_hint`
- `create_friendship_after_accept`
- `current_gorizont_wallet_type`
- `gorizont_developer_reply_notification`
- `gorizont_developer_request_notification`
- `gorizont_friend_request_notification`
- `gorizont_notification_enabled`
- `gorizont_notify`
- `record_achievement_event`
- `rls_auto_enable`
- `submit_stereogram_answer`

Нужно перенести не только их названия, но и точные бизнес-правила, проверки прав, идемпотентность и транзакционные границы.

## 4. Обнаруженные триггеры
- BEFORE INSERT participants → `apply_registration_access_mode`.
- AFTER INSERT friend_requests → уведомление о заявке.
- AFTER UPDATE friend_requests.status → создание дружбы при принятии и уведомление об изменении статуса.
- AFTER INSERT developer_requests → уведомление.
- AFTER INSERT developer_request_replies → уведомление.
- AFTER INSERT notifications → вызов `send-web-push`.

Эти сценарии следует реализовать как явные серверные операции / фоновые задачи Yandex Cloud, сохраняя атомарность бизнес-изменения и запись события. Push-доставка должна быть повторяемой и не блокировать создание самой записи уведомления.

## 5. RLS / доступ
В public обнаружены политики на чтение собственных профилей, достижений, прогресса, событий, результатов игр, транзакций, заказов, друзей, заявок, уведомлений и подписок. Есть ограничения на изменение собственного аватара, отметку уведомлений прочитанными, управление собственными настройками уведомлений и push-подписками, а также отдельные административные политики для запросов восстановления пароля.

При переходе на YDB RLS не переносится буквально: все проверки должны быть реализованы в серверном слое на основании проверенной сессии и актуальных ролей из БД. Нельзя доверять participant_id, actor_id, role или wallet_type, пришедшим от браузера.

## 6. Режимы доступа сайта
В SQL зафиксированы режимы:
- `open_all`
- `winter_test`
- `closed_profile`

Правила затрагивают регистрацию, назначение access_role, доступ к играм и административные исключения. Их следует собрать в единый серверный policy-модуль, чтобы режим сайта одинаково применялся к страницам и API.

## 7. Игровая экономика: уже подтверждённые правила
- Карта сокровищ: ровно 8 корректных предметов `map_01`…`map_08`, 20 горизонтиков за первое прохождение в московский календарный день; повтор в тот же день не даёт повторную награду.
- Рюкзак: ровно 16 корректных предметов `good_01`…`good_16`.
- Ежедневные игры используют отдельные допустимые slug и score-правила; их полную таблицу правил нужно перенести в отдельную спецификацию.
- Подсказки имеют отдельную историю использования, стоимость, номер подсказки и idempotency key.
- Существуют как минимум regular и winter_test кошельки; точное правило выбора кошелька нужно сверить по всем SQL-функциям и текущим режимам.

## 8. Состояние миграционных прототипов и тестов
В ветке уже существуют прототипы авторизации, сессий, rate limit и экономики, а также YDB schema/workflows. Они остаются кандидатами для повторного использования после аудита; их нельзя считать готовой production-системой до проверки API Gateway, Cloud Functions, секретов, cookie flow, интеграции фронтенда и полного набора тестов.

По commit `0efbf3575a308db5b9d283ce0240047f598721b5` workflow `Integration test YDB economy transactions` завершился success. Все шаги, включая интеграцию на синтетических fixtures в изолированной YDB, завершены успешно. Отдельный workflow `Test YDB economy prototype` также завершился success. Это не подтверждает подключение игр или frontend к YDB.

## 9. Выявленные вопросы / риски для дальнейшей проверки
1. Полностью извлечь и сверить правила всех SQL-функций, включая кошельки, подсказки, ежедневные награды, достижения и режим доступа.
2. Проверить все действия внутри `gorizont-social-achievements` и сопоставить их с UI.
3. Проверить все frontend-вызовы Supabase, включая прямые запросы к таблицам, Auth, Storage, Realtime и Edge Functions.
4. Проверить Storage buckets, политики Storage и места, где хранятся аватары / игровые ресурсы / вложения.
5. Проверить конфигурацию push и webhook: в определении старого DB-триггера обнаружена чувствительная конфигурация авторизации в HTTP-заголовке. Значение намеренно не записано в аудит. До окончательного отключения Supabase нужно спланировать безопасную ротацию этого секрета.
6. Проверить согласованность административных операций: ручное начисление, штраф, модерация никнейма и смена роли должны быть атомарными и иметь корректный журнал.
7. Проверить правила восстановления пароля, сроки действия временного пароля и разграничение admin / creator.
8. Проверить магазин: наличие/отсутствие действующих бизнес-процессов заказа, списания, подтверждения и выдачи товара.
9. Проверить публикации Realtime и все внешние интеграции.

## 10. Следующий этап
Составить матрицу «экран/функция → текущий JS → Edge Function / SQL / таблица → новая Cloud Function/API → тест». После завершения матрицы уточнить целевую схему YDB и план реализации по вертикальным срезам: auth/profile, access control, economy/games, social/achievements, admin, notifications/push, shop/developer requests, storage/assets.


## 11. Frontend: подтверждённые точки связи с Supabase
Аудит выполнен по файлам миграционной ветки на commit `efdb66871fccd2797ed99ae234cb562048c3e097`. Это анализ кода, не сетевой runtime-тест всех страниц.

### Клиентские модули
- `auth-ui.js`: создаёт основной Supabase client; использует Auth session lifecycle; напрямую читает `point_transactions`, `achievements`, `achievement_progress`, `participant_achievements`; обновляет `participants.avatar_config`; вызывает Edge Function `gorizont-social-achievements`; вызывает динамические Edge Functions через общий helper; после регистрации/входа устанавливает Supabase access/refresh session и затем повторно читает профиль из `participants`.
- `site-access-guard.js`: читает Supabase Auth session и вызывает `site-access-status`; реагирует на `onAuthStateChange`.
- `notifications.js`: напрямую читает/обновляет `notifications`; читает/обновляет `notification_preferences`; создаёт/удаляет `push_subscriptions`; читает `staff_profiles` для определения admin UI; подписывается на Supabase Realtime INSERT в `notifications`.
- `developer-requests.js`: использует Auth session и Edge Function `developer-requests`.
- `achievement-tracker.js`: отправляет события в `gorizont-social-achievements`.
- `backpack.js`: использует Auth session и Edge Function `complete-game`.
- `map-hunt-rewards.js`: использует Auth session и Edge Function `complete-map-hunt`.
- `daily-game-rewards.js`, `find-difference.js`, `memory-game.js`, `maze.html`: используют Auth session и Edge Function `complete-daily-game`.
- `find-difference.js`: дополнительно вызывает Edge Function `use-game-hint`.
- `stereograms.html`: напрямую вызывает SQL RPC `submit_stereogram_answer` и читает `stereogram_answers`.
- `admin.html`: использует Supabase Auth для административной сессии; вызывает admin Edge Functions; напрямую читает/обновляет `notification_preferences` и `password_reset_requests`.

### Прямые обращения к таблицам из браузера
Подтверждённые таблицы:
- Профиль и аватар: `participants`.
- Экономика: `point_transactions`.
- Достижения: `achievements`, `achievement_progress`, `participant_achievements`.
- Уведомления и push: `notifications`, `notification_preferences`, `push_subscriptions`.
- Права персонала для UI: `staff_profiles`.
- Восстановление пароля в админке: `password_reset_requests`.
- Прогресс стереограмм: `stereogram_answers`.

Это важный объём работ: эти вызовы нельзя просто оставить после перехода на YDB. Их нужно заменить на методы нового API, где сервер определяет пользователя по сессии и сам ограничивает доступ к записям. Клиент не должен передавать доверенные `participant_id`, `user_id`, `role` или `wallet_type`.

### Текущие сетевые API-контракты
Фронтенд вызывает следующие Edge Function routes:
- `site-access-status`
- `gorizont-social-achievements`
- `developer-requests`
- `complete-game`
- `complete-map-hunt`
- `complete-daily-game`
- `use-game-hint`
- административные функции, вызываемые через общий helper `call(name, payload)`.

При переписывании следует сохранить совместимые request/response semantics там, где это возможно, чтобы минимизировать изменения игрового UI. Однако формат авторизации будет заменён на собственные сессии Yandex API; нельзя продолжать принимать Supabase access tokens после cutover.

### Auth/session coupling
Сейчас `auth-ui.js` после успешного ответа register/login вызывает `supabase.auth.setSession`, затем запрашивает профиль через PostgREST. Другие скрипты самостоятельно вызывают `supabase.auth.getSession()`, `refreshSession()` и `onAuthStateChange()`. Для новой системы нужен единый frontend auth client/adapter с эквивалентными методами: получить текущего пользователя, восстановить сессию, обновить сессию, выйти, уведомить UI об изменении состояния. Хранение токенов и CSRF-защиту следует оставить серверно-контролируемыми; HttpOnly cookies не должны читаться JavaScript. Нужно отдельно согласовать замену всех прямых чтений session access_token на cookie-based запросы.

### Realtime replacement
`notifications.js` подписывается на Postgres Changes для новых уведомлений текущего пользователя. YDB сама по себе не предоставляет тот же Supabase Realtime API. Нужен отдельный канал обновлений — например, server-sent events или WebSocket через поддерживаемую инфраструктуру — либо безопасный polling. Выбор зависит от стоимости, поддержки Yandex Cloud и требований к оперативности; пока решение не принято.

### Вложения обращений и push
В админском интерфейсе обращения могут содержать `attachment_url`, который открывается напрямую. Нужна проверка источника и текущего способа загрузки вложений: Storage bucket, политика доступа, сроки хранения и доступ к приватным файлам.
Push в браузере использует Service Worker `sw.js`, VAPID public key и сохранённые subscription keys. Эти функции должны сохраниться; endpoint и ключи подписок должны быть доступны только серверу, а отправка push должна быть повторяемой.

## 12. Матрица frontend → новая система (первый проход)
| Frontend | Текущая зависимость | Целевой серверный контракт |
|---|---|---|
| auth-ui.js | Auth + participants + transactions + achievements + social Edge Function | `/auth/*`, `/profile/me`, `/economy/transactions`, `/achievements/*`, `/social/*` |
| site-access-guard.js | Auth + site-access-status | `/auth/me` + `/site/access` |
| backpack.js | Auth + complete-game | `/games/backpack/complete` |
| map-hunt-rewards.js | Auth + complete-map-hunt | `/games/map-hunt/complete` |
| daily-game-rewards.js / find-difference.js / memory-game.js / maze.html | Auth + complete-daily-game | `/games/daily/complete` |
| find-difference.js | Auth + use-game-hint | `/games/hints/use` |
| achievement-tracker.js | Auth + social achievement events | `/achievements/events` |
| notifications.js | Auth + notifications/preferences/push + Realtime | `/notifications/*`, `/push/subscriptions`, SSE/WebSocket/polling |
| developer-requests.js | Auth + developer-requests | `/support/requests/*` |
| admin.html | Auth + admin Edge Functions + direct reset/preference tables | `/admin/*`, `/admin/password-resets/*`, `/admin/preferences` |
| stereograms.html | Auth + RPC + direct progress table | `/games/stereograms/answer`, `/games/stereograms/progress` |

## 13. Открытые вопросы frontend-аудита
1. Пройти все действия в `auth-ui.js` и перечислить точные social action names / request fields / response shapes; сопоставить их с Edge Function implementation.
2. Проверить полный список admin helper вызовов и payloads, включая роли, ручные начисления/штрафы, доступ сайта и историю транзакций.
3. Проверить все оставшиеся HTML/JS-файлы, включая страницы профиля, магазина, альбомов и контентные блоки, на Supabase URL, REST/Auth/Storage/Realtime.
4. Установить фактическое использование Storage: где загружаются аватары, вложения обращений и другие файлы; проверить bucket policies и public/private режимы.
5. Проверить все HTML script tags и динамически подгружаемые модули, чтобы не пропустить код, не найденный простым поиском по основным файлам.
6. Проверить Service Worker lifecycle, push payload contract и повторную регистрацию subscriptions после смены API/domain.
7. Подготовить единый frontend adapter, чтобы убрать дублирующиеся клиенты и зависимости от Supabase SDK централизованно, после завершения инвентаризации.


## 14. Дополнительная проверка HTML, Storage и Realtime
### HTML / динамические модули
Проверены HTML-страницы `index.html`, `admin.html`, `album.html`, `backpack.html`, `bear-runner-preview.html`, `character/index.html`, `find-difference.html`, `legends-new.html`, `maze.html`, `memory-game.html`, `stereograms.html`.
- На главной странице подключаются auth-ui, map-hunt-rewards, achievement-tracker, site-access-guard, developer-requests, notifications и другие визуальные модули.
- `character/index.html` содержит собственный inline Supabase client, читает/обновляет `participants`, сохраняет аватар в Storage bucket `participant-avatars` и получает public URL. Этот отдельный клиент нужно заменить общим frontend API adapter.
- На `stereograms.html` подтверждены прямые RPC/table обращения (см. выше).
- В проверенных контентных страницах album / bear-runner-preview / legends-new прямых Supabase вызовов не найдено.
- Это статический анализ известных HTML/JS файлов; дополнительно требуется проверить загружаемые через Tilda блоки, внешние скрипты и runtime network trace.

### Supabase Storage
Подтверждён bucket:
- ID/name: `participant-avatars`
- Public: `true`
- Limit: 2 MiB
- Allowed MIME: `image/webp`

В `character/index.html` аватар загружается в `participant-avatars` по пути с папкой пользователя, после чего используется public URL. Storage policies для authenticated разрешают select/insert/update/delete только если первая папка объекта равна `auth.uid()`. При переносе нужно сохранить ownership path и ограничения записи. Поскольку bucket public, публичная выдача по URL может быть доступна без пользовательской сессии; это следует осознанно сохранить или изменить после проверки требований приватности. Нельзя случайно сделать все будущие пользовательские файлы публичными по умолчанию.

### Realtime
В публикации `supabase_realtime` обнаружена таблица `public.notifications`. Подтверждённый frontend listener использует INSERT filter по user_id. Для Yandex реализации требуется scoped delivery: пользователь должен получать только собственные события. Возможные реализации: polling как наиболее простой/дешёвый старт; SSE/WebSocket — если будет подтверждена необходимость почти мгновенного обновления.

### Важные замечания для миграции
- Нельзя оставить `SUPABASE_URL`, Supabase SDK и старые `/functions/v1/*` маршруты в production bundle после cutover.
- Публичный Supabase publishable key сам по себе не является серверным секретом, но он не должен оставаться маркером того, что клиент продолжает ходить в старую базу.
- Нужно отдельно перенести файлы аватаров из Storage в Yandex Object Storage и проверить, что сохранённые `avatar_url` обновлены или совместимо перенаправляются. Сначала провести инвентаризацию и dry-run; не менять исходные объекты.
- После смены домена cookie/session и push subscription могут потребовать повторного входа и повторной подписки. UUID и парольные хеши при этом должны сохраняться, если формат хеширования и алгоритм входа совместимы.
