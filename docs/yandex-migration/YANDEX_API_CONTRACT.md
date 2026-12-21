# Yandex API contract — первый согласованный слой

Статус: проектный контракт, не production API и не обещание, что все маршруты уже реализованы.
Ветка: `feat/yandex-serverless-migration`.
Основа: предварительный аудит Supabase и текущие auth/economy prototypes.

## 1. Базовые правила

- Браузер обращается только к API, а не к YDB.
- API определяет пользователя по серверной сессии; клиент не задаёт доверенные `user_id`, `participant_id`, `role`, `wallet_type`.
- Запись в БД выполняется сервером с проверкой сессии, роли, статуса участника, режима сайта и idempotency key.
- Все ответы JSON, `Cache-Control: no-store` для авторизованных данных.
- Все изменяющие запросы требуют разрешённого `Origin`, JSON content type и CSRF token в `X-CSRF-Token`.
- Cookies: `__Host-gorizont_access` (15 минут) и `__Host-gorizont_refresh` (30 дней), Secure, HttpOnly, SameSite=Lax, Path=/, без Domain.
- Секреты и токены никогда не возвращаются в JSON и не логируются.
- API versioning: начальный префикс `/api/v1`. На первом этапе можно сохранить gateway rewrite к текущим внутренним путям; публичный контракт остаётся версионированным.

## 2. Формат ответов и ошибок

Успех: JSON-объект с `success: true` и предметными полями.
Ошибка: `{ "success": false, "error": { "code": "...", "message": "..." } }`.
HTTP статусы:
- 400 — некорректные данные;
- 401 — нет действующей сессии;
- 403 — роль/статус/режим/CSRF/Origin запрещает действие;
- 404 — неизвестный маршрут или недоступный ресурс;
- 409 — конфликт состояния, повторное выполнение или недостаток средств;
- 413 — тело слишком большое;
- 415 — неподдерживаемый Content-Type;
- 429 — лимит запросов;
- 500/503 — безопасная общая ошибка без SQL, stack trace и внутренних подробностей.

Существующий прототип пока использует `{error: "message"}` для ошибок. Перед подключением UI нужно привести его к единому envelope или зафиксировать временный compatibility adapter.

## 3. Авторизация и профиль

| Метод | Путь | Назначение | Тело / ответ |
|---|---|---|---|
| POST | `/api/v1/auth/register` | Регистрация участника | `full_name, nickname, username, password`; возвращает результат регистрации |
| POST | `/api/v1/auth/login` | Вход участника/сотрудника | `username, password`; устанавливает HttpOnly cookies, возвращает профиль/CSRF token |
| POST | `/api/v1/auth/refresh` | Ротация refresh-сессии | cookie + CSRF; устанавливает новые cookies |
| POST | `/api/v1/auth/logout` | Выход и отзыв семейства сессий | cookie + CSRF |
| GET | `/api/v1/auth/me` | Текущая сессия и безопасный профиль | возвращает `user` |
| GET | `/api/v1/auth/csrf` | Получить CSRF token для текущей сессии | возвращает `csrf_token` |
| POST | `/api/v1/auth/change-password` | Смена пароля | текущий и новый пароль |
| POST | `/api/v1/auth/change-temporary-password` | Смена временного пароля | логин, временный и новый пароль; уточнить UX/защиту по старому контракту |
| POST | `/api/v1/auth/admin/reset-password` | Административный сброс | целевой participant и параметры сброса; роль проверяется сервером |
| GET | `/api/v1/profile/me` | Расширенный профиль | профиль, настройки персонажа, доступные поля |
| PATCH | `/api/v1/profile/me` | Изменение разрешённых полей профиля | allowlist полей, без role/balance/status |
| POST | `/api/v1/profile/me/avatar` | Загрузка WebP-аватара | raw image/webp, до 2 MiB; IAM service-account token; только собственный объект |

Auth routes частично реализованы в `auth-prototype/http-handler.js`. Реализованы `GET /profile/me` и `PATCH /profile/me/avatar-config`: профиль читается по UUID из проверенной cookie-сессии, PATCH разрешает только `avatar_config` и проходит CSRF-проверку. Валидация поддерживает формат конструктора персонажа version 2. Добавлен `POST /profile/me/avatar`: проверяет CSRF, MIME и сигнатуру WebP, ограничивает размер 2 MiB, загружает файл в Object Storage с IAM-токеном сервисного аккаунта из контекста Cloud Function и обновляет `avatar_url`. После успешного обновления профиля пытается удалить предыдущий объект только в собственном префиксе участника. Для работы нужны настройки `AVATAR_STORAGE_BUCKET`, `AVATAR_PUBLIC_BASE_URL`, сервисный аккаунт с минимальной ролью на бакет и публичное чтение объектов, согласованное с прежним Supabase bucket. Облачный бакет и gateway binary-media config ещё не созданы; production frontend не подключён.

## 4. Режим доступа сайта

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/v1/site/access` | Текущий режим и безопасные возможности текущего пользователя |

Единый серверный policy layer обязан проверять `open_all`, `winter_test`, `closed_profile` на регистрации, входе, страницах и каждом защищённом API. Клиентский guard — только UX, не security boundary. Правило назначения ролей и допустимые исключения должны быть перенесены после точной сверки SQL/RPC.

## 5. Игры и экономика

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/api/v1/games/daily/complete` | Результат ежедневной игры; slug/score/item_ids/idempotency_key |
| POST | `/api/v1/games/map-hunt/complete` | Завершение карты; ровно map_01…map_08 |
| POST | `/api/v1/games/backpack/complete` | Завершение рюкзака; ровно good_01…good_16 |
| POST | `/api/v1/games/hints/use` | Использование подсказки |
| POST | `/api/v1/achievements/events` | Событие достижения, серверная проверка |
| GET | `/api/v1/economy/transactions` | История транзакций текущего пользователя |
| GET | `/api/v1/economy/balance` | Баланс по допустимому текущему кошельку |
| POST | `/api/v1/admin/participants/{id}/points/award` | Начисление сотрудником с правом |
| POST | `/api/v1/admin/participants/{id}/points/deduct` | Штраф/списание сотрудником с правом |

Правила наград, даты Europe/Moscow, daily idempotency, стоимость подсказок и выбор кошелька должны быть сверены с исходными SQL до объявления этих маршрутов готовыми.
  
### Фактически реализованные маршруты в текущей миграционной ветке

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/v1/economy/me/transactions` | Баланс по полному ledger и последние 200 операций текущего пользователя |
| POST | `/api/v1/economy/daily-game` | Ежедневная награда с серверной проверкой game slug/score/item ids и idempotency |
| POST | `/api/v1/economy/hint` | Серверная стоимость/списание подсказки с idempotency |
| POST | `/api/v1/economy/achievement` | Запись разрешённого события достижения |
| GET | `/api/v1/economy/stereograms/progress` | Прогресс четырёх стереокартинок участника |
| POST | `/api/v1/economy/stereograms/answer` | Серверная проверка ответа, 10 баллов за новую картинку, однократный +10 за полный набор |

Стереограммы используют YDB `stereogram_answers` и новый guard table `stereogram_answer_keys` с составным ключом participant/image. Завершение набора отправляет achievement event `stereogram_completed`; event key предотвращает повторное начисление/разблокировку.
 Клиент не может выбрать wallet_type или сумму награды. Для map hunt и backpack сервер проверяет полный набор предметов.

## 6. Достижения и социальные функции

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/v1/achievements` | Каталог достижений |
| GET | `/api/v1/achievements/me` | Достижения/прогресс текущего пользователя |
| POST | `/api/v1/achievements/events` | Запись проверяемого события |
| GET | `/api/v1/social/friends` | Список друзей |
| GET | `/api/v1/social/friend-requests/incoming` | Входящие заявки |
| GET | `/api/v1/social/friend-requests/outgoing` | Исходящие заявки |
| POST | `/api/v1/social/friend-requests` | Отправить заявку |
| POST | `/api/v1/social/friend-requests/{id}/accept` | Принять заявку |
| POST | `/api/v1/social/friend-requests/{id}/reject` | Отклонить заявку |
| DELETE | `/api/v1/social/friends/{id}` | Удалить дружбу |
| GET | `/api/v1/social/search` | Поиск участника с безопасными ограничениями |
| POST | `/api/v1/social/nickname` | Смена никнейма с модерацией |

Точные action names и payloads из `gorizont-social-achievements` ещё нужно извлечь; таблица — целевой REST-контракт, а не утверждение о завершённой реализации.

## 7. Уведомления, push и обращения

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/v1/notifications` | Список собственных уведомлений |
| PATCH | `/api/v1/notifications/{id}` | Отметить собственное уведомление прочитанным |
| PATCH | `/api/v1/notification-preferences` | Настройки текущего пользователя |
| POST | `/api/v1/push/subscriptions` | Зарегистрировать push subscription |
| DELETE | `/api/v1/push/subscriptions/current` | Удалить текущую подписку |
| GET | `/api/v1/notifications/stream` | Опциональный SSE поток; решение отложено |
| POST | `/api/v1/support/requests` | Создать обращение |
| GET | `/api/v1/support/requests` | Список собственных обращений |
| POST | `/api/v1/support/requests/{id}/replies` | Ответ в обращении |

Начальная реализация может использовать безопасный polling вместо SSE, чтобы снизить стоимость и сложность. Push delivery выполняется сервером, browser subscription не считается доверенным источником личности.

## 8. Администрирование

Административные маршруты должны иметь отдельные permission checks на сервере; одной проверки факта входа недостаточно. Минимальный набор:
- список участников и безопасная фильтрация;
- смена роли с проверкой полномочий;
- начисление/штраф и журналирование;
- управление режимом сайта;
- модерация никнеймов;
- сброс пароля;
- просмотр истории операций;
- управление заявками/обращениями;
- настройки уведомлений, если это административная функция.

Точные методы/поля фиксируются после построчного аудита admin Edge Functions и UI. Роли `administrator`, `creator`, `winter_test` не должны приниматься от браузера как доказательство полномочий.

## 9. Файлы и Object Storage

- Бакет аватаров переносится отдельно после dry-run инвентаризации.
- Ключ объекта формируется сервером с префиксом ID владельца.
- Разрешить только WebP и размер не более 2 MiB, пока это соответствует UX.
- Public/private доступ не менять автоматически: текущий Supabase bucket public, но запись ограничена owner policy. Перед переносом подтвердить, действительно ли публичное чтение требуется.
- Не возвращать клиенту credentials Object Storage. Предпочтительно выдавать короткоживущий presigned upload URL или принимать upload через ограниченный backend endpoint.
- Вложения обращений — отдельная инвентаризация, не считать их частью bucket аватаров без подтверждения.

## 10. Единый frontend adapter

Один модуль `api-client.js` должен владеть:
- `api.get/post/patch/delete`;
- `auth.me/login/register/logout/refresh/changePassword`;
- автоматическим получением CSRF token и добавлением `X-CSRF-Token` для изменяющих запросов;
- `credentials: "include"`;
- обработкой 401 (одна попытка refresh, защита от параллельного refresh storm);
- нормализацией ошибок и совместимостью с текущими UI ожиданиями;
- событиями `auth:changed` для модулей интерфейса.

Важно: HttpOnly cookies нельзя читать JavaScript. Нельзя пытаться восстановить старую Supabase модель, в которой скрипты напрямую читают access_token. Профиль текущего пользователя должен запрашиваться через `/auth/me`.

## 11. Статус реализации (актуализация 2026-12-20)

### Реализовано в миграционной ветке и покрыто тестами
- Auth/session prototype: регистрация, вход, refresh rotation, logout, HttpOnly cookies, CSRF, Origin, rate limits и password operations. GitHub Actions run #194 на коммите 7266f5b: 99/99 tests passed.
- Economy prototype: начисления/списания, транзакции, idempotency, игровые награды, hints и achievements events. Ранее подтверждено на изолированной YDB с synthetic fixtures; реальные данные не переносились.
- Profile API: GET profile, PATCH avatar config, WebP avatar upload handler с лимитом 2 MiB и ownership based key. Реального Object Storage bucket ещё нет, поэтому live upload не подтверждён.
- Social/support/notifications repositories: друзья, заявки, профили друзей, никнеймы, достижения, обращения, административные статусы/заметки/ответы, in-app notifications, unread count, preferences и push-subscription ownership.
- Support/social интеграция: run #21 50624117691 success на gorizont-test; run #23 50630729534 success с дополнительными проверками admin_bug_report/developer_reply push outbox и unread count у участника/администратора.
- Web Push worker: run #17 50624516860 success, 17/17 unit tests; run #6 50624516846 success на настоящей YDB с двумя синтетическими устройствами и fake push sender.

### Ещё не развёрнуто / не переведено в production
- API Gateway и Cloud Function как реальные endpoints не подтверждены/не развёрнуты; новый Yandex adapter пока не подключён ко всем действующим страницам.
- Object Storage bucket gorizont-avatars не создан/не подтверждён; реальные avatar objects не переносились.
- Частный Web Push Cloud Function и timer trigger не развёрнуты. VAPID private key не настроен в облаке; безопасный способ хранения в рамках обязательного free-tier ограничения ещё не согласован.
- Полный административный workflow списка/обработки password_reset_requests не перенесён в новый UI/API.
- Shop/orders, аватары, Web Push deployment и оставшиеся admin screens требуют отдельной миграции и end-to-end проверок. Стереограммы переведены в Yandex preview; YDB integration для них запускается отдельно.
- Full data dry-run и production cutover не выполнялись; Supabase остаётся действующей системой.

Этот документ задаёт целевую карту API, но сам по себе не означает, что любой маршрут развёрнут или что все страницы уже работают через Yandex.
