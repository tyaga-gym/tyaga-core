# `@tyaga-app/core`

Ядро доменной логики, общих контрактов, каталога упражнений и SQL-миграций D1/SQLite для полирепо-экосистемы `@tyaga-app`.

## Роль в архитектуре
- **Авторитетный верификатор биомеханики:** `BiomechanicalVerifier` (`INV-01..INV-15`) в `src/domain/` остаётся единственным источником истины в приложении.
- **Опциональный sidecar:** `tyaga-verified-core` (Rust wire-v1 worker + Go HTTP-shim) вызывается только из `tyaga-api` в наблюдательном режиме `VERIFIER_MODE=off|shadow` и не подменяет доменные расчёты `@tyaga-app/core`.

## Состав
- `src/domain/` — чистая доменная логика (DUP v2/v3, биомеханика, `BiomechanicalVerifier` `INV-01..INV-15`, питание, импорт/экспорт).
- `src/lib/` — базовые типы, календарь, каталог, `RestAction`, `EnergyStatus`, модель тренировки.
- `src/data/`, `data/` — компактный каталог упражнений, [локализация](data/localization/README.md) и [снимки wger](data/wger/README.md).
- `db/schema.ts`, `drizzle/` — схема и миграции SQLite/D1 (включая `0019_runtime_ddl_cleanup.sql`, убирающую runtime DDL из обработчиков API).

## Экосистема `@tyaga-app`
| Репозиторий | Задача |
| --- | --- |
| `tyaga-core` | Доменная логика, типы, каталог, миграции БД (этот репо) |
| `tyaga-api` | Cloudflare Workers API, D1, Durable Objects, shadow-клиент к sidecar |
| `tyaga-app` | React 19 PWA + Android Capacitor 8 клиент |
| `tyaga-verified-core` | Rust wire-v1 worker (`rust-v1`) + fail-closed Go HTTP-shim |
| `tyaga-dev` | Локальная оркестрация (`docker-compose.yml`, `Makefile`, скрипты bootstrap/verify/publish) |
| `.github` | Профиль организации, reusable CI workflows, шаблоны и `SECURITY.md` |

## Проверки
```bash
npm ci
npm run check:migrations
npm run check:deps
npm run lint
npm run typecheck
npm run typecheck:tests
npm test
npm run build
```

Локально зависимые репозитории (`tyaga-api`, `tyaga-app`) подключают пакет через `file:../tyaga-core`; reusable workflows в `tyaga-gym/.github` делают checkout соседнего репо (для приватных репо задайте org-секрет `ORG_READ_TOKEN`).

## Лицензия
Код и собственные метаданные распространяются по **MIT + NO CLAUDE License (`MITNC-1.0`)** — см. [`LICENSE`](LICENSE). Сторонние материалы и каталог `wger` сохраняют исходные лицензии, перечисленные в [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
