/**
 * wb-fbs — прокси для WB Marketplace FBS API
 * Управление FBS-заказами и остатками
 * Без внешних импортов — только Deno fetch()
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const WB_BASE = 'https://marketplace-api.wildberries.ru'
const WB_DOCUMENTS_BASE = 'https://documents-api.wildberries.ru'
const WB_READ_ATTEMPTS = 3
const WB_REQUEST_TIMEOUT_MS = 20_000
const SUPPLY_DELETE_TIMEOUT_MS = 10_000
const WB_PAGE_LIMIT = 1000

type WbOrderStatus = {
  supplierStatus: string
  wbStatus: string
}

function isAssemblyCancelledStatus(supplierStatus: string, wbStatus: string): boolean {
  return ['cancel', 'canceled', 'cancelled'].includes(supplierStatus.toLowerCase())
    || ['canceled', 'cancelled', 'declined_by_client'].includes(wbStatus.toLowerCase())
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } })
}
function err(msg: string, status = 400) {
  return new Response(JSON.stringify({ error: msg }), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

// ── Supabase helpers (pure fetch, no SDK) ───────────────────────────────────

async function sbAuthGetUser(token: string): Promise<string | null> {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: token, apikey: SUPABASE_ANON_KEY },
  })
  if (!r.ok) return null
  const d = await r.json()
  return d?.id ?? null
}

// REST query helper — returns rows[]
async function sbGet(table: string, params: string, serviceRole = false): Promise<Record<string, unknown>[]> {
  const key = serviceRole ? SUPABASE_SERVICE_KEY : SUPABASE_ANON_KEY
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
  })
  if (!r.ok) throw new Error(`DB ${r.status}: ${await r.text()}`)
  return r.json()
}

// PostgREST ограничивает один ответ тысячей строк. Для фоновой сверки нужно
// прочитать все активные заказы/поставки, поэтому идём диапазонами.
async function sbGetAll(table: string, params: string, serviceRole = false): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  const key = serviceRole ? SUPABASE_SERVICE_KEY : SUPABASE_ANON_KEY
  for (let offset = 0; offset < 1_000_000; offset += 1000) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        Range: `${offset}-${offset + 999}`,
      },
    })
    if (!r.ok) throw new Error(`DB ${r.status}: ${await r.text()}`)
    const page = await r.json() as Record<string, unknown>[]
    rows.push(...page)
    if (page.length < 1000) return rows
  }
  throw new Error(`DB pagination exceeded the safety limit for ${table}`)
}

async function sbWrite(
  table: string,
  method: 'POST' | 'PATCH',
  body: unknown,
  params = '',
  prefer = 'return=representation',
): Promise<Record<string, unknown>[]> {
  const suffix = params ? `?${params}` : ''
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}${suffix}`, {
    method,
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Prefer: prefer,
    },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`DB ${r.status}: ${await r.text()}`)
  const text = await r.text()
  return text ? parseWbJson(text) : []
}

async function sbDelete(table: string, params: string): Promise<void> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
    method: 'DELETE',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      Prefer: 'return=minimal',
    },
  })
  if (!r.ok) throw new Error(`DB ${r.status}: ${await r.text()}`)
}

async function sbRpc<T>(functionName: string, body: unknown): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${functionName}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`DB ${r.status}: ${await r.text()}`)
  const responseText = await r.text()
  return (responseText ? parseWbJson(responseText) : undefined) as T
}

type WbStickerCatalogRow = {
  orderId: string | number
  barcode?: string | number
  partA?: string | number
  partB?: string | number
  file?: string
}

async function fetchWbStickers(apiKey: string, orderIds: string[], includeFile: boolean) {
  const response = await wbReadJson(apiKey, '/api/v3/orders/stickers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: wbOrderIdsBody(orderIds),
  }, { type: 'png', width: '58', height: '40' })
  const stickers = ((response as { stickers?: WbStickerCatalogRow[] })?.stickers ?? [])
  return includeFile ? stickers : stickers.map(({ file: _file, ...sticker }) => sticker)
}

async function cacheWbStickerCatalog(
  accountId: string,
  storeId: string,
  stickers: WbStickerCatalogRow[],
  supportsSgtin = false,
) {
  const rows = stickers.flatMap((sticker) => {
    const orderId = String(sticker.orderId ?? '')
    const partA = String(sticker.partA ?? '')
    const partB = String(sticker.partB ?? '')
    const qrValue = String(sticker.barcode ?? '') || `${partA}${partB}`
    return orderId && qrValue ? [{
      account_id: accountId,
      store_id: storeId,
      order_id: orderId,
      qr_value: qrValue,
      part_a: partA || null,
      part_b: partB || null,
      supports_sgtin: supportsSgtin,
      fetched_at: new Date().toISOString(),
    }] : []
  })
  if (rows.length > 0) {
    await sbWrite(
      'fbs_wb_qr_catalog',
      'POST',
      rows,
      'on_conflict=store_id,order_id',
      `${supportsSgtin ? 'resolution=merge-duplicates' : 'resolution=ignore-duplicates'},return=minimal`,
    )
  }
}

function metadataOrders(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value as Record<string, unknown>[]
  const object = value as Record<string, unknown> | null
  for (const key of ['orders', 'meta', 'data']) {
    if (Array.isArray(object?.[key])) return object[key] as Record<string, unknown>[]
  }
  return []
}

function metadataOrderId(value: Record<string, unknown>): string {
  return String(value.orderId ?? value.order_id ?? value.id ?? '')
}

function currentSgtins(value: Record<string, unknown> | undefined): string[] {
  if (!value) return []
  const nested = value.meta && typeof value.meta === 'object' ? value.meta as Record<string, unknown> : value
  const raw = nested.sgtin ?? nested.sgtins
  if (Array.isArray(raw)) return raw.map(String)
  if (raw && typeof raw === 'object') {
    const inner = (raw as Record<string, unknown>).value
    if (Array.isArray(inner)) return inner.map(String)
    if (typeof inner === 'string' && inner) return [inner]
  }
  if (typeof raw === 'string' && raw) return [raw]
  const detail = metadataDetail(value, 'sgtin')
  const detailValue = detail?.value
  if (Array.isArray(detailValue)) return detailValue.map(String).filter(Boolean)
  return typeof detailValue === 'string' && detailValue ? [detailValue] : []
}

function metadataDetail(value: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
  if (!value) return undefined
  const details = Array.isArray(value.metaDetails) ? value.metaDetails as Record<string, unknown>[] : []
  return details.find((detail) => String(detail.key ?? detail.type ?? '').toLowerCase() === key.toLowerCase())
}

function metadataSupportsSgtin(value: Record<string, unknown> | undefined): boolean {
  if (!value) return false
  const meta = value.meta && typeof value.meta === 'object' ? value.meta as Record<string, unknown> : {}
  if (Object.prototype.hasOwnProperty.call(meta, 'sgtin') || Object.prototype.hasOwnProperty.call(value, 'sgtin')) return true
  return Boolean(metadataDetail(value, 'sgtin'))
}

function metadataSgtinSent(value: Record<string, unknown> | undefined): boolean {
  if (currentSgtins(value).length > 0) return true
  return String(metadataDetail(value, 'sgtin')?.decision ?? '').toLowerCase() === 'filled'
}

type CachedKizState = {
  requires_kiz?: boolean
  sent_to_wb?: boolean
  checked_at?: string
}

async function loadKizStateMap(storeId: string) {
  const rows = await sbGetAll(
    'fbs_kiz_order_states',
    `store_id=eq.${encodeURIComponent(storeId)}&select=order_id,requires_kiz,sent_to_wb,checked_at&order=order_id.asc`,
    true,
  )
  return new Map(rows.map((row) => [String(row.order_id ?? ''), row as CachedKizState]))
}

async function cacheKizOrderStates(
  accountId: string,
  storeId: string,
  metadata: Record<string, unknown>[],
  requestedOrderIds: string[] = [],
  existingStates?: Map<string, CachedKizState>,
) {
  const metadataByOrderId = new Map(metadata.flatMap((meta) => {
    const orderId = metadataOrderId(meta)
    return orderId ? [[orderId, meta] as const] : []
  }))
  const stateByOrderId = existingStates ?? await loadKizStateMap(storeId)
  const orderIds = requestedOrderIds.length > 0
    ? [...new Set(requestedOrderIds.map(String).filter((orderId) => Boolean(orderId) && metadataByOrderId.has(orderId)))]
    : [...metadataByOrderId.keys()]
  const rows = orderIds.map((orderId) => {
    const meta = metadataByOrderId.get(orderId)
    const previous = stateByOrderId.get(orderId)
    return {
      account_id: accountId,
      store_id: storeId,
      order_id: orderId,
      // Подтверждённый WB зелёный статус нельзя снимать из-за пустого или
      // неполного следующего ответа API. Отрицательный ответ лишь не добавляет
      // нового подтверждения.
      requires_kiz: previous?.requires_kiz === true || metadataSupportsSgtin(meta),
      sent_to_wb: previous?.sent_to_wb === true || metadataSgtinSent(meta),
      checked_at: new Date().toISOString(),
    }
  })
  if (rows.length === 0) return
  await sbWrite(
    'fbs_kiz_order_states',
    'POST',
    rows,
    'on_conflict=store_id,order_id',
    'resolution=merge-duplicates,return=minimal',
  )
  for (const row of rows) stateByOrderId.set(row.order_id, row)
  const wbKizRows = orderIds.flatMap((orderId) => {
    const sgtin = currentSgtins(metadataByOrderId.get(orderId))[0]
    return sgtin ? [{ order_id: orderId, sgtin }] : []
  })
  if (wbKizRows.length > 0) {
    try {
      await sbRpc('record_fbs_wb_kiz_pairs', { p_account_id: accountId, p_store_id: storeId, p_rows: wbKizRows })
    } catch (recordError) {
      console.error(JSON.stringify({ scope: 'wb-fbs', event: 'wb_kiz_pairs_record_failed', store_id: storeId, error: String(recordError) }))
    }
  }
}

async function refreshKizOrderStatesFromWb(
  apiKey: string,
  accountId: string,
  storeId: string,
  orderIds: string[],
  knownStates?: Map<string, CachedKizState>,
) {
  const uniqueOrderIds = [...new Set(orderIds.map(String).filter(Boolean))]
  const existingStates = knownStates ?? await loadKizStateMap(storeId)
  let checked = 0
  for (let index = 0; index < uniqueOrderIds.length; index += 100) {
    const batchIds = uniqueOrderIds.slice(index, index + 100)
    const metaResponse = await wbReadJson(apiKey, '/api/marketplace/v3/orders/meta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: wbOrderIdsBody(batchIds),
    })
    await cacheKizOrderStates(accountId, storeId, metadataOrders(metaResponse), batchIds, existingStates)
    checked += batchIds.length
  }
  return checked
}

async function kizOrdersToRefresh(storeId: string, onlyMissing: boolean, forceRefresh: boolean) {
  const orderRows = await sbGetAll(
    'fbs_orders',
    `store_id=eq.${encodeURIComponent(storeId)}&supplier_status=in.(confirm,complete)&is_in_latest_snapshot=eq.true&select=wb_order_id,supplier_status,wb_system_status,data&order=wb_order_id.asc`,
    true,
  )
  const existingStates = await loadKizStateMap(storeId)
  const eligibleCatalogRows = onlyMissing ? await sbGetAll(
    'fbs_wb_qr_catalog',
    `store_id=eq.${encodeURIComponent(storeId)}&supports_sgtin=eq.true&select=order_id&order=order_id.asc`,
    true,
  ) : []
  const eligibleCatalogIds = new Set(eligibleCatalogRows.map((row) => String(row.order_id ?? '')))
  const orderIds = orderRows.flatMap((row) => {
    const orderId = String(row.wb_order_id ?? '')
    if (!orderId) return []
    if (!onlyMissing) return [orderId]
    const supplierStatus = String(row.supplier_status ?? '')
    const wbStatus = String(row.wb_system_status ?? '')
    // Быстрая проверка нужна только пока заказ находится на рабочем пути FBS.
    // Завершённые и отменённые заказы уже не могут вернуться к отправке КИЗ.
    const isActiveKizStage = (supplierStatus === 'confirm' && wbStatus === 'waiting')
      || (supplierStatus === 'complete' && !finalWbStatuses.has(wbStatus))
    if (!isActiveKizStage) return []
    const state = existingStates.get(orderId)
    if (state?.sent_to_wb === true) return []
    const checkedAt = state?.checked_at ? new Date(state.checked_at).getTime() : Number.NaN
    if (!forceRefresh && Number.isFinite(checkedAt) && Date.now() - checkedAt < 5 * 60_000) return []
    const raw = (row.data ?? {}) as Record<string, unknown>
    const required = Array.isArray(raw.requiredMeta) ? raw.requiredMeta.map(String) : []
    const optional = Array.isArray(raw.optionalMeta) ? raw.optionalMeta.map(String) : []
    const requiresKiz = state?.requires_kiz === true
      || eligibleCatalogIds.has(orderId)
      || required.includes('sgtin')
      || optional.includes('sgtin')
    return requiresKiz ? [orderId] : []
  })
  return { orderIds, existingStates }
}

// ── WB helpers ───────────────────────────────────────────────────────────────

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jwtRole(token: string): string | null {
  try {
    const payload = token.split('.')[1]
    if (!payload) return null
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')))
    return typeof decoded?.role === 'string' ? decoded.role : null
  } catch {
    return null
  }
}

function retryDelayMs(attempt: number, response?: Response) {
  const retryAfter = response?.headers.get('Retry-After')
  if (retryAfter && Number.isFinite(Number(retryAfter))) return Math.max(0, Number(retryAfter) * 1000)
  return (attempt === 1 ? 1000 : 3000) + Math.floor(Math.random() * 300)
}

function shouldRetryStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504
}

function parseWbJson(text: string): any {
  // JSON.parse округляет int64 больше Number.MAX_SAFE_INTEGER. До разбора
  // превращаем такие числа в строки, сохраняя каждый разряд WB ID/курсора.
  const safeText = text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
  return JSON.parse(safeText)
}

function wbId(value: unknown): string {
  const id = String(value ?? '').trim()
  if (!/^\d+$/.test(id)) throw new Error(`WB вернул некорректный int64 ID: ${id || 'пусто'}`)
  return id
}

function wbOrderIdsBody(orderIds: string[]): string {
  const ids = orderIds.map(wbId)
  return `{"orders":[${ids.join(',')}]}`
}

async function wbReadJson(
  apiKey: string,
  path: string,
  init: RequestInit = {},
  params?: Record<string, string>,
) {
  const url = new URL(`${WB_BASE}${path}`)
  if (params) Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v))
  let lastError: unknown = null

  for (let attempt = 1; attempt <= WB_READ_ATTEMPTS; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), WB_REQUEST_TIMEOUT_MS)
    let response: Response | undefined
    try {
      response = await fetch(url.toString(), {
        ...init,
        headers: { Authorization: apiKey, ...(init.headers ?? {}) },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) throw new Error('no_permission')
      if (response.ok) return parseWbJson(await response.text())

      const responseText = await response.text()
      lastError = new Error(`WB ${response.status}: ${responseText}`)
      if (!shouldRetryStatus(response.status) || attempt === WB_READ_ATTEMPTS) throw lastError
    } catch (requestError) {
      lastError = requestError
      if (
        String(requestError).includes('no_permission')
        || (response && !shouldRetryStatus(response.status))
        || attempt === WB_READ_ATTEMPTS
      ) throw requestError
    } finally {
      clearTimeout(timeout)
    }

    const delayMs = retryDelayMs(attempt, response)
    console.warn(JSON.stringify({ scope: 'wb-fbs', event: 'wb_read_retry', path, attempt, delay_ms: delayMs, error: String(lastError) }))
    await sleep(delayMs)
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function wbGet(apiKey: string, path: string, params?: Record<string, string>) {
  return wbReadJson(apiKey, path, {}, params)
}

async function wbDocumentsReadJson(
  apiKey: string,
  path: string,
  init: RequestInit = {},
  params?: Record<string, string>,
) {
  const url = new URL(`${WB_DOCUMENTS_BASE}${path}`)
  if (params) Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value))
  let lastError: unknown = null

  for (let attempt = 1; attempt <= WB_READ_ATTEMPTS; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), WB_REQUEST_TIMEOUT_MS)
    let response: Response | undefined
    try {
      response = await fetch(url.toString(), {
        ...init,
        headers: { Authorization: apiKey, ...(init.headers ?? {}) },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) throw new Error('documents_no_permission')
      if (response.ok) return parseWbJson(await response.text())

      const responseText = await response.text()
      lastError = new Error(`WB Documents ${response.status}: ${responseText}`)
      if (!shouldRetryStatus(response.status) || attempt === WB_READ_ATTEMPTS) throw lastError
    } catch (requestError) {
      lastError = requestError
      if (
        String(requestError).includes('documents_no_permission')
        || (response && !shouldRetryStatus(response.status))
        || attempt === WB_READ_ATTEMPTS
      ) throw requestError
    } finally {
      clearTimeout(timeout)
    }

    const delayMs = Math.min(retryDelayMs(attempt, response), 5000)
    console.warn(JSON.stringify({
      scope: 'wb-fbs', event: 'wb_documents_read_retry', path, attempt,
      delay_ms: delayMs, error: String(lastError),
    }))
    await sleep(delayMs)
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function wbDocumentsGet(apiKey: string, path: string, params?: Record<string, string>) {
  return wbDocumentsReadJson(apiKey, path, {}, params)
}

async function wbDocumentsPost(apiKey: string, path: string, body: unknown) {
  return wbDocumentsReadJson(apiKey, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function wbPostOrderIds(apiKey: string, path: string, orderIds: string[]) {
  return wbReadJson(apiKey, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: wbOrderIdsBody(orderIds),
  })
}

async function wbPut(apiKey: string, path: string, body: unknown) {
  const r = await fetch(`${WB_BASE}${path}`, {
    method: 'PUT',
    headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (r.status === 401 || r.status === 403) throw new Error('no_permission')
  if (!r.ok) throw new Error(`WB ${r.status}: ${await r.text()}`)
  return null
}

function wbProblem(text: string): { code: string; message: string } {
  try {
    const parsed = parseWbJson(text) as Record<string, unknown>
    return {
      code: String(parsed.code ?? '').trim(),
      message: String(parsed.message ?? parsed.detail ?? parsed.title ?? '').trim(),
    }
  } catch {
    return { code: '', message: '' }
  }
}

async function putWbOrderSgtin(apiKey: string, orderId: string, sgtin: string) {
  let retrySeconds = 0
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await fetch(`${WB_BASE}/api/v3/orders/${encodeURIComponent(orderId)}/meta/sgtin`, {
      method: 'PUT',
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sgtins: [sgtin] }),
    })
    if (response.ok) return
    if (response.status === 401 || response.status === 403) throw new Error('Нет доступа к Marketplace API WB')

    const responseText = await response.text()
    const problem = wbProblem(responseText)
    if (response.status === 429) {
      const headerSeconds = Number(response.headers.get('X-Ratelimit-Retry') ?? response.headers.get('Retry-After') ?? '')
      retrySeconds = Number.isFinite(headerSeconds) && headerSeconds > 0 ? headerSeconds : Math.min(2 ** attempt, 30)
      if (attempt < 4) {
        await sleep((retrySeconds * 1000) + 150)
        continue
      }
      throw new Error(`WB временно ограничил частоту запросов. Повторите отправку через ${retrySeconds} сек.`)
    }
    if (response.status === 409 && (problem.code === 'FailedToUpdateMeta' || /Processing status|confirm/i.test(problem.message))) {
      throw new Error('WB отклонил КИЗ: заказ уже не находится «На сборке». После передачи «В доставку» WB не разрешает изменять КИЗ.')
    }
    const wbCode = problem.code ? `, ${problem.code}` : ''
    throw new Error(`WB отклонил КИЗ заказа №${orderId} (HTTP ${response.status}${wbCode}).`)
  }
}

async function wbPatchNoContent(apiKey: string, path: string, rawBody?: string) {
  const r = await fetch(`${WB_BASE}${path}`, {
    method: 'PATCH',
    headers: { Authorization: apiKey, ...(rawBody ? { 'Content-Type': 'application/json' } : {}) },
    ...(rawBody ? { body: rawBody } : {}),
  })
  if (r.status === 401 || r.status === 403) throw new Error('no_permission')
  if (!r.ok) throw new Error(`WB ${r.status}: ${await r.text()}`)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size))
  return result
}

type WbStockValue = { chrtId: number; amount: number }

async function fetchWbStocks(apiKey: string, warehouseId: number, chrtIds: number[]) {
  const result = new Map<number, number>()
  for (const part of chunks(Array.from(new Set(chrtIds)), 1000)) {
    if (!part.length) continue
    const response = await wbReadJson(apiKey, `/api/v3/stocks/${warehouseId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chrtIds: part }),
    }) as { stocks?: WbStockValue[] }
    for (const stock of response?.stocks ?? []) {
      result.set(Number(stock.chrtId), Number(stock.amount) || 0)
    }
  }
  return result
}

type FbsPermission = 'fbs_view' | 'fbs_sync' | 'fbs_full_sync' | 'fbs_assembly' | 'fbs_dispatch' | 'fbs_stocks_manage'

function permissionForFbsAction(action: string, body: Record<string, unknown>): FbsPermission {
  if (action === 'sync_orders') return body.mode === 'full' ? 'fbs_full_sync' : 'fbs_sync'
  if (['sync_orders_fast', 'sync_supplies_fast'].includes(action)) return 'fbs_sync'
  if (action === 'update_stocks') return 'fbs_stocks_manage'
  if (['deliver_supply', 'get_supply_boxes', 'add_supply_boxes', 'delete_supply_boxes'].includes(action)) {
    return 'fbs_dispatch'
  }
  if ([
    'create_supply', 'add_order_to_supply', 'delete_supply', 'get_supply_box_stickers', 'get_supply_qr',
    'get_scan_catalog', 'diagnose_scan_qr', 'get_kiz_order_states', 'submit_marking_session',
    'get_sticker', 'prepare_fast_print_order', 'cancel_fast_print_pair',
  ].includes(action)) return 'fbs_assembly'
  return 'fbs_view'
}

function wbAddToSupplyFailure(status: number, responseText: string) {
  const problem = wbProblem(responseText)
  const normalizedMessage = problem.message.toLocaleLowerCase('ru-RU')
  let kind = 'wb_rejected'
  let message = 'Wildberries не разрешил добавить заказ в эту поставку.'

  if (status === 400) {
    kind = 'invalid_request'
    message = 'Wildberries отклонил данные переноса. Обновите заказы и повторите попытку.'
  } else if (status === 401 || status === 403) {
    kind = 'no_permission'
    message = 'API-ключ магазина не даёт права изменять FBS-поставки.'
  } else if (status === 402) {
    kind = 'wb_access_restricted'
    message = 'Wildberries ограничил доступ магазина к операции с FBS-поставками.'
  } else if (status === 404) {
    kind = 'supply_not_found'
    message = 'Этой поставки больше нет в Wildberries. Выберите другую поставку.'
  } else if (status === 409) {
    kind = 'order_incompatible'
    if (/office|warehouse|склад/.test(normalizedMessage)) {
      kind = 'warehouse_mismatch'
      message = 'Склад заказа не совпадает со складом поставки.'
    } else if (/cargo|габарит/.test(normalizedMessage)) {
      kind = 'cargo_type_mismatch'
      message = 'Габаритный тип заказа не совпадает с типом поставки.'
    } else if (/cross.?border|кроссбордер/.test(normalizedMessage)) {
      kind = 'cross_border_mismatch'
      message = 'Кроссбордерный тип заказа не совпадает с типом поставки.'
    } else if (/b2b/.test(normalizedMessage)) {
      kind = 'b2b_mismatch'
      message = 'B2B-признак заказа не совпадает с признаком поставки.'
    } else if (/closed|done|закрыт/.test(normalizedMessage)) {
      kind = 'supply_closed'
      message = 'Поставка уже закрыта в Wildberries. Выберите активную поставку.'
    } else {
      message = 'Wildberries не разрешил перенести этот заказ в выбранную поставку. Обновите данные и выберите другую активную поставку.'
    }
  } else if (status === 429) {
    kind = 'rate_limited'
    message = 'Wildberries временно ограничил частоту запросов. Повторите попытку через минуту.'
  } else if (status >= 500) {
    kind = 'wb_unavailable'
    message = 'Wildberries временно не отвечает. Заказ не перенесён; повторите попытку позже.'
  }

  return {
    kind,
    message,
    http_status: status,
    wb_code: problem.code || null,
    wb_message: problem.message || null,
  }
}

async function canUseFbsStore(userId: string, storeId: string, permission: FbsPermission) {
  return await sbRpc<boolean>('fbs_user_can_access_store', {
    p_user_id: userId,
    p_store_id: storeId,
    p_permission: permission,
  }) === true
}

async function auditFbsAction(
  accountId: string,
  storeId: string,
  userId: string,
  action: string,
  permission: FbsPermission,
) {
  try {
    await sbWrite('fbs_action_audit', 'POST', {
      account_id: accountId,
      store_id: storeId,
      user_id: userId,
      action,
      details: { permission },
    }, '', 'return=minimal')
  } catch (auditError) {
    console.error(JSON.stringify({ scope: 'wb-fbs', event: 'action_audit_failed', action, error: errorMessage(auditError) }))
  }
}

function stockUpdateError(error: unknown) {
  const message = errorMessage(error)
  if (message.includes('WB 400')) return { message: 'Wildberries отклонил данные остатков. Проверьте товары и количества.', status: 400 }
  if (message.includes('WB 402')) return { message: 'Wildberries требует оплату или ограничил работу магазина.', status: 402 }
  if (message.includes('WB 404')) return { message: 'Склад продавца не найден в Wildberries.', status: 404 }
  if (message.includes('WB 406')) return { message: 'Wildberries временно заблокировал обновление остатков этого склада.', status: 406 }
  if (message.includes('WB 409')) return { message: 'Wildberries не принял остатки. Проверьте доступность товаров для FBS.', status: 409 }
  if (message.includes('WB 429')) return { message: 'Слишком много запросов к Wildberries. Повторите попытку немного позже.', status: 429 }
  if (message.includes('no_permission')) return { message: 'API-ключ магазина не имеет права управлять остатками. Добавьте категорию «Маркетплейс».', status: 403 }
  return { message: 'Не удалось обновить остатки в Wildberries. Повторите попытку.', status: 502 }
}

function normalizeWbOrderStatus(status: Record<string, unknown>): WbOrderStatus {
  const supplierStatus = String(status.supplierStatus ?? '').trim()
  const wbStatus = String(status.wbStatus ?? '').trim()
  if (!supplierStatus || !wbStatus) throw new Error(`WB вернул неполный статус заказа ${String(status.id ?? '')}`)
  return { supplierStatus, wbStatus }
}

async function getAllOrdersForPeriod(apiKey: string, dateFromTs: number, dateToTs?: number) {
  const orders: Record<string, unknown>[] = []
  let cursor = '0'
  const seenCursors = new Set<string>()

  for (let page = 1; page <= 10_000; page += 1) {
    const data = await wbGet(apiKey, '/api/v3/orders', {
      limit: String(WB_PAGE_LIMIT),
      next: cursor,
      dateFrom: String(dateFromTs),
      ...(dateToTs ? { dateTo: String(dateToTs) } : {}),
    })
    const pageOrders = Array.isArray(data?.orders) ? data.orders as Record<string, unknown>[] : []
    orders.push(...pageOrders)

    const nextCursor = String(data?.next ?? '0')
    console.log(JSON.stringify({ scope: 'wb-fbs', event: 'orders_page_loaded', page, count: pageOrders.length, next: nextCursor }))
    if (nextCursor === '0') return orders
    if (pageOrders.length === 0) throw new Error(`WB вернул пустую страницу с ненулевым курсором ${nextCursor}`)
    if (seenCursors.has(nextCursor)) throw new Error(`WB pagination returned the same cursor: ${nextCursor}`)
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  throw new Error('WB pagination exceeded the safety limit')
}

async function getAllSupplies(apiKey: string, requestedLimit = WB_PAGE_LIMIT) {
  const supplies: Record<string, unknown>[] = []
  const limit = Math.min(Math.max(requestedLimit, 1), WB_PAGE_LIMIT)
  let cursor = '0'
  const seenCursors = new Set<string>()

  for (let page = 1; page <= 10_000; page += 1) {
    const data = await wbGet(apiKey, '/api/v3/supplies', {
      limit: String(limit),
      next: cursor,
    })
    const pageSupplies = Array.isArray(data?.supplies) ? data.supplies as Record<string, unknown>[] : []
    supplies.push(...pageSupplies)
    const nextCursor = String(data?.next ?? '0')
    if (nextCursor === '0') return supplies
    if (pageSupplies.length === 0) throw new Error(`WB returned an empty supplies page with non-zero cursor ${nextCursor}`)
    if (seenCursors.has(nextCursor)) throw new Error(`WB supplies pagination returned the same cursor: ${nextCursor}`)
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  throw new Error('WB supplies pagination exceeded the safety limit')
}

async function getOrderStatuses(apiKey: string, orderIds: string[], requireEveryOrder = true) {
  const statuses = new Map<string, WbOrderStatus>()
  const batches = chunks([...new Set(orderIds)], 1000)
  for (let index = 0; index < batches.length; index += 1) {
    if (index > 0) await sleep(210)
    const batch = batches[index]
    const data = await wbPostOrderIds(apiKey, '/api/v3/orders/status', batch)
    for (const rawStatus of (Array.isArray(data?.orders) ? data.orders : [])) {
      const orderId = wbId(rawStatus.id)
      statuses.set(orderId, normalizeWbOrderStatus(rawStatus))
    }
  }
  const missingIds = orderIds.filter((orderId) => !statuses.has(orderId))
  if (requireEveryOrder && missingIds.length > 0) {
    throw new Error(`WB не вернул статусы для ${missingIds.length} заказов: ${missingIds.slice(0, 10).join(', ')}`)
  }
  return statuses
}

function statusCounts(statuses: Map<string, WbOrderStatus>, newOrderIds: Set<string>) {
  const pairs: Record<string, number> = {}
  for (const status of statuses.values()) {
    const key = `${status.supplierStatus}|${status.wbStatus}`
    pairs[key] = (pairs[key] ?? 0) + 1
  }
  return { total: statuses.size, new_endpoint: newOrderIds.size, pairs }
}

function logNewOrdersReconciliation(statuses: Map<string, WbOrderStatus>, newOrderIds: Set<string>) {
  const derivedNewIds = new Set(
    [...statuses.entries()]
      .filter(([, status]) => status.supplierStatus === 'new' && status.wbStatus === 'waiting')
      .map(([orderId]) => orderId),
  )
  const onlyInNewEndpoint = [...newOrderIds].filter((orderId) => !derivedNewIds.has(orderId))
  const onlyInStatuses = [...derivedNewIds].filter((orderId) => !newOrderIds.has(orderId))
  if (onlyInNewEndpoint.length === 0 && onlyInStatuses.length === 0) return
  // Статус может измениться прямо между двумя официальными WB-запросами.
  // Ничего не придумываем: отображаем более свежую пару статусов из /orders/status,
  // а расхождение сохраняем в структурированных логах для диагностики.
  console.warn(JSON.stringify({
    scope: 'wb-fbs',
    event: 'new_orders_changed_during_sync',
    new_endpoint_count: newOrderIds.size,
    status_new_count: derivedNewIds.size,
    only_in_new_endpoint: onlyInNewEndpoint.slice(0, 20),
    only_in_statuses: onlyInStatuses.slice(0, 20),
  }))
}

async function writeSyncFailure(storeId: string, message: string) {
  const previousLog = (await sbGet('fbs_sync_log', `store_id=eq.${encodeURIComponent(storeId)}&select=last_synced_at,orders_count,status_counts,snapshot_from&limit=1`, true))[0]
  const response = await fetch(`${SUPABASE_URL}/rest/v1/fbs_sync_log?on_conflict=store_id`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates',
    },
    body: JSON.stringify({
      store_id: storeId,
      last_synced_at: previousLog?.last_synced_at ?? null,
      orders_count: previousLog?.orders_count ?? 0,
      status_counts: previousLog?.status_counts ?? {},
      snapshot_from: previousLog?.snapshot_from ?? null,
      error: message.slice(0, 4000),
    }),
  })
  if (!response.ok) console.error(JSON.stringify({ scope: 'wb-fbs', event: 'sync_error_write_failed', status: response.status, error: await response.text() }))
}

type SyncMode = 'incremental' | 'full'
type SyncTrigger = 'automatic' | 'manual' | 'store_connected' | 'nightly'

type NormalizedSupply = {
  wb_supply_id: string
  name: string | null
  done: boolean
  wb_created_at: string | null
  wb_closed_at: string | null
  wb_scan_at: string | null
  destination_office_id: number | null
  cargo_type: number | null
  cross_border_type: number | null
  is_b2b: boolean | null
  raw_data: Record<string, unknown>
}

const finalWbStatuses = new Set([
  'sold', 'canceled', 'canceled_by_client', 'declined_by_client', 'defect',
])

function nullableNumber(value: unknown): number | null {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : null
}

function nullableTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const timestamp = new Date(value)
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null
}

function normalizeSupply(raw: Record<string, unknown>): NormalizedSupply | null {
  const supplyId = String(raw.id ?? '').trim()
  if (!supplyId) return null
  return {
    wb_supply_id: supplyId,
    name: String(raw.name ?? '').trim() || null,
    done: raw.done === true,
    wb_created_at: nullableTimestamp(raw.createdAt ?? raw.created_at),
    wb_closed_at: nullableTimestamp(raw.closedAt ?? raw.closed_at),
    wb_scan_at: nullableTimestamp(raw.scanDt ?? raw.scan_dt),
    destination_office_id: nullableNumber(raw.destinationOfficeId ?? raw.destination_office_id),
    cargo_type: nullableNumber(raw.cargoType ?? raw.cargo_type),
    cross_border_type: nullableNumber(raw.crossBorderType ?? raw.cross_border_type),
    is_b2b: typeof raw.isB2b === 'boolean' ? raw.isB2b : null,
    raw_data: raw,
  }
}

function mergeSupply(left: Record<string, unknown>, right: Record<string, unknown>) {
  const merged = { ...left, ...right }
  for (const key of ['createdAt', 'closedAt', 'scanDt', 'name', 'destinationOfficeId', 'cargoType', 'crossBorderType']) {
    if (right[key] == null || right[key] === '') merged[key] = left[key]
  }
  merged.done = left.done === true || right.done === true
  return merged
}

async function getAllSupplyMetadata(apiKey: string) {
  // Актуальный WB endpoint возвращает открытые и закрытые поставки единым
  // курсорным списком. Параметра isSupplyClosed в его контракте нет.
  const allSupplies = await getAllSupplies(apiKey, WB_PAGE_LIMIT)
  const supplyMap = new Map<string, Record<string, unknown>>()
  for (const supply of allSupplies) {
    const supplyId = String(supply.id ?? '').trim()
    if (!supplyId) continue
    supplyMap.set(supplyId, supplyMap.has(supplyId) ? mergeSupply(supplyMap.get(supplyId)!, supply) : supply)
  }
  return [...supplyMap.values()]
}

async function reconcileOpenSupplyCatalog(
  storeId: string,
  accountId: string,
  rawSupplies: Record<string, unknown>[],
  observedAt: string,
) {
  const seenOpenSupplyIds = rawSupplies
    .filter((supply) => supply.done !== true)
    .map((supply) => String(supply.id ?? '').trim())
    .filter(Boolean)
  return await sbRpc<Record<string, number>>('reconcile_fbs_open_supply_catalog', {
    p_store_id: storeId,
    p_account_id: accountId,
    p_seen_open_supply_ids: seenOpenSupplyIds,
    p_synced_at: observedAt,
  })
}

function normalizedOrderRows(
  orderMap: Map<string, Record<string, unknown>>,
  statuses: Map<string, WbOrderStatus>,
) {
  return [...orderMap.entries()].flatMap(([orderId, order]) => {
    const status = statuses.get(orderId)
    if (!status) return []
    return [{
      wb_order_id: orderId,
      supplier_status: status.supplierStatus,
      wb_system_status: status.wbStatus,
      supply_id: order.supplyId || null,
      rid: order.rid ?? null,
      article: order.article ?? null,
      nm_id: order.nmId ?? null,
      chrt_id: order.chrtId ?? null,
      skus: Array.isArray(order.skus) ? order.skus : [],
      price: order.price ?? 0,
      warehouse_id: order.warehouseId ?? 0,
      created_at: order.createdAt ?? null,
      ddate: order.ddate || null,
      data: order,
    }]
  })
}

function normalizedStatusRows(statuses: Map<string, WbOrderStatus>) {
  return [...statuses.entries()].map(([orderId, status]) => ({
    wb_order_id: orderId,
    supplier_status: status.supplierStatus,
    wb_system_status: status.wbStatus,
  }))
}

async function syncOrdersIncremental(
  storeId: string,
  accountId: string,
  apiKey: string,
  observedAt = new Date().toISOString(),
) {
  const [newResult, cachedOrders] = await Promise.all([
    wbGet(apiKey, '/api/v3/orders/new'),
    sbGetAll(
      'fbs_orders',
      `store_id=eq.${encodeURIComponent(storeId)}&is_in_latest_snapshot=eq.true&select=wb_order_id,supplier_status,wb_system_status`,
      true,
    ),
  ])
  const newOrders = Array.isArray(newResult?.orders) ? newResult.orders as Record<string, unknown>[] : []
  const newOrderIds = new Set(newOrders.map((order) => wbId(order.id)))
  const cachedByOrderId = new Map(cachedOrders.map((order) => [String(order.wb_order_id), order]))
  const activeOrderIds = cachedOrders
    .filter((order) => {
      const supplierStatus = String(order.supplier_status ?? '')
      const wbStatus = String(order.wb_system_status ?? '')
      return supplierStatus === 'new' || supplierStatus === 'confirm'
        || (supplierStatus === 'complete' && !finalWbStatuses.has(wbStatus))
    })
    .map((order) => String(order.wb_order_id))
  const idsToCheck = [...new Set([...activeOrderIds, ...newOrderIds])]
  // Один исчезнувший из ответа WB старый заказ не должен блокировать обновление
  // всех остальных активных заказов. Возвращённые статусы сохраняем, а
  // отсутствующие строки оставляем без выдуманного финального статуса.
  const statuses = await getOrderStatuses(apiKey, idsToCheck, false)
  const missingStatusIds = idsToCheck.filter((orderId) => !statuses.has(orderId))
  logNewOrdersReconciliation(statuses, newOrderIds)
  const changedStatuses = new Map(
    [...statuses.entries()].filter(([orderId, status]) => {
      const previous = cachedByOrderId.get(orderId)
      return !previous
        || String(previous.supplier_status ?? '') !== status.supplierStatus
        || String(previous.wb_system_status ?? '') !== status.wbStatus
    }),
  )
  const orderMap = new Map(newOrders.map((order) => [wbId(order.id), order]))
  const nowIso = observedAt
  const counts = statusCounts(statuses, newOrderIds)
  const reconciliationStatuses = normalizedStatusRows(statuses)
  await sbRpc('apply_fbs_incremental_sync', {
    p_store_id: storeId,
    p_account_id: accountId,
    p_synced_at: nowIso,
    p_new_orders: normalizedOrderRows(orderMap, statuses),
    p_statuses: normalizedStatusRows(changedStatuses),
    p_status_counts: counts,
  })
  return {
    synced: idsToCheck.length,
    new_orders: newOrders.length,
    new_order_ids: [...newOrderIds],
    changed_statuses: changedStatuses.size,
    changed_order_ids: [...changedStatuses.keys()],
    missing_statuses: missingStatusIds.length,
    missing_status_ids: missingStatusIds.slice(0, 20),
    partial: missingStatusIds.length > 0,
    counts,
    last_synced_at: nowIso,
    reconciliation_statuses: reconciliationStatuses,
  }
}

async function getFullOrderHistory(apiKey: string, supplies: NormalizedSupply[]) {
  const nowSeconds = Math.floor(Date.now() / 1000)
  const supplyTimes = supplies
    .map((supply) => supply.wb_created_at ? new Date(supply.wb_created_at).getTime() : Number.NaN)
    .filter(Number.isFinite)
  const fallbackStart = Date.now() - 30 * 24 * 3600_000
  // Заказ создаётся раньше поставки и может быть добавлен в неё значительно
  // позже. Поэтому createdAt поставки нельзя использовать как нижнюю границу
  // истории без запаса: WB фильтрует /orders именно по дате заказа.
  const supplyHistoryStart = supplyTimes.length > 0
    ? Math.min(...supplyTimes) - 90 * 24 * 3600_000
    : fallbackStart
  const historyStartMs = Math.min(supplyHistoryStart, fallbackStart)
  const orderMap = new Map<string, Record<string, unknown>>()
  const maxWindowSeconds = (30 * 24 * 3600) - 1

  for (let dateFrom = Math.floor(historyStartMs / 1000); dateFrom <= nowSeconds;) {
    const dateTo = Math.min(dateFrom + maxWindowSeconds, nowSeconds)
    const periodOrders = await getAllOrdersForPeriod(apiKey, dateFrom, dateTo)
    for (const order of periodOrders) orderMap.set(wbId(order.id), order)
    dateFrom = dateTo + 1
  }
  const newResult = await wbGet(apiKey, '/api/v3/orders/new')
  const newOrders = Array.isArray(newResult?.orders) ? newResult.orders as Record<string, unknown>[] : []
  for (const order of newOrders) orderMap.set(wbId(order.id), order)
  return { orderMap, newOrderIds: new Set(newOrders.map((order) => wbId(order.id))), historyStartMs }
}

async function syncOrdersFull(
  storeId: string,
  accountId: string,
  apiKey: string,
  supplies: NormalizedSupply[],
  syncId: string,
  observedAt = new Date().toISOString(),
) {
  // Время фиксируется до долгого чтения истории. Более свежий быстрый синк
  // не должен быть перезаписан результатом полной сверки, начавшейся раньше.
  const { orderMap, newOrderIds, historyStartMs } = await getFullOrderHistory(apiKey, supplies)
  const statuses = await getOrderStatuses(apiKey, [...orderMap.keys()])
  logNewOrdersReconciliation(statuses, newOrderIds)
  const nowIso = observedAt
  const counts = statusCounts(statuses, newOrderIds)
  const orderRows = normalizedOrderRows(orderMap, statuses)
  for (const orderBatch of chunks(orderRows, 250)) {
    await sbRpc('apply_fbs_full_sync_batch', {
      p_store_id: storeId,
      p_account_id: accountId,
      p_sync_id: syncId,
      p_synced_at: nowIso,
      p_orders: orderBatch,
    })
  }
  await sbRpc('finish_fbs_full_sync', {
    p_store_id: storeId,
    p_sync_id: syncId,
    p_synced_at: nowIso,
    p_snapshot_from: new Date(historyStartMs).toISOString(),
    p_orders_count: orderMap.size,
    p_status_counts: counts,
  })
  return {
    synced: orderMap.size,
    counts,
    last_synced_at: nowIso,
    reconciliation_statuses: normalizedStatusRows(statuses),
  }
}

async function fetchSupplyMemberships(apiKey: string, supplies: NormalizedSupply[], workerDelayMs = 410) {
  const memberships: Array<{ wb_supply_id: string; wb_order_id: string }> = []
  const loadedSupplyIds: string[] = []
  const failedSupplyIds: string[] = []
  let nextIndex = 0

  const worker = async () => {
    while (nextIndex < supplies.length) {
      const index = nextIndex
      nextIndex += 1
      const supply = supplies[index]
      try {
        const data = await wbGet(apiKey, `/api/marketplace/v3/supplies/${encodeURIComponent(supply.wb_supply_id)}/order-ids`)
        const orderIds = Array.isArray(data?.orderIds) ? data.orderIds : []
        for (const orderId of orderIds) {
          const normalizedId = wbId(orderId)
          if (normalizedId) memberships.push({ wb_supply_id: supply.wb_supply_id, wb_order_id: normalizedId })
        }
        loadedSupplyIds.push(supply.wb_supply_id)
      } catch (membershipError) {
        const message = errorMessage(membershipError)
        if (message.includes('no_permission') || message.includes('WB 401') || message.includes('WB 403')) throw membershipError
        failedSupplyIds.push(supply.wb_supply_id)
        console.warn(JSON.stringify({
          scope: 'wb-fbs', event: 'supply_membership_failed',
          supply_id: supply.wb_supply_id, error: message,
        }))
      }
      await sleep(workerDelayMs)
    }
  }
  await Promise.all([worker(), worker()])
  return { memberships, loadedSupplyIds, failedSupplyIds }
}

async function syncSupplyTimeline(
  storeId: string,
  accountId: string,
  apiKey: string,
  rawSupplies: Record<string, unknown>[],
  mode: SyncMode,
  trigger: SyncTrigger,
  observedAt = new Date().toISOString(),
  membershipWorkerDelayMs = 410,
) {
  const supplies = rawSupplies.map(normalizeSupply).filter((supply): supply is NormalizedSupply => Boolean(supply))
  const existingRows = await sbGetAll(
    'fbs_supplies',
    `store_id=eq.${encodeURIComponent(storeId)}&select=wb_supply_id,done,wb_closed_at,wb_scan_at,last_orders_synced_at`,
    true,
  )
  const existing = new Map(existingRows.map((row) => [String(row.wb_supply_id), row]))
  const recentBoundary = Date.now() - 45 * 24 * 3600_000
  const incrementalSuppliesToLoad = supplies.filter((supply) => {
    if (mode === 'full') return true
    const previous = existing.get(supply.wb_supply_id)
    const isRecent = supply.wb_created_at ? new Date(supply.wb_created_at).getTime() >= recentBoundary : false
    if (!previous) return !supply.done || isRecent
    return !supply.done
      || !previous.last_orders_synced_at
      || String(previous.wb_closed_at ?? '') !== String(supply.wb_closed_at ?? '')
      || String(previous.wb_scan_at ?? '') !== String(supply.wb_scan_at ?? '')
  })
  const fullRefreshBoundary = Date.now() - 20 * 3600_000
  const pendingFullSupplies = mode === 'full' ? supplies.filter((supply) => {
    const previous = existing.get(supply.wb_supply_id)
    const lastOrdersSync = previous?.last_orders_synced_at
      ? new Date(String(previous.last_orders_synced_at)).getTime()
      : Number.NaN
    return !Number.isFinite(lastOrdersSync) || lastOrdersSync < fullRefreshBoundary
  }) : []
  // Ночная история больших магазинов продолжается небольшими этапами. Ручная
  // полная сверка выбранного магазина остаётся полной в одном запуске.
  const suppliesToLoad = mode === 'full'
    ? (trigger === 'nightly' ? pendingFullSupplies.slice(0, 40) : supplies)
    : incrementalSuppliesToLoad
  const fullMembershipComplete = mode === 'full'
    && (trigger !== 'nightly' || pendingFullSupplies.length <= suppliesToLoad.length)
  const membershipSupplyIds = new Set(suppliesToLoad.map((supply) => supply.wb_supply_id))
  const suppliesToPersist = supplies.filter((supply) => {
    const previous = existing.get(supply.wb_supply_id)
    return (mode === 'full' && trigger !== 'nightly')
      || !previous
      || membershipSupplyIds.has(supply.wb_supply_id)
      || Boolean(previous.done) !== supply.done
      || String(previous.wb_closed_at ?? '') !== String(supply.wb_closed_at ?? '')
      || String(previous.wb_scan_at ?? '') !== String(supply.wb_scan_at ?? '')
  })
  const membershipResult = await fetchSupplyMemberships(apiKey, suppliesToLoad, membershipWorkerDelayMs)
  const membershipsBySupply = new Map<string, Array<{ wb_supply_id: string; wb_order_id: string }>>()
  for (const membership of membershipResult.memberships) {
    const rows = membershipsBySupply.get(membership.wb_supply_id) ?? []
    rows.push(membership)
    membershipsBySupply.set(membership.wb_supply_id, rows)
  }
  const loadedSet = new Set(membershipResult.loadedSupplyIds)
  const nowIso = observedAt
  const aggregate = { supplies: 0, memberships: 0, attempts: 0 }

  for (const supplyBatch of chunks(suppliesToPersist, mode === 'full' ? 5 : 50)) {
    const loadedIds = supplyBatch.map((supply) => supply.wb_supply_id).filter((supplyId) => loadedSet.has(supplyId))
    const memberships = loadedIds.flatMap((supplyId) => membershipsBySupply.get(supplyId) ?? [])
    const result = await sbRpc<Record<string, number>>('apply_fbs_supply_sync_batch', {
      p_store_id: storeId,
      p_account_id: accountId,
      p_synced_at: nowIso,
      p_supplies: supplyBatch,
      p_memberships: memberships,
      p_loaded_supply_ids: loadedIds,
      p_is_full: false,
    })
    await sbRpc('apply_fbs_order_supply_memberships', {
      p_store_id: storeId,
      p_account_id: accountId,
      p_synced_at: nowIso,
      p_memberships: memberships,
      p_loaded_supply_ids: loadedIds,
    })
    aggregate.supplies += Number(result?.supplies ?? 0)
    aggregate.memberships += Number(result?.memberships ?? 0)
    aggregate.attempts += Number(result?.attempts ?? 0)
  }
  if (suppliesToPersist.length === 0 || (fullMembershipComplete && membershipResult.failedSupplyIds.length === 0)) {
    await sbRpc('apply_fbs_supply_sync_batch', {
      p_store_id: storeId,
      p_account_id: accountId,
      p_synced_at: nowIso,
      p_supplies: [],
      p_memberships: [],
      p_loaded_supply_ids: [],
      p_is_full: fullMembershipComplete && membershipResult.failedSupplyIds.length === 0,
    })
  }
  return {
    ...aggregate,
    received_supplies: supplies.length,
    persisted_supplies: suppliesToPersist.length,
    checked_memberships: membershipResult.loadedSupplyIds.length,
    failed_memberships: membershipResult.failedSupplyIds.length,
    failed_supply_ids: membershipResult.failedSupplyIds.slice(0, 20),
    partial: membershipResult.failedSupplyIds.length > 0 || (mode === 'full' && !fullMembershipComplete),
    reconciliation_memberships: membershipResult.memberships,
    reconciliation_closed_supply_ids: supplies.filter((supply) => supply.done).map((supply) => supply.wb_supply_id),
  }
}

async function startSyncJob(storeId: string, mode: SyncMode, trigger: SyncTrigger, requestedBy: string | null) {
  const rows = await sbRpc<Array<{ job_id: string; acquired: boolean; active_job_type: string }>>('start_fbs_sync_job', {
    p_store_id: storeId,
    p_job_type: mode,
    p_trigger_source: trigger,
    p_requested_by: requestedBy,
  })
  return rows[0]
}

async function finishSyncJob(jobId: string, status: 'completed' | 'failed' | 'skipped', counts: unknown, error: string | null) {
  await sbRpc('finish_fbs_sync_job', {
    p_job_id: jobId,
    p_status: status,
    p_result_counts: counts ?? {},
    p_error: error,
  })
}

const activeSyncs = new Map<string, Promise<Record<string, unknown>>>()
const activeFastOrderSyncs = new Map<string, Promise<Record<string, unknown>>>()
const activeFastSupplySyncs = new Map<string, Promise<Record<string, unknown>>>()

async function isFastSyncV2Enabled(storeId: string) {
  try {
    const rows = await sbGet(
      'fbs_sync_settings',
      `store_id=eq.${encodeURIComponent(storeId)}&select=fast_sync_v2_enabled&limit=1`,
      true,
    )
    // Fast-v2 is the global default. An explicit row with `false` remains an
    // emergency per-store fallback to the legacy path.
    return rows.length === 0 ? true : rows[0]?.fast_sync_v2_enabled === true
  } catch (settingsError) {
    // Без миграции или настройки магазин гарантированно остаётся на старом пути.
    console.warn(JSON.stringify({ scope: 'wb-fbs', event: 'fast_sync_settings_unavailable', store_id: storeId, error: String(settingsError) }))
    return false
  }
}

async function acquireFastSyncLane(
  storeId: string,
  lane: 'orders' | 'supplies',
  trigger: 'manual' | 'automatic',
  requestedBy: string | null,
) {
  const rows = await sbRpc<Array<{ run_id: string; acquired: boolean; last_completed_at: string | null }>>(
    'acquire_fbs_fast_sync_lane',
    {
      p_store_id: storeId,
      p_lane: lane,
      p_trigger_source: trigger,
      p_requested_by: requestedBy,
    },
  )
  return rows[0]
}

async function finishFastSyncLane(runId: string, status: 'completed' | 'failed', result: unknown, error: string | null) {
  await sbRpc('finish_fbs_fast_sync_lane', {
    p_run_id: runId,
    p_status: status,
    p_result: result ?? {},
    p_error: error,
  })
}

async function waitForFastSyncRun(runId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const rows = await sbGet(
      'fbs_fast_sync_runs',
      `id=eq.${encodeURIComponent(runId)}&select=status,result,error&limit=1`,
      true,
    )
    const run = rows[0]
    if (run?.status === 'completed') {
      return { ...((run.result ?? {}) as Record<string, unknown>), reused: true }
    }
    if (run?.status === 'failed') throw new Error(String(run.error ?? 'Быстрое обновление завершилось с ошибкой'))
    await sleep(250)
  }
  return { mode: 'incremental', engine: 'fast-v2', reused: true, in_progress: true }
}

async function reconcilePendingTransitions(
  storeId: string,
  statuses: Array<{ wb_order_id: string; supplier_status: string; wb_system_status: string }>,
  memberships: Array<{ wb_supply_id: string; wb_order_id: string }>,
  closedSupplyIds: string[],
) {
  const pendingRows = await sbGetAll(
    'fbs_pending_transitions',
    `store_id=eq.${encodeURIComponent(storeId)}&select=wb_order_id,target_supply_id`,
    true,
  )
  if (pendingRows.length === 0) return 0
  const pendingOrderIds = new Set(pendingRows.map((row) => String(row.wb_order_id)))
  const pendingSupplyIds = new Set(pendingRows.map((row) => String(row.target_supply_id)))
  return await sbRpc<number>('reconcile_fbs_pending_transitions_v2', {
    p_store_id: storeId,
    p_statuses: statuses.filter((status) => pendingOrderIds.has(status.wb_order_id)),
    p_memberships: memberships.filter((membership) => pendingOrderIds.has(membership.wb_order_id)),
    p_closed_supply_ids: closedSupplyIds.filter((supplyId) => pendingSupplyIds.has(supplyId)),
  })
}

async function runFastOrderSync(
  storeId: string,
  accountId: string,
  apiKey: string,
  trigger: 'manual' | 'automatic',
  requestedBy: string | null,
) {
  const current = activeFastOrderSyncs.get(storeId)
  if (current) return { ...(await current), reused: true }
  const promise = (async () => {
    const startedAt = Date.now()
    const lane = await acquireFastSyncLane(storeId, 'orders', trigger, requestedBy)
    if (!lane?.acquired) {
      if (lane?.run_id) return { ...(await waitForFastSyncRun(lane.run_id)), phase: 'orders' }
      return {
        mode: 'incremental', engine: 'fast-v2', phase: 'orders', reused: true, throttled: true,
        last_completed_at: lane?.last_completed_at ?? null,
      }
    }
    try {
      const result = await syncOrdersIncremental(storeId, accountId, apiKey)
      const { reconciliation_statuses: reconciliationStatuses, ...publicResult } = result
      await reconcilePendingTransitions(storeId, reconciliationStatuses, [], [])
      const response = {
        ...publicResult, mode: 'incremental', engine: 'fast-v2', phase: 'orders',
        run_id: lane.run_id, duration_ms: Date.now() - startedAt,
      }
      await finishFastSyncLane(lane.run_id, 'completed', response, null)
      console.log(JSON.stringify({ scope: 'wb-fbs', event: 'fast_sync_finished', store_id: storeId, ...response }))
      return response
    } catch (syncError) {
      const message = errorMessage(syncError)
      await finishFastSyncLane(lane.run_id, 'failed', {}, message).catch(() => undefined)
      throw syncError
    }
  })()
  activeFastOrderSyncs.set(storeId, promise)
  try {
    return await promise
  } finally {
    if (activeFastOrderSyncs.get(storeId) === promise) activeFastOrderSyncs.delete(storeId)
  }
}

async function runFastSupplySync(
  storeId: string,
  accountId: string,
  apiKey: string,
  trigger: 'manual' | 'automatic',
  requestedBy: string | null,
) {
  const current = activeFastSupplySyncs.get(storeId)
  if (current) return { ...(await current), reused: true }
  const promise = (async () => {
    const startedAt = Date.now()
    const lane = await acquireFastSyncLane(storeId, 'supplies', trigger, requestedBy)
    if (!lane?.acquired) {
      return {
        mode: 'incremental', engine: 'fast-v2', phase: 'supplies', reused: true, throttled: true,
        run_id: lane?.run_id ?? null, last_completed_at: lane?.last_completed_at ?? null,
      }
    }
    try {
      const observedAt = new Date().toISOString()
      const rawSupplies = await getAllSupplyMetadata(apiKey)
      // Two workers with a conservative delay leave room in WB's shared
      // 300 req/min FBS quota for the independent order lane.
      const result = await syncSupplyTimeline(storeId, accountId, apiKey, rawSupplies, 'incremental', trigger, observedAt, 520)
      const availability = await reconcileOpenSupplyCatalog(storeId, accountId, rawSupplies, observedAt)
      const {
        reconciliation_memberships: reconciliationMemberships,
        reconciliation_closed_supply_ids: reconciliationClosedSupplyIds,
        ...publicResult
      } = result
      await reconcilePendingTransitions(storeId, [], reconciliationMemberships, reconciliationClosedSupplyIds)
      const response = {
        mode: 'incremental', engine: 'fast-v2', phase: 'supplies', supplies: { ...publicResult, availability },
        run_id: lane.run_id, duration_ms: Date.now() - startedAt,
      }
      await finishFastSyncLane(lane.run_id, 'completed', response, null)
      console.log(JSON.stringify({ scope: 'wb-fbs', event: 'fast_sync_finished', store_id: storeId, ...response }))
      return response
    } catch (syncError) {
      const message = errorMessage(syncError)
      await finishFastSyncLane(lane.run_id, 'failed', {}, message).catch(() => undefined)
      throw syncError
    }
  })()
  activeFastSupplySyncs.set(storeId, promise)
  try {
    return await promise
  } finally {
    if (activeFastSupplySyncs.get(storeId) === promise) activeFastSupplySyncs.delete(storeId)
  }
}

async function syncStore(
  storeId: string,
  accountId: string,
  apiKey: string,
  mode: SyncMode,
  trigger: SyncTrigger,
  requestedBy: string | null,
): Promise<Record<string, unknown>> {
  const job = await startSyncJob(storeId, mode, trigger, requestedBy)
  if (!job?.acquired) {
    return { reused: true, job_id: job?.job_id, active_job_type: job?.active_job_type, partial: false }
  }

  try {
    // Every WB value written by this run carries the time at which the run
    // started observing WB. A slower, older full run therefore cannot replace
    // a newer fast result merely because it finished later.
    const observedAt = new Date().toISOString()
    const rawSupplies = await getAllSupplyMetadata(apiKey)
    const normalizedSupplies = rawSupplies
      .map(normalizeSupply)
      .filter((supply): supply is NormalizedSupply => Boolean(supply))
    const previousSync = mode === 'full' && trigger === 'nightly'
      ? (await sbGet('fbs_sync_log', `store_id=eq.${encodeURIComponent(storeId)}&select=last_full_at&limit=1`, true))[0]
      : undefined
    const previousFullAt = previousSync?.last_full_at
      ? new Date(String(previousSync.last_full_at)).getTime()
      : Number.NaN
    const orderHistoryIsFresh = Number.isFinite(previousFullAt)
      && previousFullAt >= Date.now() - 20 * 3600_000
    const orderResult = mode === 'full' && !orderHistoryIsFresh
      ? await syncOrdersFull(storeId, accountId, apiKey, normalizedSupplies, job.job_id, observedAt)
      : await syncOrdersIncremental(storeId, accountId, apiKey, observedAt)
    const supplyResultWithReconciliation = await syncSupplyTimeline(storeId, accountId, apiKey, rawSupplies, mode, trigger, observedAt)
    const supplyAvailability = await reconcileOpenSupplyCatalog(storeId, accountId, rawSupplies, observedAt)
    const {
      reconciliation_memberships: reconciliationMemberships,
      reconciliation_closed_supply_ids: reconciliationClosedSupplyIds,
      ...supplyResult
    } = supplyResultWithReconciliation
    await reconcilePendingTransitions(
      storeId,
      'reconciliation_statuses' in orderResult ? orderResult.reconciliation_statuses : [],
      reconciliationMemberships,
      reconciliationClosedSupplyIds,
    )
    let nightlyKizChecked = 0
    if (mode === 'full' && trigger === 'nightly') {
      const { orderIds, existingStates } = await kizOrdersToRefresh(storeId, true, true)
      nightlyKizChecked = await refreshKizOrderStatesFromWb(
        apiKey, accountId, storeId, orderIds, existingStates,
      )
    }
    const result = {
      mode,
      synced: orderResult.synced,
      new_orders: 'new_orders' in orderResult ? orderResult.new_orders : null,
      changed_statuses: 'changed_statuses' in orderResult ? orderResult.changed_statuses : null,
      status_counts: orderResult.counts,
      supplies: { ...supplyResult, availability: supplyAvailability },
      kiz_checked: nightlyKizChecked,
      partial: supplyResult.partial || ('partial' in orderResult && orderResult.partial === true),
      last_synced_at: orderResult.last_synced_at,
      job_id: job.job_id,
    }
    await finishSyncJob(job.job_id, 'completed', result, null)
    console.log(JSON.stringify({ scope: 'wb-fbs', event: 'sync_finished', store_id: storeId, ...result }))
    return result
  } catch (syncError) {
    const message = errorMessage(syncError)
    await Promise.allSettled([
      writeSyncFailure(storeId, message),
      finishSyncJob(job.job_id, 'failed', {}, message),
    ])
    console.error(JSON.stringify({ scope: 'wb-fbs', event: 'sync_failed', store_id: storeId, mode, error: message }))
    throw syncError
  }
}

async function syncAllStores(mode: SyncMode, trigger: SyncTrigger) {
  const stores = await sbRpc<Array<Record<string, unknown>>>('list_server_wb_stores', {})
  const results: Array<Record<string, unknown>> = []
  let nextStore = 0
  const worker = async () => {
    while (nextStore < stores.length) {
      const store = stores[nextStore]
      nextStore += 1
      const storeId = String(store.id)
      try {
        const result = await syncStore(
          storeId,
          String(store.account_id),
          String(await sbRpc<string>('get_store_wb_api_key', { p_store_id: storeId })),
          mode,
          trigger,
          null,
        )
        results.push({ store_id: storeId, ok: true, ...result })
      } catch (storeError) {
        results.push({ store_id: storeId, ok: false, error: errorMessage(storeError) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(mode === 'full' ? 2 : 4, Math.max(stores.length, 1)) }, worker))
  return {
    mode,
    stores: stores.length,
    succeeded: results.filter((result) => result.ok === true).length,
    failed: results.filter((result) => result.ok !== true).length,
    results,
  }
}

// ── Main handler ─────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })

  try {
    // Auth — verify JWT via Supabase Auth REST API
    const authHdr = req.headers.get('Authorization')
    if (!authHdr) return err('Не авторизован', 401)
    const bearerToken = authHdr.replace(/^Bearer\s+/i, '')
    // Gateway Supabase уже проверяет подпись JWT. Сравнение по роли поддерживает
    // и legacy service_role JWT, и новые внутренние ключи проекта.
    const isServiceRole = bearerToken === SUPABASE_SERVICE_KEY || jwtRole(bearerToken) === 'service_role'
    const userId = isServiceRole ? 'service-role' : await sbAuthGetUser(authHdr)
    if (!userId) return err('Не авторизован', 401)

    const body = await req.json()
    const { action, store_id, wb_warehouse_id, stocks } = body

    // Серверный планировщик вызывает этот режим service-role токеном. Ошибка
    // одного магазина сохраняется отдельно и не останавливает остальные.
    if (action === 'sync_all_stores') {
      if (!isServiceRole) return err('Доступно только системному планировщику', 403)
      const requestedMode = body.mode === 'full' ? 'full' : 'incremental'
      const trigger: SyncTrigger = requestedMode === 'full' ? 'nightly' : 'automatic'
      return ok(await syncAllStores(requestedMode, trigger))
    }

    if (!store_id) return err('store_id обязателен')

    // Get api_key via service role
    const storeRows = await sbGet(`stores`, `id=eq.${encodeURIComponent(store_id)}&select=account_id&limit=1`, true)
    const apiKey = await sbRpc<string | null>('get_store_wb_api_key', { p_store_id: store_id })
    const accountId = String(storeRows[0]?.account_id ?? '')
    if (!apiKey) return err('API ключ магазина не указан')

    const requiredPermission = permissionForFbsAction(String(action ?? ''), body)
    if (!isServiceRole && !await canUseFbsStore(userId, String(store_id), requiredPermission)) {
      return err('Нет права на это действие FBS или магазин не разрешён', 403)
    }
    if (!isServiceRole && [
      'sync_orders', 'sync_orders_fast', 'sync_supplies_fast', 'update_stocks', 'create_supply', 'add_order_to_supply',
      'delete_supply',
      'add_supply_boxes', 'delete_supply_boxes', 'deliver_supply', 'submit_marking_session',
    ].includes(String(action ?? ''))) {
      await auditFbsAction(accountId, String(store_id), userId, String(action), requiredPermission)
    }

    // ── Actions ────────────────────────────────────────────────────────────

    if (action === 'get_orders_new') {
      const data = await wbGet(apiKey, '/api/v3/orders/new')
      return ok(data)
    }

    if (action === 'get_wb_warehouses') {
      const data = await wbGet(apiKey, '/api/v3/warehouses')
      return ok(data)
    }

    if (action === 'get_wb_warehouse_directory') {
      const [warehouses, offices] = await Promise.all([
        wbGet(apiKey, '/api/v3/warehouses'),
        wbGet(apiKey, '/api/v3/offices'),
      ])
      return ok({ warehouses, offices })
    }

    if (action === 'download_acceptance_act') {
      const supplyId = String(body.supply_id ?? '').trim().toUpperCase()
      const supplyMatch = /^WB-GI-(\d+)$/.exec(supplyId)
      if (!supplyMatch) return err('Некорректный ID поставки WB')

      const expectedServiceName = `act-income-mp-${supplyMatch[1]}`
      const listResponse = await wbDocumentsGet(apiKey, '/api/v1/documents/list', {
        locale: 'ru',
        serviceName: expectedServiceName,
        limit: '50',
        offset: '0',
      })
      const documents = Array.isArray(listResponse?.data?.documents)
        ? listResponse.data.documents as Record<string, unknown>[]
        : []
      const documentRow = documents.find((document) => String(document.serviceName ?? '') === expectedServiceName)
      if (!documentRow) {
        return ok({
          available: false,
          reason: 'not_ready',
          message: 'Wildberries ещё не сформировал акт приёмки для этой поставки.',
        })
      }

      const extensions = Array.isArray(documentRow.extensions)
        ? documentRow.extensions.map((extension) => String(extension).toLowerCase())
        : []
      if (!extensions.includes('xlsx')) {
        return ok({
          available: false,
          reason: 'document_format_unavailable',
          message: 'Wildberries пока не предоставляет XLSX акта для формирования подписанного архива.',
        })
      }

      // WB отдаёт подписанный комплект (XLSX + .sig + МЧД) архивом только через
      // пакетную загрузку. Одиночная загрузка XLSX не содержит подписей.
      const downloadResponse = await wbDocumentsPost(apiKey, '/api/v1/documents/download/all', {
        params: [{
          serviceName: expectedServiceName,
          extension: 'xlsx',
        }],
      })
      const responseData = downloadResponse?.data as Record<string, unknown> | undefined
      const documentBase64 = String(responseData?.document ?? '')
      if (!documentBase64) throw new Error('WB Documents вернул пустой файл акта приёмки')
      if (String(responseData?.extension ?? '').toLowerCase() !== 'zip' || !documentBase64.startsWith('UEs')) {
        throw new Error('WB Documents вернул акт в неожиданном формате')
      }

      return ok({
        available: true,
        service_name: expectedServiceName,
        wb_file_name: String(responseData?.fileName ?? '').trim(),
        file_name: `Акт приёмки № ${supplyId}.zip`,
        extension: 'zip',
        document: documentBase64,
      })
    }

    if (action === 'get_stocks') {
      const warehouseId = Number(wb_warehouse_id)
      const rawChrtIds: unknown[] = Array.isArray(body.chrt_ids) ? body.chrt_ids : []
      const chrtIds: number[] = Array.from(new Set(
        rawChrtIds.map((value: unknown) => Number(value)).filter((value: number) => Number.isSafeInteger(value) && value > 0),
      ))
      if (!Number.isSafeInteger(warehouseId) || warehouseId <= 0) return err('Выберите склад продавца Wildberries')
      if (!chrtIds.length) return ok({ stocks: [] })
      try {
        const values = await fetchWbStocks(apiKey, warehouseId, chrtIds)
        return ok({ stocks: chrtIds.map((chrtId) => ({ chrtId, amount: values.get(chrtId) ?? 0 })) })
      } catch (stockError) {
        const readable = stockUpdateError(stockError)
        return err(readable.message, readable.status)
      }
    }

    if (action === 'update_stocks') {
      const warehouseId = Number(wb_warehouse_id)
      if (!Number.isSafeInteger(warehouseId) || warehouseId <= 0) return err('Выберите склад продавца Wildberries')
      if (!Array.isArray(stocks) || stocks.length === 0) return err('Добавьте хотя бы одно изменение остатка')
      if (stocks.length > 5000) return err('За одну операцию можно изменить не более 5000 позиций')
      const normalized = stocks.map((stock: unknown) => {
        const value = stock as Record<string, unknown>
        return {
          chrtId: Number(value?.chrtId),
          amount: Number(value?.amount),
          productBarcode: String(value?.productBarcode ?? '').trim() || null,
        }
      })
      if (normalized.some((stock) => (
        !Number.isSafeInteger(stock.chrtId)
        || stock.chrtId <= 0
        || !Number.isSafeInteger(stock.amount)
        || stock.amount < 0
        || stock.amount > 1_000_000_000
      ))) return err('Остатки должны быть целыми числами от 0 до 1 000 000 000')
      if (new Set(normalized.map((stock) => stock.chrtId)).size !== normalized.length) {
        return err('В списке изменений есть повторяющиеся размеры товара')
      }

      const warehouses = await wbGet(apiKey, '/api/v3/warehouses') as Array<{ id?: number }>
      if (!Array.isArray(warehouses) || !warehouses.some((warehouse) => Number(warehouse.id) === warehouseId)) {
        return err('Выбранный склад не найден среди складов продавца Wildberries', 404)
      }

      const requestedChrtIds = normalized.map((stock) => stock.chrtId)
      const validRows = await sbRpc<Array<{ chrt_id: number }>>('get_store_fbs_chrt_ids', {
        p_store_id: store_id,
        p_chrt_ids: requestedChrtIds,
      })
      const validChrtIds = new Set(validRows.map((row) => Number(row.chrt_id)))
      const unknown = requestedChrtIds.filter((chrtId) => !validChrtIds.has(chrtId))
      if (unknown.length) {
        return err(`Не найдены в товарах выбранного магазина размеры chrtId: ${unknown.slice(0, 5).join(', ')}`, 409)
      }

      const operationId = crypto.randomUUID()
      let previous = new Map<number, number>()
      try {
        previous = await fetchWbStocks(apiKey, warehouseId, requestedChrtIds)
        for (const [index, part] of chunks(normalized, 1000).entries()) {
          await wbPut(apiKey, `/api/v3/stocks/${warehouseId}`, {
            stocks: part.map(({ chrtId, amount }) => ({ chrtId, amount })),
          })
          if (index < Math.ceil(normalized.length / 1000) - 1) await sleep(220)
        }

        await sleep(350)
        let confirmed = await fetchWbStocks(apiKey, warehouseId, requestedChrtIds)
        let hasMismatch = normalized.some((stock) => confirmed.get(stock.chrtId) !== stock.amount)
        if (hasMismatch) {
          await sleep(700)
          confirmed = await fetchWbStocks(apiKey, warehouseId, requestedChrtIds)
          hasMismatch = normalized.some((stock) => confirmed.get(stock.chrtId) !== stock.amount)
        }

        const results = normalized.map((stock) => ({
          chrtId: stock.chrtId,
          requestedAmount: stock.amount,
          previousAmount: previous.get(stock.chrtId) ?? 0,
          confirmedAmount: confirmed.get(stock.chrtId) ?? 0,
          status: confirmed.get(stock.chrtId) === stock.amount ? 'confirmed' : 'mismatch',
        }))
        try {
          await sbWrite('fbs_stock_updates', 'POST', normalized.map((stock) => {
            const result = results.find((item) => item.chrtId === stock.chrtId)!
            return {
              operation_id: operationId,
              account_id: accountId,
              store_id,
              wb_warehouse_id: warehouseId,
              chrt_id: stock.chrtId,
              product_barcode: stock.productBarcode,
              previous_amount: result.previousAmount,
              requested_amount: stock.amount,
              confirmed_amount: result.confirmedAmount,
              status: result.status,
              changed_by: isServiceRole ? null : userId,
            }
          }), '', 'return=minimal')
        } catch (auditError) {
          console.error(JSON.stringify({ scope: 'wb-fbs', event: 'stock_audit_failed', operation_id: operationId, error: String(auditError) }))
        }
        return ok({
          success: !hasMismatch,
          operation_id: operationId,
          updated: results.filter((result) => result.status === 'confirmed').length,
          mismatched: results.filter((result) => result.status === 'mismatch').length,
          results,
        })
      } catch (stockError) {
        const readable = stockUpdateError(stockError)
        try {
          await sbWrite('fbs_stock_updates', 'POST', normalized.map((stock) => ({
            operation_id: operationId,
            account_id: accountId,
            store_id,
            wb_warehouse_id: warehouseId,
            chrt_id: stock.chrtId,
            product_barcode: stock.productBarcode,
            previous_amount: previous.get(stock.chrtId) ?? null,
            requested_amount: stock.amount,
            confirmed_amount: null,
            status: 'failed',
            error_message: readable.message,
            changed_by: isServiceRole ? null : userId,
          })), '', 'return=minimal')
        } catch (auditError) {
          console.error(JSON.stringify({ scope: 'wb-fbs', event: 'stock_failure_audit_failed', operation_id: operationId, error: String(auditError) }))
        }
        return err(readable.message, readable.status)
      }
    }

    if (action === 'get_orders_all') {
      // dateFrom/dateTo — Unix timestamp (seconds), обязательные limit + next
      const { date_from_ts, date_to_ts } = body as { date_from_ts?: number; date_to_ts?: number }
      const thirtyDaysAgo = Math.floor((Date.now() - 30 * 24 * 3600_000) / 1000)
      const orders = await getAllOrdersForPeriod(apiKey, date_from_ts ?? thirtyDaysAgo, date_to_ts)
      return ok({ orders, next: '0' })
    }

    if (action === 'get_fbs_sync_mode') {
      return ok({ fast_sync_v2_enabled: await isFastSyncV2Enabled(String(store_id)) })
    }

    if (action === 'sync_orders_fast' || action === 'sync_supplies_fast') {
      const enabled = await isFastSyncV2Enabled(String(store_id))
      if (!enabled) return ok({ fast_sync_v2_enabled: false, fallback: true })
      const trigger = body.trigger_source === 'automatic' ? 'automatic' : 'manual'
      const requestedBy = isServiceRole ? null : userId
      const result = action === 'sync_orders_fast'
        ? await runFastOrderSync(String(store_id), accountId, apiKey, trigger, requestedBy)
        : await runFastSupplySync(String(store_id), accountId, apiKey, trigger, requestedBy)
      return ok({ ...result, fast_sync_v2_enabled: true })
    }

    if (action === 'sync_orders' || action === 'sync_store_service') {
      if (action === 'sync_store_service' && !isServiceRole) {
        return err('Доступно только системному планировщику', 403)
      }
      const requestedMode: SyncMode = body.mode === 'full' ? 'full' : 'incremental'
      const isManualRequest = action === 'sync_orders' && body.trigger_source === 'manual'
      let mode = requestedMode
      let isInitialFullSync = false
      let previousRows: Record<string, unknown>[] = []
      if (action === 'sync_orders' && requestedMode === 'incremental') {
        previousRows = await sbGet(
          'fbs_sync_log',
          `store_id=eq.${encodeURIComponent(store_id)}&select=last_full_at,last_incremental_at,last_synced_at&limit=1`,
          true,
        )
        // Пока магазин ни разу не прошёл полную сверку, быстрой синхронизации
        // недостаточно: WB /orders/new не возвращает уже взятые в работу заказы.
        if (!previousRows[0]?.last_full_at) {
          mode = 'full'
          isInitialFullSync = true
        }
      }
      if (action === 'sync_orders' && mode === 'incremental' && !isManualRequest) {
        const previousTimestamp = previousRows[0]?.last_incremental_at ?? previousRows[0]?.last_synced_at
        const previousTime = previousTimestamp ? new Date(String(previousTimestamp)).getTime() : Number.NaN
        if (Number.isFinite(previousTime) && Date.now() - previousTime < 5 * 60_000) {
          return ok({
            mode,
            reused: true,
            throttled: true,
            partial: false,
            synced: 0,
            last_synced_at: new Date(previousTime).toISOString(),
          })
        }
      }
      const currentSync = activeSyncs.get(store_id)
      if (currentSync) return ok({ ...(await currentSync), reused: true })

      const syncPromise = syncStore(
        store_id,
        accountId,
        apiKey,
        mode,
        action === 'sync_store_service'
          ? (mode === 'full' ? 'nightly' : 'automatic')
          : (isInitialFullSync ? 'store_connected' : mode === 'full' || isManualRequest ? 'manual' : 'automatic'),
        isServiceRole ? null : userId,
      )
      activeSyncs.set(store_id, syncPromise)
      try {
        return ok(await syncPromise)
      } finally {
        if (activeSyncs.get(store_id) === syncPromise) activeSyncs.delete(store_id)
      }
    }

    if (action === 'create_supply') {
      const { name = '' } = body as { name?: string }
      const r = await fetch(`${WB_BASE}/api/v3/supplies`, {
        method: 'POST',
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (r.status === 401 || r.status === 403) throw new Error('no_permission')
      if (!r.ok) throw new Error(`WB ${r.status}: ${await r.text()}`)
      const created = await r.json() as Record<string, unknown>
      let localSaved = false
      try {
        // The local projection is part of a confirmed command, not of the sync
        // engine rollout. Realtime clients must see the new supply immediately.
        await sbRpc('record_fbs_supply_created_v2', {
          p_store_id: String(store_id),
          p_supply_id: String(created.id ?? ''),
          p_name: String(created.name ?? name ?? ''),
          p_raw_data: created,
        })
        localSaved = true
      } catch (localSaveError) {
        // WB has already created the supply. Never repeat the POST: a background
        // reconciliation will repair the local projection if this write failed.
        console.error(JSON.stringify({ scope: 'wb-fbs', event: 'created_supply_local_save_failed', store_id, supply_id: created.id, error: String(localSaveError) }))
      }
      return ok({ ...created, local_saved: localSaved })
    }

    if (action === 'add_order_to_supply') {
      const { supply_id, order_id } = body as { supply_id: string; order_id: string }
      if (!supply_id || !order_id) return err('supply_id и order_id обязательны')
      // Новый bulk-endpoint (старый /api/v3/supplies/{id}/orders/{orderId} удалён 18.12.2025)
      const r = await fetch(`${WB_BASE}/api/marketplace/v3/supplies/${encodeURIComponent(supply_id)}/orders`, {
        method: 'PATCH',
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        body: wbOrderIdsBody([String(order_id)]),
      })
      if (!r.ok) {
        const responseText = await r.text()
        const failure = wbAddToSupplyFailure(r.status, responseText)
        if (failure.kind === 'supply_not_found') {
          await sbRpc('mark_fbs_supply_unavailable', {
            p_store_id: String(store_id),
            p_account_id: accountId,
            p_supply_id: String(supply_id),
            p_observed_at: new Date().toISOString(),
          }).catch((markError) => {
            console.error(JSON.stringify({
              scope: 'wb-fbs', event: 'missing_supply_local_mark_failed', store_id,
              supply_id, error: errorMessage(markError),
            }))
          })
        }
        console.warn(JSON.stringify({
          scope: 'wb-fbs', event: 'add_order_to_supply_rejected', store_id,
          supply_id, order_id, ...failure,
        }))
        return ok({ success: false, failure })
      }
      let localSaved = false
      try {
        // WB accepted the command, so persist the same transition immediately.
        // This is independent from the fast-sync feature flag: every open
        // employee session receives the shared change through Realtime.
        await sbRpc('record_fbs_order_added_to_supply_v2', {
          p_store_id: String(store_id),
          p_order_id: String(order_id),
          p_supply_id: String(supply_id),
          p_requested_by: isServiceRole ? null : userId,
        })
        localSaved = true
      } catch (localSaveError) {
        // WB has already accepted the PATCH. Never repeat it: a background sync
        // will repair the local projection without duplicating the command.
        console.error(JSON.stringify({ scope: 'wb-fbs', event: 'assembled_order_local_save_failed', store_id, supply_id, order_id, error: String(localSaveError) }))
      }
      return ok({ success: true, local_saved: localSaved })
    }

    if (action === 'delete_supply') {
      const supplyId = String(body.supply_id ?? '').trim()
      if (!supplyId) return err('ID поставки обязателен')

      let deletionConfirmed = false
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), SUPPLY_DELETE_TIMEOUT_MS)
      try {
        const response = await fetch(`${WB_BASE}/api/v3/supplies/${encodeURIComponent(supplyId)}`, {
          method: 'DELETE',
          headers: { Authorization: apiKey },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) throw new Error('no_permission')
        if (response.status === 409) return err('Поставка не удалена: Wildberries сообщает, что в ней есть заказы', 409)
        if (response.status === 404 || response.status === 204 || response.ok) {
          deletionConfirmed = true
        } else {
          const responseText = await response.text()
          const problem = wbProblem(responseText)
          throw new Error(problem.message || `WB ${response.status}: поставка не удалена`)
        }
      } catch (deleteError) {
        if (String(deleteError).includes('no_permission')) throw deleteError
        // Ответ DELETE мог потеряться уже после обработки запроса. Только в
        // этом редком случае проверяем одну поставку, не запускаем общий sync
        // и не повторяем удаление.
        const verifyController = new AbortController()
        const verifyTimeout = setTimeout(() => verifyController.abort(), SUPPLY_DELETE_TIMEOUT_MS)
        try {
          const verifyResponse = await fetch(`${WB_BASE}/api/v3/supplies/${encodeURIComponent(supplyId)}`, {
            headers: { Authorization: apiKey },
            signal: verifyController.signal,
          })
          if (verifyResponse.status === 404) deletionConfirmed = true
          else if (verifyResponse.status === 401 || verifyResponse.status === 403) throw new Error('no_permission')
          else if (verifyResponse.ok) return err('Wildberries не подтвердил удаление поставки. Она оставлена в списке.', 502)
          else throw deleteError
        } finally {
          clearTimeout(verifyTimeout)
        }
      } finally {
        clearTimeout(timeout)
      }

      if (!deletionConfirmed) return err('Wildberries не подтвердил удаление поставки', 502)

      // WB уже является источником истины. Локальную проекцию очищаем сразу,
      // чтобы пользователь не ждал очередной сверки.
      const localCleanupResults = await Promise.allSettled([
        sbWrite(
          'fbs_orders',
          'PATCH',
          { supply_id: null },
          `store_id=eq.${encodeURIComponent(String(store_id))}&supply_id=eq.${encodeURIComponent(supplyId)}`,
          'return=minimal',
        ),
        sbDelete(
          'fbs_supplies',
          `store_id=eq.${encodeURIComponent(String(store_id))}&wb_supply_id=eq.${encodeURIComponent(supplyId)}`,
        ),
      ])
      const localCleanupErrors = localCleanupResults
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => String(result.reason))
      if (localCleanupErrors.length > 0) {
        console.error(JSON.stringify({
          scope: 'wb-fbs', event: 'deleted_supply_local_cleanup_failed',
          store_id, supply_id: supplyId, errors: localCleanupErrors,
        }))
      }

      return ok({ success: true, supply_id: supplyId })
    }

    if (action === 'get_supply_boxes') {
      const supplyId = String(body.supply_id ?? '').trim()
      if (!supplyId) return err('supply_id обязателен')
      const response = await wbGet(apiKey, `/api/v3/supplies/${encodeURIComponent(supplyId)}/trbx`)
      const boxes = (Array.isArray(response?.trbxes) ? response.trbxes : [])
        .map((box: Record<string, unknown>) => String(box?.id ?? '').trim())
        .filter(Boolean)
      return ok({ boxes })
    }

    if (action === 'add_supply_boxes') {
      const supplyId = String(body.supply_id ?? '').trim()
      const amount = Number(body.amount)
      if (!supplyId) return err('supply_id обязателен')
      if (!Number.isInteger(amount) || amount < 1 || amount > 1000) return err('Количество грузомест должно быть от 1 до 1000')
      const response = await fetch(`${WB_BASE}/api/v3/supplies/${encodeURIComponent(supplyId)}/trbx`, {
        method: 'POST',
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount }),
      })
      if (response.status === 401 || response.status === 403) throw new Error('no_permission')
      if (!response.ok) {
        const responseText = await response.text()
        const problem = wbProblem(responseText)
        return err(problem.message || `Wildberries не создал грузоместа (HTTP ${response.status})`, response.status)
      }
      const result = parseWbJson(await response.text())
      const boxes = (Array.isArray(result?.trbxIds) ? result.trbxIds : []).map(String).filter(Boolean)
      return ok({ boxes })
    }

    if (action === 'delete_supply_boxes') {
      const supplyId = String(body.supply_id ?? '').trim()
      const boxIds = Array.isArray(body.box_ids) ? [...new Set(body.box_ids.map((value: unknown) => String(value).trim()).filter(Boolean))] : []
      if (!supplyId) return err('supply_id обязателен')
      if (!boxIds.length) return err('Выберите хотя бы одно грузоместо')
      const response = await fetch(`${WB_BASE}/api/v3/supplies/${encodeURIComponent(supplyId)}/trbx`, {
        method: 'DELETE',
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ trbxIds: boxIds }),
      })
      if (response.status === 401 || response.status === 403) throw new Error('no_permission')
      if (!response.ok) {
        const responseText = await response.text()
        const problem = wbProblem(responseText)
        return err(problem.message || `Wildberries не удалил грузоместа (HTTP ${response.status})`, response.status)
      }
      return ok({ success: true })
    }

    if (action === 'get_supply_box_stickers') {
      const supplyId = String(body.supply_id ?? '').trim()
      const boxIds = Array.isArray(body.box_ids) ? [...new Set(body.box_ids.map((value: unknown) => String(value).trim()).filter(Boolean))] : []
      if (!supplyId) return err('supply_id обязателен')
      if (!boxIds.length) return err('Сначала создайте грузоместа')
      const response = await wbReadJson(apiKey, `/api/v3/supplies/${encodeURIComponent(supplyId)}/trbx/stickers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trbxIds: boxIds }),
      }, { type: 'png' })
      return ok({ stickers: Array.isArray(response?.stickers) ? response.stickers : [] })
    }

    if (action === 'deliver_supply') {
      const { supply_id } = body as { supply_id: string }
      if (!supply_id) return err('supply_id обязателен')
      await wbPatchNoContent(apiKey, `/api/v3/supplies/${encodeURIComponent(supply_id)}/deliver`)
      return ok({ success: true })
    }

    if (action === 'get_supplies') {
      const { closed = false, limit = 50 } = body as { closed?: boolean; limit?: number }
      const supplies = await getAllSupplies(apiKey, limit)
      return ok({ supplies: supplies.filter((supply) => supply.done === closed), next: '0' })
    }

    if (action === 'get_supply_qr') {
      const supplyId = String(body.supply_id ?? '').trim()
      if (!supplyId) return err('ID поставки обязателен')

      // QR разрешён только для поставки, которая прямо сейчас отображается
      // в ELESTET на вкладке «В доставке».
      const supplyOrders = await sbGet(
        'fbs_orders',
        `store_id=eq.${encodeURIComponent(store_id)}&supply_id=eq.${encodeURIComponent(supplyId)}&supplier_status=eq.complete&is_in_latest_snapshot=eq.true&select=wb_system_status`,
        true,
      )
      const finalStatuses = new Set(['sold', 'canceled', 'canceled_by_client', 'declined_by_client', 'defect'])
      if (!supplyOrders.some((order) => !finalStatuses.has(String(order.wb_system_status ?? '')))) {
        return err('QR поставки можно печатать только на вкладке «В доставке»', 409)
      }

      try {
        const qr = await wbGet(apiKey, `/api/v3/supplies/${encodeURIComponent(supplyId)}/barcode`, { type: 'png' })
        const file = String(qr?.file ?? '')
        if (!file) return err('Wildberries не вернул файл QR поставки', 502)
        return ok({ barcode: String(qr?.barcode ?? supplyId), file })
      } catch (qrError) {
        const message = errorMessage(qrError)
        if (message.includes('WB 404')) return err('Поставка не найдена в Wildberries', 404)
        if (message.includes('WB 409')) return err('QR поставки ещё не готов. Обновите данные и повторите попытку.', 409)
        if (message.includes('WB 400')) return err('Wildberries не может сформировать QR этой поставки', 400)
        throw qrError
      }
    }

    if (action === 'get_orders_status') {
      const { order_ids } = body as { order_ids: string[] }
      if (!order_ids?.length) return err('order_ids обязателен')
      return ok(await wbPostOrderIds(apiKey, '/api/v3/orders/status', order_ids.map(String)))
    }

    if (action === 'get_scan_catalog') {
      const orderRows = await sbGetAll(
        'fbs_orders',
        `store_id=eq.${encodeURIComponent(store_id)}&supplier_status=eq.confirm&wb_system_status=eq.waiting&is_in_latest_snapshot=eq.true&select=wb_order_id,data&order=wb_order_id.asc`,
        true,
      )
      const eligibleFromSnapshot = new Set(orderRows.filter((row) => {
        const raw = (row.data ?? {}) as Record<string, unknown>
        const required = Array.isArray(raw.requiredMeta) ? raw.requiredMeta.map(String) : []
        const optional = Array.isArray(raw.optionalMeta) ? raw.optionalMeta.map(String) : []
        return required.includes('sgtin') || optional.includes('sgtin')
      }).map((row) => String(row.wb_order_id)))
      const allConfirmIds = orderRows.map((row) => String(row.wb_order_id))
      const eligibleIdsSet = new Set(eligibleFromSnapshot)
      const existingKizStates = await loadKizStateMap(store_id)
      for (let index = 0; index < allConfirmIds.length; index += 100) {
        const batchIds = allConfirmIds.slice(index, index + 100)
        const metaResponse = await wbReadJson(apiKey, '/api/marketplace/v3/orders/meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: wbOrderIdsBody(batchIds),
        })
        const metadata = metadataOrders(metaResponse)
        await cacheKizOrderStates(accountId, store_id, metadata, batchIds, existingKizStates)
        for (const meta of metadata) {
          if (metadataSupportsSgtin(meta)) eligibleIdsSet.add(metadataOrderId(meta))
        }
      }
      const eligibleIds = [...eligibleIdsSet].filter(Boolean)
      const cachedRows = await sbGetAll(
        'fbs_wb_qr_catalog',
        `store_id=eq.${encodeURIComponent(store_id)}&supports_sgtin=eq.true&select=order_id,qr_value,part_a,part_b&order=order_id.asc`,
        true,
      )
      const cachedByOrder = new Map(cachedRows.map((row) => [String(row.order_id), row]))
      const missingIds = eligibleIds.filter((orderId) => !cachedByOrder.has(orderId))
      for (let index = 0; index < missingIds.length; index += 100) {
        const stickers = await fetchWbStickers(apiKey, missingIds.slice(index, index + 100), false)
        await cacheWbStickerCatalog(accountId, store_id, stickers, true)
        for (const sticker of stickers) {
          const orderId = String(sticker.orderId ?? '')
          const partA = String(sticker.partA ?? '')
          const partB = String(sticker.partB ?? '')
          const qrValue = String(sticker.barcode ?? '') || `${partA}${partB}`
          if (orderId && qrValue) cachedByOrder.set(orderId, {
            order_id: orderId,
            qr_value: qrValue,
            part_a: partA || null,
            part_b: partB || null,
          })
        }
      }
      const catalog = eligibleIds.flatMap((orderId) => {
        const row = cachedByOrder.get(orderId)
        return row ? [{
          orderId,
          qrValue: String(row.qr_value),
          partA: row.part_a == null ? '' : String(row.part_a),
          partB: row.part_b == null ? '' : String(row.part_b),
        }] : []
      })
      return ok({ catalog, eligible: eligibleIds.length, missing: eligibleIds.length - catalog.length })
    }

    if (action === 'diagnose_scan_qr') {
      const scanValues: string[] = Array.isArray(body.scan_values)
        ? [...new Set((body.scan_values as unknown[]).map((value: unknown) => String(value ?? '').trim()).filter(Boolean))].slice(0, 8)
        : []
      if (scanValues.length === 0 || scanValues.some((value) => value.length > 300)) return err('Некорректный QR для диагностики')

      let catalogRow: Record<string, unknown> | undefined
      for (const scanValue of scanValues) {
        const rows = await sbGet(
          'fbs_wb_qr_catalog',
          `store_id=eq.${encodeURIComponent(store_id)}&qr_value=eq.${encodeURIComponent(scanValue)}&select=order_id,supports_sgtin&limit=1`,
          true,
        )
        if (rows[0]) {
          catalogRow = rows[0]
          break
        }
      }
      if (!catalogRow) return ok({ found: false })

      const orderId = String(catalogRow.order_id ?? '')
      const orderRows = await sbGet(
        'fbs_orders',
        `store_id=eq.${encodeURIComponent(store_id)}&wb_order_id=eq.${encodeURIComponent(orderId)}&select=wb_order_id,supplier_status,wb_system_status,is_in_latest_snapshot&limit=1`,
        true,
      )
      const order = orderRows[0]
      return ok({
        found: true,
        orderId,
        supportsSgtin: catalogRow.supports_sgtin === true,
        orderFound: Boolean(order),
        isLatest: order?.is_in_latest_snapshot === true,
        supplierStatus: String(order?.supplier_status ?? ''),
        wbStatus: String(order?.wb_system_status ?? ''),
      })
    }

    if (action === 'get_kiz_order_states') {
      const onlyMissing = body.only_missing !== false
      const forceRefresh = body.force === true
      const { orderIds, existingStates } = await kizOrdersToRefresh(store_id, onlyMissing, forceRefresh)
      const checked = await refreshKizOrderStatesFromWb(apiKey, accountId, store_id, orderIds, existingStates)
      return ok({ checked, requested: orderIds.length, only_missing: onlyMissing })
    }

    if (action === 'submit_marking_session') {
      const sessionId = String(body.session_id ?? '')
      const deviceId = String(body.device_id ?? '')
      if (!sessionId || !deviceId) return err('session_id и device_id обязательны')

      const existingSessions = await sbGet(
        'fbs_marking_sessions',
        `id=eq.${encodeURIComponent(sessionId)}&store_id=eq.${encodeURIComponent(store_id)}&select=*&limit=1`,
        true,
      )
      const existingSession = existingSessions[0]
      if (!existingSession || existingSession.created_by !== userId || existingSession.device_id !== deviceId) {
        return err('Сессия этого устройства не найдена', 404)
      }
      if (existingSession.device_identity_required === true && existingSession.device_named !== true) {
        return err('Сначала присвойте имя устройству', 409)
      }
      if (existingSession.pending_order_id) return err('Сначала завершите или сбросьте ожидающую пару')
      if (existingSession.status === 'completed') return ok({ success: true, sent: 0, failed: 0, alreadyCompleted: true })
      if (existingSession.status === 'submitting') {
        const started = new Date(String(existingSession.submit_started_at ?? 0)).getTime()
        if (Number.isFinite(started) && Date.now() - started < 2 * 60_000) return err('Эта сессия уже отправляется', 409)
        await sbWrite('fbs_marking_sessions', 'PATCH', { status: 'partial', updated_at: new Date().toISOString() }, `id=eq.${encodeURIComponent(sessionId)}&status=eq.submitting`)
      }

      const claimed = await sbWrite(
        'fbs_marking_sessions',
        'PATCH',
        { status: 'submitting', submit_started_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        `id=eq.${encodeURIComponent(sessionId)}&store_id=eq.${encodeURIComponent(store_id)}&status=in.(active,partial)&select=*`,
      )
      if (claimed.length === 0) return err('Сессию уже завершает другое окно или устройство', 409)

      try {
      const pairRows = await sbGet(
        'fbs_marking_pairs',
        `session_id=eq.${encodeURIComponent(sessionId)}&status=in.(draft,error)&select=*&order=created_at.asc`,
        true,
      )
      if (pairRows.length === 0) {
        await sbWrite('fbs_marking_sessions', 'PATCH', { status: 'active', submit_started_at: null, updated_at: new Date().toISOString() }, `id=eq.${encodeURIComponent(sessionId)}`)
        await sbWrite('fbs_marking_history', 'POST', {
          event_type: 'session_submission_failed',
          account_id: accountId,
          store_id,
          session_id: sessionId,
          actor_user_id: userId,
          device_id: deviceId,
          event_data: { error: 'В сессии нет новых пар для отправки' },
        }, '', 'return=minimal')
        return err('В сессии нет новых пар для отправки')
      }

      const orderIds = pairRows.map((pair) => String(pair.order_id))
      // Cancellation decisions are deliberately based only on the synchronized
      // fbs_orders table. The global 30-second sync is the single status source;
      // submitting KIZ must not make a separate live status request to WB.
      const statusRows: Record<string, unknown>[] = []
      for (let index = 0; index < orderIds.length; index += 100) {
        const batchIds = orderIds.slice(index, index + 100)
        statusRows.push(...await sbGet(
          'fbs_orders',
          `store_id=eq.${encodeURIComponent(store_id)}&wb_order_id=in.(${batchIds.map(encodeURIComponent).join(',')})&select=wb_order_id,supplier_status,wb_system_status,is_in_latest_snapshot`,
          true,
        ))
      }
      const statusByOrder = new Map(statusRows.map((status) => [String(status.wb_order_id ?? ''), status]))
      const metadataOrderIds = orderIds.filter((orderId) => {
        const status = statusByOrder.get(orderId)
        const supplierStatus = String(status?.supplier_status ?? '')
        const wbStatus = String(status?.wb_system_status ?? '')
        return Boolean(status) && !isAssemblyCancelledStatus(supplierStatus, wbStatus)
      })
      // WB rejects large metadata reads. Their integration guidance recommends
      // batches of 50-100, so only non-cancelled DB orders are requested.
      const initialMetadata: Record<string, unknown>[] = []
      for (let index = 0; index < metadataOrderIds.length; index += 100) {
        const batchIds = metadataOrderIds.slice(index, index + 100)
        const metaResponse = await wbReadJson(apiKey, '/api/marketplace/v3/orders/meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: wbOrderIdsBody(batchIds),
        })
        initialMetadata.push(...metadataOrders(metaResponse))
      }
      const metaByOrder = new Map(initialMetadata.map((meta) => [metadataOrderId(meta), meta]))
      await cacheKizOrderStates(accountId, store_id, initialMetadata, metadataOrderIds)

      let sent = 0
      let skippedCancelled = 0
      let lastMetadataWriteAt = 0
      const sentOrderIds: string[] = []
      const cancelledOrderIds: string[] = []
      const failures: Array<{ orderId: string; error: string }> = []
      for (const pair of pairRows) {
        const pairId = String(pair.id)
        const orderId = String(pair.order_id)
        const sgtin = String(pair.sgtin)
        try {
          const status = statusByOrder.get(orderId)
          const supplierStatus = String(status?.supplier_status ?? '')
          const wbStatus = String(status?.wb_system_status ?? '')
          if (!status) throw new Error(`Заказ №${orderId} отсутствует в синхронизированной базе ELESTET.`)
          if (pair.fast_print === true && (isAssemblyCancelledStatus(supplierStatus, wbStatus)
            || ['canceled_by_client', 'canceled_by_carrier'].includes(wbStatus) || supplierStatus === 'cancel_carrier')) {
            await sbWrite('fbs_marking_pairs', 'PATCH', {
              status: 'cancelled', error: 'Заказ отменён. КИЗ освобождён.', updated_at: new Date().toISOString(),
            }, `id=eq.${encodeURIComponent(pairId)}`)
            await sbRpc('fbs_append_marking_history', {
              p_event_type: 'kiz_released_on_cancel',
              p_context: { session_id: sessionId, pair_id: pairId, order_id: orderId, actor_user_id: userId,
                event_data: { sgtin, previous_status: pair.status, supplier_status: supplierStatus, wb_status: wbStatus, wb_changed: false } },
            })
            continue
          }
          if (pair.local_only === true) {
            await sbWrite('fbs_marking_pairs', 'PATCH', {
              status: 'sent', error: null, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            }, `id=eq.${encodeURIComponent(pairId)}`)
            continue
          }
          if (isAssemblyCancelledStatus(supplierStatus, wbStatus)) {
            skippedCancelled += 1
            cancelledOrderIds.push(orderId)
            await sbWrite('fbs_marking_pairs', 'PATCH', {
              error: 'Заказ отменён. Отмените сборку пары; товар требует ручной приёмки.',
              updated_at: new Date().toISOString(),
            }, `id=eq.${encodeURIComponent(pairId)}`)
            continue
          }
          if (supplierStatus === 'complete') {
            throw new Error(`Заказ №${orderId} уже передан «В доставку». WB разрешает привязать КИЗ только пока заказ находится «На сборке».`)
          }
          if (supplierStatus !== 'confirm' || wbStatus !== 'waiting') {
            throw new Error(`КИЗ заказа №${orderId} нельзя отправить: статус продавца «${supplierStatus || 'не указан'}», статус WB «${wbStatus || 'не указан'}». WB принимает КИЗ только в статусе «На сборке».`)
          }
          const existingSgtins = currentSgtins(metaByOrder.get(orderId))
          const replaceSgtin = typeof pair.replace_sgtin === 'string' ? pair.replace_sgtin : ''
          const replacesOwn = replaceSgtin !== '' && existingSgtins.some((value) => value.replace(/\u001d/g, '') === replaceSgtin.replace(/\u001d/g, ''))
          if (existingSgtins.length > 0 && !existingSgtins.includes(sgtin) && !replacesOwn) {
            throw new Error('В Wildberries у заказа уже указан другой КИЗ')
          }
          if (!existingSgtins.includes(sgtin)) {
            const intervalWait = 65 - (Date.now() - lastMetadataWriteAt)
            if (intervalWait > 0) await sleep(intervalWait)
            await putWbOrderSgtin(apiKey, orderId, sgtin)
            lastMetadataWriteAt = Date.now()
          }
          await sbWrite('fbs_marking_pairs', 'PATCH', {
            status: 'sent', error: null, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            ...(replaceSgtin ? { replace_sgtin: null } : {}),
          }, `id=eq.${encodeURIComponent(pairId)}`)
          sent += 1
          sentOrderIds.push(orderId)
        } catch (pairError) {
          const message = errorMessage(pairError)
          failures.push({ orderId, error: message })
          await sbWrite('fbs_marking_pairs', 'PATCH', {
            status: 'error', error: message, updated_at: new Date().toISOString(),
          }, `id=eq.${encodeURIComponent(pairId)}`)
        }
      }
      if (sentOrderIds.length > 0) {
        const confirmedAt = new Date().toISOString()
        await sbWrite(
          'fbs_kiz_order_states',
          'POST',
          [...new Set(sentOrderIds)].map((orderId) => ({
            account_id: accountId,
            store_id,
            order_id: orderId,
            requires_kiz: true,
            sent_to_wb: true,
            checked_at: confirmedAt,
          })),
          'on_conflict=store_id,order_id',
          'resolution=merge-duplicates,return=minimal',
        )
        try {
          await refreshKizOrderStatesFromWb(apiKey, accountId, store_id, sentOrderIds)
        } catch (verificationError) {
          console.error(JSON.stringify({ scope: 'wb-fbs', event: 'kiz_metadata_readback_failed', error: errorMessage(verificationError) }))
        }
      }
      const finishedAt = new Date().toISOString()
      await sbWrite('fbs_marking_sessions', 'PATCH', failures.length === 0 && skippedCancelled === 0 ? {
        status: 'completed', completed_at: finishedAt, submit_started_at: null,
        last_seen_at: finishedAt, updated_at: finishedAt,
      } : {
        status: 'partial', submit_started_at: null, last_seen_at: finishedAt, updated_at: finishedAt,
      }, `id=eq.${encodeURIComponent(sessionId)}`)
      return ok({
        success: failures.length === 0,
        sent,
        failed: failures.length,
        failures,
        skipped_cancelled: skippedCancelled,
        cancelled_order_ids: [...new Set(cancelledOrderIds)],
      })
      } catch (submissionError) {
        const message = errorMessage(submissionError)
        const failedAt = new Date().toISOString()
        try {
          await sbWrite(
            'fbs_marking_sessions',
            'PATCH',
            { status: 'partial', submit_started_at: null, last_seen_at: failedAt, updated_at: failedAt },
            `id=eq.${encodeURIComponent(sessionId)}&status=eq.submitting`,
          )
          await sbWrite('fbs_marking_history', 'POST', {
            event_type: 'session_submission_failed',
            account_id: accountId,
            store_id,
            session_id: sessionId,
            actor_user_id: userId,
            device_id: deviceId,
            event_data: { error: message },
          }, '', 'return=minimal')
        } catch (historyError) {
          console.error(JSON.stringify({ scope: 'wb-fbs', event: 'marking_submission_history_failed', error: errorMessage(historyError) }))
        }
        throw submissionError
      }
    }

    if (action === 'prepare_fast_print_order') {
      const orderId = String(body.order_id ?? '')
      if (!orderId) return err('order_id обязателен')
      const metaResponse = await wbReadJson(apiKey, '/api/marketplace/v3/orders/meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: wbOrderIdsBody([orderId]),
      })
      const metadata = metadataOrders(metaResponse)
      await cacheKizOrderStates(accountId, store_id, metadata, [orderId])
      const meta = metadata.find((row) => metadataOrderId(row) === orderId)
      const supports = metadataSupportsSgtin(meta)
      const stickers = await fetchWbStickers(apiKey, [orderId], true)
      await cacheWbStickerCatalog(accountId, store_id, stickers, supports)
      const sticker = stickers.find((row) => String(row.orderId ?? '') === orderId)
      return ok({ supports_sgtin: supports, has_kiz: metadataSgtinSent(meta), file: sticker?.file ?? null })
    }

    if (action === 'cancel_fast_print_pair') {
      const pairId = String(body.pair_id ?? '')
      const sessionId = String(body.session_id ?? '')
      const deviceId = String(body.device_id ?? '')
      if (!pairId || !sessionId || !deviceId) return err('pair_id, session_id и device_id обязательны')
      const sessions = await sbGet('fbs_marking_sessions', `id=eq.${encodeURIComponent(sessionId)}&store_id=eq.${encodeURIComponent(store_id)}&select=*&limit=1`, true)
      const current = sessions[0]
      if (!current || current.created_by !== userId || current.device_id !== deviceId || current.released_at) {
        return err('Работа этого устройства не найдена', 404)
      }
      const pairsFound = await sbGet('fbs_marking_pairs', `id=eq.${encodeURIComponent(pairId)}&store_id=eq.${encodeURIComponent(store_id)}&select=*&limit=1`, true)
      const pair = pairsFound[0]
      if (!pair || pair.status === 'cancelled') return err('Пара не найдена', 404)
      if (pair.status === 'sending') return err('Пара сейчас отправляется', 409)
      const ownerRows = await sbGet('fbs_marking_sessions', `id=eq.${encodeURIComponent(String(pair.session_id))}&select=id,status&limit=1`, true)
      const owner = ownerRows[0]
      const ownerStatus = String(owner?.status ?? '')
      if (ownerStatus === 'submitting') return err('Работа сейчас отправляется', 409)
      if (String(pair.session_id) !== sessionId && ['active', 'partial'].includes(ownerStatus)) {
        return err('Пара находится в работе другого устройства', 409)
      }
      const orderId = String(pair.order_id)
      const inWb = pair.local_only !== true && (pair.status === 'sent' || Boolean(pair.replace_sgtin))
      if (inWb) {
        const orderRows = await sbGet('fbs_orders', `store_id=eq.${encodeURIComponent(store_id)}&wb_order_id=eq.${encodeURIComponent(orderId)}&select=supplier_status,wb_system_status&limit=1`, true)
        if (orderRows[0]?.supplier_status !== 'confirm' || orderRows[0]?.wb_system_status !== 'waiting') {
          return err('Отменить отправленную пару можно, только пока заказ «На сборке»', 409)
        }
        const response = await fetch(`${WB_BASE}/api/v3/orders/${encodeURIComponent(orderId)}/meta?key=sgtin`, {
          method: 'DELETE',
          headers: { Authorization: apiKey },
        })
        if (!response.ok) return err(`WB не удалил КИЗ заказа №${orderId} (HTTP ${response.status})`, 409)
      }
      await sbRpc('delete_fbs_fast_print_pair_service', { p_pair_id: pairId, p_actor: userId, p_wb_cleared: inWb })
      return ok({ success: true, wb_cleared: inWb })
    }

    if (action === 'get_sticker') {
      const { order_ids, fmt = 'svg', w = 58, h = 40 } = body as { order_ids: string[]; fmt?: string; w?: number; h?: number }
      if (!order_ids?.length) return err('order_ids обязателен')
      const r = await fetch(`${WB_BASE}/api/v3/orders/stickers?type=${fmt}&width=${w}&height=${h}`, {
        method: 'POST',
        headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
        body: wbOrderIdsBody(order_ids.map(String)),
      })
      if (r.status === 401 || r.status === 403) throw new Error('no_permission')
      if (!r.ok) throw new Error(`WB ${r.status}: ${await r.text()}`)
      const stickerResponse = parseWbJson(await r.text())
      await cacheWbStickerCatalog(accountId, store_id, stickerResponse?.stickers ?? [])
      return ok(stickerResponse)
    }

    return err('Неизвестный action')
  } catch (e) {
    const msg = String(e)
    if (msg.includes('documents_no_permission')) {
      return err('API-ключ магазина не даёт доступ к документам WB. Нужен токен с категорией «Документы».', 403)
    }
    if (msg.includes('WB Documents 402')) return err('Wildberries ограничил доступ к API документов для этого магазина.', 402)
    if (msg.includes('WB Documents 429')) return err('Слишком много запросов к документам WB. Повторите скачивание позже.', 429)
    if (msg.includes('no_permission')) return err('Нет прав доступа к WB API. Проверьте API ключ.', 403)
    return err(msg, 500)
  }
})
