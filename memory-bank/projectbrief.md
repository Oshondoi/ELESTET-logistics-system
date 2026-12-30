# Project Brief

## Project
`ELESTET` is an MVP web application for managing logistics shipments to Wildberries.

## Primary Goal
Build a clean, extensible SaaS-style operations panel for shipment tracking and store management, with Supabase as the backend and React + Vite as the frontend.

## Scope of Current MVP
- Multi-account SaaS data model
- Supabase Auth flow
- Company creation and selection
- Russian-language business UI
- Shipments list page
- Shipment creation modal
- Stores page
- Store creation modal
- Supabase-ready SQL schema
- Strict Supabase-backed runtime for reads/writes
- Fulfillment batches with reception, QA, packaging, labeling, boxes and logistics stages
- Workshop collection on its own fulfillment tab: company number `G`, scan into a chosen box, whole free boxes only into a supply. Rules: `memory-bank/components/workshop-collection.md`
- FBS order cache/sync with WB, supply grouping, stickers, picking lists and order transfers
- WMS Lite: warehouses, configurable one/two-sided racks, pallet positions, visual box slots, QR-addressed physical boxes and their contents
- Weekly WB finance report for every account: `memory-bank/components/finance-report.md`
- Internal superadmin tools: diary, glossary, administration, versioned architectural discussions, prompts and tasks

## Client intake requests — current boundary

- A request `R` and a fulfillment batch `P` are separate entities. Explicit initial Save creates `R` for an existing company; confirming its recorded goods creates one lasting `P` per store, before the executor accepts the request. Reception later records `Принято` without replacing the request's `Заявлено`.
- A `P` can continue through multiple company-owned stages without receiving another `P-N`. Self-orders use one company stage. Loose goods and goods already distributed into boxes are supported input modes.
- v41/v42 SQL is applied to production; confirmed step versions, rejection/reassignment, correction leases and notifications passed SQL regression tests. The local frontend passed mocked browser tests. Missing custom SMTP/Send Email Hook blocks real customer email delivery; hardware testing and frontend publication remain. Current rules and remaining work are in `memory-bank/components/intake-requests.md`; older wording is historical.

## Current operational rule — FBS
- FBS order is the child unit for selection, printing and movement between supplies.
- WB supply is the parent unit for transfer to delivery.
- Product variant identity prefers WB barcode/SKU; `nmId` alone is not unique across sizes.
- Unknown size remains visibly unknown instead of being guessed.
- С 30.12.2026 режим «Быстрая печать» сам выбирает самый старый свободный FBS-заказ по баркоду. Правила: `memory-bank/components/fbs-orders.md`.
- При аппаратном сканировании КИЗ сервис обязан получить исходную GS1-последовательность без потери управляющих символов. Внутренний ASCII Group Separator — байт `0x1D`/символ `\u001d` — является частью КИЗ и сохраняется на своём месте до отправки в WB.
- Для точной модели сканера, официально поддерживающей USB-COM, основной путь маркировки — COM через Web Serial с параметрами из её профиля. Клавиатурный USB-HID остаётся fallback только при отдельно подтверждённой для этой модели передаче GS.

## Current operational rule — FBO/FBW box identity

- ELESTET является источником истины по составу физических коробов. Новая FBO/FBW-поставка WB рассматривается как пустая; содержимое из WB не используется для построения внутренних коробов.
- У каждого физического короба сохраняются собственный системный ШК и, после отдельного импорта, полная пара кодов WB: `ШК короба` и `ШК короба для печати в стороннем сервисе`.
- Пока нет иного официального ответа WB, соответствие определяется порядком заполненных пар в однолистном Excel WB: первая пара относится к коробу №1, вторая — к №2 и далее; полностью пустые строки пропускаются. Порядок package codes из API не является идентичностью короба и не может назначать WB ШК.
- Импорт применяется только при точном совпадении полного набора коробов. Никаких частичных привязок. Удаление и повторное создание того же номера короба возвращает сохранённые системный и WB ШК из registry.
- Подробная каноническая спецификация: `memory-bank/components/wb-excel-export.md`.

## Current operational rule — WMS
- A WMS zone is a complete rack: columns are pallet positions, rows are tiers; a new rack starts with three tiers by default.
- A rack has one or two physical sides, named `Сторона 1` and `Сторона 2` by default. Their stable WMS codes are `F1` and `F2`; `S` remains reserved for fulfillment supplies. Each side has one shared box-slot geometry; the default is `2 × 4 = 8` slots per pallet position.
- A physical box keeps one stable barcode/QR identity. Moving or swapping it changes only its address, never its barcode or contents.
- An occupied structure cannot be silently shrunk or deleted. Conflicting addresses and a third rack side are blocked by the database.
- WMS addresses only existing fulfillment boxes. Free/occupied are derived; disabled is the only manual pallet-position state.
- Warehouse operations include multi-location search, unaddressed queue, atomic supply placement, immutable movement history and integrated inventory.
- С 30.12.2026 у склада есть отдельный общий остаток по баркоду. Правила: `memory-bank/components/wms.md`.
- Logistics status `Отгружен` releases WMS addresses after explicit UI confirmation without deleting accepted boxes or their contents.

## Required Business Entities
- `auth.users`
- `profiles`
- `accounts`
- `account_members`
- `stores`
- `shipments`
- `shipment_status_history`
- `wms_warehouses`
- `wms_zones`
- `wms_zone_sides`
- `wms_cells`
- `wms_cell_items`
- `wms_box_contents`

## Core Business Rules
- One user can belong to multiple accounts
- One account can contain multiple stores
- Each store belongs to exactly one account
- Each shipment belongs to exactly one account and one store
- Shipment status changes must be written to history
- `tracking_number` increments only within a store
- `tracking_code` format is `TRK-{number}`
- `store_code` format is `A4821` style: 1 uppercase letter + 4 digits
- `store_code` must be unique globally
- `arrival_date` is auto-filled when status becomes `Прибыл`, but remains editable
- Physical delete is not the main UX path; schema should remain safe and relationally correct

## Product Direction
The product should feel like a practical operations system, not a marketing landing page. Dense, readable, and efficient UI is preferred over decorative layout.

## Change Discipline
- Work strictly to the user's task and the stated acceptance criteria
- Do not change unrelated business logic, UI behavior, copy, layout, or visual style unless the task explicitly asks for it
- Prefer the smallest safe fix that solves the requested problem
- Avoid opportunistic refactors and side improvements during focused bugfix or UI tasks
- A valid task result must not regress adjacent screens, forms, shared UI primitives, or existing flows
- If a requested fix truly requires touching nearby areas, keep the blast radius minimal and explicit
- Default project rule: preserve already working behavior and do not touch adjacent screens, entities, or styles unless the current task explicitly requires it

## Безопасность проекта (задача — «задача о безопасности проекта»)

### GitHub — публичный репозиторий
- Vercel бесплатный тариф требует публичного репо — всё видно всем
- Защита от использования кода: добавить файл `LICENSE` (Commons Clause поверх MIT или проприетарная «All Rights Reserved») — юридический барьер, технически не останавливает
- Альтернатива без публичного репо: Vercel Pro ($20/мес) или деплой через `vercel deploy` из CLI без GitHub

### Supabase — база данных
- **Anon key** в коде — нормально, он публичный по дизайну. Опасен только если RLS отключён
- **Service role key** — НИКОГДА в фронтенд-код. Только в серверные edge functions / .env сервера. Если попал в публичный репо — немедленно ротировать в дашборде Supabase
- **RLS (Row Level Security)** — главная защита. Пока политики правильные — данные чужих аккаунтов закрыты
- **Откат назад**: Supabase Pro ($25/мес) = PITR (Point-in-time recovery, до 7 дней). Бесплатный = ежедневные бэкапы, только через поддержку
- **Снапшот БД**: `supabase db dump` (CLI) или pg_dump через дашборд → один SQL-файл структуры + данных

### Приоритеты (в порядке важности)
1. Убедиться что `service_role` key нигде нет в коде/репо — критично
2. `sourcemap: false` в `vite.config.ts` — ✅ сделано. Без этого любой видит исходный TypeScript через DevTools
3. Добавить `LICENSE` файл — минимальная правовая защита кода
4. Supabase Pro — если данные клиентов критически важны (PITR)

## Счёт клиенту — InvoicesPage (10.05.2026)
Страница `/invoices` — выставление счётов клиентам на основе данных FulfillmentBatch.

### Список счётов
- Колонки: ID (`I-N`), Партия (`P-N` + название), Магазин, Статус (иконка+текст), Создана, Принято, ОТК, Маркировка, Коробов, Сумма
- Статус-иконки: `done` = зелёная галочка, `active` = оранжевые часы, `cancelled` = серый крестик
- **Share-кнопка в колонке ID**: рядом с `I-N` — иконка граф-шаринга; createPortal-попап с Telegram/WhatsApp/Копировать ссылку; открывается вверх/вниз автоматически; закрывается click-outside; зелёная птичка 2сек при копировании
- Поиск по I-N, P-N, числу, названию, магазину

### Модальное окно счёта (InvoiceModal)
- Полноэкранное (`fixed inset-0`, `h-full w-full flex-col`)
- Шапка: `I-N` бэдж, статус, название партии, магазин+дата; кнопка Share (TG/WA dropdown) + закрыть
- Тело: `grid-cols-2` — карточка Фулфилмент и карточка Логистика
- **Обе карточки одинаковы**: заголовок + итого в шапке, таблица УСЛУГА/ЦЕНА/КОЛ-ВО/СУММА, `rounded-3xl border border-slate-200`
- **Фулфилмент**: Приёмка (`stage=reception`), ОТК+Маркировка (`buildWorkLines`, tariffMap keyed by UUID!), Формирование коробов (`stage=packing`, qty из `fetchSupplies`)
- **Логистика**: таблица тарифов (TBD), ниже через `border-t` — метаданные рейса (Рейс, Перевозчик, Даты, Поставка, Склад)
- Футер: «Итого к оплате» = `fulfillmentSubtotal + logisticsSubtotal`

### КРИТИЧНО — tariffMap
`tariffMap` = `Record<string, FulfillmentWorkTariff>` keyed by **`t.id` (UUID)** — НЕ name!  
Приёмка/Packing: `Object.values(tariffMap).find(x => x.stage === 'reception'/'packing')`

### URL-роутинг счётов
- Схема: `/invoices/C-{accountShortId}/I-{batch.short_id}`
- `App.tsx` парсит URL при старте, переключает аккаунт, передаёт `initialInvoiceShortId`
- Guard: `useEffect([activePage])` не сбрасывает URL если путь уже `/invoices/...`

## Non-Goals For Current Stage
- Production-grade role UI
- Detailed analytics
- Complex filters and reporting
- Shipment detail page
- Realtime updates
