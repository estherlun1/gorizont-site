# Инвентаризация Supabase для переноса в Yandex Cloud

Дата инвентаризации: 16–18 декабря 2026 года. Источник — действующий Supabase `jrvukdqqrmfjbtskrayy`. Production-схема и рабочий сайт не изменялись.

## Текущее состояние

- PostgreSQL: 30 таблиц в схеме `public`.
- История миграций: 23 migration-записи.
- Развёрнутые Edge Functions: 20.
- Снимок агрегированных показателей на 18 декабря 2026 года: 30 таблиц `public`, 442 строки суммарно, 6 записей `auth.users`. Количество строк меняется по мере работы сайта.
- Тестовый набор справочников из шести таблиц (54 строки) перенесён в изолированную YDB `gorizont-test`; содержимое подтверждено совпадающими SHA-256 по каждой таблице.
- Рабочий сайт и production Supabase остаются основной рабочей версией. Справочники и изолированный identity-набор находятся только в `gorizont-test`; production traffic не переключался.

## Таблицы

| Область | Таблицы |
|---|---|
| Аккаунты и состав лагеря | `participants`, `staff_profiles`, `camp_sessions`, `enrollments` |
| Игры и результаты | `games`, `game_results`, `game_daily_rewards`, `game_weekly_rewards`, `game_hint_sessions`, `game_hint_uses`, `stereogram_answers` |
| Достижения | `achievements`, `participant_achievements`, `achievement_progress`, `achievement_events` |
| Валюта и магазин | `point_transactions`, `products`, `orders` |
| Социальные функции и модерация | `friend_requests`, `participant_friends`, `nickname_blocklist`, `nickname_moderation_log` |
| Обращения и уведомления | `developer_requests`, `developer_request_replies`, `notification_preferences`, `notifications`, `push_subscriptions`, `password_reset_requests` |
| Системные данные | `activity_log`, `site_access_settings` |

Всего: 30 таблиц.

## Развёрнутые Edge Functions

| Назначение | Функции |
|---|---|
| Регистрация и вход | `register-user`, `login-user`, `change-participant-password`, `request-participant-password-reset`, `admin-reset-participant-password` |
| Игры и награды | `complete-game`, `complete-daily-game`, `complete-map-hunt`, `use-game-hint` |
| Достижения и социальные функции | `gorizont-social-achievements` |
| Администрирование участников и валюты | `admin-list-participants`, `admin-award-points`, `admin-deduct-points`, `admin-list-point-transactions`, `admin-update-participant-role`, `admin-moderate-nickname`, `admin-manage-site-access` |
| Системные функции | `site-access-status`, `developer-requests`, `send-web-push` |

Всего: 20 функций.

## Критические зависимости, которые нельзя потерять

1. **Supabase Auth и внешние ключи.** `participants.id` связан с `auth.users.id`; `staff_profiles.user_id` также ссылается на `auth.users.id`. После ухода от Supabase потребуется собственная модель учётных записей, безопасное хеширование секретов и серверные сессии. Это не просто перенос таблиц.
2. **Идентификаторы участников.** 18 таблиц/связей ссылаются на `participants.id`. При миграции надо сохранить стабильные идентификаторы либо выполнить полное согласованное отображение всех ссылок.
3. **Баланс — журнал операций.** Баланс следует рассчитывать из серверного журнала `point_transactions` либо хранить как проверяемую проекцию, обновляемую атомарно вместе с записью транзакции. Клиент не должен задавать сумму баланса.
4. **Защита от повторной награды.** `game_results.idempotency_key` и таблицы daily/weekly rewards участвуют в ограничении повторных начислений. Их поведение необходимо сохранить в YDB.
5. **Атомарность.** Проверка завершения игры, лимитов, режима доступа и записи транзакции должна выполняться в согласованной транзакции YDB или через надёжный идемпотентный протокол.
6. **Права сотрудников.** Административные полномочия хранятся отдельно в `staff_profiles`; нельзя доверять роли, присланной браузером.
7. **Push и realtime.** Push subscriptions и in-app notifications потребуют отдельной реализации доставки/опроса или serverless trigger. Realtime Supabase нельзя считать автоматически перенесённым.

## Предлагаемая последовательность переноса

1. [Выполнено] Создать тестовую Serverless YDB `gorizont-test` в каталоге `default`, без production-данных. База создана через GitHub Actions; ограничение хранения — 1 ГБ, ограничение потребления — 1 RU/s; выделенная оплачиваемая пропускная способность не задавалась.
2. [Подготовлено] Зафиксировать YQL-схемы и индексы. Первый изолированный слой аккаунтов/профилей подготовлен в `database/ydb/schema/001_core_accounts.yql`; применить его через workflow `Apply YDB core schema` и проверить до добавления следующих таблиц.
3. Реализовать backend-модули: аккаунты/сессии → транзакции горизонтиков → игровые награды → достижения → административные операции.
4. Создать тестовые Cloud Functions и API Gateway.
5. Пройти автоматические тесты на сценариях входа, повторного завершения игры, награды, штрафа, достижения и запрета доступа.
6. Только после этого обсуждать экспорт данных и переключение фронтенда.

## Статус тестового переноса

| Таблица | Supabase | YDB `gorizont-test` | Проверка содержимого |
|---|---:|---:|---|
| `camp_sessions` | 0 | 0 | SHA-256 совпал |
| `games` | 11 | 11 | SHA-256 совпал |
| `achievements` | 31 | 31 | SHA-256 совпал |
| `products` | 0 | 0 | SHA-256 совпал |
| `nickname_blocklist` | 11 | 11 | SHA-256 совпал |
| `site_access_settings` | 1 | 1 | SHA-256 совпал |
| **Итого** | **54** | **54** | **Все шесть совпали** |

Подтверждение выполнено GitHub Actions workflow `Verify catalog transfer content hashes` (запуск 18 декабря 2026 года): https://github.com/estherlun1/gorizont-site/actions/runs/50251110033. Сравнение проводится после нормализации UUID, дат, временных меток и JSON; сами значения строк не выводятся в workflow logs и не публикуются как артефакт.

## Тестовый перенос справочников и identity

### Справочники

| Таблица | Supabase | YDB `gorizont-test` | Проверка содержимого |
|---|---:|---:|---|
| `camp_sessions` | 0 | 0 | SHA-256 совпал |
| `games` | 11 | 11 | SHA-256 совпал |
| `achievements` | 31 | 31 | SHA-256 совпал |
| `products` | 0 | 0 | SHA-256 совпал |
| `nickname_blocklist` | 11 | 11 | SHA-256 совпал |
| `site_access_settings` | 1 | 1 | SHA-256 совпал |
| **Итого** | **54** | **54** | **Все шесть совпали** |

Подтверждение: [catalog hash verification run 50251110033](https://github.com/estherlun1/gorizont-site/actions/runs/50251110033).

### Учётные записи и профили

| Таблица YDB | Импортировано | Проверка |
|---|---:|---|
| `accounts` | 6 | Содержимое совпало |
| `participants` | 5 | Содержимое совпало |
| `staff_profiles` | 3 | Содержимое совпало |
| `auth_identity_keys` | 11 | Содержимое совпало |
| `auth_sessions` | 0 | Сессии намеренно не переносились |

Импорт подтверждён: [identity import run 50255555360](https://github.com/estherlun1/gorizont-site/actions/runs/50255555360). UUID всех шести аккаунтов сохранены. Шесть bcrypt-хешей переданы как бинарные значения YDB и совпали с источником по read-back checksum. Email, Auth metadata, recovery/confirmation tokens и старые сессии не переносились. CI-логи содержат только агрегированные количества и статус проверки, без личных данных и хешей.

## Граница текущего этапа

В изолированной YDB `gorizont-test` находятся 54 строки справочников и identity-набор из 6 аккаунтов, 5 профилей участников, 3 профилей сотрудников и 11 ключей username/nickname. Эти данные не используются рабочим сайтом. Production Supabase, Edge Functions, frontend и traffic routing не менялись.

Следующий блок — балансы и журнал `point_transactions`, игровые результаты и награды, достижения, социальные связи и уведомления. Для него нужно сохранить participant UUID, идемпотентность, порядок транзакций и атомарность начислений. Перед каждым импортом обязательны пустая/ожидаемая целевая проверка, read-back checksum и отсутствие вывода строк/PII в GitHub Actions.
