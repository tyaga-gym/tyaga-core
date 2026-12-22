# `@tyaga-app/core`

Ядро доменной логики, общих контрактов, каталога упражнений и SQL-миграций D1/SQLite для экосистемы Тяга.

## Состав
- `src/domain/` — чистая доменная логика (DUP v2/v3, биомеханика, `BiomechanicalVerifier` `INV-01..INV-15`, питание, импорт/экспорт).
- `src/lib/` — базовые типы, календарь, каталог, `RestAction`, `EnergyStatus`, модель тренировки.
- `src/data/`, `data/` — компактный каталог упражнений и анатомические данные.
- `db/schema.ts`, `drizzle/` — схема и миграции SQLite/D1 (включая `0019_runtime_ddl_cleanup.sql`, убирающую runtime DDL из обработчиков API).

## Проверки
```bash
npm ci
npm run check:migrations
npm run lint
npm run typecheck
npm run typecheck:tests
npm run check:deps
npm test
```
