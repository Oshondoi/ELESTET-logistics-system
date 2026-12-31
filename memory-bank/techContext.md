# Tech Context

## ru.elestet.net — 31.12.2026

- VDS hosting.kg: тариф VDS60, Ubuntu 22.04, адрес `195.38.164.247`. Вход SSH: пользователь `vdsuser`, порт `43816`. Пароль в банк не писать.
- Поддомен `ru.elestet.net` указывает на этот VDS. На сервере отдельный сайт nginx, сертификат Let's Encrypt, файлы в `/var/www/ru.elestet.net`.
- Сборка поддомена сделана с `VITE_SUPABASE_URL=https://ru.elestet.net/sb`. Nginx передаёт `/sb/` на `https://jzucxqakvgzpgtvagsnq.supabase.co/`, включая websocket.
- Сайт курьера `elestet-courier` не менялся. SSH, пароль VDS и секреты в банк не писать.
- Это отдельная сборка. Автодеплой Vercel на поддомен не действует. После каждого пуша новой версии сайта поддомен нужно собрать и выложить отдельно.

## Восстановлены русские тексты в базе — 30.12.2026

- `supabase/patch_fix_shipped_status_encoding.sql` и `supabase/patch_fix_db_text_encoding.sql` применены в production. Оба патча точечно заменяют испорченные строки в текущих определениях функций.
- SQL с русским текстом нужно передавать в базу в UTF-8 и после применения проверять, что кириллица сохранилась.

## Быстрая печать FBS и общий остаток склада — 30.12.2026

- `src/components/fbs/FbsFastPrint.tsx`: хук `useFbsFastPrint`, переключатель режима, настройки, статус, список пар и окна режима. Печать идёт через скрытый iframe с PNG-стикером 58×40 мм.
- `src/components/fbs/FbsMarkingWorks.tsx`: список работ, «Архив работ» и общие помощники архива.
- `src/components/fbs/FbsKizScannerModal.tsx`: свойства `initialMode` и `warehouseNames`, маршрутизация скана в «Быструю печать», передача и освобождение работы.
- `src/pages/FbsOrdersPage.tsx`: кнопка «Быстрая печать». `src/components/fbs/FbsStocksPanel.tsx`: «Источник остатка».
- `src/components/wms/WmsGeneralStockModal.tsx`: общий остаток, каталог, Excel, массовый ввод, архив. Открывается из `src/pages/WmsPage.tsx`.
- Права: `src/types/index.ts`, `src/components/roles/RoleFormModal.tsx`, `src/pages/RolesPage.tsx`.
- `supabase/functions/wb-fbs/index.ts`: действия `prepare_fast_print_order` и `cancel_fast_print_pair`, запись КИЗов из кабинета WB, обработка `local_only`, `replace_sgtin` и отменённых пар в `submit_marking_session`. Развёрнута версия 71.
- SQL: `supabase/patch_wms_general_stock.sql`, `supabase/patch_fbs_fast_print.sql`. Применены в production.
- Интерфейс лежит на `origin/main` с `e352767`.

## Оформление страницы FBS — 29.12.2026

- `src/pages/FbsOrdersPage.tsx`, `src/components/fbs/FbsStocksPanel.tsx`, `FbsDispatchReport.tsx`, `FbsWarehouseSelect.tsx`, `src/pages/FbsInfoPage.tsx`, `FbsGuidePage.tsx`, `src/App.tsx`, `src/styles.css`.
- Изменения лежат на `origin/main` с `e352767`.

## Несколько баркодов на один GTIN и очистка всех связок — 29.12.2026

- `planKizLinkWrites` в `src/lib/kizLinkExcel.ts` проверяет только повтор баркода. `sharedGtinBarcodes` находит GTIN, у которых после записи будет несколько баркодов. Предупреждения: `src/components/kiz/KizLinkCard.tsx` и `src/components/kiz/KizLinkExcelDialog.tsx`.
- Заказ: `KizOrderLine.key` в `src/components/kiz/KizOrderModal.tsx` равен `rowKey` размера или `direct`. `handleEmitLines` в `src/pages/KizPage.tsx` вызывает `emit` на каждую строку и возвращает ключи принятых строк.
- `linkedBarcodes` в `src/services/labelTemplateService.ts` возвращает все активные баркоды GTIN.
- `openKizCombinedPrint` в `src/pages/StickersPage.tsx` строит отдельную группу на каждый баркод с ключом `barcode:…`. Необязательный четвёртый аргумент `kizTemplate` включает режим своего шаблона «Печать КИЗ». `KizOperationPrint` проверяет число баркодов при загрузке шаблонов.
- `barcodeTabs` в `src/components/stickers/StickerPrintSettingsModal.tsx` показывает вкладки и передаёт в печать и запоминание только активную группу.
- Очистка: `src/components/kiz/KizLinkClearAllDialog.tsx`. `verifyCurrentUserPassword` проверяет пароль через `signInWithPassword` с почтой текущего пользователя. `clearAllKizBarcodeLinks` читает все активные связки магазина постранично и вызывает `clear_kiz_barcode_gtin_link` пачками по 10.
- SQL: `supabase/patch_kiz_shared_gtin.sql`. Применён в production.
- Код лежит на `origin/main` с `0edef51`.

## Журнал изменений заявок, Excel связки КИЗ и красные предупреждения — 29.12.2026

- Строки заявки читаются из `service_request_lines` через `hydrateRequestLines` в `src/services/requestService.ts`. Запись идёт через `write_request_lines` через 600 мс после законченной правки. Отправка идёт через `submit_request_from_lines`. Если новых таблиц или функций нет, работает прежний черновик.
- Realtime в `src/components/fulfillment/ServiceRequestsPanel.tsx`: список слушает `service_requests`, `service_request_stores`, `service_request_lines`; открытое окно слушает эти таблицы и `service_request_work_drafts`.
- Архив читает `service_request_changes`. Старые записи по размерам для полей уровня товара схлопываются в `collapseRequestChanges`. Фильтр дат работает на клиенте.
- Устройство: `src/lib/siteDevice.ts`, таблица `site_devices`, ID берётся из `elestet_fbs_scanner_device_v1`, кэш имени `elestet-site-device-name`. Вход: `src/App.tsx`. Переименование: `src/components/accounts/ProfileModal.tsx`.
- Приоритет и кнопки окна: `src/components/fulfillment/RequestWindowVariants.tsx`.
- Excel связки: `src/lib/kizLinkExcel.ts` и `src/components/kiz/KizLinkExcelDialog.tsx`.
- Цвета: `src/components/layout/Topbar.tsx` и `src/App.tsx`.
- SQL: `supabase/patch_request_service_type_setting.sql`, `supabase/patch_request_realtime.sql`, `supabase/patch_request_change_journal.sql`, `supabase/patch_request_archive_product_journal.sql`. Все применены в production.
- Код лежит на `origin/main` с `f7b761d`.

## Подтверждение заявки и капсула «Архив» — 25.12.2026

- Экран: `src/components/fulfillment/ServiceRequestsPanel.tsx`. После «Подтвердить и отправить» и «Подтвердить корректировку», если окно остаётся открытым, вызывается `open_service_request_work_draft` и при необходимости `seed_request_new_product_draft`. Сообщение «Черновик заявки недоступен» на список не выводится.
- Капсула «Архив» стоит в той же группе, что «Все», «Исходящие», «Входящие», и вызывает тот же `openArchive`, что подтаб «Архив».
- Код лежит на `origin/main` с `b207173`. Отдельного SQL-патча нет. Живой сайт после этого пуша заново не проверялся.
- Правила экрана: `memory-bank/components/intake-requests.md`, раздел «Подтверждение заявки и капсула «Архив»».

## Окно заявки: себестоимость и итог — 25.12.2026

- Экран: `src/components/fulfillment/RequestWindowVariants.tsx`, `src/components/fulfillment/ServiceRequestsPanel.tsx`, `src/types/index.ts`. Поле строки заявки: `ServiceRequestItemDraft.cost`.
- Себестоимость пишется в JSON товаров заявки, не в `products.cost_price` и не в таблицы фин-отчёта. Отдельного SQL-патча нет.
- Код лежит на `origin/main` с `ff138b0`. 25.12.2026 поле `cost` снято у товаров заявок в production. Карточки товаров и фин-отчёт не менялись. Живой сайт после этого пуша заново не проверялся.
- «Сохранить» и подтверждение заявки окно не закрывают. Закрывает `closeEditor` по кнопке закрытия. «Сохранить и выйти» вызывает сохранение с закрытием.
- Числа окна заявки форматирует `formatMoney` в `RequestWindowVariants.tsx`: пробел по три цифры, только показ.
- Правила экрана: `memory-bank/components/intake-requests.md`, раздел «Окно заявки: очистка задания, итог и себестоимость».

## Входящая заявка и номер R — 23.12.2026

- `service_requests.service_type`: `production`, `fulfillment`, `transport`. Патч `supabase/patch_request_service_type.sql` применён к production.
- Номер `R` выдаёт `next_account_number(account_id, 'request')`. Сущность `request` добавлена в `account_number_counters`. Уникальность `(applicant_account_id, short_id)`. Глобальный `service_request_short_id_seq` номер больше не выдаёт.
- `supabase/patch_request_incoming_accept.sql` применён к production. Сняты `responsible_user_id`, `work_started_at`, `assign_service_request_responsible`, `start_service_request_work`, права `request_assign` и `request_start_work`. Принятие с планом: `accept_service_request_with_plan(uuid, date, date)`. План пишется в `workshop_occupancies` только для `production` и только когда заданы обе даты. Факт пустой.
- `supabase/patch_self_order_store_reuse.sql` применён к production. `accept_service_request_impl` для самозаказа ставит исполнительским магазином исходный магазин заявителя. Чужую заявку по-прежнему копирует. Физическое удаление магазина запрещено триггером `prevent_store_physical_delete`.
- Экран: `src/components/fulfillment/ServiceRequestsPanel.tsx`, `src/components/fulfillment/RequestWindowVariants.tsx`, `src/services/requestService.ts`. Он лежит на `origin/main` с `5e01722`. Живой сайт после этого пуша заново не проверялся.
- Правила: `memory-bank/components/intake-requests.md`, раздел «Входящая заявка, тип услуги и номер компании».

## Черновик заявки, архив и текущий код — 23.12.2026

- Черновик заявки больше не проверяет `lease_device`. Патч `supabase/patch_request_draft_shared_edit.sql` применён к production. Аренда `service_request_invite_reserves` этим патчем не менялась.
- Удаление заявки вызывает `remove_service_requests` и ставит `deleted_at`. Восстановление — `restore_service_requests`. Патч `supabase/patch_request_archive.sql` применён к production. Срока автоудаления нет.
- `open_service_request_work_draft` при пустых магазинах черновика и непустых магазинах заявки записывает в черновик сохранённые магазины. Патч `supabase/patch_request_draft_reopen.sql` применён к production.
- Frontend этих трёх решений: `src/components/fulfillment/ServiceRequestsPanel.tsx`, `src/services/requestService.ts`. Он лежит на `origin/main` с `4af2713`.
- Правила экрана: `memory-bank/components/intake-requests.md`.

## Окно заявки и текущий коммит — 23.12.2026

- Опубликованное окно заявки лежит на `origin/main` с `7e40744`. Живой сайт после этого пуша в этой записи заново не проверялся. Прежняя запись про `848468f` опубликованное окно заявки больше не описывает.
- Окно заявки: `src/components/fulfillment/RequestWindowVariants.tsx`, `src/components/fulfillment/RequestAddProductModal.tsx`, `src/components/fulfillment/ServiceRequestsPanel.tsx`. Прежний код на `origin/main` с `7e40744`. «Новый товар», статусы, обязательный получатель и эталон списка лежат на `origin/main` с `22f8dad`. Шапка окна, иконки строки, колонка «Номер заказа» и высота страницы лежат на `origin/main` с `26e61bf`. Черновик без аренды устройства, архив и повторное открытие — раздел выше.
- Новый товар: таблицы `service_request_new_products`, `service_request_new_product_sizes`, `service_request_new_product_photos` и черновые копии. Патч `supabase/patch_request_new_product.sql`. В этой записи база заново не перечитывалась. Правила экрана: `memory-bank/components/intake-requests.md`.
- Номер заказа заявки: `service_requests.order_number`, запись через `set_service_request_order_number`. Обязательность — `fulfillment_settings.request_order_number_required`. Правила экрана: `memory-bank/components/intake-requests.md`.

## Склады поставки и адрес документа — 22.12.2026

- Документ трансграна пишется как `/stickers/kiz/transgran/C-n/DT-n` с `b4a9b6e`. Фраза, что этот адрес только локальный, отменена. Текущий коммит — раздел 23.12.2026 выше.
- В production применена строка `warehouses`: `account_id` null, `is_system` false, имя «Без склада назначения». Патч `supabase/patch_unassigned_destination_warehouse.sql` задаёт имя через hex, чтобы повтор не зависел от кодировки клиента. Первая вставка сохранила вопросительные знаки; имя в production после этого исправлено.
- В production применён `supabase/patch_batch_own_warehouse_without_fbs.sql`. `validate_fulfillment_supply_destination` для `destination_type='fbs'` проверяет, что склад принадлежит исполнителю стадии, и не проверяет `fbs_enabled`.
- Список «Свой склад» в `src/pages/FulfillmentPage.tsx` больше не фильтрует `fbs_enabled`. Список FBO берёт `isFboDestinationWarehouse`: системный склад WB или общая строка «Без склада назначения».
- Создание поставки и окно «Изменить склад назначения» используют один `SupplyDestinationMenu` и одну запись `supplyDestinationPayload`.
- 22.12.2026 живой сайт отдавал `assets/index-Da4sRyXr.js`, и в нём были «Без склада назначения», «Нет своих складов» и «Прибыль будет не точной». Текущее имя бандла — раздел 23.12.2026.

## Адреса и трансгран — вечер 21.12.2026

- Адреса вкладок разбирает `src/lib/appRoute.ts`. Стикеры — `src/lib/stickersRoute.ts`. Последний путь страницы лежит в `localStorage` `elestet-page-paths`. Запасной путь стикеров — `elestet-stickers-path`. Адреса вкладок лежат на `origin/main` с `3734b4b`.
- Документ трансграна пишется как `/stickers/kiz/transgran/C-n/DT-n` с `b4a9b6e`. `parseStickersPath` читает и этот адрес, и старые `/DT-n` и UUID. Если в адресе `C-n` другой компании, `App.tsx` переключает аккаунт, когда человек в ней состоит. На `3734b4b` документ ещё был без `C-n`.
- В production применён `supabase/patch_transgran_short_id.sql`. `transgran_shipments.short_id` уникален внутри аккаунта. Счётчик `account_number_counters.entity` принимает `store`, `batch`, `group`, `transgran`. Триггер выдаёт следующий номер и удалённый не повторяет.
- В production применён `supabase/patch_transgran_copy_shipment.sql`. `copy_transgran_shipment(uuid)` копирует отклонённый или отменённый документ в новый черновик и возвращает его uuid. В Teksher не отправляет.
- `teksher-auth` версии 75 развёрнута 21.12.2026. Создание операции трансграна отправляет `products` из GTIN загруженного файла. CSV заканчивается CRLF. `teksherDateTime` для сегодняшней даты Бишкека подставляет текущее время, для прошлой — `23:59:59`. Тот же исходник лежит на `origin/main` с `3734b4b`. Голый PATCH тела функции не использовать.
- Файл `supabase/patch_operation_process_description.sql` добавляет `teksher_operations.process_description`. В git он лежит с `3734b4b`. Применялся ли он отдельно, в этой записи заново не проверялось.
- `tnved-sync` версии 14 развёрнута 21.12.2026. Перед upsert одинаковые коды одной пачки схлопываются.
- `courier/forward.py` на VDS принимает `body_base64` и пересылает байты. Секрет и пароль в банк не писать.

## Рейсы и трансгран — 21.12.2026

- В production применён `supabase/patch_trip_number_on_create.sql`. `create_trip` пишет `next_trip_number(account_id)`. `update_trip_status` номер не трогает. Колонка `draft_number` снята. `trips.trip_number` обязателен.
- В production применён `supabase/patch_transgran_delete_draft.sql`. `delete_transgran_shipment(uuid)` удаляет документ без `teksher_operation_id` вместе с его КИЗами и событиями. Удаление событий разрешено только пока `transgran.allow_event_delete` равен `on`. `authenticated` может вызывать функцию.
- `teksher-auth` версии 68 развёрнута 21.12.2026. `already_in_transgran` пишется как ошибка. `transgran_submit` отказывает, если у любой строки есть этот код. Голый PATCH тела функции не использовать.

## Teksher API — 18.12.2026

- База вызовов `https://mzkm-facade.teksher.kg`. Пути без `/facade`: `/oauth/login`, `/api/v1`, `/order/api/v1`, `/transgran/api/v1`, `/product_groups_marking`. Сайт кабинета остаётся `https://label.teksher.kg`.
- `teksher-auth` версия 67 и `tnved-sync` версия 13 развёрнуты 18.12.2026, `verify_jwt` по-прежнему выключен, вход проверяет сама функция. Голый PATCH тела функции не использовать.
- `supabase/functions/_shared/teksherRoute.ts` узнаёт оба хоста. При ответе курьера `403` и теле `forbidden` вызов идёт напрямую. `courier/forward.py` в репозитории пускает оба хоста. На VDS этот файл 18.12.2026 не выкладывался. Позже на VDS выложен файл с приёмом `body_base64`.

## Трансгран из операций — 10.12.2026

- В production применён `supabase/patch_transgran_from_operations.sql`. Есть `list_transgran_print_operations(uuid)` и `prepare_transgran_from_operations(uuid, text[], date, date)`. `transgran_shipments.source_kind` принимает `operation`. У `transgran_items` вид пары `operation` может быть без `source_pair_id`. Значение по умолчанию `product_group_alias` — пустая строка.
- `teksher-auth` развёрнута в тот же день. `transgran_submit` отвергает дату документа и дату отгрузки позже сегодняшнего дня по `Asia/Bishkek`. Для `source_kind = operation` номер документа не сверяется с ID WB. Живую отправку не проверяли.

## Teksher courier — 09.12.2026

- На 09.12.2026 вызовы шли на `https://label.teksher.kg` через `supabase/functions/_shared/teksherRoute.ts`. С 18.12.2026 адрес API другой, это верхний раздел. Режим по-прежнему читается из `public.teksher_route` (`direct` или `courier`), кэш 3 секунды. Патч `supabase/patch_teksher_route.sql` применён в production.
- При `courier` функция шлёт `POST {TEKSHER_COURIER_URL}/forward` с заголовком `x-courier-secret`. Адрес и секрет лежат только в секретах Supabase. В репозитории и в Memory Bank их нет.
- Приёмник — `courier/forward.py` на VDS hosting.kg в Бишкеке, `195.38.164.247`. Слушает `127.0.0.1:8787`, наружу его отдаёт nginx. Редирект Teksher не превращается в страницу входа: обработчик `NoRedirect`.
- Переключатель на странице КИЗов один на все магазины. Код — коммит `c6a0793`. Пока в базе `direct`, курьер простаивает.
- Разворот `teksher-auth` в тот же день опубликовал проверки `transgran_submit`, которые уже были в файле. Живую отправку не проверяли.
- Действие `stats` с 09.12.2026 читает только `/participants/billing/balance`. Запрос `/product_groups/balance` убран вместе с карточкой «Баланс кодов». Пока функция не развёрнута заново, живой сервер ещё может звать старый адрес: страница этот ответ больше не показывает.

## Request invite and fulfillment v42 — 30.09.2026

- `patch_request_completion_v42.sql` is applied after a UTF-8 reapplication of v41 (repairing previously corrupted Russian function messages). Both rollback SQL regressions passed after deployment. v42 adds immutable step-result versions, gated declared propagation, confirmed-data acceptance, same-R/P reassignment, recipient deduplication, correction leases and atomic legacy step advance.
- `tests/request-workflow.browser.mjs` passed using headless Chrome and a fully intercepted Supabase API; fixture HTML is development-only and excluded from the production entry. It does not prove SMTP delivery or physical scanner/camera operation.
- Auth config inspection: `smtp_host=null`, `hook_send_email_enabled=false`, OTP length 6. Registration email template now includes both Token and the ordinary signup confirmation link. Recovery in the invite page uses OTP without creating a new Auth user. Custom SMTP configuration is required for external customer delivery; user was asked which provider to connect.

- Production Supabase contains `supabase/patch_request_invite_portal_v41.sql`; the post-apply `supabase/tests/request_invite_v41_smoke.sql` passed with a rollback of test data. The new frontend is local only; `npm run build` passed, but no deployment or manual OTP/device/hardware test is evidenced.
- `src/services/requestService.ts` coordinates explicit `create_service_request_from_form`, work-draft open/save/heartbeat, invite reserve open/save/heartbeat, final submit/correction, recent executors, archive, restore, and version history. FF drafts live in `service_request_work_drafts`. С 23.12.2026 этот черновик не требует одного `lease_device`. Link reserves live in `service_request_invite_reserves.draft`, with `lease_device`/`lease_last_seen`.
- `src/components/fulfillment/ServiceRequestsPanel.tsx` creates `R` only after Save and uses `RequestIntakeEditor.tsx` for manual/HID/serial/camera product-barcode input and concrete supplies/boxes. `FulfillmentElestetScanner.tsx` retains its KIZ mode and adds a separate barcode mode. `PipelineStageFloors.tsx` shows one floor per company stage and only enabled stages' steps; `FulfillmentPage.tsx` hides disabled steps in the opened batch.
- `src/pages/RequestInvitePage.tsx` and `MyRequestDraftsPage.tsx` use the same intake editor; the link path verifies Supabase email OTP, creates a reserve after Auth verification, and keeps old drafts independent of later links. Existing-company link entry routes into FF without consuming `R-N` until Save. App routes `/request-invite/:token`, `/my-requests`, and `/client-request` are wired in `src/App.tsx`.
- Server confirmation creates one `P` per store; the applicant stage of an external request is immediately done, executor stage follows acceptance, self-order has one active stage. `service_request_supply_archives`, `service_request_versions` and `fulfillment_step_versions` retain confirmed content. Correction updates declared next-stage data only on confirmation and keeps the same `P`; legacy `fulfillment_reception_history` rows remain separate from the new result journal.
- Discussion `public-request-invite-auth-20260926` is active at revision 67. It records v42 and the SMTP/device/deployment boundary; earlier revision 64 was repaired from correct revision 65 content and revision 66 removed orphan states. Revision 67 was reread and compared exactly to the intended content and item_states. No Supabase token, password or other secret is stored in repository files or Memory Bank.

## Discussion structural status engine — 26.09.2026

- `src/components/admin/DiscussionsTab.tsx` разбирает содержимое в три независимых уровня: блок `##`, строки с чекбоксами и code-блоки, привязанные к блоку либо вложенной строке.
- Происхождение сравнивается с предыдущей содержательно отличающейся редакцией; перестановка строк внутри блока нейтральна, смена родителя определяется как перенос. Ведущие номера заголовков исключены из идентичности блока.
- Согласование хранится в `item_states`: строковые значения `agreed` и `implemented`, а для блоков без строк — подписанные значения `agreed:<hash>` / `implemented:<hash>`. Legacy-ключи и прежняя подпись блока нормализуются при загрузке. Code-блок не хранит собственной галочки и наследует решение родителя.
- Блок со строками агрегирует их уровни, игнорируя собственный текст при вычислении согласования. Блок без строк использует подпись поясняющего текста без `##`-заголовка: изменение пояснения сбрасывает статус, простое переименование заголовка сохраняет его.
- UI позволяет владельцу переключать только `В обсуждении / Согласовано`. Значение `implemented` записывает ИИ после проверки; реализованная строка не имеет интерактивного чекбокса и отображается серым, как и наследующий её статус code-блок.
- Основная карточка не отображает контент до успешной загрузки ревизий всех обсуждений. Ошибка истории является ошибкой загрузки, а не отсутствием предшественника.
- Одноразовый транзакционный reset `supabase/reset_active_tz_discussion_to_revision_one.sql` защищён точным `discussion_key`, проверен в production с `ROLLBACK` и затем применён. Текст активного обсуждения сохранён, объект получил новый UUID и редакцию 1 без архивных ревизий.

## Admin discussions and versioned decisions — 25.09.2026

- `src/pages/TzPromptsPage.tsx` exposes tabs in order `Обсуждение / Задачи / Промпты ТЗ`; the saved localStorage tab remains respected.
- `src/components/admin/DiscussionsTab.tsx` renders the active/completed archive, editing, completion/restoration, automatic version history, granular agreement states, current-revision diff highlighting and numeric point navigation.
- Stable block keys derive from normalized `##` headings; stable row keys derive from the owning block plus bullet/numbered content and occurrence. These keys are persisted in `item_states` and must remain deterministic when refactoring the renderer.
- New-content highlighting compares current content with the newest archived revision whose `content` is actually different. Agreement-only revisions intentionally do not redefine what counts as newly added text.
- History modal is fixed at `90vh × 80vw`. Its layout is `versions | numeric navigation | content`; numeric navigation and content scroll independently. Navigation uses each block's orange/violet/blue/green/gray state, darkens the active number in the same tone and auto-scrolls it into view.
- The live card uses a compact fixed header and an internal scroll container for content plus numeric navigation; the outer page/header does not move with discussion content. `DiscussionContent` accepts an anchor prefix so history and live-card DOM IDs never collide.
- Agreement clicks modify local draft state only and cannot create or remove `implemented`. Explicit Save persists the complete `item_states` snapshot once and therefore creates at most one revision; Cancel restores the saved snapshot. Row edits reset that row; for a rowless block only explanatory-text edits reset the signed status, while a `##` title rename does not.
- Rows use a slightly stronger tone than their parent state block. Black code/diagram panels remain black and express state through a `12px` colored left border.
- Production DB patches: `supabase/patch_tz_discussions.sql`, `supabase/patch_tz_discussion_item_states.sql`. Both are applied.
- Production frontend discussion sequence continues through `14c47a7`, `b93c225`, `01906f3` and `31f8106`; the deployed asset containing the compact review UI was verified on `elestet.net`.
- No Supabase personal access token is stored in repository files. Any token pasted into chat must be rotated by the owner when practical and must never be copied into Memory Bank, code, scripts or commits.
- The current request model, the applied SQL, local-only frontend and unresolved tests are distinguished in `memory-bank/components/intake-requests.md`; older initial answers are historical design, not current production behavior.
- Revision workflow treats the active discussion as one coherent snapshot: update dependent sections together and scan for conflicts. The request discussion is at revision 67 with 17 sections on 30.09.2026; external acceptance checks remain agreed rather than falsely implemented.

## Current FBO Excel and WB box barcode work — 24.09.2026

- `src/components/fulfillment/FulfillmentBoxExcelDialog.tsx` — единая модалка `Содержимое коробов / Загрузить WB ШК / Экспорт`, высота `90vh`, scroll только центральной области, закреплённый подвал.
- `src/lib/fulfillmentBoxExcelImport.ts` — строгий однолистный импорт WB по заголовкам `ШК короба` и `ШК короба для печати в стороннем сервисе`; произвольный порядок и лишние колонки допустимы, пустые строки пропускаются, половинчатые пары/формулы/дубли запрещены.
- `src/lib/wbExcelExport.ts` и `src/components/fulfillment/FulfillmentSupplyExcelExport.tsx` — отдельные системный и WB-режимы; WB формирует точный пятиколоночный шаблон только из сохранённых проверенных пар.
- `supabase/patch_fulfillment_wb_box_code_registry.sql` — production registry WB-пар по `supply_id + box_number`, восстановление после удаления/повторного создания номера, атомарное применение точного набора и блокировка API-назначения.
- `supabase/functions/wb-supply/index.ts` — package-code sync отключён; обычный sync продолжает обновлять метаданные FBO-поставки без изменения WB ШК коробов. Флаг `WB_PACKAGE_SYNC_ENABLED` по умолчанию `false` и не является разрешением вернуться к API-сопоставлению.
- `src/components/fulfillment/FulfillmentExcelHistory.tsx` и `supabase/patch_fulfillment_excel_action_history.sql` — append-only история изменяющих Excel-загрузок и усиленная серверная проверка `fulfillment_manage` (commit `b86d7c9`). Миграция применена, а frontend опубликован в production до начала работ над обсуждениями.
- Основной Excel-процесс опубликован через `551bcc0`; история из `b86d7c9`, правило модальных подвалов `050f3c1` и последующие изменения обсуждений также находятся в `main` и production.
- Канонические правила и все ограничения: `memory-bank/components/wb-excel-export.md`.

## Fulfillment KIZ and transgran work — 17–22.09.2026

- `src/components/fulfillment/FulfillmentElestetScanner.tsx` и `FulfillmentKizPairsModal.tsx` — физическая связка `короб → товарный баркод → КИЗ`, сохранение исходных GS1-байтов/GS, черновик/подтверждение короба, просмотр, пересвязка и удаление с аудитом.
- `supabase/patch_fulfillment_kiz_inventory.sql`, `patch_fulfillment_kiz_gtin_links.sql`, `patch_fulfillment_kiz_independent_of_teksher.sql` — уникальность активного КИЗ, immutable events, защита от отгрузки незавершённой КИЗ-поставки, GTIN link и возможность физической приёмки без доступного кабинета Teksher.
- Настройка сканера общая для FBS и fulfillment, но идентифицируется по конкретному устройству/профилю; публичное имя режима — `Режим ELESTET`.
- `src/components/kiz/TransgranPanel.tsx` и `supabase/patch_transgran_workflow.sql` — раздельные FBO/FBS-источники, snapshot КИЗ, диагностика, Teksher lifecycle, immutable events и отдельные поля/статусы СПОТ.
- `supabase/functions/teksher-auth/index.ts` выполняет серверные `transgran_diagnose`, `transgran_submit`, `transgran_sync`, `transgran_cancel`; `supabase/patch_teksher_emission_product_groups.sql` сохраняет точную товарную группу операции эмиссии, не позволяя поздней утилизации молча перейти на `lp`.
- Эти изменения находятся в `origin/main`. Аудит 24.09.2026 сверял репозиторий и не читал production SQL и Edge Function. Патч `supabase/patch_transgran_ready_rules.sql` 05.12.2026 применён и прочитан из production. 09.12.2026 `teksher-auth` развёрнута вместе с курьером. Канон правил — верхний раздел `memory-bank/activeContext.md`.

## Current feature files — 24.08.2026
- `src/pages/FbsOrdersPage.tsx` — FBS cache UI, поставки/заказы, синк, перенос, печать, лист подбора, товарное обогащение.
- `src/pages/ProductsPage.tsx` — каталог товаров, поиск с очисткой, редактирование себестоимости и Excel с обязательными/выборочными колонками по точному варианту.
- `supabase/functions/wb-fbs/index.ts` — прокси и синхронизация WB Marketplace FBS API.
- `supabase/patch_fbs_reliable_sync.sql` — int64-safe статусы, журнал и атомарный полный снимок FBS; применён в production.
- `supabase/patch_fbs_product_locations.sql` — пакетный read-only поиск товара FBS по содержимому коробов с партией, поставкой и текущим WMS-адресом; применён в production.
- `src/pages/WmsPage.tsx` — визуальные стеллажи, паллетоместа, стороны, сетки K-мест, QR коробов, перенос/обмен.
- `supabase/patch_wms_rack_layout.sql` — стороны и геометрия мест коробов, ограничения, атомарные RPC планировки и перемещения; применён в production.
- `supabase/patch_wms_side_codes_f.sql` — безопасная production-миграция стабильных кодов сторон с `S1/S2` на `F1/F2` без смены UUID и потери размещений.
- `supabase/patch_wms_scanning.sql`, `supabase/patch_wms_operations.sql`, `supabase/patch_wms_sensitive_search.sql` — WMS QR/сканирование, операции и чувствительный поиск; новые адреса используют `F`, старые WMS QR с `S1/S2` остаются читаемыми.
- `src/pages/TzPromptsPage.tsx` — CRUD промптов и компактный `TasksTab`.
- `supabase/patch_tz_tasks.sql` — `tz_tasks`, индексы, RLS superadmin; применён.
- `supabase/patch_tz_task_sections.sql` — раздел страницы для коротких задач и индекс раздела; применён в production 26.08.2026.
- `supabase/patch_tz_task_timezone.sql` — часовой пояс браузера, из которого создана короткая задача; применён в production 26.08.2026.
- `supabase/seed_tz_tasks_20260809.sql` — идемпотентный сид девяти задач; применён.
- `memory-bank/components/fbs-orders.md`, `wms.md` и `tz-tasks.md` — подробная актуальная документация.

## Fulfillment/WMS reception work — 31.08.2026

- `src/pages/FulfillmentPage.tsx` — physical WMS warehouse selector beside reception methods, normal edits before reception completion and explicit correction mode afterwards.
- `src/pages/WmsPage.tsx` — warehouse-products action and active completed-stock view.
- `src/services/fulfillmentService.ts`, `src/services/pipelineService.ts`, `src/types/index.ts` — WMS warehouse/history data access and types.
- `supabase/patch_fulfillment_wms_warehouse.sql` — warehouse ownership validation, reception correction boundary/audit, completed-stock alignment and `get_wms_warehouse_products` RPC.
- Patch status: applied to production on 31.08.2026 through Supabase Management API; full rollback compilation, structural verification and authenticated behavior test passed.
- Frontend status: commit `26d6ecf` опубликован в `main`/`master`; production asset — `assets/index-C5pyKxku.js`.

## Packages used by current FBS/export/WMS work
- `jspdf` — PDF; `xlsx` — Excel; `jszip` — ZIP нескольких поставок; `qrcode.react` — QR физического короба; `@supabase/supabase-js` — DB/Functions.

## FBS hardware scanner runtime — 10.09.2026

- `src/components/fbs/FbsKizScannerModal.tsx` — выбор `бренд → модель`, отдельная модалка настроек, keyboard/HID fallback и Web Serial приём.
- `src/lib/kizCode.ts` — канонизация и строгая локальная проверка GS1 DataMatrix КИЗ; значимый внутренний `\u001d` сохраняется.
- `supabase/patch_fbs_scanner_catalog.sql` — data-driven каталог профилей и история; `supabase/patch_fbs_scanner_mertech_cl1300.sql` — идемпотентный профиль беспроводного `MERTECH CL-1300 P2D`.
- Web Serial рассчитан на desktop Chrome/Edge в secure context (`HTTPS` или `localhost`) и требует явного выбора порта пользователем. Для CL-1300 профиль открывает порт как `115200 8N1`, без flow control, с окончанием пакета `CR` и лимитом 4096 байт.
- COM-буфер преобразует каждый `Uint8Array` byte через `String.fromCharCode`; поэтому `0x1D` остаётся `\u001d`. После обнаружения настроенного terminator в обработку уходит только накопленный payload, а не завершающий CR.
- Фактическое наличие и API Web Serial проверяются во время выполнения; неподдерживаемый браузер не должен имитировать COM-соединение.

## Validation/deploy state — 24.08.2026
- Полный `npm run build` проходит: 658 модулей; остаются только прежние предупреждения Vite о размере чанков и `xlsx`. После последней кнопки очистки поиска отдельно проходит `npx tsc -b --pretty false`.
- Локальные frontend-изменения WMS/FBS/Products используют только `localStorage` и существующие read-запросы; новых SQL/RPC и изменений production Supabase нет.
- Рабочая ветка — `main`; последний commit перед текущими локальными изменениями — `9bd1554`. Vercel production автоматически собирает push в `main`.
- Production Supabase уже содержит надёжную FBS-синхронизацию, новую WMS-планировку/RPC и стороны `F1/F2`. Миграция сохранила UUID и все 53 текущих размещения; потерянных связей — 0. Fulfillment-поставки не менялись и сохраняют `S` в ШК всех 2212 коробов.
- Supabase CLI linked project: `jzucxqakvgzpgtvagsnq`.

## Stack
- Frontend: React + TypeScript
- Bundler: Vite
- Styling: Tailwind CSS
- Backend: Supabase (Postgres + Edge Functions + pg_cron)

## Current Packages
- `react`, `react-dom`
- `vite`, `typescript`
- `tailwindcss`, `@tailwindcss/postcss`
- `@vitejs/plugin-react`
- `@supabase/supabase-js`
- `qrcode.react`

## Important Files
- `src/App.tsx` — app shell, routing by activePage/effectivePage state; кеш `adminStats`/`adminAccounts`; рендеринг `PaymentResultPage`
- `src/hooks/useAuth.ts` — auth session
- `src/hooks/useAccounts.ts` — company list, create, delete
- `src/hooks/useAppData.ts` — stores, trips, stickers, bundles; 2-волновая загрузка (Promise.all)
- `src/hooks/usePlatformRole.ts` — платформенная роль (`user`/`support`/`admin`/`superadmin`)
- `src/services/tripService.ts` — fetchTrips, createTrip, addTripLine
- `src/services/shipmentService.ts` — legacy
- `src/services/storeService.ts` — stores CRUD
- `src/services/platformRoleService.ts` — adminGetPlatformRoles, adminSetPlatformRole, adminFindUserByShortId
- `src/services/billingService.ts` — activateGracePeriod, getBillingStatus
- `src/services/accessOverrideService.ts` — adminGetOverrides, adminCreateOverride (include_trial_accounts)
- `src/services/paymentService.ts` — createPaymentOrder (→ Edge Function), getPaymentOrderStatus (→ RPC)
- `src/pages/AdminPage.tsx` — 5 табов: users/subscriptions/access/team/payment; экспортирует `AdminStats`, `AccountBillingRow`
- `src/pages/SubscriptionPage.tsx` — тарифы + калькулятор периода + кнопка «Оплатить»
- `src/pages/PaymentResultPage.tsx` — polling + UI-состояния pending/paid/failed/expired
- `src/types/index.ts` — все domain types
- `src/lib/supabase.ts` — Supabase client
- `src/lib/plans.ts` — getBillingStatus, trialDaysLeft, graceDaysLeft
- `src/lib/constants.ts` — shipmentStatuses, paymentStatuses, tripStatuses, carrierOptions, warehouseOptions

## Supabase SQL-патчи (применённые)
- `supabase/bootstrap.sql` — начальная схема
- `supabase/patch_platform_roles.sql` — platform_role на profiles, get_my_platform_role()
- `supabase/patch_platform_roles_team.sql` — admin_get_platform_roles(), admin_find_user_by_short_id()
- `supabase/patch_admin_stats_rpc.sql` — admin_get_stats() RPC (вместо Edge Function)
- `supabase/patch_billing.sql`, `patch_billing_v4.sql` — таблицы биллинга (plan, plan_until, trial_ends_at, grace_until)
- `supabase/patch_billing_extra.sql` — блокировка 2-й компании, include_trial_accounts в access_overrides
- `supabase/patch_billing_security.sql` — защита admin_ RPC, фикс grace period
- `supabase/patch_billing_cron.sql` — cron job `expire-outdated-plans` (03:00 UTC ежедневно)
- `supabase/patch_billing_get_my_accounts.sql` — billing-поля в get_my_accounts RPC
- `supabase/patch_payment_orders.sql` — таблица payment_orders + 3 RPC (create/activate/get_status)
- `supabase/patch_access_overrides.sql` — access_overrides таблица + RPC
- `supabase/patch_fbs_db.sql`, `supabase/patch_fbs_reliable_sync.sql` — FBS-кэш, официальные статусы WB, журнал и атомарный снимок
- `supabase/patch_wms.sql`, `supabase/patch_wms_boxes.sql`, `supabase/patch_wms_disabled.sql` — базовая WMS-схема, физические короба и заглушённые места
- `supabase/patch_wms_rack_layout.sql` — максимум две стороны, сетки K-мест, стойки, безопасное сохранение и атомарный move/swap
- `supabase/patch_wms_side_codes_f.sql` — перевод существующих сторон на `F1/F2` без пересоздания записей
- `supabase/patch_wms_scanning.sql`, `supabase/patch_wms_operations.sql`, `supabase/patch_wms_sensitive_search.sql` — QR, сканирование, размещение, история и поиск с новыми `F`-адресами; распознавание старых `S`-адресов сохранено

## Edge Functions (задеплоены)
- `supabase/functions/wb-fbs/index.ts` — FBS API WB, полный sync, статусы, поставки, стикеры, остатки и передача поставки в доставку
- `supabase/functions/create-payment/index.ts` — создание платёжного заказа (TODO: MBusiness API call)
- `supabase/functions/payment-webhook/index.ts` — получение webhook от MBusiness (TODO: HMAC verify + field mapping)
- Деплой: через Management API `POST /v1/projects/{id}/functions` (Supabase CLI не принимает формат токена)

## Платёжный поток
```
SubscriptionPage
  → handlePay → createPaymentOrder (paymentService)
    → POST Edge Function create-payment
      → create_payment_order RPC → uuid
      → [TODO] MBusiness API → payment_url
      → вернуть {order_id, payment_url}
  → window.location.href = payment_url
    → Пользователь оплачивает на странице MBusiness
    → MBusiness POST /payment-webhook (Edge Function)
      → [TODO] verify HMAC
      → activate_plan_by_payment RPC
      → plan активирован
    → MBusiness redirect → /payment/result?order_id=...
  PaymentResultPage
    → polling getPaymentOrderStatus каждые 3с
    → статус paid → onAccountRefresh
```

## Environment
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

## Deploy
- Хостинг: Vercel (elestet.net = production, main branch)
- CI/CD: автодеплой при push в `main` (production)
- **ВАЖНО:** текущая рабочая ветка — `main`. В `master` больше не мержить.
- `vercel.json`: `"rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]` — SPA routing
- Supabase Project: `jzucxqakvgzpgtvagsnq.supabase.co`

## Домен
- Домен `elestet.net` зарегистрирован на **Namecheap**
- DNS на 31.12.2026: `A @ → 216.198.79.1`, `CNAME www → 4fdf6f473c727afc.vercel-dns-017.com`, `A ru → 195.38.164.247`. TXT почты не менялись.

## DB API Pattern (для скриптов)
```js
// _something.cjs (CommonJS — ESM проект, нужен .cjs)
const fs = require('fs')
const https = require('https')
// node -e "..." — однострочники через require()
// Запрос: POST api.supabase.com/v1/projects/{id}/database/query
// Body: JSON.stringify({ query: sql })
// Auth: Bearer sbp_v0_...
```

## Future Technical Direction
- Мобильное приложение: React Native (Expo) + TypeScript, та же Supabase БД
- При росте сложности: React Router, TanStack Query, Supabase generated types

## Current Packages
- `react`, `react-dom`
- `vite`, `typescript`
- `tailwindcss`, `@tailwindcss/postcss`
- `@vitejs/plugin-react`
- `@supabase/supabase-js`

## Important Files
- `src/App.tsx` — app shell, routing by activePage state; `usePlatformRole`, `effectiveOverride`, `adminStats`/`adminAccounts` кеш
- `src/hooks/useAuth.ts` — auth session
- `src/hooks/useAccounts.ts` — company list, create, delete
- `src/hooks/useAppData.ts` — stores, shipments (legacy), trips, stickers, bundles, mutations; 2-волновая загрузка
- `src/hooks/usePlatformRole.ts` — платформенная роль (`user`/`support`/`admin`/`superadmin`), isAdmin, isSupport
- `src/services/tripService.ts` — fetchTrips, createTrip, addTripLine
- `src/services/shipmentService.ts` — legacy, keep for now
- `src/services/storeService.ts` — stores CRUD
- `src/services/platformRoleService.ts` — adminGetPlatformRoles, adminSetPlatformRole, adminFindUserByShortId
- `src/types/index.ts` — all domain types including Trip, TripLine, TripWithLines
- `src/lib/supabase.ts` — Supabase client
- `src/lib/constants.ts` — shipmentStatuses, paymentStatuses, tripStatuses, carrierOptions, warehouseOptions
- `src/pages/AdminPage.tsx` — 4 таба: users/subscriptions/access/team; экспортирует `AdminStats`, `AccountBillingRow`
- `supabase/schema.sql` — main schema
- `supabase/trips.sql` — trips + trip_lines tables, RLS, RPC
- `supabase/patch_trip_functions.sql` — исправление FOR UPDATE в create_trip и add_trip_line
- `supabase/carriers_warehouses.sql` — carriers + warehouses tables, RLS
- `supabase/patch_platform_roles.sql` — `platform_role` колонка на profiles, get_my_platform_role(), admin_set_platform_role() — APPLIED
- `supabase/patch_platform_roles_team.sql` — admin_get_platform_roles(), admin_find_user_by_short_id() — APPLIED
- `supabase/patch_admin_stats_rpc.sql` — admin_get_stats() RPC (вместо Edge Function admin-stats) — APPLIED
- `supabase/seed_trips.sql` — тестовый сид через SQL
- `supabase/run_seed.mjs` — тестовый сид через Node.js + Supabase client

## Environment
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_DEFAULT_ACCOUNT_ID` (legacy dev helper)

## Current Tooling Notes
- Tailwind через PostCSS (`@tailwindcss/postcss`)
- Dev server: `npm run dev`
- No router — page switching is local state in App.tsx
- No query caching library

## Deploy
- Хостинг: Vercel (`elestet-logistics-system.vercel.app`)
- CI/CD: автодеплой при push в `main` через GitHub
- Env-переменные: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` добавлены в Vercel
- Production RLS включён на всех таблицах
- Рекурсивные политики `account_members` исправлены (`user_id = auth.uid()`)

## Система коротких ID (short_id) — ВАЖНО

Все ключевые сущности имеют числовой `short_id` (автоинкремент). На фронте всегда показываем short_id с префиксом, UUID используется только внутри БД/API.

| Сущность | Таблица | Формат на фронте | Поле |
|---|---|---|---|
| Пользователь | `profiles` | `U1`, `U2`, ... | `profiles.short_id` |
| Компания (аккаунт) | `accounts` | `C-1`, `C-2`, ... | `accounts.short_id` |
| Партия (фулфилмент) | `fulfillment_batches` | `P-1`, `P-2`, ... | `fulfillment_batches.short_id` |
| Заявка | `service_requests` | `R-1`, `R-2`, ... | `service_requests.short_id`, уникален внутри `applicant_account_id` |

**Правило:** На фронте всегда показывать `short_id` с префиксом, никогда UUID. UUID — только для внутренней логики (запросы к БД, foreign keys).

Номер пользователя — `profiles_short_id_seq`, default `nextval`. Номер назад не отдаётся: удаление пользователя стирает профиль (`profiles.user_id` → `auth.users` ON DELETE CASCADE), откатившаяся вставка номер тоже сжигает. Список админки — каждый профиль по `short_id`, без фильтра `email_confirmed_at`. Неподтверждённый с профилем в списке виден. В само приложение сессия без подтверждения не проходит: экран «Подтвердите почту».

10.12.2026 живые профили сжаты в U1–U55 в прежнем порядке номеров. U1 и U2 остались. Бывший U451 стал U55. Счётчик поставлен на 55, следующая регистрация получает U56. Освободившиеся номера новым людям не отдаются: следующее удаление снова оставит дыру, и счётчик пойдёт дальше. Дыры до сжатия были съеденными номерами, не пропуском строк на экране. SQL — `supabase/patch_profiles_short_id_compact.sql`, применён в production. Повторный запуск безопасен. Файл на этот вечер ещё не в коммите.



## Домен
- Домен `elestet.net` зарегистрирован на **Namecheap**
- DNS настраивается в Namecheap → Advanced DNS
- Нужные записи: `A @ → 216.198.79.1`, `CNAME www → 4fdf6f473c727afc.vercel-dns-017.com`, `A ru → 195.38.164.247`
- При падении сайта (ERR_CONNECTION_REFUSED) — сначала проверить Namecheap Advanced DNS + Vercel → Domains

## Future Technical Direction
- Мобильное приложение: React Native (Expo) + TypeScript, та же Supabase БД
- При росте сложности: React Router, TanStack Query, генерированные Supabase types

## Platform Roles — система ролей платформы (31.05.2026)

Отдельный уровень прав поверх RBAC аккаунтов. Хранится в `profiles.platform_role`.

| Роль | Доступ |
|------|--------|
| `user` | Обычный пользователь (по умолчанию) |
| `support` | Поддержка: видит AdminPage, не может изменять роли, имеет `effectiveOverride = { plan: 'operational' }` |
| `admin` | Администратор: видит AdminPage, вкладку Команда, может менять роли |
| `superadmin` | Суперадмин: все права admin + может повышать до superadmin |

### Файлы
- `supabase/patch_platform_roles.sql` — `platform_role` колонка, `get_my_platform_role()`, `admin_set_platform_role()` — APPLIED
- `supabase/patch_platform_roles_team.sql` — `admin_get_platform_roles()`, `admin_find_user_by_short_id()` — APPLIED
- `src/hooks/usePlatformRole.ts` — хук: `{ platformRole, isSuperAdmin, isAdmin, isSupport, isLoading }`
- `src/services/platformRoleService.ts` — `adminGetPlatformRoles()`, `adminSetPlatformRole(userId, role)`, `adminFindUserByShortId(shortId)`

### App.tsx — platform role section
```ts
const { platformRole, isSuperAdmin, isAdmin, isSupport } = usePlatformRole(session?.user?.id)
const [adminStats, setAdminStats] = useState<AdminStats | null>(null)
const [adminAccounts, setAdminAccounts] = useState<AdminAccountBillingRow[] | null>(null)
const effectiveOverride: ActiveOverride | null = isSupport
  ? { type: 'plan', plan: 'operational', free_until: '2099-12-31' }
  : activeOverride
```

### AdminPage — вкладки
- `users` — список пользователей (admin_get_stats RPC)
- `subscriptions` — биллинг, тарифы
- `access` — управление доступом
- `team` — команда платформы (только для `canEdit = isAdmin || isSuperAdmin`)

```ts
const canEdit = platformRole === 'admin' || platformRole === 'superadmin'
```

## Supabase API (PowerShell — применение SQL патчей)

```powershell
$lines = Get-Content "supabase\patch_xxx.sql" -Encoding UTF8
$sql = $lines -join "`n"
$payload = [pscustomobject]@{ query = $sql }
$json = $payload | ConvertTo-Json -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
Invoke-RestMethod -Uri "https://api.supabase.com/v1/projects/<PROJECT_REF>/database/query" `
  -Method POST `
  -Headers @{ "Authorization" = "Bearer <SUPABASE_PAT>"; "Content-Type" = "application/json" } `
  -Body $bytes
```


- Schema: `supabase/schema.sql`
- Bootstrap: `supabase/bootstrap.sql`
- Dev helpers: `supabase/dev_access.sql`, `supabase/disable_rls_dev.sql`
- Trips schema: `supabase/trips.sql` + `supabase/patch_trip_functions.sql`
- carriers/warehouses: `supabase/carriers_warehouses.sql` (таблицы применены, фронт не подключён)
- RPC: `create_trip`, `add_trip_line` — работают, протестированы
- **countries**: `supabase/patch_countries.sql` — кэш стран Teksher `(teksher_id PK, name, code, synced_at)`
- **tnved_codes**: ТН ВЭД справочник — `(code, teksher_id, sub_position_name, position, position_name, subgroup_id, ...)`

## Edge Functions
- `supabase/functions/teksher-auth/index.ts` — все взаимодействия с Teksher API. Правила страницы КИЗ на 11.11.2026: `memory-bank/components/kiz.md`. Развёрнутая функция версии 56 на отключение проверяет `teksher_disconnect`, на подключение — `stores_manage`.
- Деплой: `npx supabase functions deploy teksher-auth --no-verify-jwt`
- Actions: `connect`, `disconnect`, `stats`, `products`, `codes`, `operations`, `operation_ready`, `emit`, `utilise`, `create_product`, `publish_product`, `participant_info`, `topup_qr`, `countries`, `refresh_countries`, `tnved_list`, `tnved_sync`
- Auth в edge function: `supabase.auth.getUser()` через заголовок `Authorization: Bearer {token}`
- **ВАЖНО:** вызывающая сторона (KizPage.tsx `invoke()`) обязана обновить сессию через `supabase.auth.getSession()` перед каждым вызовом и явно передать свежий `access_token`

## Public repository and secret handling (31.08.2026)

- GitHub repository is currently public. Treat `README.md`, tracked files, commit history, author metadata, and unique project strings as discoverable even when a person does not initially know the GitHub username.
- `sourcemap: false` prevents convenient production source maps, but it does not hide a public repository or its README.
- Supabase personal access tokens (`sbp_…`), service-role values, WB keys, payment secrets, and similar credentials must never be literals in tracked scripts, README, memory bank, examples, logs, or frontend code.
- Local helpers must read privileged values from an ignored `.env.local`, process environment, or a platform secret store. Examples use placeholders only.
- If a real token ever enters a commit, deleting the line is not revocation. First revoke/delete the token at its provider, then remove it from the working tree and rewrite public Git history if cleanup is required.
- The historical Supabase PAT discovered in a tracked helper during the 31.08.2026 audit was confirmed by the owner as already revoked. Never reuse or reproduce its value.
