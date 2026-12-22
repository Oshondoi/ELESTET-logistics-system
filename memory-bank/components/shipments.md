# Shipments Component Area

## Удаление поставки сотрудником — 22.12.2026

Удаление поставки в логистике — мягкое: `archive_trip_line` ставит `deleted_at`. Восстановление — `restore_trip_line`.

Сотрудник с назначенной ролью хранится в `account_members` как `viewer`. Старая функция пускала только `owner`, `admin`, `manager` и `operator`, поэтому включённое право «Удаление поставок в любом статусе» у такого сотрудника не действовало, а экран показывал «Unknown error».

Текущее правило одно и для удаления, и для восстановления. `owner`, `admin` и `implementation` могут всегда. `manager` и `operator` сохраняют прежний доступ. Остальной сотрудник может, только если у его ролей есть `shipments_manage`. Если статус поставки не «Формируется», нужно ещё `shipments_delete_any`. Нет права — русский текст «Нет права удалить эту поставку» или «Нет права восстановить эту поставку». Сырой английский ответ пользователю не показывать.

Патч `supabase/patch_archive_trip_line_role_permission.sql` в этой работе применялся к production. Код экрана лежит на `origin/main` с `30b6719`. В этой записи живая функция заново не перечитывалась.

## Номер рейса — 21.12.2026

Черновика рейса нет. На экране рейс всегда пишется «Рейс» и номер. Номер — английская `A` и число: `A1`, `A2`, дальше до `A9999`, затем `B1`.

Новый рейс сразу получает следующий свободный номер аккаунта и статус «Формируется». Номер выдаёт `next_trip_number` внутри `create_trip`. Статус «Отправлен» номер не выдаёт и уже выданный номер не меняет.

Уже выданные номера остаются. Рейсы, у которых номера не было, получили следующие свободные номера по первоначальному `created_at`, при равной дате по `id`. Колонка `draft_number` снята. `trips.trip_number` обязателен и уникален внутри аккаунта.

SQL — `supabase/patch_trip_number_on_create.sql`, применён в production 21.12.2026. После применения: 32 рейса, все с номером, рейсов без номера нет, дублей номера в одном аккаунте нет. Экран на `origin/main` и на `elestet.net` с `ee506fa`.

## 07.11.2026 — даты и журнал

- `LogisticsDateText`: ручная дата (`date_manual`) — оранжевая плашка, дата статуса и дата WB — синяя. WB-даты только для чтения.
- Журнал открывается кнопкой «Журнал». Запись идёт из `useAppData` через `logisticsActivityHelpers` после успешного сохранения. Прямые правки в БД в журнал не попадают.

## Purpose
Handles the main business workflow: viewing and creating shipments.

## Main Files
- `src/pages/ShipmentsPage.tsx`
- `src/components/trips/TripTable.tsx`
- `src/services/shipmentService.ts`

## Свернуть / Развернуть список (кнопка в тулбаре)

Иконка: двойные шевроны ↑ (свернуть) / ↓ (развернуть). Расположена в строке поиска/фильтров, первая кнопка.

**Состояние (ShipmentsPage):**
```ts
const [expandAllTrips, setExpandAllTrips] = useState(() => localStorage.getItem(lsKey('elestet-expand-all')) === 'true')
const [collapseSignal, setCollapseSignal] = useState(0)           // счётчик для форс-схлопывания
const [anyTripExpanded, setAnyTripExpanded] = useState(false)     // true если хоть один рейс раскрыт
```

**Логика кнопки:**
- `anyTripExpanded=true` → закрыть все: `setExpandAllTrips(false)` + `setCollapseSignal(n+1)` + `localStorage='false'`
- `anyTripExpanded=false` → открыть все: `setExpandAllTrips(true)` + `localStorage='true'`
- `collapseSignal` нужен, т.к. если `expandAll` уже `false`, его изменение не вызовет реакцию в TripTable

**TripTable пропсы:**
```tsx
expandAll={expandAllTrips || searchQuery.trim().length > 0}
collapseAllSignal={collapseSignal}
onExpandedCountChange={(count) => { setAnyTripExpanded(count > 0); if (count === 0) setExpandAllTrips(false) }}
```
При активном поиске рейсы авто-разворачиваются (чтобы поставки были видны).

**Стиль кнопки:** `!h-10 !w-10 !rounded-2xl !px-0`, синий фон `!bg-[#E3EAF6]` когда `anyTripExpanded=true`.

## Настройки тулбара — привязка к пользователю

Все localStorage-ключи содержат суффикс `userId`:
```ts
const lsKey = (k: string) => userId ? `${k}-${userId}` : k
```
Ключи: `elestet-expand-all`, `elestet-hover-add-mode`, `elestet-logistics-show-supplier`.
UserId передаётся через prop `userId?: string` из App.tsx (`session?.user?.id`).
Это позволяет каждому пользователю хранить свои настройки в одной компании.

## Режим фокуса

**Функция:** скрывает сайдбар и топбар — контент занимает весь экран (100% ширины и высоты).

**Реализация:**
- Класс `elestet-focus-mode` добавляется к `document.body`
- CSS в `styles.css`:
  ```css
  body.elestet-focus-mode aside,
  body.elestet-focus-mode main > div:first-child { display: none; }
  ```
- **Хранение:** `sessionStorage('elestet-focus-mode')` — переживает F5, но не навигацию по SPA и не закрытие вкладки
- **Защита от F5:** `beforeunload` ставит флаг `elestet-focus-mode-reloading`; cleanup в `useEffect([], [])` проверяет флаг — если есть, оставляет ключ (перезагрузка), если нет — удаляет (уход со страницы)
- **Старая логика** (затемнение соседних рейсов в TripTable) — удалена. `focusMode` не передаётся в `<TripTable>`.

## Поиск по поставкам

**Поле:** ширина `min-w-[400px]`, иконка лупы слева, кнопка ✕ для сброса, стиль идентичен ProductsPage (серый фон → белый + синяя обводка при фокусе).

**Что ищет** (`filteredTrips` через `useMemo`):
- Рейс: `trip_number`, `carrier`
- Поставка: `store.name`, `store.supplier_full`, `store.store_code`, `destination_warehouse`, `shipment_number`, `wb_supply_id`

**Логика фильтрации:**
- Если совпадение по рейсу/перевозчику → весь рейс со всеми строками
- Если совпадение только по поставке → рейс остаётся, но показываются только matching строки внутри

```ts
const filteredTrips = useMemo(() => {
  if (!q) return trips
  const matchesLine = (line) => ...
  const tripMatches = (trip) => trip.trip_number?.includes(q) || trip.carrier.includes(q)
  return trips
    .filter((trip) => tripMatches(trip) || trip.lines.some(matchesLine))
    .map((trip) => tripMatches(trip) ? trip : { ...trip, lines: trip.lines.filter(matchesLine) })
}, [trips, searchQuery])
```

## Current UX
- flat page header via top bar title
- compact action bar with search/filter/sort placeholders and create action
- summary cards
- dense shipments table
- modal for creation
- tracking preview shown before save

## Critical Business Logic
- shipment belongs to one account and one store
- next `tracking_number` is computed inside the chosen store scope
- displayed `tracking_code` uses format `TRK-{number}`
- if status is `Прибыл` and date absent, current date is auto-filled
- status history entry is created during creation flow

## Current Limitation
Frontend preview logic mirrors DB logic, but should not be treated as ultimate source of truth. Real source of truth must move to Supabase.

## Future Safe Evolution
- create shipment through Supabase RPC
- load shipments through joined reads
- expose shipment status history in a details drawer/page
- turn visual search/filter controls into real query controls
