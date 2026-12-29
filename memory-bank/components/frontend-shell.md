# Frontend Shell

## Красные предупреждения и имя устройства — 29.12.2026

Код лежит только в локальном рабочем дереве. На `origin/main` его нет.

Счётчик уведомлений на колокольчике красный, `bg-red-500`.

Предупреждение «Пробный период истекает через …» красное: фон `bg-red-50`, текст `text-red-700`, кнопка «Выбрать тариф» `bg-red-500`. Владелец поставил этот цвет, чтобы посмотреть, бросается ли он в глаза. Предупреждения режима продления и истёкшего периода не менялись.

Имя устройства спрашивается один раз после входа с подтверждённой почтой и переименовывается в профиле. Правила: `memory-bank/components/intake-requests.md`, подраздел «Имя устройства».

## Адреса вкладок и память возврата — 21.12.2026

Источник истины открытого раздела — адрес. Пока человек на странице, путь не подменяется памятью. Клик по вкладке или подвкладке меняет путь. Обновление страницы и прямая ссылка открывают тот же раздел. Уход со страницы записывает полный текущий путь. Фильтр, раскрытая строка, источник трансграна FBO / FBS / «Операции» и вкладки модалки настроек фулфилмента «Общие» / «Пайплайн» в путь не входят.

Первый заход и прямой заход на основной адрес открывают начало страницы и перезаписывают память этой страницы. Возврат из меню срабатывает только когда текущий путь принадлежит другой странице: тогда открывается последний полный путь из `localStorage` `elestet-page-paths`. Прямой вложенный адрес не заменяется памятью и сам становится новым последним путём. Старый `elestet-stickers-path` читается только если нового пути стикеров ещё нет, и при записи пути стикеров обновляется вместе с общей памятью. Адреса `/request-invite`, `/my-requests` и `/client-request` память страниц не переписывает.

Клик по FBS «Новые» пишет `/fbs`. Адрес `/fbs/pending` тоже открывает «Новые». Клик по сводной фин-отчёта пишет `/finance-report`. Адреса `/finance-report/weekly` и `/finance-report/weekly/summary` тоже открывают сводную. В ролях хвост `customers` открывает внутреннюю вкладку заказчиков `services`. Закрытие партии фулфилмента ведёт на `/fulfillment/batches`. Пока адрес уже список, открытая карточка партии не записывает адрес партии обратно, иначе крестик снова открывает ту же партию. Удаление открытой партии тоже возвращает `/fulfillment/batches`. Первая запись этапа с голого адреса партии заменяет историю, следующие этапы добавляют запись. Смена магазина на странице продвижения возвращает `/promotion`. Несохранённое обсуждение ТЗ сначала спрашивает подтверждение и только потом меняет адрес.

Главная: `/` и `/home` — «Основной»; `/home/production`, `/home/fulfillment`, `/home/transport`, `/home/wb`. `/fulfillment` — страница фулфилмента.

Стикеры: `/stickers`, `/stickers/import`, `/stickers/bundles`, `/stickers/constructor`, `/stickers/kiz`, `/stickers/kiz/products`, `/stickers/kiz/codes`, `/stickers/kiz/operations`, `/stickers/kiz/transgran`, `/stickers/guide`.

Документ трансграна: канонический адрес `/stickers/kiz/transgran/C-n/DT-n`. `C-n` — короткий номер компании, `DT-n` — номер документа внутри этой компании. Один и тот же `DT-n` у разных компаний — разные документы. Старые адреса `/stickers/kiz/transgran/DT-n` и UUID ещё открываются и переписываются на `C-n/DT-n`. Если `C-n` указывает на другую компанию человека, приложение переключается на неё. Пока компания в адресе не совпадает с открытой, документ текущей компании с тем же `DT-n` не открывается. Этот адрес лежит на `origin/main` с `b4a9b6e`. На `3734b4b` документ ещё писался как `/stickers/kiz/transgran/DT-n`.

FBS: `/fbs` — заказы «Новые»; статусы `/fbs/pending`, `/fbs/assembling`, `/fbs/delivering`, `/fbs/completed`, `/fbs/cancelled`, `/fbs/archive`; `/fbs/stocks`, `/fbs/report`; для суперадмина `/fbs/info` и `/fbs/guide`.

Фулфилмент: `/fulfillment` и `/fulfillment/batches` — партии; `/fulfillment/requests`, `/fulfillment/workshop`; партия `/fulfillment/C-n/P-m`; этапы `reception`, `reception/declared`, `reception/actual`, `otk`, `packaging`, `marking`, `packing`, `logistics`.

Роли: `/roles`; `/roles/outsource` и `/roles/outsource/partners` — исполнители; `/roles/outsource/customers` — заказчики; `/roles/outsource/invites` и `/roles/outsource/invites/incoming` — входящие; `/roles/outsource/invites/outgoing` — исходящие.

Фин-отчёт: `/finance-report/dashboard`; `/finance-report` и `/finance-report/weekly` — отчёт, сводная; виды `/finance-report/weekly/summary`, `article`, `detail`, `barcode`.

Счета: `/invoices`, `/invoices/payroll`, `/invoices/earned`, счёт `/invoices/C-n/I-m`.

Продвижение: `/promotion`, `/promotion/{id кампании}`, кластеры `all`, `active`, `inactive`, `custom`.

Один уровень: `/products` и `/products/defects`; `/directories`, `/directories/work`, `/directories/consumables`, `/directories/currencies`; `/reviews`, `/reviews/answered`, `/reviews/templates`, `/reviews/test`; `/admin` и хвосты `subscriptions`, `access`, `team`, `plans`, `scanners`, `request-links`, `implementation`, `payment`, `calendar-billing`, `mail-queue`, `domains`; `/tz-prompts`, `/tz-prompts/prompts`, `/tz-prompts/discussions`. Недвижимость уже была: `/propertie`, `/propertie/base`, `/propertie/buyers`.

Без вкладок в адресе: `/calendar`, `/shipments`, `/wms`, `/stores`, `/subscription`, `/glossary`, `/diary`, `/payment/result`.

Код — `src/lib/appRoute.ts`, `src/lib/stickersRoute.ts`, `src/App.tsx`. Адреса вкладок и память возврата лежат на `origin/main` с `3734b4b`. Адрес документа с компанией лежит на `origin/main` с `b4a9b6e`. Закрытие партии без возврата её адреса лежит на `origin/main` с `6e5a1ba`. Текущий коммит и бандл сайта — верх `memory-bank/activeContext.md`.

## Home dashboards — 21.12.2026

- `/` remains an entry to the dashboards. The home root is now `/home`. Main tabs: «Основной», «Производство», «Фулфилмент», «Перевозка», «WB данные». The previous home cards sit in «Основной». The «В пути» card reads trip lines with status «В пути». Icon rule: `memory-bank/components/elestet-design.md`. Tab paths are in the section above.

## Request window — 23.12.2026

- The fulfillment requests tab opens editor `RequestWindowVariants` at 99vw by 99vh. Creation is a separate first window. Rules: `memory-bank/components/intake-requests.md`, section «Окно заявки — 23.12.2026». Header, list icons and the order-number column are on `origin/main` from `26e61bf`. Shared draft editing, request archive and reopen repair are on `origin/main` from `4af2713`. Later the same day the incoming window, service type, per-company `R-N`, and self-order store reuse were decided. Those rules are in the same file, section «Входящая заявка, тип услуги и номер компании». Their database patches are in production. Their screen is on `origin/main` from `5e01722`. The live site was not rechecked after that push.

## Request workflow update — 30.09.2026

- Local request UI adds rejected-request reassignment, single-device correction drafts and flush-on-close. Intake catalog now searches actual selected-store products; HID/barcode entry and the camera/serial paths remain available.
- Invite password recovery uses an email OTP with `shouldCreateUser:false`, then changes the password of that same Auth account. SMTP remains an external deployment blocker; do not equate the mocked browser test with real email delivery.
- Party history defaults to `ConfirmedStepHistory` (confirmed snapshots); the pre-v42 row log remains available separately. Completed steps require explicit correction mode. Disabled steps stay hidden and future steps cannot be toggled via the progress bar.
- `tests/request-workflow.browser.mjs` passed with intercepted API responses. New frontend has not been published; current discussion is revision 67.

## Purpose
Defines the application frame:
- top header
- left sidebar
- main content switching
- creation modals mounting point

## Main File
- `src/App.tsx`

## Current Behavior
- React Router paths coexist with local active-page state; new request paths must not be redirected by general page synchronization.
- Sidebar switches among the application's current operational pages; it is not limited to `shipments` and `stores`.
- Main shell controls page selection and some modal mounting; request creation/editing belongs to the fulfillment panel.
- Local request routes: `/request-invite/:token` for the public link, `/my-requests` for independent pre-company reserves, and `/client-request` for the limited client mode. `App.tsx` holds pending-invite navigation across Auth/account loading. These local changes are not yet published to `elestet.net` (30.09.2026).
- layout includes:
  - left brand/sidebar area
  - company switcher block
  - flat top bar with current page title
  - content area with page-level action bars

## Page spacing rule (09.08.2026)
- The App content wrapper owns outer padding and vertical scrolling.
- Page roots should normally use layout gaps only, not duplicate `px-6/pt-*` and full-page `overflow-y-auto`.
- `/tz-prompts` was aligned with Diary/Admin/Finance by removing its duplicate page padding and nested scroll.
- 23.12.2026: the minimum height of an ordinary page is the visible page area. If the children are taller than the screen, the parent grows with them. The page slot uses `min-h-full flex-[1_0_auto]`. `flex-1` is not used here, because it locks the page to the screen. Home, finance, stickers, calendar and properties keep `min-h-0 flex-1`, because they scroll inside themselves. This rule is on `origin/main` from `691bcf8`.
- С 11.11.2026 страница «Стикеры» сама без внешнего padding, чтобы лист доходил до постоянной прокрутки. Календарь и остальные страницы свои отступы сохраняют. Каркас вкладок и отступы: `memory-bank/components/elestet-design.md`.

## Why It Matters
This shell is the UX backbone. If it becomes bloated or presentation-heavy, the app stops feeling like an operations system.

## Responsive sidebar rule (31.08.2026)

- Desktop keeps the left sidebar and allows the user to collapse it to an icon rail.
- Collapsed desktop mode shows `E`, navigation icons, and the bold short company ID (`C-{short_id}`).
- Desktop collapse has exactly one width owner: the explicit desktop wrapper in `App`. The inner `Sidebar` is always `width: 100%` and must not run a second width transition. The wrapper uses layout containment and `will-change: width`; labels animate only opacity/offset. Logo, company area, navigation rows, and footer actions keep identical heights in both states, so no block may jump or shrink vertically.
- Keep desktop navigation/footer rows at the original compact `34px`; mobile drawer rows stay `40px` for touch. Increasing desktop rows can force an internal scrollbar and make active buttons look narrower.
- Desktop labels stay mounted, use `white-space: nowrap`, are clipped by their containers, fade out before closing, and fade in only after the rail has opened far enough. Do not conditionally mount labels during the width transition.
- The collapse preference is persisted in local storage.
- Mobile hides the sidebar completely; a hamburger in the top bar opens it as an overlay drawer.
- The mobile drawer uses an opaque white background, `min(88vw, 340px)` width, and a compact logo/company header; page content must never show through the drawer surface.
- Page content uses the full available width whenever the sidebar is hidden or collapsed.

## Mobile dashboard rule (31.08.2026)

- Summary cards use a compact two-column grid on phones and return to four columns on wide desktop screens.
- Dashboard hints must be operational user-facing text. Database constraints, column names, and implementation notes never belong in dashboard cards.
- When there are no shipments, the dashboard says so instead of presenting a misleading next tracking number.

## Rules For Future Changes
- keep layout compact
- preserve the desktop sidebar and its collapsed mode
- avoid reintroducing giant page hero headers
- keep top bar flat, not card-like
- preserve the existing routing and visual shell when adding a page
