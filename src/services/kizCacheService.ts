import { kizHasCryptoTail, kizIdentity } from '../lib/kizCode'
import { gtinAttributeValue, parseGtinGoodsName } from '../lib/gtinGoods'
import { supabase } from '../lib/supabase'

export type CachedCode = {
  id: string
  code?: string
  barcode?: string
  gtin?: string
  status?: string
  issueDate?: string
  createdDate?: string
  emissionDate?: string
}

export type CachedOperation = {
  id: string
  operationId: string
  operationType?: string
  type?: string
  status?: string
  kmsCount?: number
  codesCount?: number
  gtin?: string
  createdAt?: string
  createdDate?: string
  productGroupCode?: string | null
  product: Record<string, unknown> | null
  applyAwaiting?: boolean | null
  processDescription?: string | null
}

export type PrintCode = {
  code: string
  gtin: string
  serial: string
}

export type LabelGoods = {
  name: string
  article: string
  color: string
  size: string
}

const PAGE = 20

function db() {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  return supabase as any
}

function teksherGateway(message: string): boolean {
  return /502|503|504|bad gateway|nginx\/|edge function returned a non-2xx/i.test(message)
}

async function teksherInvokeOnce(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client = db()
  const { data: { session } } = await client.auth.getSession()
  if (!session) throw new Error('Сессия истекла. Войдите снова.')
  const { data, error } = await client.functions.invoke('teksher-auth', {
    body,
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (error) {
    let message = error.message || 'Не удалось обратиться к Teksher'
    const context = (error as { context?: Response }).context
    if (context) {
      try {
        const payload = await context.clone().json() as { error?: string }
        if (payload?.error) message = payload.error
      } catch { /* the function returned a non-JSON body */ }
    }
    throw new Error(message)
  }
  const payload = (data ?? {}) as Record<string, unknown>
  if (typeof payload.error === 'string' && payload.error) throw new Error(payload.error)
  return payload
}

async function teksherInvoke(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  let last: Error | null = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await teksherInvokeOnce(body)
    } catch (reason) {
      last = reason instanceof Error ? reason : new Error('Не удалось обратиться к Teksher')
      if (!teksherGateway(last.message) || attempt === 2) throw last
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)))
    }
  }
  throw last ?? new Error('Не удалось обратиться к Teksher')
}

export const TEKSHER_PAGE_SIZES = [10, 20, 50, 100] as const
export type TeksherPageSize = (typeof TEKSHER_PAGE_SIZES)[number]

export function teksherPageSize(value: number): TeksherPageSize {
  return TEKSHER_PAGE_SIZES.includes(value as TeksherPageSize) ? value as TeksherPageSize : 20
}

async function syncList(
  storeId: string,
  action: 'sync_codes' | 'sync_operations',
  size: TeksherPageSize,
  onPage?: (page: number, total: number | null) => void,
): Promise<void> {
  let startedAt = ''
  for (let page = 0; page < 2000; page++) {
    const payload = await teksherInvoke({
      store_id: storeId,
      action,
      page,
      size,
      started_at: startedAt || undefined,
    })
    startedAt = String(payload.started_at ?? startedAt)
    const total = typeof payload.total === 'number' ? payload.total : null
    onPage?.(page + 1, total)
    if (payload.last === true) return
  }
  throw new Error('Teksher отдал слишком длинный список. Нажмите «Обновить» ещё раз.')
}

export function syncCachedCodes(storeId: string, size: TeksherPageSize, onPage?: (page: number, total: number | null) => void): Promise<void> {
  return syncList(storeId, 'sync_codes', size, onPage)
}

export async function syncCachedCodesQuick(storeId: string, size: TeksherPageSize): Promise<number> {
  const payload = await teksherInvoke({
    store_id: storeId,
    action: 'sync_codes',
    page: 0,
    size,
    partial: true,
  })
  return Number(payload.count ?? 0)
}

export function syncAllOperations(storeId: string, onPage?: (page: number, total: number | null) => void): Promise<void> {
  return syncList(storeId, 'sync_operations', 100, onPage)
}

export async function syncCachedOperations(storeId: string): Promise<{ written: number; checked: number }> {
  const payload = await teksherInvoke({
    store_id: storeId,
    action: 'sync_operations_recent',
  })
  return {
    written: Number(payload.count ?? 0),
    checked: Number(payload.checked ?? 0),
  }
}

export async function fetchCachedCodes(
  storeId: string,
  page: number,
  status: string,
): Promise<{ items: CachedCode[]; total: number }> {
  const client = db()
  let query = client.from('teksher_codes')
    .select('teksher_id, code, barcode, gtin, status, issue_date, created_date, emission_date', { count: 'exact' })
    .eq('store_id', storeId)
    .order('created_date', { ascending: false, nullsFirst: false })
  if (status) query = query.eq('status', status)
  const from = page * PAGE
  const { data, error, count } = await query.range(from, from + PAGE - 1)
  if (error) throw new Error('Не удалось прочитать коды из базы.')
  const items = ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.teksher_id ?? ''),
    code: (row.code as string | null) ?? undefined,
    barcode: (row.barcode as string | null) ?? undefined,
    gtin: (row.gtin as string | null) ?? undefined,
    status: (row.status as string | null) ?? undefined,
    issueDate: (row.issue_date as string | null) ?? undefined,
    createdDate: (row.created_date as string | null) ?? undefined,
    emissionDate: (row.emission_date as string | null) ?? undefined,
  }))
  return { items, total: count ?? items.length }
}

function cachedOperation(row: Record<string, unknown>): CachedOperation {
  return {
    id: String(row.operation_id ?? ''),
    operationId: String(row.operation_id ?? ''),
    operationType: (row.operation_type as string | null) ?? undefined,
    type: (row.type as string | null) ?? undefined,
    status: (row.status as string | null) ?? undefined,
    kmsCount: row.kms_count == null ? undefined : Number(row.kms_count),
    codesCount: row.codes_count == null ? undefined : Number(row.codes_count),
    gtin: (row.gtin as string | null) ?? undefined,
    createdAt: (row.created_at_teksher as string | null) ?? undefined,
    createdDate: (row.created_date as string | null) ?? undefined,
    productGroupCode: (row.product_group_code as string | null) ?? null,
    product: (row.product as Record<string, unknown> | null) ?? null,
    applyAwaiting: row.apply_awaiting === true ? true : row.apply_awaiting === false ? false : null,
    processDescription: typeof row.process_description === 'string' && row.process_description.trim() ? row.process_description.trim() : null,
  }
}

export async function checkApplyBatch(storeId: string): Promise<{ checked: number; saved: number; remaining: number }> {
  const payload = await teksherInvoke({
    store_id: storeId,
    action: 'check_apply_batch',
  })
  return {
    checked: Number(payload.checked ?? 0),
    saved: Number(payload.saved ?? 0),
    remaining: Number(payload.remaining ?? 0),
  }
}

export async function fetchCachedOperations(
  storeId: string,
  page: number,
  range?: { from: string; to: string } | null,
  types?: string[] | null,
  statuses?: string[] | null,
): Promise<{ items: CachedOperation[]; total: number; pages: number; offset: number }> {
  const client = db()
  const args: Record<string, unknown> = {
    p_store_id: storeId,
    p_page: Math.max(page, 0),
    p_page_size: PAGE,
  }
  if (range) {
    args.p_from = range.from
    args.p_to = range.to
  }
  if (types && types.length > 0) args.p_types = types
  if (statuses && statuses.length > 0) args.p_statuses = statuses
  const { data, error } = await client.rpc('list_teksher_operations_page', args)
  if (error) throw new Error('Не удалось прочитать операции из базы.')
  const payload = (data ?? {}) as { items?: Array<Record<string, unknown>>; total?: number; pages?: number; offset?: number }
  return {
    items: (payload.items ?? []).map(cachedOperation),
    total: payload.total ?? 0,
    pages: Math.max(payload.pages ?? 1, 1),
    offset: payload.offset ?? 0,
  }
}

export async function printOperationIdsOnPage(storeId: string, operationIds: string[]): Promise<string[]> {
  const ids = [...new Set(operationIds.map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) return []
  const client = db()
  const { data, error } = await client.from('kiz_print_codes')
    .select('operation_id')
    .eq('store_id', storeId)
    .in('operation_id', ids)
  if (error) throw new Error('Не удалось прочитать операции с полным кодом.')
  return [...new Set(((data ?? []) as Array<{ operation_id?: string | null }>).map((row) => String(row.operation_id ?? '')).filter(Boolean))]
}

export async function printGtinsOnPage(storeId: string, operationIds: string[]): Promise<Record<string, string[]>> {
  const ids = [...new Set(operationIds.map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) return {}
  const client = db()
  const found = new Map<string, string[]>()
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await client.from('kiz_print_codes')
      .select('operation_id, gtin')
      .eq('store_id', storeId)
      .in('operation_id', ids)
      .order('operation_id')
      .order('gtin')
      .range(from, from + 999)
    if (error) throw new Error('Не удалось прочитать GTIN операций.')
    for (const row of (data ?? []) as Array<{ operation_id?: string | null; gtin?: string | null }>) {
      const operationId = String(row.operation_id ?? '')
      const gtin = String(row.gtin ?? '').replace(/\D/g, '')
      if (!operationId || !gtin) continue
      const list = found.get(operationId) ?? []
      if (!list.includes(gtin)) list.push(gtin)
      found.set(operationId, list)
    }
    if (!data || data.length < 1000) break
  }
  return Object.fromEntries(found)
}

function printKey(gtin: string, serial: string): string {
  return `${gtin}:${serial}`
}

export type PrintCodeCoverage = {
  saved: number
  operationIds: string[]
}

async function operationIdsWithCodes(storeId: string): Promise<string[]> {
  const client = db()
  const ids = new Set<string>()
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await client.from('kiz_print_codes')
      .select('operation_id')
      .eq('store_id', storeId)
      .neq('operation_id', '')
      .range(from, from + 999)
    if (error) throw new Error('Не удалось прочитать операции с полным кодом.')
    for (const row of (data ?? []) as Array<{ operation_id?: string | null }>) {
      if (row.operation_id) ids.add(row.operation_id)
    }
    if (!data || data.length < 1000) break
  }
  return [...ids]
}

export async function loadPrintCodeCoverage(storeId: string): Promise<PrintCodeCoverage> {
  const client = db()
  let saved = 0
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await client.from('kiz_print_codes')
      .select('gtin')
      .eq('store_id', storeId)
      .range(from, from + 999)
    if (error) throw new Error('Не удалось прочитать сохранённые коды печати.')
    const rows = (data ?? []) as unknown[]
    saved += rows.length
    if (rows.length < 1000) break
  }
  return { saved, operationIds: await operationIdsWithCodes(storeId) }
}

async function savedPrintIdentities(storeId: string): Promise<Map<string, string>> {
  const client = db()
  const found = new Map<string, string>()
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await client.from('kiz_print_codes')
      .select('gtin, serial')
      .eq('store_id', storeId)
      .range(from, from + 999)
    if (error) throw new Error('Не удалось прочитать сохранённые коды печати.')
    const rows = (data ?? []) as Array<{ gtin?: string | null; serial?: string | null }>
    for (const row of rows) {
      if (row.gtin && row.serial) found.set(row.serial, row.gtin)
    }
    if (rows.length < 1000) break
  }
  return found
}

export async function linkPrintCodesOnPage(storeId: string, operationIds: string[]): Promise<{ operationIds: string[]; gateway: boolean }> {
  const saved = await savedPrintIdentities(storeId)
  const known = new Set(await operationIdsWithCodes(storeId))
  let gateway = false
  if (saved.size > 0 && saved.size <= 50) {
    for (const operationId of operationIds) {
      if (known.has(operationId)) continue
      let listed: PrintCode[]
      try {
        listed = await fetchOperationCodes(storeId, operationId)
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : ''
        if (teksherGateway(message)) {
          gateway = true
          break
        }
        continue
      }
      const codes: string[] = []
      for (const item of listed) {
        const identity = kizIdentity(item.code) ?? (item.gtin && item.serial ? { gtin: item.gtin, serial: item.serial } : null)
        if (!identity || saved.get(identity.serial) !== identity.gtin) continue
        const full = await loadPrintCodes(storeId, [identity.serial])
        const code = full.get(printKey(identity.gtin, identity.serial))
        if (code) codes.push(code)
      }
      if (codes.length === 0) continue
      const accountId = await printAccountId(storeId)
      if (!accountId) continue
      await savePrintCodes(accountId, storeId, codes, operationId)
      known.add(operationId)
    }
  }
  return { operationIds: [...known], gateway }
}

export async function fetchPrintCsv(storeId: string, operationId: string, confirmApply = false): Promise<{ needsApply: boolean; file: string; applied: boolean; fileOperationId: string }> {
  const payload = await teksherInvoke({
    store_id: storeId,
    action: 'capture_print_csv',
    operationId,
    confirmApply,
  })
  return {
    needsApply: payload.needsApply === true,
    file: typeof payload.file === 'string' ? payload.file : '',
    applied: payload.applied === true,
    fileOperationId: typeof payload.fileOperationId === 'string' ? payload.fileOperationId : '',
  }
}

export async function fetchOperationReady(storeId: string, orderId: string): Promise<boolean> {
  const payload = await teksherInvoke({
    store_id: storeId,
    action: 'operation_ready',
    orderId,
  })
  if (payload.ready === true) return true
  if (payload.ready === false) return false
  throw new Error('Teksher не ответил, ждёт ли заказ нанесение.')
}

async function printAccountId(storeId: string): Promise<string> {
  const client = db()
  const { data, error } = await client.from('kiz_print_codes')
    .select('account_id')
    .eq('store_id', storeId)
    .limit(1)
  if (error) return ''
  return String((data?.[0] as { account_id?: string } | undefined)?.account_id ?? '')
}

export async function savePrintCodes(accountId: string, storeId: string, codes: string[], operationId = ''): Promise<number> {
  const rows = codes.flatMap((value) => {
    const identity = kizIdentity(value)
    if (!identity || !kizHasCryptoTail(value)) return []
    return [{
      account_id: accountId,
      store_id: storeId,
      operation_id: operationId,
      gtin: identity.gtin,
      serial: identity.serial,
      code: value,
      updated_at: new Date().toISOString(),
    }]
  })
  const client = db()
  for (let index = 0; index < rows.length; index += 200) {
    const chunk = rows.slice(index, index + 200)
    const { error } = await client.from('kiz_print_codes').upsert(chunk, { onConflict: 'store_id,operation_id,gtin,serial' })
    if (error) {
      const denied = error.code === '42501' || /row-level security|permission denied/i.test(error.message ?? '')
      throw new Error(denied
        ? 'Сохранять полные коды может владелец, администратор или сотрудник с правом «Управление стикерами».'
        : 'Не удалось сохранить полные коды. Таблица печати ещё не создана в базе.')
    }
  }
  return rows.length
}

async function loadPrintCodes(storeId: string, serials: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  const unique = [...new Set(serials)]
  const client = db()
  for (let index = 0; index < unique.length; index += 100) {
    const chunk = unique.slice(index, index + 100)
    const { data, error } = await client.from('kiz_print_codes')
      .select('gtin, serial, code')
      .eq('store_id', storeId)
      .in('serial', chunk)
    if (error) throw new Error('Не удалось прочитать сохранённые коды печати.')
    for (const row of data ?? []) {
      found.set(printKey(row.gtin, row.serial), row.code)
    }
  }
  return found
}

async function loadOperationPrintCodes(storeId: string, operationId: string): Promise<PrintCode[]> {
  const client = db()
  const rows: PrintCode[] = []
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await client.from('kiz_print_codes')
      .select('gtin, serial, code')
      .eq('store_id', storeId)
      .eq('operation_id', operationId)
      .range(from, from + 999)
    if (error) throw new Error('Не удалось прочитать сохранённые коды печати.')
    for (const row of (data ?? []) as Array<{ gtin?: string | null; serial?: string | null; code?: string | null }>) {
      if (!row.gtin || !row.serial || !row.code || !kizHasCryptoTail(row.code)) continue
      rows.push({ gtin: row.gtin, serial: row.serial, code: row.code })
    }
    if (!data || data.length < 1000) break
  }
  return rows
}

export async function resolvePrintCodes(storeId: string, operationId: string, _expectedCount = 0): Promise<PrintCode[]> {
  const saved = await loadOperationPrintCodes(storeId, operationId)
  if (saved.length > 0) return saved
  const listed = await fetchOperationCodes(storeId, operationId)
  if (listed.length === 0) return []
  const identities = listed.map((item) => kizIdentity(item.code) ?? (item.gtin && item.serial ? { gtin: item.gtin, serial: item.serial } : null))
  const stored = await loadPrintCodes(storeId, identities.flatMap((item) => item ? [item.serial] : []))
  let missing = 0
  const ready = listed.map((item, index) => {
    const identity = identities[index]
    const full = identity ? stored.get(printKey(identity.gtin, identity.serial)) : undefined
    if (!identity || !full || !kizHasCryptoTail(full)) {
      missing += 1
      return item
    }
    return { code: full, gtin: identity.gtin, serial: identity.serial }
  })
  if (missing > 0) {
    throw new Error(`Нельзя печатать: полного кода нет у ${missing} из ${listed.length}. Загрузите файл печати Текшера, в котором есть хвост 91/92.`)
  }
  const accountId = await printAccountId(storeId)
  if (accountId) await savePrintCodes(accountId, storeId, ready.map((item) => item.code), operationId)
  return ready
}

export async function fetchOperationCodes(storeId: string, operationId: string): Promise<PrintCode[]> {
  const payload = await teksherInvoke({ store_id: storeId, action: 'operation_codes', operationId })
  const items = Array.isArray(payload.items) ? payload.items : []
  return items
    .map((item) => {
      const row = item as Record<string, unknown>
      return {
        code: String(row.code ?? ''),
        gtin: String(row.gtin ?? ''),
        serial: String(row.serial ?? ''),
      }
    })
    .filter((item) => item.code)
}

export async function fetchLabelGoods(storeId: string, gtin: string): Promise<LabelGoods> {
  const empty = { name: '', article: '', color: '', size: '' }
  if (!gtin) return empty
  const client = db()
  const { data: catalog } = await client.from('teksher_products')
    .select('name, full_name, attributes')
    .eq('store_id', storeId)
    .eq('gtin', gtin)
    .limit(1)
  const catalogRow = catalog?.[0] as { name?: string | null; full_name?: string | null; attributes?: unknown } | undefined
  const name = String(catalogRow?.full_name ?? '').trim() || String(catalogRow?.name ?? '').trim()
  const fields = parseGtinGoodsName(name)
  return {
    name,
    article: gtinAttributeValue(catalogRow?.attributes, ['артикул']) || fields.article,
    color: gtinAttributeValue(catalogRow?.attributes, ['цвет']) || fields.color,
    size: gtinAttributeValue(catalogRow?.attributes, ['размер']) || fields.size,
  }
}
