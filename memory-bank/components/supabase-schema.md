# Supabase Schema

## Restored Russian text in production — 30.12.2026

При прежней загрузке SQL русские тексты в production были испорчены. В большинстве мест каждая русская буква превратилась в `?`, кавычки «» — в символ замены U+FFFD, многоточие — в точку. В 15 функциях текст был прочитан в неверной кодировке (`РќРµС‚` вместо «Нет»). Исходные тексты взяты из SQL-файлов репозитория. Оба патча применены в production.

- `supabase/patch_fix_shipped_status_encoding.sql`: статус `'????????'` заменён на `'Отгружен'` в 8 функциях: `count_fbs_supply_orders_missing_stock_reservation`, `fbs_marking_box_info`, `get_fbs_product_locations`, `get_fbs_stock_catalog_for_warehouse`, `receive_fbs_order_bound_stock`, `reserve_fbs_order_from_box`, `set_fbs_marking_active_box`, `guard_fulfillment_kiz_shipping`. Отгруженные поставки снова исключаются из остатка. `guard_fulfillment_kiz_shipping` снова запрещает отгрузку FBO с черновыми парами КИЗ.
- `supabase/patch_fix_db_text_encoding.sql`: одной транзакцией восстановлены 218 строк в 81 функции. В основном это сообщения об ошибках, записи истории и уведомления. Меняются только строки текста внутри текущего определения функции.
- Изменения, влияющие на работу: `add_partner_trip_line` по умолчанию ставит «Формируется» и «Не оплачено»; `create_fulfillment_kiz_draft` снова ищет артикул в данных Честного знака; `delete_fulfillment_kiz_pair` по умолчанию пишет «Удалена оператором».
- `fbs_marking_sessions.device_name` по умолчанию «Устройство». Восстановлены описания колонок `fulfillment_boxes.wb_barcode`, `fulfillment_boxes.wb_external_barcode`, `fulfillment_supplies.destination_type`, `fulfillment_supplies.destination_wms_warehouse_id`.
- Исправлены 28 сохранённых записей: `fbs_sync_jobs.error` (3), `fbs_fast_sync_runs.error` (4), `fbs_stock_allocations.return_note` (7), `fbs_stock_allocations.review_reason` (13), один снимок в `fbs_scanner_model_history.snapshot`.
- После применения проверены функции, представления, политики, триггеры, ограничения, значения по умолчанию, описания и индексы: испорченных текстов не осталось.

## FBS fast print and general stock — 30.12.2026

Оба патча применены в production одной транзакцией. Сначала `patch_wms_general_stock.sql`, затем `patch_fbs_fast_print.sql`.

- `supabase/patch_wms_general_stock.sql`: таблицы `wms_general_stock` (склад + баркод, `quantity >= 0`, realtime), `wms_general_stock_sources` (учтённый вклад каждой строки короба), `wms_general_stock_history`. Представление `wms_general_stock_box_view`. Триггеры `zz_wms_general_stock_*` на `fulfillment_box_items`, `fulfillment_boxes`, `fulfillment_supplies`, `fulfillment_batches`, `wms_cell_items`, `trip_lines`. Изменения строк короба внутри `reserve_fbs_order_from_box` и `receive_fbs_order_bound_stock` обновляют только `wms_general_stock_sources`. RPC: `wms_general_stock_can_manage`, `get_wms_general_stock`, `update_wms_general_stock`, `get_wms_general_stock_history`, `get_fbs_general_stock`.
- `supabase/patch_fbs_fast_print.sql`: новые колонки `fbs_marking_sessions` (`last_activity_at`, `released_at`, `released_by`, `released_user_id`, `released_device_id`, `pending_fast_print`, `timezone`) и `fbs_marking_pairs` (`source`, `fast_print`, `local_only`, `replace_sgtin`, `printed_at`, `print_count`, `stock_warehouse_id`, `stock_warehouse_name`, `stock_barcode`, `stock_before`, `stock_after`, `device_name`).
- Новые таблицы `fbs_wb_kiz_pairs` (КИЗ из кабинета WB, источник `wb`) и `fbs_scanner_settings` (настройки пользователя в jsonb). Колонка `fbs_outsource_access.general_stock_warehouse_id`.
- RPC «Быстрой печати»: `scan_fbs_fast_print_barcode`, `get_fbs_fast_print_pending`, `find_fbs_fast_print_kiz`, `scan_fbs_fast_print_kiz`, `replace_fbs_fast_print_kiz`, `mark_fbs_fast_print_printed`.
- RPC работ и архива: `get_fbs_marking_works`, `release_fbs_marking_work`, `take_fbs_marking_work`, `get_fbs_marking_all_pairs`, `get_fbs_marking_archive`, `get_fbs_marking_archive_work`, `set_fbs_marking_timezone`, `fbs_can_release_work`.
- Настройки: `get_fbs_scanner_settings`, `save_fbs_scanner_settings`, `get_fbs_outsource_stock`, `save_fbs_outsource_stock`.
- Только для сервиса: `record_fbs_wb_kiz_pairs`, `delete_fbs_fast_print_pair_service`.
- Освобождённая работа получает `device_id = 'released:<id>'`, потому что `created_by` и `device_id` обязательны.
- Триггеры: активность работы, имя устройства у пары, часовой пояс в истории, возврат остатка при удалении пары, освобождение КИЗа при отмене заказа.
- Точечно изменены `reserve_fbs_marking_pair_stock`, `validate_fbs_marking_active_box`, `guard_named_fbs_marking_pair`, `scan_fbs_kiz`, `discard_fbs_marking_session`.
- Общий остаток исключает отгруженные поставки по статусу `'Отгружен'`. Испорченный статус в старых функциях исправлен, см. раздел выше.

## Shared GTIN links — 29.12.2026

- `supabase/patch_kiz_shared_gtin.sql`: удалён уникальный индекс `fulfillment_product_gtin_links_one_active_gtin`. Из `guard_kiz_barcode_gtin_link` и `set_kiz_barcode_gtin_link` убрана проверка, что GTIN уже связан с другим баркодом. Применён в production.
- Индекс `fulfillment_product_gtin_links_one_active_barcode` остаётся: у баркода один активный GTIN.
- Очистка всех связок использует существующую `clear_kiz_barcode_gtin_link`. Отдельного SQL для неё нет.

## Request lines and change journal — 25.12.2026

- `supabase/patch_request_service_type_setting.sql`: `fulfillment_settings.request_service_type`, nullable text `production`, `fulfillment` или `transport`. Применён в production.
- `supabase/patch_request_realtime.sql`: `service_requests`, `service_request_stores`, `service_request_work_drafts` в публикации `supabase_realtime`, replica identity full. Применён в production.
- `supabase/patch_request_change_journal.sql`: таблицы `site_devices`, `service_request_lines`, `service_request_changes`. Функции `request_line_key`, `rebuild_request_store_payload`, `sync_request_declared_qty`, `migrate_request_lines`, `write_request_lines`, `submit_request_from_lines`. Применён в production.
- `supabase/patch_request_archive_product_journal.sql`: `request_product_key` и новая версия `write_request_lines`, одна запись журнала на артикул для полей уровня товара. Применён в production после предыдущего патча.
- Чтение журнала: заявитель с `request_view` или исполнитель с `request_view` при `current_version > 0`. Запись строк: заявитель с `request_create`.
- `sync_request_declared_qty` меняет только `fulfillment_items.qty_declared`.

## Request item cost — 25.12.2026

- У строки товара заявки есть поле `cost` внутри JSON. Отдельной колонки SQL нет. Пишется в `service_request_stores.payload.items` и в черновик `service_request_work_drafts`. Это себестоимость заявки, не `products.cost_price` и не `wb_finance_report_costs`.
- 25.12.2026 поле `cost` снято у товаров заявок в production. Очищены черновики `service_request_work_drafts`. В `service_request_stores`, версиях, корректировках и резервах ссылок ключа `cost` на момент очистки не было. `products.cost_price` и таблицы фин-отчёта не менялись. Отдельного SQL-патча в репозитории нет. Правила экрана: `memory-bank/components/intake-requests.md`, раздел «Окно заявки: очистка задания, итог и себестоимость».

## Request order number and supply archive permission

- `supabase/patch_service_request_order_number.sql` adds nullable `service_requests.order_number`. Repeats are allowed. `set_service_request_order_number(uuid, text)` writes the trimmed value or null and requires `request_create` on the applicant company. The request editor that uses this column is still local and uncommitted.
- `supabase/patch_request_order_number_required.sql` adds `fulfillment_settings.request_order_number_required boolean not null default false`. The gear on the requests tab reads and writes this flag per company.
- Both patches were applied to production during the request-window work. This write did not re-read the live database. The SQL files are on `origin/main` from `7e40744`.
- `supabase/patch_archive_trip_line_role_permission.sql` lets `archive_trip_line` and `restore_trip_line` use `trip_line_archive_allowed`. Owner, admin and implementation always pass. Manager and operator keep the old access. Any other member needs `shipments_manage`, and outside status «Формируется» also `shipments_delete_any`. The patch was applied to production during that fix. Business rule: `memory-bank/components/shipments.md`.
- `wb_finance_report_sheet` sums stored detail `paidAcceptance` into `acceptance_cents` for the article and barcode sheets. Business rule: `memory-bank/components/finance-report.md`.

## Unassigned destination warehouse and batch own warehouse (applied to production 22.12.2026)

- Patch `supabase/patch_unassigned_destination_warehouse.sql`. One shared `warehouses` row: `account_id` is null, `is_system` is false, name is «Без склада назначения». The name is written from UTF-8 hex. The first insert stored question marks; production was corrected the same day. The row is not a WB warehouse.
- Patch `supabase/patch_batch_own_warehouse_without_fbs.sql`. `validate_fulfillment_supply_destination` still requires an `fbs` supply to point at a `wms_warehouses` row of the stage executor. It no longer requires `fbs_enabled=true`. FBS order screens keep their own `fbs_enabled` filter. Business rules: `memory-bank/systemPatterns.md`.

## Transgran short id, copy and TN VED (applied to production 21.12.2026)

- Patch `supabase/patch_transgran_short_id.sql`. `transgran_shipments.short_id` is an integer unique per account. Existing rows were numbered by `created_at`. `next_account_number(account_id, 'transgran')` issues the next number and does not reuse a deleted one. The counter check allows `store`, `batch`, `group` and `transgran`.
- Patch `supabase/patch_transgran_copy_shipment.sql`. `copy_transgran_shipment(uuid)` is security definer. It copies a `rejected` or `cancelled` shipment into a new draft with the same KIZs, document number, dates, recipient, group and WB supply id. Copied items stay unchecked. It does not call Teksher. Archived shipments are refused.
- `teksher-auth` version 75 sends transgran `products` built from uploaded GTINs and writes CSV with CRLF. The same source is on `origin/main` from `3734b4b`. `tnved-sync` version 14 dedupes TN VED codes inside one upsert batch.
- `supabase/patch_operation_process_description.sql` adds `teksher_operations.process_description` and updates `list_teksher_operations_page`. The file is in git from `3734b4b`. Whether it was applied was not rechecked in this write. Business rules: `memory-bank/components/kiz.md`.

## Trip numbers and transgran delete (applied to production 21.12.2026)

- Patch `supabase/patch_trip_number_on_create.sql`. `next_trip_number(account_id)` issues the next free trip number under an advisory lock. Sequence is `A1`…`A9999`, then `B1`. `create_trip` writes that number immediately. `update_trip_status` no longer assigns `trip_number`. Existing trips without a number were numbered by original `created_at`, then `id`. `draft_number` is dropped. `trips.trip_number` is `NOT NULL` and unique per account.
- Patch `supabase/patch_transgran_delete_draft.sql`. `delete_transgran_shipment(uuid)` is security definer. A member may delete a shipment only while `teksher_operation_id` is null. The function then deletes that shipment's events, items and the shipment. Event delete is allowed only while `transgran.allow_event_delete` is `on`. After delete those KIZs can enter a new document. `authenticated` can execute the function.
- `teksher-auth` version 68 writes `already_in_transgran` as an error and refuses send when any item has that code. Business rules: `memory-bank/components/kiz.md` and `memory-bank/components/shipments.md`.

## Weekly WB finance report (applied to production 16.12.2026)

- Patches: `supabase/patch_wb_finance_document.sql`, `patch_wb_finance_report_presence.sql`, `patch_wb_finance_report_profit.sql`, `patch_wb_finance_report_costs.sql`, `patch_wb_finance_report_sheet.sql`, `patch_wb_finance_report_ads.sql`, `patch_wb_finance_report_deductions.sql`. On 17.12.2026 also `patch_wb_finance_report_summary_ads.sql` and `patch_wb_finance_report_storage.sql`. Summary ads keep document charges apart from cabinet ads. Storage weights are `warehousePrice` scaled by 1e8.
- `wb_finance_documents` is unique on store and report. Members can read the header. `wb_finance_document_rows` is unique on store, report and `rrd_id`; the body is `raw jsonb` and members do not select it.
- `wb_finance_supply_costs` stores one article price for a WB supply number. `wb_finance_resolved_supply` reads the line supply number, and when it is missing matches the line KIZ to a fulfillment box or an FBS scan. Applied 16.12.2026 in `supabase/patch_wb_finance_supply_cost.sql`.
- `wb_finance_report_costs` stores a price for one report. `wb_finance_report_ad_fetches` and `wb_finance_report_ads` store a saved promotion fetch. A null report cost beats `products.cost_price`. A later catalog save does not delete the report row.
- `wb_finance_document_check` is service-role only. Difference is detail minus header. `wb_finance_report_sheet(uuid, text, text, integer, integer)` pages detail at 100 rows and returns an array for article and barcode. `wb_finance_report_profit`, `wb_finance_report_presence` and `wb_finance_report_deductions` are security definer for a member or a platform admin.
- Edge functions `wb-finance-report`, `wb-advert` (`nm_spend`, `summary_spend`) and `wb-paid-storage` are deployed. A raw PATCH of function source can leave `BOOT_ERROR`; deploy the file through the multipart endpoint. Business rules: `memory-bank/components/finance-report.md`.

## Apply status on emission orders (applied to production 13.12.2026)

- Patch `supabase/patch_apply_awaiting.sql`. `teksher_operations.apply_awaiting` is boolean and starts null. Null means never checked. True means the emission still waits for the first print-and-apply. False means that step is already accepted and the check queue skips the row.
- `next_apply_checks` and `count_apply_checks` are service-role only. They see emission orders whose flag is not false, nulls first, then waiting rows, newest `created_at_teksher` first, at most 100.
- `list_teksher_operations_page` returns `apply_awaiting` on each item. Upserts that omit the column do not clear it.
- `teksher-auth` action `check_apply_batch` asks Teksher `/operations/{id}/ready` for that batch and writes only an explicit true or false. The single-row print path writes the same column. On 18.12.2026 the Teksher API base became `https://mzkm-facade.teksher.kg`; `teksher-auth` version 67 and `tnved-sync` version 13 are deployed. Business rules: `memory-bank/components/kiz.md`.

## Transgran operations source (applied to production 10.12.2026)

- Patch `supabase/patch_transgran_from_operations.sql`. `transgran_shipments.source_kind` is `fulfillment_supply`, `fbs_supply` or `operation`. An operation document does not require `fulfillment_supply_id` or `wb_supply_id`. Supply documents keep the old link checks.
- `transgran_items.source_pair_id` may be null only when `source_pair_kind = operation`. Fulfillment and FBS items still require a pair id.
- `prepare_transgran_from_operations(uuid, text[], date, date)` reads saved `kiz_print_codes`, keeps one product group from that emission operation, suggests a supply number and splits at 30 000 codes. `list_transgran_print_operations(uuid)` lists operations that already have a saved print file.
- New `product_group_alias` default is an empty string. Existing rows were not rewritten. The 17–22.09.2026 note below is the earlier FBO/FBS-only shape.

## Client request v42 (applied to production Supabase 30.09.2026)

- Layer `supabase/patch_request_completion_v42.sql` follows v41. `fulfillment_step_versions` records immutable confirmed results by batch/stage/step/version. RLS scopes private work snapshots to the stage company; application roles cannot insert/update/delete journal rows. Old row history is retained, new per-row reception auditing removed.
- `reassign_rejected_service_request` locks and verifies rejected R, keeps original R/P, clears executor responsibility and sends one notification per recipient. New executor stage appears on acceptance. Self reassignment reuses the same stage and starts actual reception at zero.
- `notify_request_executor` selects distinct owner/admin, responsible and request_manage members; request_view alone is excluded. `confirm_fulfillment_step_correction` validates completed step access, snapshots the confirmed result, publishes downstream declared data and records requester corrections in R versions. `advance_fulfillment_batch` makes legacy completion/logging atomic.
- Work-draft lease APIs now support submitted/accepted correction drafts too. Old device saves cannot silently reacquire a lease lost to a different device. Regression coverage: `request_invite_v41_smoke.sql` and `request_completion_v42_smoke.sql`, both transactionally rolled back after live application.

- Patch: `supabase/patch_request_invite_portal_v41.sql`, layered on the older request schema/v40. Transactional regression: `supabase/tests/request_invite_v41_smoke.sql` (`request_invite_v41_smoke_ok` after live application, test writes rolled back). This records backend deployment only; matching frontend is not yet published.
- `service_requests` is the canonical `R` only after explicit initial Save for an existing company, or first atomic confirmation for a link user without a business company. `service_request_stores` binds each selected applicant store to one permanent `fulfillment_batches` row; `source_request_id`/`source_request_store_id` preserve lineage. A confirmed request correction updates the same linked batch instead of allocating a fresh `P-N`.
- `service_request_work_drafts` stores unpublished FF content separately from canonical store rows; `service_request_invite_reserves.draft` stores the pre-company link content. Both have `lease_device`/`lease_last_seen` and a two-minute inactivity takeover. Device-aware open/save/heartbeat/submit RPCs enforce the active writer; legacy submit/save RPCs cannot bypass a current new lease. Unsaved drafts are not automatically purged just because a lease expires.
- `batch_pipeline_stages` holds the applicant's completed first stage and the executor's later stage of **the same batch**; self-orders hold one active stage. `stage_company_short_id` supports immediate `C-ID` orientation. Steps are flags within each stage, not batches. `validate_service_request_intake` rejects empty item sets, empty supplies/boxes in box mode and quantity mismatches; box mode materializes `fulfillment_supplies`/`fulfillment_boxes`/`fulfillment_box_items` only on confirmation.
- `service_request_versions` stores confirmed request snapshots; `service_request_supply_archives` stores the prior confirmed supply/box graph during correction. Confirmed correction updates next-stage declared quantities without overwriting its actual received quantities. `remove_service_requests` physically removes only unconfirmed `R`; a confirmed request is cancelled together with linked batches, preserving completed work.
- Link reserve RPCs verify confirmed Supabase Auth identity; expiry invalidates the URL but retains the Auth user and independent reserve drafts. First confirmed `R` makes the active link infinite; another link does not create a second company for an existing owner. `list_recent_request_executors` derives candidates from existing confirmed requests, with no duplicate company table.
- `fulfillment_reception_history` now contains only retained legacy row history; v42 removed its per-item trigger. New business confirmations use `fulfillment_step_versions`; never reinterpret old row entries as confirmed snapshots.

## Workshop collection (applied to production Supabase 15–16.11.2026)

- Patches: `supabase/patch_fulfillment_workshop_boxes.sql`, then `supabase/patch_fulfillment_workshop_group_ids.sql`.
- `fulfillment_workshop_pools` is one collection per batch: `issued_count` only grows, `active`, `completed_at`, company `short_id` for `G-n`.
- `fulfillment_workshop_boxes` appears on the first scan of a number. `supply_id` and `supply_box_number` are filled when that box is confirmed into a supply. The workshop number stays. The supply shows `supply_box_number`.
- `fulfillment_workshop_box_items` stores barcode, quantity and name inside a workshop box.
- `fulfillment_batches.workshop_only` keeps a collection out of the party list and stops `assign_batch_short_id` from spending a `P` number.
- `account_number_counters.entity` accepts `group` besides `store` and `batch`. A deleted collection does not return its `G` number.
- Business rules: `memory-bank/components/workshop-collection.md`.

## Main File
- `supabase/schema.sql`

## Covered Areas
- account-aware relational schema
- `store_code` generation
- shipment update timestamps
- arrival date auto-fill
- shipment creation RPC
- shipment status history trigger
- initial RLS policies
- FBS cached orders and sync metadata
- WMS warehouses, racks, sides, pallet positions, physical boxes and box contents
- superadmin technical prompts, tasks and versioned discussions

## `tz_tasks` (applied 09.08.2026)
- Patch: `supabase/patch_tz_tasks.sql`.
- Columns: `id uuid`, `text`, `is_done`, `position`, `completed_at`, `created_at`, `updated_at`.
- RLS enabled; CRUD requires `profiles.platform_role = 'superadmin'` for `auth.uid()`.
- Index keeps stable `position, created_at` ordering.
- Seed: `supabase/seed_tz_tasks_20260809.sql`, idempotent by exact task text.

## `tz_discussions` and revisions (applied 24.09.2026)

- Patches: `supabase/patch_tz_discussions.sql` and `supabase/patch_tz_discussion_item_states.sql`.
- `tz_discussions` stores the current materialized answer: stable `discussion_key`, title, content, `active/completed` status, monotonically increasing `revision_no`, ordering, timestamps and `item_states jsonb`.
- A partial unique index permits at most one row with `status='active'` across the service.
- `tz_discussion_revisions` is the immutable history saved automatically before each material update. It keeps the previous revision number, title, content, status, completion time, saved time and exact agreement states.
- The archive trigger increments `revision_no` and preserves changes caused by text edits, completion/restoration and agreement toggles. The frontend therefore finds the prior **different content**, not merely revision `N-1`, when calculating which blocks/rows are new.
- `item_states` is constrained to a JSON object and maps deterministic UI keys to `agreed` or `implemented`; signed block values use `agreed:<hash>` / `implemented:<hash>`. Absence means `В обсуждении`. The database deliberately validates the container rather than a closed value enum so signature-bearing states remain possible.
- RLS is enabled on both tables. Read/write access requires `profiles.platform_role='superadmin'` for `auth.uid()`.
- Both patches were applied to production before the dependent frontend was pushed. The initial active architectural answer was seeded and later extended in revision 4 with the ready-box reception mode.

## FBS tables
- `fbs_orders`: tenant/store cache of WB orders, unique `(store_id, wb_order_id)`; keeps raw data, WB statuses, supply relation and synchronized variant fields.
- `fbs_sync_log`: last successful store synchronization metadata.
- UI reads DB first; Edge Function `wb-fbs` refreshes from WB and upserts cache.
- `get_fbs_product_locations(uuid, text[])`: пакетный read-only поиск точного товарного баркода по актуальным fulfillment-коробам. Актуальная сигнатура дополнительно возвращает `fbs_eligible`: legacy-короба без назначенного FBS-склада остаются видимыми, но недоступны для взятия/приёмки.

## FBS bound stock (applied 11.09.2026)

- Patch: `supabase/patch_zzzz_fbs_bound_stock.sql`.
- `fbs_stock_allocations`: активная единица уже удалена из `fulfillment_box_items.qty`; `reserved/awaiting_wb` означают подэтапы привязки, `consumed/released` — два закрывающих результата.
- Новые поля аудита: `stock_removed_at`, `source_wms_warehouse_id`, `returned_box_item_id`, `returned_box_id`, `returned_wms_warehouse_id`, `returned_by`, `return_note`, `requires_review`, `review_reason`.
- `reserve_fbs_order_from_box`: атомарное взятие/смена исходного короба с немедленным изменением `qty` и проверкой `fbs_enabled`.
- `receive_fbs_order_bound_stock`: идемпотентная ручная переприёмка активной единицы в выбранный или отсканированный целевой FBS-короб; поддерживает создание строки SKU в другом коробе.
- `reconcile_fbs_stock_allocation`: отмена не освобождает привязку, поштучная приёмка WB закрывает её без второго изменения `qty`, позднее подтверждение после ручного возврата создаёт флаг проверки.
- `get_fbs_stock_catalog_for_warehouse`: источник `Подставить из ELESTET` по точному внутреннему складу; возвращает количество в коробах, активные привязки и количество legacy-остатка без склада.
- Production conversion: 172 активные старые привязки имели существующие источники и достаточное количество, все получили `stock_removed_at`; отрицательных строк после применения — 0.

## WMS tables and RPC (applied through 15.08.2026)
- Patches: `supabase/patch_wms.sql`, `patch_wms_boxes.sql`, `patch_wms_disabled.sql`, `patch_wms_rack_layout.sql`, `patch_wms_scanning.sql`, `patch_wms_default_warehouse.sql`, `patch_wms_unassign_box.sql`, `patch_wms_operations.sql`.
- `wms_warehouses`: account warehouse, FBS participation and optional WB warehouse link.
- `wms_zones`: one complete rack; stores pallet-position dimensions and visible upright configuration; database default is three tiers (`rows = 3`).
- `wms_zone_sides`: stable `code` (`F1`/`F2`), editable name and shared `slot_columns × slot_rows`; database allows at most two sides per rack.
- `wms_cells`: pallet positions such as `B3`; `free/occupied` are derived from contents, while `disabled` is the only manual state. Legacy `reserved` is migrated to `disabled`.
- `wms_cell_items`: only an existing physical fulfillment box may be newly placed. A box has canonical `barcode`, required `fulfillment_box_id`, `side_id` and `slot_number`; uniqueness protects one box per K-place.
- `wms_box_contents`: products inside a physical box; moving the box does not rewrite this table.
- `save_wms_zone_layout`: atomically saves rack dimensions, uprights and sides; rejects removal/shrinking that would orphan occupied data.
- `move_or_swap_wms_box`: atomically moves a selected box to a free K-place or swaps two occupied K-places, including movement between the two sides of the same pallet position.
- `wms_movements`: append-only operational audit with actor, source and before/after addresses.
- `wms_inventory_sessions`, `wms_inventory_scans`: frozen expected-box snapshot and scan results for warehouse inventory.
- Operational RPC: `search_wms_locations`, `get_unaddressed_fulfillment_boxes`, `get_wms_supply_release_preview`, `set_wms_cell_disabled`, `start_wms_inventory`, `scan_wms_inventory_box`, `finish_wms_inventory`.
- `trg_release_wms_addresses_after_shipping` releases addresses when the linked Logistics line becomes `Отгружен`; it never deletes fulfillment boxes or contents.
- Legacy boxes without `side_id`/`slot_number` remain valid and await placement; cancelled or already shipped supplies cannot be newly addressed.

## Fulfillment supply numbers and box barcodes (applied 12.08.2026)
- Patch: `supabase/patch_fulfillment_box_barcodes.sql`.
- `fulfillment_supplies.supply_number`: positive, unique per `account_id`, allocated from one company-wide number space shared with logistics shipment numbers.
- `fulfillment_supplies.next_box_number`: next never-issued box number for that supply.
- `fulfillment_supply_number_registry`: permanent registry of issued company-wide supply numbers; deletion does not make a number reusable.
- `fulfillment_boxes.barcode`: required globally unique system code `EL_C{company}_P{batch}_S{supply}_B{box}`; maximum 30 characters is enforced during generation.
- `fulfillment_box_barcode_registry`: permanent history of issued box numbers/barcodes. An active number is unique inside its supply; after deleting a box, its registry row remains with `box_id = null` and can be reattached when that same number is recreated. Because the code is deterministic, the recreated box receives the same QR.
- Database triggers generate both identifiers, validate tenant consistency and align `trip_lines.shipment_number` with the linked fulfillment supply.
- `add_trip_line(..., p_fulfillment_supply_id)` links the supply atomically and reuses its number; ordinary logistics lines continue receiving the next free number in the shared company sequence.
- Backfill verified in production: all 87 supplies numbered; all 1982 boxes have unique barcodes.

## Fulfillment supply FBO/FBS destination (applied 12.09.2026)

- Patch: `supabase/patch_fulfillment_supply_destination_types.sql`.
- `fulfillment_supplies.destination_type` is required and accepts exactly `fbo` or `fbs`. Existing and legacy rows receive `fbo` without changing their warehouse link or historical name.
- FBO destination uses `fulfillment_supplies.warehouse_id`, which references the destination directory `warehouses`. From 22.12.2026 the creation UI exposes rows with `is_system=true` and the shared row «Без склада назначения». The 12.09.2026 rule that the UI exposes only `is_system=true` is cancelled for that one row.
- The screen label «Свой склад» still stores `destination_type='fbs'` and `fulfillment_supplies.destination_wms_warehouse_id`, which references `wms_warehouses`. From 22.12.2026 the creation UI exposes every warehouse of the current stage executor. The 12.09.2026 rule that the UI exposes only `fbs_enabled=true` is cancelled for a batch supply.
- `fulfillment_supplies.warehouse_name` remains the historical name snapshot for both models. Business logic must use the model-specific UUID when exact identity matters; equal names do not make two warehouses identical.
- Database checks reject an FBS row without `destination_wms_warehouse_id`, an FBS row that also has `warehouse_id`, and an FBO row with `destination_wms_warehouse_id`. From 22.12.2026 `validate_fulfillment_supply_destination` verifies that a newly linked own warehouse belongs to the owner/partner actually executing the pipeline stage. The earlier requirement that the warehouse is FBS-enabled is cancelled.
- A WMS warehouse referenced by an FBS supply cannot be deleted: the FK uses `ON DELETE RESTRICT`. Renaming it is safe because the UUID remains exact and `warehouse_name` preserves the name that was shown when the supply was created.
- Production verification after migration: 143 existing rows classified as FBO, 0 FBS rows before first user-created FBS supply, 0 invalid destination types and 0 invalid FBS reference combinations.

## Fulfillment reception WMS warehouse (applied 31.08.2026)

- Patch: `supabase/patch_fulfillment_wms_warehouse.sql`.
- `batch_pipeline_stages` and legacy `fulfillment_batches`: `wms_warehouse_id`, immutable snapshot `wms_warehouse_name`, `warehouse_corrected_at`.
- `fulfillment_stage_stock.wms_warehouse_id`: physical location of the completed stage stock; it is inherited from the stage/batch instead of `fulfillment_items.notes`.
- `fulfillment_reception_history.is_correction`: distinguishes ordinary edits before reception completion from corrections after it.
- `fulfillment_stage_warehouse_history`: append-only old/new warehouse audit per stage or legacy batch.
- `fulfillment_reception_is_completed(batch, stage)`: the boundary for correction semantics. It does not complete a pipeline stage and does not transfer products.
- Triggers validate that the warehouse belongs to the stage executor/company, require it when reception completes, forbid physical item deletion after reception, and keep completed stock aligned after corrections.
- `get_wms_warehouse_products(uuid)`: account-scoped current active stock for the WMS warehouse, including pipeline stage stock and completed legacy batches.
- Safe backfill assigns only the sole WMS warehouse of an executor; ambiguous historical stages remain unassigned.
- Deployment status: applied through Supabase Management API after a full transactional `ROLLBACK` check. Structural verification, authenticated pipeline behavior and completed legacy/RPC rollback tests passed.

## Fulfillment Excel contents import (applied in production)

- Patch: `supabase/patch_fulfillment_box_excel_import.sql`.
- Excel is parsed and validated client-side, then the complete intended replacement is sent to a transactional RPC. A product barcode must contain exactly 13 digits; quantity and box number must be positive integers; duplicate `barcode + box` rows are aggregated.
- A row containing only a box number may create a missing empty box, but never clears an existing box. If a box has product rows in the file, the specified content fully replaces that box; boxes absent from the file remain unchanged.
- An active FBS stock allocation blocks unsafe replacement of the affected content.
- Active KIZ records of replaced contents are archived into history with the Excel-replacement reason instead of being silently deleted. Re-scanning an archived KIZ can bind it to the new item without incorrectly increasing already imported quantity.

## Fulfillment KIZ inventory and transgran (repository state 17–22.09.2026)

- `fulfillment_kiz_pairs` stores the physical `box + product barcode + original/normalized KIZ` relationship, GTIN/serial, product/hierarchy snapshots, operator and scanner identity, and `draft/committed/deleted/replaced` lifecycle. `fulfillment_kiz_events` is immutable audit history.
- KIZ intake preserves meaningful GS1 separators, rejects duplicate active codes and separates scanning from final box commit. Product/GTIN links can be prepared and confirmed, but physical intake does not require a currently available Teksher cabinet.
- Parent removal and Excel content replacement move affected KIZ to `deleted/replaced` through audited database paths. FBO shipping is blocked while the supply has unresolved `draft` pairs.
- Historical 17–22.09.2026 shape: `transgran_shipments` then allowed only FBO and FBS source kinds. From 10.12.2026 an operation source is also allowed; see the top section. Events still cannot be edited. From 21.12.2026 a controlled delete of an unsent document may remove its events; see the top section.
- Teksher operation lifecycle and СПОТ lifecycle are distinct: diagnostic/create/sync/cancel belongs to Teksher, while СПОТ channel, carrier, vehicle, QR and customs declarations are stored separately.
- Relevant patches: `patch_fulfillment_kiz_inventory.sql`, `patch_fulfillment_kiz_gtin_links.sql`, `patch_fulfillment_kiz_independent_of_teksher.sql`, `patch_transgran_workflow.sql`, `patch_teksher_emission_product_groups.sql`.
- These migrations exist in `origin/main`; their exact deployed production version was not independently revalidated during the 24.09.2026 Memory Bank audit and must be checked before a future backend change.

## Fulfillment WB box-code registry (applied in production)

- Patch: `supabase/patch_fulfillment_wb_box_code_registry.sql`.
- `fulfillment_wb_box_code_registry` stores the verified pair `wb_barcode + wb_external_barcode` by stable business key `supply_id + box_number`; the pair is not identified by the temporary UUID of `fulfillment_boxes`.
- Creation/recreation trigger restores the deterministic system barcode and the saved WB pair when the same box number returns after deletion.
- The exact-set apply RPC validates the entire supply and writes atomically. Missing and extra numbers, duplicate codes, half-filled pairs and tenant/permission mismatches reject the whole operation; partial assignment is forbidden.
- Direct mutation of WB-code columns and old API-assignment functions are guarded/disabled. Changing `fulfillment_supplies.wb_supply_id` clears the old WB registry/mapping and cached WB metadata, while system barcodes and box contents remain intact.
- `wb-supply` may synchronize safe supply metadata, but package codes returned by WB API are not persisted as physical-box identity.

## Fulfillment Excel action history (local, not yet production)

- Pending patch: `supabase/patch_fulfillment_excel_action_history.sql`, paired with local commit `b86d7c9`.
- `fulfillment_excel_action_history` is append-only and records successful mutating imports of box contents and WB codes: actor, timestamp, source filename, action/result and exact before/after JSON snapshots.
- Re-uploading an identical WB mapping is recorded as `unchanged` without rewriting the registry. Excel downloads are not audit events; automatic rollback/restoration is deliberately absent.
- RPC access verifies `fulfillment_manage`, including the actual pipeline-stage executor; direct authenticated writes to the WB registry and legacy mutating bypasses are closed.
- Deployment order is mandatory: apply and verify this SQL/RLS/RPC patch first, then publish the frontend that calls it. Until both steps are complete, history and the strengthened permission layer are not production capabilities.

## Important SQL Patterns

### Store Code Generation
Implemented with `generate_store_code()` plus insert trigger logic.

### Shipment Numbering
Implemented through `create_shipment(...)` function:
- calculates next number per store
- inserts shipment
- writes initial history row

### Arrival Date Logic
`handle_arrival_date()` sets date only if:
- status is `Прибыл`
- `arrival_date` is null

This preserves manual editing.

### Status History Logging
`log_shipment_status_change()` writes append-only history when status changes on update.

## Risks To Revisit
- concurrency behavior of the shipment numbering strategy in live Supabase
- exact RLS coverage after auth is connected
- recursion issue in current `account_members`-based policies
- policy naming collisions if schema is rerun multiple times without guards
