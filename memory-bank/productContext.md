# Product Context

## Why This Project Exists
The product is being created to manage logistics operations for shipments going to Wildberries. The user needs a compact web interface to register stores, create shipments, track statuses, and later add account-based collaboration and authorization.

## Problems It Solves
- Shipment tracking is currently not systematized in a structured SaaS product
- Store-specific tracking sequences are easy to break without explicit system logic
- Operators need a clean interface in Russian for everyday work
- Data model must be safe for future multi-company operation
- FBS operators need to group, print, move and pick large numbers of WB orders without repeating work in the WB cabinet
- Fulfillment operators need reliable box contents and WB-compatible Excel exports
- Warehouse operators need a visual model of real racks, pallet positions and box places so a scanned physical box can be found or moved without losing its identity
- The service owner needs a persistent compact task list beside long-form technical prompts

## FBS operator UX
- «На сборке» is supply-first: expand a supply to work with its orders.
- One order can be printed or moved; several can be selected for the same actions and a picking list.
- Delivery transfer belongs to the whole supply, preventing partial accidental shipment.
- Product row must answer: what product, which seller article, which size, which barcode, and where it lies.
- Missing variant data is an explicit warning with a synchronization action.
- Выбор сканера организован как `бренд → точная модель`; настройки открываются отдельно у модели и не засоряют список оборудования.
- Результатом сканирования маркировки считается не визуально похожий текст, а корректная исходная последовательность КИЗ со всеми значимыми символами GS1, включая невидимый ASCII GS (`0x1D`). Раскладка клавиатуры не должна менять эти данные.

## FBO/FBW Excel and box UX

- Оператор сначала формирует короба и их содержимое в ELESTET, затем отдельно связывает их с пустыми коробами поставки WB. WB не является источником состава коробов.
- Одна зелёная Excel-иконка поставки открывает стабильное окно с вкладками `Содержимое коробов`, `Загрузить WB ШК` и `Экспорт`; подвал окна всегда закреплён снизу.
- Импорт WB принимает исходный, сокращённый или гибридный однолистный Excel по точным названиям двух нужных колонок. Все остальные колонки игнорируются; пустые строки не занимают номер короба.
- Перед записью оператор видит полное сравнение текущих и новых WB ШК. Лишняя пара или короб без пары показаны отдельно и блокируют подтверждение, поэтому ошибочное частичное сопоставление невозможно.
- Экспорт с системным ШК сохраняет режимы `По коробам / По баркодам / Оба` и дополнительные колонки. Экспорт с WB ШК создаёт готовый пятиколоночный однолистный шаблон WB только `По коробам`; недоступные системные режимы остаются видимыми с подсказкой `Доступно для системных ШК`.
- Синхронизация FBO с WB обновляет безопасные сведения поставки, но не получает и не переназначает ШК коробов WB.

## Products operator UX
- Поиск по товарам очищается отдельным крестиком внутри правой части поля; кнопка появляется только при непустом запросе.
- Excel на странице товаров сначала открывает выбор колонок, аналогичный выгрузке коробов фулфилмента.
- `Артикул WB`, `Баркод`, `Себестоимость` и `Артикул продавца` — системные обязательные колонки, которые нельзя снять.
- Размер, название, бренд, цвет, состав, страна, предмет и категория — выборочные колонки; по умолчанию включены, пользовательский выбор запоминается локально.
- Одна строка Excel соответствует конкретному баркоду/размеру. Выгрузка сохраняет все известные `products.barcodes` и сопоставляет размер по `sizes[].skus` без случайного fallback.

## WMS operator UX
- The warehouse tree opens a whole rack; columns are pallet positions, rows are tiers, and visible uprights match the real metal structure.
- A rack has one or two sides. Their stable WMS codes are `F1/F2`, while the visible default names are `Сторона 1/Сторона 2`; fulfillment supplies keep their separate `S` prefix. Every pallet position shows the side's box places as a physical grid; the default is `2 × 4`.
- Clicking an empty K-place selects a destination for an existing fulfillment box; WMS never invents a new box. Clicking an occupied place selects that physical box; the next click moves it to an empty place or swaps it with another box.
- The operator sees a human-readable address such as `Сторона 1 · B3-K5`.
- Barcode is the stable identity of the physical box and is rendered as QR for scanning. Movement changes the address only.
- Unsafe layout changes are rejected explicitly instead of silently losing occupied places.
- Operators can find every address for a product/box across all warehouses, work through an unaddressed-box queue, place a whole supply across several pallet positions, and run inventory without leaving the Warehouse page.
- Successful and failed scans are both visible and audible. Every address change is recorded automatically for audit.

## Owner task UX
- Short tasks live separately from long prompt specifications.
- Dense vertical cards maximize tasks visible on one screen.
- Completion is reversible and visually obvious through gray strike-through text.
- Tab choice persists after refresh; task data persists in Supabase.
- Long architectural conversations live in a separate `Обсуждение` tab. The owner sees only the current revision by default, can inspect every old revision, agree individual blocks/rows, archive the whole answer and restore it later.
- Numeric sticky navigation is required because an active architectural answer can contain more than twenty blocks. The same interaction exists in the live answer and its history.
- Agreement colors have distinct meanings: amber is unresolved, green is agreed, light blue is content newly introduced by the current textual revision.

## Client intake workflow — implementation boundary

- The client request `R` is separate from a fulfillment batch. Confirming recorded goods creates one durable `P` per store before executor acceptance. Applicant declaration becomes `Заявлено`; the executor's later physical reception independently records `Принято` and may take place at pickup or warehouse.
- The same party can continue through several company stages without a new `P-N`. Loose goods and goods already distributed into concrete boxes are input modes; an empty supply or box cannot be confirmed.
- The request and its confirmed versions remain auditable. Auth identity is not owned by one public link: replacement or expiry does not erase that user's independent drafts. An email OTP verifies link binding; public `C/R/P` identifiers are never authorization secrets.
- Server migrations v41/v42 are applied; confirmation journals, rejection/reassignment and notification recipients passed rollback tests. The frontend passed a mocked-API browser test and remains local. Real email delivery is blocked by missing custom SMTP/Send Email Hook; hardware acceptance and publication remain. Current rules and status are in `memory-bank/components/intake-requests.md` and live discussion revision 67.

## Target Users
- Logistics operators
- Warehouse and fulfillment operators
- Managers
- Admins / account owners
- Internal teams working inside one business account

## SaaS Account Model (КРИТИЧНО)
- **Аккаунт** — высшая сущность. В UI называется «Компания». Это tenant-граница.
- **Компания (account)** — каждый пользователь может зарегистрироваться и создать свою компанию самостоятельно, без приглашений.
- Пользователь может быть членом нескольких компаний (account_members).
- `my_role` на объекте Account — роль текущего пользователя в этой компании. Берётся из RPC `get_my_accounts`.
- **Аккаунт ≠ профиль пользователя.** Один user может иметь несколько аккаунтов/компаний или быть invited в чужие.

## UX Expectations
- Russian-language UI
- Compact and business-like
- Better suited for operations than presentation
- Minimal friction when entering repetitive logistics data
- Easy to extend later with auth, roles, and stronger Supabase account isolation

## Current Product Shape
- Main focus is shipment registry
- Stores are supporting entities required for shipment creation
- Layout uses a left sidebar plus main content work area
- Forms open in modals
- UI is being tuned toward a denser SaaS dashboard style
- Access is now blocked behind auth; user must sign in before seeing the app
- Company is a first-class entity in the product and is selected via sidebar switcher
- Nav: Главная / Фулфилмент / Логистика / Магазины / Товары / Справочники / Стикеры / **Отзывы** / Роли
- Отзывы WB: загрузка через WB Feedbacks API (лимит 1 запрос/мин), шаблоны ответов, авто-ответ

## Billing / Subscription System (обновлено 05.06.2026)

### Тарифные планы
| Тариф | Ключ | Цена/мес | Возможности |
|---|---|---|---|
| Бесплатно | `free` | 0 | ограниченный доступ |
| Селлер | `seller` | 2 000 сом | магазины, товары, стикеры, отзывы, роли |
| Операционный | `operational` | 17 000 сом | всё + фулфилмент, логистика, справочники, счета, аутсорс |
| Премиум | `premium` | 20 000 сом | всё включено + white-label без доп. подписки |

- **Trial**: 14 дней бесплатно при регистрации (`trial_ends_at`)
- **Grace period**: 3 дня после истечения (`grace_until`) — возможность продлить
- **`access_overrides`**: платформенные оверрайды; scope: `global | account | user`
  - `user` scope — привязан к `user_id`, применяется к конкретному пользователю
  - Приоритет: `account > user > global`
  - `include_trial_accounts` — применять ли глобальный оверрайд к компаниям с активным триалом
- **`plan_configs`** таблица в БД: хранит метаданные тарифов (label, description, features, price_sale, price_full)
  - SubscriptionPage загружает тарифы из БД (fallback на FALLBACK_PLANS если БД недоступна)
  - AdminPage → таб «Тарифы» — редактирование через `PlanConfigsTab`

### Создание 2-й компании
- Заблокировано без активного платного плана (`create_account_with_owner` в БД)
- 1 компания всегда бесплатно; 2-я и далее — только платный тариф
- Superadmin bypass реализован в `patch_premium_plan.sql` (ПРИМЕНЁН)
- Разрешение конкретному user: scope='user' в access_overrides уже готов — можно выдать через AdminPage → Доступ

### Проверяющие из России — 31.12.2026

Это не клиенты ELESTET. Владелец нашёл их в ВиПлее, чтобы проверить, открывается ли сайт из России. Компанию, оплату и роль в сервисе им не приписывать.

**Поганка**

- Ник на ВиПлее: Поганка. Имя: Арина. Так сказал владелец 31.12.2026.
- Город: Пермь.
- Проверка без VPN, владелец подтвердил результат как точный.
- `https://elestet.net` у неё открылся.
- `https://jzucxqakvgzpgtvagsnq.supabase.co/auth/v1/health` у неё не открылся. Значит, страница сайта в Перми может загрузиться, а вход и данные через прямой адрес Supabase — нет.
- Проверку `https://ru.elestet.net` от неё на 31.12.2026 ещё не записывали.

**Валькирия**

- Ник на ВиПлее: Валькирия. Она сама сказала, что её зовут Валькирия. Владелец сомневается, что это настоящее имя, поэтому в документах и оплате это имя не использовать, пока владелец его не подтвердит.
- Город: Москва.
- Проверка 100%, по словам владельца.
- `https://elestet.net` у неё открылся только с VPN.
- 31.12.2026 владелец сообщил: без VPN открылась. Перед этим её просили открыть `https://ru.elestet.net`. Вход и работу с данными после этого открытия владелец ещё не подтвердил.

**STRANNIK**

- Ник на ВиПлее: STRANNIK. Имя владелец не знает. Возможно, Осмон: в Telegram у него имя пользователя `@osman01rustamovich`. Это догадка владельца, не подтверждённое имя.
- Сам сказал, что он из России. На вопрос о городе ответил: «Я с Нальчика». Нальчик — город в Кабардино-Балкарии.
- Проверка 31.12.2026, скриншоты прислал владелец.
- Без VPN открылся `https://ru.elestet.net`: видна страница входа. С VPN этот адрес не проверяли.
- Без VPN не открылись `https://elestet.net` и `https://jzucxqakvgzpgtvagsnq.supabase.co/auth/v1/health`.
- С VPN открылся `https://elestet.net`: видна страница входа.
- С VPN открылся адрес Supabase: страница ответила, что нет ключа API. Для этой проверки это нормальный ответ, значит адрес доступен.
- Вход и работу с данными после открытия владелец ещё не подтвердил.

**Nari**

- Ник на ВиПлее: Nari. Имя: Наринэ. Так сказал владелец 31.12.2026.
- Город: Санкт-Петербург.
- Владелец сказал, что результат у неё тот же, что у STRANNIK. Отдельные скриншоты в этой записи не разбирались.
- Без VPN открылся `https://ru.elestet.net`. С VPN этот адрес не проверяли.
- Без VPN не открылись `https://elestet.net` и прямой адрес Supabase.
- С VPN открылись `https://elestet.net` и прямой адрес Supabase.
- Вход и работу с данными владелец ещё не подтвердил.

Отдельно от них владелец раньше проверял сайт у человека из Москвы, имени не называл. Тогда открывался адрес Supabase и не открывался `https://elestet.net`. Этого человека с Валькирией не смешивать, пока владелец не скажет, что это она.

### Клиенты: имена и компании (08.11.2026)

Владелец называет клиента сразу, даже если компания ещё неизвестна. Новое имя записывается в этот список. Компания добавляется только после того, как владелец её назвал вслух. Догадкой компанию, оплату и юридическое имя не заполнять.

| Кто | Компания | Что уже сказано владельцем |
|---|---|---|
| Человек не назван | `Ак Логистик` | Первый production-клиент. Рабочее название компании; точное юридическое имя не подтверждено. Условия подписки и рабочий сценарий — в разделе ниже. Владелец также пишет это название как «Ак-Логистик»: это тот же клиент. |
| Байболот | `ББ`, `C-55` | Платит подписку. Индивидуальная цена `10 000 сом`. Тарифный ключ и срок владелец не называл. 08.11.2026 владелец встречается с ним, чтобы вместе решить, как календарь занятости будет устроен дальше. |
| Дастан | не названа | Подписку ещё не купил, был готов купить. У него цех. Просил календарь занятости цеха: сплошная полоса с даты по дату. Это просьба клиента, не согласованная функция ELESTET. |
| Даниил | не названа | Оплата подписки владельцем не названа. По его просьбе количество на листе «Занести» после «ок» не правится, правка остаётся в списке короба. Экономика поставки и номер заказа ждут данных от него. |
| Евгений | не названа | Потенциальный клиент, записан 29.12.2026. Подписку ещё не купил. Компанию и почту владелец назовёт, когда Евгений начнёт покупать. Просит в «FBS Заказах» порядок: скан баркода, скан КИЗа, затем система сама находит заказ по баркоду и предлагает печать стикера маркетплейса. По этой просьбе 30.12.2026 сделан режим «Быстрая печать». Евгению важно начать с одной задачи, поэтому общий остаток склада можно пополнять без партий. |

### Первый реальный клиент — индивидуальное условие подписки (зафиксировано 24.09.2026)

- Рабочее название клиента — `Ак Логистик`; точное официальное написание ещё нужно подтвердить, поэтому это название нельзя автоматически использовать как юридическое наименование в документах.
- Клиент является первым реальным production-клиентом ELESTET и использует тариф `Операционный` по индивидуальной цене `12 000 сом` в месяц вместо стандартных `17 000 сом`.
- Текущая скидка действует по `31.12.2026` включительно. Если до этой даты клиент приведёт ELESTET хотя бы одного реального платящего клиента/подписчика, цена `12 000 сом` для тарифа `Операционный` закрепляется за ним бессрочно. Если условие не выполнено, индивидуальная скидка заканчивается с `01.01.2027`.
- Это индивидуальное коммерческое условие конкретной компании, а не новый глобальный тариф и не изменение `plan_configs`. При будущей автоматизации его нужно хранить как account-level договорное условие с датой, критерием, подтверждением выполнения и аудитом, а не зашивать в frontend.
- Ключевой операционный сценарий клиента: заявитель подтверждает внесённые в `R` товары, что создаёт одну постоянную `P` на магазин и завершённую первую стадию заявителя; после принятия заявки исполнитель продолжает ту же `P` в своей стадии. Фактическую приёмку исполнитель может провести при заборе товара на месте либо после прибытия на склад: сканирует товары и короба и отдельно фиксирует `Принято`. При завершённой выездной приёмке не нужна обязательная повторная товарная приёмка на складе; новый интерфейс и оборудование пока ждут пользовательского теста.

### Платёжный поток (инфраструктура готова, MBusiness интеграция pending)
1. SubscriptionPage → выбор тарифа (seller/operational/premium) + периода → «Оплатить»
2. Edge Function `create-payment` → JWT валидация → owner проверка → `create_payment_order` RPC → [TODO: MBusiness API] → возвращает `{order_id, payment_url}`
3. Пользователь оплачивает на странице MBusiness
4. MBusiness → webhook → Edge Function `payment-webhook` → HMAC верификация [TODO] → `activate_plan_by_payment` RPC
5. Redirect → `/payment/result?order_id=...` → PaymentResultPage polling → показывает результат

### Провайдер оплаты: MBusiness (KG)
- NDA подписан 04.06.2026
- Ждём API-ключи (sandbox + production)
- ТЗ v1.1 для разработчиков MBusiness скачивается из AdminPage → «Интеграция оплаты» (кнопка «Скачать .doc»)
- TODO-блоки в обоих Edge Functions ждут заполнения после получения ключей

**Концепция:** Компания A создаёт пайплайн для партии → назначает партнёрскую компанию (Компанию B) исполнителем этапа → B видит партию у себя в Фулфилменте и может работать только со своим этапом.

**Поток:**
1. Компания A приглашает B по C-ID (Роли → Аутсорс → «Пригласить компанию») — ввод в любом формате
2. B принимает во вкладке «Приглашения» (с именем отправителя — для понимания кто приглашает)
3. B появляется в дропдауне «Исполнитель» при настройке pipeline-стадии
4. B видит «Партии на аутсорс» в FulfillmentPage — read-only кроме своего этапа

**Конфиденциальность:**
- Принятые партнёры и исходящие приглашения — показывается только `C{id}` (без имени)
- Входящие приглашения — показывается имя + ID (компания сама инициировала, конфиденциальности нет)

## AI Prompt Architecture (Отзывы)
- ИИ обрабатывает отзыв в контексте конкретного магазина.
- **Системный промпт** — глобальный для всей Компании (account). Читается первым. Если задан — полностью заменяет стандартный промпт ИИ.
- **Промпт магазина** — привязан к конкретному магазину. Читается вторым, после системного.
- Порядок: ИИ определяет магазин → читает системный промпт → читает промпт магазина.
- Хранится в таблице `ai_prompts` (поля: `account_id`, `store_id` nullable, `type`: `'system'|'store'`).
- Каждого типа может быть несколько промптов (список). Все активны одновременно — конкатенируются.

## Platform Roles — роли платформы (31.05.2026)

Поверх SaaS RBAC существуют **платформенные роли** — для сотрудников сервиса ELESTET.

| Роль | Описание |
|------|----------|
| `user` | Обычный клиент (по умолчанию) |
| `support` | Саппорт: видит AdminPage, не меняет роли, имеет оперативный тариф без платы |
| `admin` | Администратор: видит команду, может менять роли команды |
| `superadmin` | Суперадмин: полные права, включая повышение до superadmin |

- В сайдбаре: кнопка «Админ» видна всем у кого `platformRole !== 'user'`
- AdminPage вкладка «Команда» — только `canEdit` (admin/superadmin)
- `isSupport` → `effectiveOverride = { plan: 'operational', free_until: '2099-12-31' }` — саппорт видит всё как платный пользователь


- `Прибыл` means cargo reached the required city/country and is ready for next dispatch step
- `planned_marketplace_delivery_date` is the expected date for marketplace delivery
- `arrived_box_qty` means actual boxes received in fact
- `units_qty` and `units_total` must remain distinct fields because the business requested both

## Current Product Quality Target
Not enterprise-heavy, but not toy-quality. The MVP should be stable, readable, and structurally safe for future growth.
