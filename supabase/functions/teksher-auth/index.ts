import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

import { decryptTeksherSecret, encryptTeksherSecret, isEncryptedTeksherSecret } from './teksherCrypto.ts'
import { routedFetch as fetch } from '../_shared/teksherRoute.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const FACADE = 'https://mzkm-facade.teksher.kg'
const BASE = `${FACADE}/api/v1`
const ORDER_BASE = `${FACADE}/order/api/v1`
const TRANSGRAN_BASE = `${FACADE}/transgran/api/v1`

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } })
}
function err(msg: string, status = 400) {
  return new Response(JSON.stringify({ error: msg }), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

// ── Auth Teksher ──────────────────────────────────────────────────────────────
async function tkLogin(login: string, password: string): Promise<string> {
  const r = await fetch(`${FACADE}/oauth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: login, password }),
  })
  if (!r.ok) {
    const t = await r.text()
    let detail = t.trim()
    try {
      const parsed = JSON.parse(t) as { message?: unknown }
      if (typeof parsed?.message === 'string' && parsed.message.trim()) detail = parsed.message.trim()
    } catch { /* тело не JSON */ }
    throw new Error(detail ? `Ошибка входа в Teksher (${r.status}): ${detail}` : `Ошибка входа в Teksher (${r.status})`)
  }
  const d = await r.json() as Record<string, unknown>
  const token = (d?.data as Record<string, unknown>)?.access_token ?? d.access_token
  if (!token) throw new Error('Teksher не вернул токен')
  return token as string
}

// Возвращает JWT токен: сначала проверяет кеш в stores, потом логинится если надо.
async function getToken(svc: ReturnType<typeof createClient>, store_id: string): Promise<string> {
  const { data } = await svc
    .from('stores')
    .select('teksher_login, teksher_password, teksher_token, teksher_token_exp')
    .eq('id', store_id)
    .single()
  const row = data as {
    teksher_login: string | null
    teksher_password: string | null
    teksher_token: string | null
    teksher_token_exp: string | null
  } | null

  if (!row?.teksher_login || !row?.teksher_password) throw new Error('connected:false')

  const password = await decryptTeksherSecret(row.teksher_password)

  // Если токен ещё действителен — возвращаем сразу. Старую открытую запись
  // одновременно переводим в шифрованный формат без изменения UX.
  if (row.teksher_token && row.teksher_token_exp) {
    const exp = new Date(row.teksher_token_exp).getTime()
    if (exp > Date.now() + 60_000) {
      const token = await decryptTeksherSecret(row.teksher_token)
      const updates: Record<string, string> = {}
      if (!isEncryptedTeksherSecret(row.teksher_password)) updates.teksher_password = await encryptTeksherSecret(password)
      if (!isEncryptedTeksherSecret(row.teksher_token)) updates.teksher_token = await encryptTeksherSecret(token)
      if (Object.keys(updates).length > 0) await svc.from('stores').update(updates).eq('id', store_id)
      return token
    }
  }

  // Логинимся и кешируем новый токен
  const token = await tkLogin(row.teksher_login, password)
  const exp = new Date(Date.now() + 25 * 60 * 1000).toISOString()  // кеш на 25 минут
  await svc.from('stores').update({
    teksher_password: await encryptTeksherSecret(password),
    teksher_token: await encryptTeksherSecret(token),
    teksher_token_exp: exp,
  }).eq('id', store_id)
  return token
}

type JsonObject = Record<string, unknown>
type TransgranIssue = { code: string; level: 'warning' | 'error'; message: string; details?: JsonObject }

const SPECIAL_DATE_GROUPS = new Set(['petfood', 'chemistry', 'milk', 'autofluids'])
const READY_FOR_TRANSGRAN_STATUSES = new Set(['APPLIED', 'PAYED', 'MARKED'])

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

function unwrapTeksher(value: unknown): unknown {
  const object = asObject(value)
  return Object.prototype.hasOwnProperty.call(object, 'data') ? object.data : value
}

function arrayFromResponse(value: unknown): JsonObject[] {
  const unwrapped = unwrapTeksher(value)
  if (Array.isArray(unwrapped)) return unwrapped.map(asObject)
  const object = asObject(unwrapped)
  const rows = object.content ?? object.items ?? object.results
  return Array.isArray(rows) ? rows.map(asObject) : []
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = String(value ?? '').trim()
    if (text) return text
  }
  return ''
}

function asTime(value: unknown): string | null {
  if (value == null || value === '') return null
  const date = new Date(typeof value === 'number' ? value : String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function asInt(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? Math.trunc(number) : null
}

function codeOf(value: unknown): string | null {
  if (value && typeof value === 'object') {
    const object = asObject(value)
    return firstText(object.code, object.id, object.name) || null
  }
  return firstText(value) || null
}

function pageLast(payload: JsonObject, count: number, size: number): { total: number | null; last: boolean } {
  const page = asObject(payload.page)
  const total = Number(page.totalElements ?? payload.totalElements)
  return {
    total: Number.isFinite(total) ? total : null,
    last: page.last === true || payload.last === true || count < size,
  }
}

function syncStamp(value: unknown): string {
  const text = String(value ?? '')
  return /^\d{4}-\d{2}-\d{2}T/.test(text) ? text : new Date().toISOString()
}

function codeRow(storeId: string, item: JsonObject, syncedAt: string): JsonObject | null {
  const teksherId = firstText(item.id, item.markingCodeId, item.code)
  if (!teksherId) return null
  return {
    store_id: storeId,
    teksher_id: teksherId,
    code: firstText(item.code, item.markingCode) || null,
    barcode: firstText(item.barcode) || null,
    gtin: firstText(item.gtin) || null,
    status: codeOf(item.status ?? item.state),
    serial_number: firstText(item.serialNumber, item.serial) || null,
    issue_date: asTime(item.issueDate),
    created_date: asTime(item.createdAt ?? item.createdDate),
    emission_date: asTime(item.emissionDate),
    synced_at: syncedAt,
  }
}

const OPERATION_SYNC_LIMIT = 100
const CLOSED_OPERATION_STATUSES = new Set([
  'ACCEPTED', 'COMPLETED', 'REJECTED', 'DECLINED', 'FAILED', 'CANCELED', 'CANCELLED',
])

function operationStatus(value: unknown): string | null {
  return codeOf(value)
}

function isClosedOperation(status: string | null): boolean {
  return CLOSED_OPERATION_STATUSES.has((status ?? '').toUpperCase())
}

function operationStageRank(operationType: string | null, type: string | null): number {
  const values = [operationType, type].map((value) => (value ?? '').toUpperCase())
  const has = (...names: string[]) => values.some((value) => names.includes(value))
  if (has('MARK_CODE_ORDER', 'EMISSION')) return 0
  if (has('MARKING', 'UTILISATION')) return 1
  if (has('TRANSGRAN_REGISTRATION', 'TRANSGRAN', 'IMPORT', 'IMPORT_REGISTRATION', 'SHIPMENT')) return 2
  return 3
}

function operationStatusRank(status: string | null): number {
  const value = (status ?? '').toUpperCase()
  if (value === 'CREATED') return 0
  if (value === 'PROGRESS' || value === 'IN_PROGRESS' || value === 'PROCESSING') return 1
  if (value === 'WAITING') return 2
  return 3
}

function sameOperationStatus(left: string | null, right: string | null): boolean {
  return (left ?? '').trim().toUpperCase() === (right ?? '').trim().toUpperCase()
}

function operationMoment(item: JsonObject): number {
  const time = Date.parse(String(item.createdAt ?? item.createdDate ?? ''))
  return Number.isNaN(time) ? 0 : time
}

function operationFromPayload(raw: unknown): JsonObject {
  const unwrapped = asObject(unwrapTeksher(raw))
  if (firstText(unwrapped.operationId, unwrapped.id)) return unwrapped
  const nested = asObject(unwrapped.operation ?? unwrapped.content)
  return firstText(nested.operationId, nested.id) ? nested : unwrapped
}

function operationRow(storeId: string, item: JsonObject, syncedAt: string): JsonObject | null {
  const operationId = firstText(item.operationId, item.id)
  if (!operationId) return null
  const product = asObject(item.product)
  const group = asObject(item.productGroupMarkingDto ?? item.productGroupMarking)
  const row: JsonObject = {
    store_id: storeId,
    operation_id: operationId,
    operation_type: codeOf(item.operationType ?? item.type),
    type: codeOf(item.type),
    status: codeOf(item.status),
    kms_count: asInt(item.kmsCount ?? item.codesCount ?? item.quantity),
    codes_count: asInt(item.codesCount),
    quantity: asInt(item.quantity),
    gtin: firstText(product.gtin, item.gtin) || null,
    created_at_teksher: asTime(item.createdAt ?? item.createdDate),
    created_date: asTime(item.createdDate),
    operation_date: asTime(item.date ?? item.operationDate ?? item.endAt),
    product_group_code: firstText(group.code, group.alias, item.productGroupCode) || null,
    product_group_marking: Object.keys(group).length > 0 ? group : null,
    product: Object.keys(product).length > 0 ? product : null,
    synced_at: syncedAt,
  }
  const processDescription = firstText(item.processDescription, item.description)
  if (processDescription) row.process_description = processDescription
  return row
}

function isExtensionAlias(value: string): boolean {
  return /^[a-z][a-z0-9_-]{0,63}$/i.test(value)
}

function extensionCandidateFromGroupCode(value: string): string {
  return value.trim().toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/\b(rf|ru|kg|kz)\b/g, ' ')
    .trim()
    .replace(/[\s./-]+/g, '_')
}

function productGtin(product: JsonObject): string {
  return firstText(product.gtin, product.GTIN, asObject(product.product).gtin)
}

function optionalText(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return text || null
}

function productCard(raw: unknown): JsonObject {
  const body = asObject(unwrapTeksher(raw))
  if (firstText(body.gtin)) return body
  const nested = asObject(body.product ?? body.content)
  return firstText(nested.gtin) ? nested : body
}

function catalogProductRow(storeId: string, item: JsonObject, syncedAt: string): JsonObject | null {
  const digits = String(item.gtin ?? '').replace(/\D/g, '')
  if (digits.length < 8 || digits.length > 14) return null
  const country = asObject(item.manufacturedCountry)
  const countryText = typeof item.manufacturedCountry === 'string' ? item.manufacturedCountry : ''
  const countryId = country.id ?? item.manufacturedCountryId
  const row: JsonObject = {
    store_id: storeId,
    teksher_id: item.id == null ? null : String(item.id),
    gtin: digits.padStart(14, '0'),
    full_name: optionalText(item.fullName ?? item.full_name),
    status: optionalText(item.status),
    trademark: optionalText(item.trademark),
    manufacturer_full_name: optionalText(item.manufacturerFullName ?? item.manufacturer_full_name),
    manufactured_country_id: countryId == null || countryId === '' || !Number.isFinite(Number(countryId)) ? null : Number(countryId),
    manufactured_country_code: optionalText(country.code ?? country.alpha2 ?? item.manufacturedCountryCode),
    manufactured_country_name: optionalText(country.name ?? country.fullName ?? item.manufacturedCountryName ?? countryText),
    synced_at: syncedAt,
    in_catalog: true,
  }
  if (Array.isArray(item.attributes)) row.attributes = item.attributes
  const group = optionalText(item.productGroupCode ?? item.product_group_code)
  if (group) row.product_group_code = group
  if (item.codesCount != null || item.codes_count != null) row.codes_count = Number(item.codesCount ?? item.codes_count)
  const shortName = optionalText(item.name)
  if (shortName) row.name = shortName
  return row
}

async function fillCatalogCards(token: string, rows: JsonObject[], syncedAt: string, storeId: string): Promise<{ cards: number; failed: number }> {
  const pending = rows.filter((row) => row.teksher_id)
  let cursor = 0
  let cards = 0
  let failed = 0
  const workers = Array.from({ length: Math.min(6, pending.length) }, async () => {
    while (cursor < pending.length) {
      const row = pending[cursor]
      cursor += 1
      try {
        const raw = await teksherJson(`${BASE}/products/${encodeURIComponent(String(row.teksher_id))}`, token)
        const filled = catalogProductRow(storeId, productCard(raw), syncedAt)
        if (!filled || filled.gtin !== row.gtin) {
          failed += 1
          continue
        }
        Object.assign(row, filled)
        cards += 1
      } catch {
        failed += 1
      }
    }
  })
  if (pending.length > 0) await Promise.all(workers)
  return { cards, failed }
}

function groupReferences(group: JsonObject): string[] {
  return [
    group.id,
    group.code,
    group.alias,
    group.extension,
    group.productGroupCode,
    group.productGroupAlias,
    group.markingCode,
    group.shortName,
    group.name,
    group.nameRu,
    group.productGroupMarkingCode,
  ].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean)
}

function operationExtension(operation: JsonObject): string | null {
  const nestedGroup = asObject(
    operation.productGroupMarkingDto
    ?? operation.productGroupMarking
    ?? operation.productGroup,
  )
  const extension = firstText(
    operation.extension,
    operation.productGroupAlias,
    nestedGroup.alias,
    nestedGroup.extension,
    typeof operation.productGroup === 'string' ? operation.productGroup : '',
  ).toLowerCase()
  return isExtensionAlias(extension) ? extension : null
}

async function emissionAwaitingApply(token: string, operationId: string): Promise<boolean> {
  const applyCheckFailed = 'Не удалось проверить заказ в Teksher. Файл не сохранён. Нажмите «Печать и нанесение» ещё раз.'
  let response: Response
  try {
    response = await fetch(`${BASE}/operations/${encodeURIComponent(operationId)}/ready`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    throw new Error(applyCheckFailed)
  }
  if (!response.ok) throw new Error(applyCheckFailed)
  const text = (await response.text()).trim()
  if (text === 'true') return true
  if (text === 'false') return false
  const flag = explicitReadyFlag(text)
  if (flag === null) throw new Error(applyCheckFailed)
  return flag
}

async function rememberApplyAwaiting(
  svc: ReturnType<typeof createClient>,
  storeId: string,
  operationId: string,
  waiting: boolean,
): Promise<boolean> {
  const { error } = await svc.from('teksher_operations')
    .update({ apply_awaiting: waiting })
    .eq('store_id', storeId)
    .eq('operation_id', operationId)
  return !error
}

function explicitReadyFlag(text: string): boolean | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed === true) return true
  if (parsed === false) return false
  if (!parsed || typeof parsed !== 'object') return null
  const row = parsed as Record<string, unknown>
  if ('ready' in row) {
    if (row.ready === true) return true
    if (row.ready === false) return false
  }
  if (row.data === true) return true
  if (row.data === false) return false
  if (row.data && typeof row.data === 'object' && 'ready' in (row.data as Record<string, unknown>)) {
    const nested = (row.data as Record<string, unknown>).ready
    if (nested === true) return true
    if (nested === false) return false
  }
  return null
}

function createdOperationId(payload: Record<string, unknown>): string {
  const data = payload.data
  if (typeof data === 'string') return data.trim()
  if (data && typeof data === 'object') {
    const row = data as Record<string, unknown>
    return firstText(row.operationId, row.id, row.orderId)
  }
  return firstText(payload.operationId, payload.id)
}

async function downloadMarkingCsv(token: string, operationId: string): Promise<string> {
  const response = await fetch(`${BASE}/marking_codes/csv?${new URLSearchParams({ operationId })}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`Teksher не отдал файл печати (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function csvHasCryptoTail(file: string): boolean {
  let binary = ''
  try { binary = atob(file) } catch { return false }
  return /01\d{14}21[!-~]{13}(?:\u001d91[!-~]{4}\u001d92|91[!-~]{4}92)/.test(binary)
}

async function extensionForOperation(
  token: string,
  svc: ReturnType<typeof createClient>,
  storeId: string,
  operationId: string,
): Promise<string> {
  const { data: savedOperation } = await svc.from('teksher_emission_operations')
    .select('extension').eq('store_id', storeId).eq('operation_id', operationId).maybeSingle()
  let extension = firstText((savedOperation as { extension?: string } | null)?.extension).toLowerCase()
  if (isExtensionAlias(extension)) return extension
  try {
    const raw = await teksherJson(`${BASE}/operations/${encodeURIComponent(operationId)}`, token)
    extension = operationExtension(asObject(unwrapTeksher(raw))) ?? ''
  } catch { /* the order card may only be available through the list */ }
  if (isExtensionAlias(extension)) return extension
  try {
    const raw = await teksherJson(`${BASE}/operations/filter?page=0&size=200`, token)
    const operation = arrayFromResponse(raw).find((item) => firstText(item.operationId, item.id) === operationId)
    extension = operation ? operationExtension(operation) ?? '' : ''
  } catch { /* the caller reports that the group is unknown */ }
  return isExtensionAlias(extension) ? extension : ''
}

type EmissionProduct = {
  gtin: string
  name: string
  status: string
  productGroupCode: string
  productGroupName: string
  extension: string
}

async function resolveEmissionProduct(
  svc: ReturnType<typeof createClient>,
  token: string,
  storeId: string,
  requestedGtin: string,
): Promise<EmissionProduct> {
  const gtin = requestedGtin.trim()
  if (!/^\d{8,14}$/.test(gtin)) throw new Error('GTIN должен содержать от 8 до 14 цифр')

  const { data: cached } = await svc.from('teksher_products')
    .select('teksher_id,gtin,name,full_name,product_group_code,status')
    .eq('store_id', storeId).eq('gtin', gtin).maybeSingle()

  let product: JsonObject | null = null
  try {
    const params = new URLSearchParams({ page: '0', size: '100', gtin })
    const products = arrayFromResponse(await teksherJson(`${BASE}/products?${params}`, token))
    product = products.find((item) => productGtin(item) === gtin) ?? null
  } catch { /* try the exact product endpoint/cache below */ }

  if (!product && cached?.teksher_id) {
    try {
      product = asObject(unwrapTeksher(await teksherJson(`${BASE}/products/${encodeURIComponent(String(cached.teksher_id))}`, token)))
      if (productGtin(product) !== gtin) product = null
    } catch { /* use the locally cached exact GTIN below */ }
  }
  if (!product && cached) product = asObject(cached)
  if (!product) throw new Error(`GTIN ${gtin} не найден в товарах Teksher`)

  const status = firstText(product.status, cached?.status).toUpperCase()
  if (status && status !== 'PUBLISHED' && status !== 'ACTIVE') {
    throw new Error(`Карточка GTIN ${gtin} имеет статус «${status}». Заказывать КИЗы можно только для опубликованного товара.`)
  }

  const nestedGroup = asObject(
    product.productGroupMarkingDto
    ?? product.productGroupMarking
    ?? product.productGroup,
  )
  const tnved = asObject(product.tnved)
  const catalog = asObject(asObject(tnved.productSubgroup).productGroupCatalog)
  const productGroupCode = firstText(
    product.productGroupCode,
    product.product_group_code,
    catalog.code,
    catalog.alias,
    nestedGroup.code,
    nestedGroup.id,
    cached?.product_group_code,
  )
  const directAlias = firstText(
    product.productGroupAlias,
    product.extension,
    catalog.alias,
    catalog.extension,
    nestedGroup.alias,
    nestedGroup.extension,
  ).toLowerCase()

  let groups: JsonObject[] = []
  try { groups = arrayFromResponse(await teksherJson(`${BASE}/product_groups?page=0&size=200`, token)) }
  catch { /* try the older public facade route below */ }
  if (groups.length === 0) {
    try { groups = arrayFromResponse(await teksherJson(`${FACADE}/product_groups_marking?page=0&size=200`, token)) }
    catch { /* a direct alias from the exact product is still sufficient */ }
  }

  const wanted = new Set([
    productGroupCode,
    extensionCandidateFromGroupCode(productGroupCode),
    directAlias,
    ...groupReferences(catalog),
    ...groupReferences(nestedGroup),
  ].map((value) => value.toLowerCase()).filter(Boolean))
  const matchedGroup = groups.find((group) => groupReferences(group).some((reference) => wanted.has(reference))) ?? null
  const extension = firstText(
    matchedGroup?.alias,
    matchedGroup?.extension,
    matchedGroup?.productGroupAlias,
    directAlias,
    isExtensionAlias(productGroupCode) ? productGroupCode : '',
  ).toLowerCase()
  if (!extension || !isExtensionAlias(extension)) {
    throw new Error(`Teksher не вернул extension товарной группы для GTIN ${gtin}. Заказ не создан, чтобы не отправить товар в неверную группу.`)
  }

  return {
    gtin,
    name: firstText(product.fullName, product.full_name, product.name, cached?.full_name, cached?.name),
    status: status || 'PUBLISHED',
    productGroupCode,
    productGroupName: firstText(matchedGroup?.name, matchedGroup?.nameRu, catalog.name, nestedGroup.name, productGroupCode),
    extension,
  }
}

async function teksherJson(url: string, token: string, init?: RequestInit): Promise<unknown> {
  const headers = new Headers(init?.headers)
  headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(url, { ...init, headers })
  const text = await response.text()
  let data: unknown = null
  if (text) {
    try { data = JSON.parse(text) }
    catch { data = text }
  }
  if (!response.ok) {
    const object = asObject(data)
    const message = String(object.message ?? object.error ?? text ?? `HTTP ${response.status}`)
    throw new Error(`Teksher (${response.status}): ${message.slice(0, 500)}`)
  }
  return data
}

function bishkekNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bishkek',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    day: `${value('year')}-${value('month')}-${value('day')}`,
    time: `${value('hour')}:${value('minute')}:${value('second')}`,
  }
}

function teksherDateTime(value: unknown) {
  const text = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const now = bishkekNow()
  // Полночь раньше эмиссии того же дня: этот КИЗ выпущен в 05:40, а отгрузка уходила как 00:00.
  if (text === now.day) return `${text}T${now.time}`
  if (text < now.day) return `${text}T23:59:59`
  return `${text}T00:00:00`
}

function exactMarkingCode(row: JsonObject): string {
  return String(row.code ?? row.markingCode ?? row.barcode ?? '')
}

// Teksher stores the catalog identity as 01 + GTIN + 21 + serial (31 symbols).
// The print file keeps the same identity plus GS separators and the 91/92 tail.
function markingIdentity(value: string): { gtin: string; serial: string } | null {
  const flat = String(value ?? '').replace(/^\u001d+/, '').replace(/\u001d/g, '')
  const match = /^01(\d{14})21([!-~]{13})/.exec(flat)
  if (!match) return null
  return { gtin: match[1], serial: match[2] }
}

function rowIdentity(row: JsonObject): { gtin: string; serial: string } | null {
  const fromCode = markingIdentity(exactMarkingCode(row))
  const gtin = String(row.gtin ?? fromCode?.gtin ?? '').replace(/\D/g, '').padStart(14, '0')
  const serial = String(row.serialNumber ?? row.serial ?? fromCode?.serial ?? '').trim()
  if (!/^\d{14}$/.test(gtin) || serial.length === 0) return null
  return { gtin, serial }
}

function sameMarkingCode(row: JsonObject, kiz: string): boolean {
  const remote = exactMarkingCode(row)
  if (remote && remote === kiz) return true
  const left = markingIdentity(kiz)
  const right = rowIdentity(row)
  return Boolean(left && right && left.gtin === right.gtin && left.serial === right.serial)
}

function extractGtin(kiz: string): string | null {
  const match = /^01(\d{14})21/.exec(kiz)
  return match?.[1] ?? null
}

function isValidGtin14(gtin: string): boolean {
  if (!/^\d{14}$/.test(gtin)) return false
  let sum = 0
  for (let index = 0; index < 13; index += 1) sum += Number(gtin[index]) * (index % 2 === 0 ? 3 : 1)
  return (10 - (sum % 10)) % 10 === Number(gtin[13])
}

function transgranCsvLine(code: string): string {
  if (/[",\r\n]/.test(code)) return `"${code.replace(/"/g, '""')}"`
  return code
}

function transgranCsv(codes: string[]): string {
  return `${codes.map(transgranCsvLine).join('\r\n')}\r\n`
}

function hasStructuredCryptoTail(kiz: string): boolean {
  // Prefer true GS1 separators. The fallback is the documented Russian LP
  // structure when a scanner removed ASCII 29: serial(13), AI 91(4), AI 92.
  const parts = kiz.split('\u001d')
  if (parts.length > 1) {
    const ai91 = parts.find((part) => /^91[!-~]{4}$/.test(part))
    const ai92 = parts.find((part) => /^92[!-~]+$/.test(part))
    return Boolean(ai91 && ai92 && parts.indexOf(ai91) < parts.indexOf(ai92))
  }
  return /^01\d{14}21[!-~]{13}91[!-~]{4}92[!-~]+$/.test(kiz)
}

function extractPhoto(product: JsonObject): string | null {
  const photos = Array.isArray(product.photos) ? product.photos : []
  const first = asObject(photos[0])
  return String(first.c246x328 ?? first.big ?? first.c516x688 ?? '') || null
}

function mapTransgranStatus(rawValue: unknown): string {
  const raw = String(rawValue ?? '').toUpperCase()
  if (['SUCCESS', 'COMPLETED', 'COMPLETE', 'DONE', 'ACCEPTED'].includes(raw)) return 'completed'
  if (['REJECTED', 'FAILED', 'ERROR', 'DECLINED'].includes(raw)) return 'rejected'
  if (['CANCELLED', 'CANCELED'].includes(raw)) return 'cancelled'
  if (raw === 'WAITING') return 'waiting'
  if (raw === 'PROGRESS' || raw === 'IN_PROGRESS' || raw === 'PROCESSING') return 'progress'
  return raw ? 'progress' : 'waiting'
}

async function syncLinkedTransgranShipments(
  svc: ReturnType<typeof createClient>,
  token: string,
  storeId: string,
  actorUserId: string,
) {
  const { data: shipmentRows } = await svc.from('transgran_shipments')
    .select('id, account_id, status, teksher_operation_id, teksher_status, teksher_process_description')
    .eq('store_id', storeId)
    .not('teksher_operation_id', 'is', null)
  const shipments = (shipmentRows ?? []) as JsonObject[]
  if (shipments.length === 0) return

  const operationIds = [...new Set(shipments.map((row) => String(row.teksher_operation_id ?? '')).filter(Boolean))]
  const { data: operationRows } = await svc.from('teksher_operations')
    .select('operation_id, status, process_description, operation_type, type')
    .eq('store_id', storeId)
    .in('operation_id', operationIds)
  const operations = new Map((operationRows ?? []).map((row) => [String(row.operation_id), row as JsonObject]))

  for (const shipment of shipments) {
    const operationId = String(shipment.teksher_operation_id ?? '')
    let operation = operations.get(operationId) ?? null
    let rawStatus = String(operation?.status ?? '').toUpperCase()
    let description = firstText(operation?.process_description, shipment.teksher_process_description)
    try {
      const raw = await teksherJson(`${BASE}/operations/${encodeURIComponent(operationId)}`, token)
      const detail = operationFromPayload(raw)
      const fresh = operationRow(storeId, detail, new Date().toISOString())
      if (fresh) {
        const patch: JsonObject = { status: fresh.status, synced_at: fresh.synced_at }
        const detailText = firstText(detail.processDescription, detail.description, fresh.process_description)
        if (detailText) patch.process_description = detailText
        if (operation) {
          await svc.from('teksher_operations').update(patch).eq('store_id', storeId).eq('operation_id', operationId)
          operation = { ...operation, ...patch }
        } else {
          await svc.from('teksher_operations').upsert({ ...fresh, ...patch }, { onConflict: 'store_id,operation_id' })
          operation = { ...fresh, ...patch }
        }
        rawStatus = String(operation.status ?? rawStatus).toUpperCase()
        description = firstText(operation.process_description, detailText, description)
      }
    } catch { /* статус документа обновится из уже записанной операции, если Teksher не ответил */ }
    if (!rawStatus) continue
    const mapped = mapTransgranStatus(rawStatus)
    const sameStatus = rawStatus === String(shipment.teksher_status ?? '').toUpperCase()
    const sameDescription = description === String(shipment.teksher_process_description ?? '')
    if (sameStatus && sameDescription) continue
    const updates: JsonObject = {
      status: mapped,
      teksher_status: rawStatus,
      teksher_process_description: description || null,
    }
    if (mapped === 'completed') updates.completed_at = new Date().toISOString()
    await svc.from('transgran_shipments').update(updates).eq('id', String(shipment.id))
    if (!sameStatus) {
      await svc.from('transgran_events').insert({
        shipment_id: shipment.id,
        account_id: shipment.account_id,
        event_type: 'status_synced',
        old_status: shipment.status,
        new_status: mapped,
        actor_user_id: actorUserId,
        details: { old_teksher_status: shipment.teksher_status, teksher_status: rawStatus },
      })
    }
  }
}

function transgranOperationId(value: unknown): string | null {
  const unwrapped = unwrapTeksher(value)
  if (typeof unwrapped === 'string' || typeof unwrapped === 'number') return String(unwrapped)
  const object = asObject(unwrapped)
  const id = object.operationId ?? object.transgranOperationId ?? object.id
  return id == null ? null : String(id)
}

async function findTeksherCode(token: string, kiz: string): Promise<{ match: JsonObject | null; matches: JsonObject[]; error: string | null }> {
  const identity = markingIdentity(kiz)
  const shortCode = identity ? `01${identity.gtin}21${identity.serial}` : ''
  const attempts = [new URLSearchParams({ page: '0', size: '20', code: kiz })]
  if (shortCode && shortCode !== kiz) attempts.push(new URLSearchParams({ page: '0', size: '20', code: shortCode }))
  if (identity) attempts.push(new URLSearchParams({ page: '0', size: '20', gtin: identity.gtin, serialNumber: identity.serial }))

  let rows: JsonObject[] = []
  let lastError: string | null = null
  for (const params of attempts) {
    try {
      const response = await teksherJson(`${BASE}/marking_codes/filter?${params}`, token)
      rows = arrayFromResponse(response)
      const match = rows.find((row) => sameMarkingCode(row, kiz)) ?? null
      if (match) return { match, matches: rows, error: null }
      lastError = null
    } catch (reason) {
      lastError = reason instanceof Error ? reason.message : 'Ошибка запроса Teksher'
    }
  }
  return { match: null, matches: rows, error: rows.length === 0 ? lastError : null }
}

async function loadTeksherCodeHistory(token: string, id: unknown): Promise<JsonObject[]> {
  if (id == null || id === '') return []
  try { return arrayFromResponse(await teksherJson(`${BASE}/marking_codes/${encodeURIComponent(String(id))}/history`, token)) }
  catch { return [] }
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

// ── Handler ───────────────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  const authHdr = req.headers.get('Authorization')
  if (!authHdr) return err('Не авторизован', 401)

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHdr } } })
  const { data: { user }, error: authErr } = await userClient.auth.getUser()
  if (authErr || !user) return err('Не авторизован', 401)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return err('Неверный JSON') }

  const action = body.action as string
  const store_id = body.store_id as string
  if (!store_id) return err('store_id обязателен')

  const svc = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)

  // Проверяем доступ к магазину
  const { data: storeAccess } = await userClient.from('stores').select('id').eq('id', store_id).single()
  if (!storeAccess) return err('Магазин не найден или нет доступа', 403)
  const writeActions = new Set(['connect','disconnect','emit','utilise','capture_print_csv','create_product','refresh_countries','publish_product','topup_qr','transgran_submit','transgran_cancel'])
  const permission = action === 'disconnect'
    ? 'teksher_disconnect'
    : action === 'connect'
      ? 'stores_manage'
      : writeActions.has(action) ? 'stickers_manage' : 'stickers_view'
  const { data: allowed } = await svc.rpc('server_user_has_store_permission', { p_user_id: user.id, p_store_id: store_id, p_permission: permission })
  if (!allowed) return err('Нет права на операцию TEKSHER', 403)

  // ── action: connect ─────────────────────────────────────────────────────────
  if (action === 'connect') {
    const login = body.login as string
    const password = body.password as string
    if (!login || !password) return err('login и password обязательны')

    let token: string
    try { token = await tkLogin(login, password) }
    catch (e) { return err((e as Error).message) }

    // Получаем профиль участника
    const profileR = await fetch(`${BASE}/users/getCurrentUser`, { headers: { Authorization: `Bearer ${token}` } })
    const profile = profileR.ok ? await profileR.json() as Record<string, unknown> : {}
    const participantId = String((profile as Record<string, Record<string, unknown>>)?.participant?.id ?? profile.id ?? '')
    const participantName = (profile.fullName ?? profile.name ?? '') as string

    // Пароль и кешированный токен хранятся только как AES-256-GCM ciphertext.
    // Ключ находится в Edge Secret и физически отделён от базы данных.
    const tokenExp = new Date(Date.now() + 25 * 60 * 1000).toISOString()
    await svc.from('stores').update({
      teksher_login: login,
      teksher_password: await encryptTeksherSecret(password),
      teksher_participant_id: participantId,
      teksher_participant_name: participantName,
      teksher_token: await encryptTeksherSecret(token),
      teksher_token_exp: tokenExp,
    }).eq('id', store_id)

    return ok({ connected: true, participantId, participantName })
  }

  // ── action: disconnect ──────────────────────────────────────────────────────
  if (action === 'disconnect') {
    await svc.from('stores').update({ teksher_login: null, teksher_password: null, teksher_participant_id: null, teksher_participant_name: null, teksher_token: null, teksher_token_exp: null }).eq('id', store_id)
    return ok({ disconnected: true })
  }

  // Для всех остальных actions — получаем токен (из кеша или свежий)
  let token: string
  try { token = await getToken(svc, store_id) }
  catch (e) {
    const msg = (e as Error).message
    if (msg === 'connected:false') return ok({ connected: false })
    return err(msg)
  }

  // ── action: stats ───────────────────────────────────────────────────────────
  if (action === 'stats') {
    const { data: store } = await svc.from('stores').select('teksher_participant_id, teksher_participant_name').eq('id', store_id).single()

    const billR = await fetch(`${BASE}/participants/billing/balance`, { headers: { Authorization: `Bearer ${token}` } })
    let balanceMoney = 0
    let course = 0
    let productGroup = 'lp'
    if (billR.ok) {
      const bill = await billR.json() as unknown
      const entries: Record<string, unknown>[] = Array.isArray(bill) ? bill : [bill as Record<string, unknown>]
      balanceMoney = entries.reduce((s, e) => s + Number((e as Record<string, unknown>).saldo ?? (e as Record<string, unknown>).enable ?? 0), 0)
      const firstEntry = (entries[0] ?? {}) as Record<string, unknown>
      course = Number(firstEntry.course ?? 0)
      productGroup = String(firstEntry.productGroup ?? '')
    }
    return ok({ connected: true, participantName: (store as Record<string, unknown>)?.teksher_participant_name ?? '', participantId: (store as Record<string, unknown>)?.teksher_participant_id ?? '', balanceMoney, course, productGroup })
  }

  // ── action: products ────────────────────────────────────────────────────────
  if (action === 'products') {
    const page = Number(body.page ?? 0)
    const size = Number(body.size ?? 20)
    const search = (body.search as string) ?? ''
    const params = new URLSearchParams({ page: String(page), size: String(size) })
    if (search) params.set('name', search)
    const r = await fetch(`${BASE}/products?${params}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return err(`Teksher: ${r.status}`)
    const d = await r.json() as Record<string, unknown>
    return ok({
      items: d.content ?? d.items ?? [],
      total: (d.page as Record<string, unknown>)?.totalElements ?? d.totalElements ?? 0,
      page: (d.page as Record<string, unknown>)?.number ?? page,
    })
  }

  // Полный список товаров Teksher этого магазина для связки баркода.
  // Пишет в уже существующую таблицу, отдельный каталог не создаёт.
  if (action === 'link_products') {
    const pageSize = 100
    const syncedAt = new Date().toISOString()
    const byGtin = new Map<string, JsonObject>()
    let page = 0
    let total = Number.POSITIVE_INFINITY
    while (page < 100 && page * pageSize < total) {
      const params = new URLSearchParams({ page: String(page), size: String(pageSize) })
      const response = await fetch(`${BASE}/products?${params}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!response.ok) return err(`Teksher: ${response.status}`)
      const payload = await response.json() as Record<string, unknown>
      const pageInfo = (payload.page ?? {}) as Record<string, unknown>
      const items = (payload.content ?? payload.items ?? []) as JsonObject[]
      const reported = Number(pageInfo.totalElements ?? payload.totalElements)
      if (Number.isFinite(reported)) total = reported
      items.forEach((item) => {
        const row = catalogProductRow(store_id, item, syncedAt)
        if (row) byGtin.set(String(row.gtin), row)
      })
      if (items.length < pageSize || pageInfo.last === true) break
      page += 1
    }
    const rows = [...byGtin.values()]
    const cardResult = await fillCatalogCards(token, rows, syncedAt, store_id)
    for (let index = 0; index < rows.length; index += 100) {
      const chunk = rows.slice(index, index + 100)
      const { error: cacheError } = await svc.from('teksher_products').upsert(chunk, { onConflict: 'store_id,gtin' })
      if (cacheError) return err(`Не удалось сохранить товары Teksher: ${cacheError.message}`)
    }
    const keep = new Set(rows.map((row) => String(row.gtin)))
    const markedGtins: string[] = []
    let markedFrom = 0
    while (markedFrom < 100000) {
      const { data: marked, error: markedError } = await svc.from('teksher_products')
        .select('gtin')
        .eq('store_id', store_id)
        .eq('in_catalog', true)
        .range(markedFrom, markedFrom + 999)
      if (markedError) return err(`Не удалось сохранить товары Teksher: ${markedError.message}`)
      markedGtins.push(...(marked ?? []).map((row) => String((row as { gtin?: unknown }).gtin ?? '')))
      if (!marked || marked.length < 1000) break
      markedFrom += 1000
    }
    const stale = markedGtins.filter((gtin) => gtin && !keep.has(gtin))
    for (let index = 0; index < stale.length; index += 100) {
      const chunk = stale.slice(index, index + 100)
      const { error: clearError } = await svc.from('teksher_products')
        .update({ in_catalog: false })
        .eq('store_id', store_id)
        .in('gtin', chunk)
      if (clearError) return err(`Не удалось сохранить товары Teksher: ${clearError.message}`)
    }
    return ok({
      items: rows.map((row) => ({
        gtin: row.gtin,
        name: row.name,
        full_name: row.full_name,
        product_group_code: row.product_group_code,
        status: row.status,
      })),
      cards: cardResult.cards,
      cards_failed: cardResult.failed,
    })
  }

  // Карточки только отмеченных GTIN. Остальной каталог не читается и не помечается устаревшим.
  if (action === 'refresh_gtin_cards') {
    const requested = [...new Set(
      (Array.isArray(body.gtins) ? body.gtins : [])
        .map((value) => String(value ?? '').replace(/\D/g, ''))
        .filter((value) => value.length >= 8 && value.length <= 14)
        .map((value) => value.padStart(14, '0')),
    )]
    if (requested.length === 0) return err('Отметьте размер со связкой.')
    if (requested.length > 40) return err('За раз можно обновить 40 размеров.')
    const { data: stored, error: storedError } = await svc.from('teksher_products')
      .select('gtin,teksher_id')
      .eq('store_id', store_id)
      .in('gtin', requested)
    if (storedError) return err('Не удалось прочитать карточки GTIN.')
    const known = new Map<string, string>()
    for (const row of (stored ?? []) as Array<{ gtin?: string | null; teksher_id?: string | null }>) {
      const gtin = String(row.gtin ?? '')
      const teksherId = String(row.teksher_id ?? '').trim()
      if (gtin && teksherId) known.set(gtin, teksherId)
    }
    const syncedAt = new Date().toISOString()
    const rows: JsonObject[] = [...known.entries()].map(([gtin, teksherId]) => ({
      store_id,
      gtin,
      teksher_id: teksherId,
    }))
    const cardResult = await fillCatalogCards(token, rows, syncedAt, store_id)
    const ready = rows.filter((row) => row.synced_at === syncedAt)
    for (let index = 0; index < ready.length; index += 100) {
      const chunk = ready.slice(index, index + 100)
      const { error: cacheError } = await svc.from('teksher_products').upsert(chunk, { onConflict: 'store_id,gtin' })
      if (cacheError) return err(`Не удалось сохранить карточки: ${cacheError.message}`)
    }
    return ok({
      cards: ready.length,
      failed: cardResult.failed,
      missing: requested.filter((gtin) => !known.has(gtin)).length,
    })
  }

  // ── action: codes ───────────────────────────────────────────────────────────
  if (action === 'codes') {
    const page = Number(body.page ?? 0)
    const size = Number(body.size ?? 30)
    const status = (body.status as string) ?? ''
    const productGroupCode = typeof body.productGroupCode === 'string' ? body.productGroupCode.trim() : ''
    const params = new URLSearchParams({ page: String(page), size: String(size) })
    if (productGroupCode) params.set('productGroupCode', productGroupCode)
    if (status) params.set('status', status)
    const r = await fetch(`${BASE}/marking_codes/filter?${params}`, { headers: { Authorization: `Bearer ${token}` } })
    if (r.status === 404 || r.status === 204) return ok({ items: [], total: 0 })
    if (!r.ok) return ok({ items: [], total: 0 })
    const d = await r.json() as Record<string, unknown>
    return ok({
      items: d.content ?? d.items ?? [],
      total: (d.page as Record<string, unknown>)?.totalElements ?? d.totalElements ?? 0,
    })
  }

  // ── action: validate_fulfillment_kiz ───────────────────────────────────────
  // Validate the exact physical code against Teksher and cache only its product.
  // This avoids depending on a complete /products cache during warehouse work.
  if (action === 'validate_fulfillment_kiz') {
    const kiz = String(body.kiz ?? '').replace(/[\r\n\t]+$/g, '')
    const gtin = extractGtin(kiz)
    if (!gtin || !isValidGtin14(gtin)) return err('В КИЗ не найден корректный GTIN-14')
    if (!hasStructuredCryptoTail(kiz)) return err('КИЗ не содержит полного криптографического хвоста 91/92')

    const lookup = await findTeksherCode(token, kiz)
    if (lookup.error) return err(lookup.error)
    if (!lookup.match) return ok({ found: false, gtin })

    const code = lookup.match
    const nestedProduct = asObject(code.product)
    const product = Object.keys(nestedProduct).length > 0 ? nestedProduct : code
    const productGtin = String(product.gtin ?? code.gtin ?? gtin)
    if (productGtin !== gtin) return err('TekSher вернул другой GTIN для отсканированного КИЗа')

    const attributes = Array.isArray(product.attributes) ? product.attributes : []
    const cachedProduct = {
      store_id,
      teksher_id: product.id == null ? null : String(product.id),
      gtin,
      name: String(product.name ?? code.productName ?? code.name ?? '') || null,
      full_name: String(product.fullName ?? product.full_name ?? code.productFullName ?? '') || null,
      product_group_code: String(product.productGroupCode ?? product.product_group_code ?? code.productGroupCode ?? '') || null,
      status: String(product.status ?? code.status ?? code.state ?? '') || null,
      codes_count: null,
      trademark: String(product.trademark ?? product.brand ?? '') || null,
      manufacturer_full_name: String(product.manufacturerFullName ?? product.manufacturer_full_name ?? '') || null,
      manufactured_country_id: product.manufacturedCountryId == null ? null : Number(product.manufacturedCountryId),
      manufactured_country_code: String(product.manufacturedCountryCode ?? '') || null,
      manufactured_country_name: String(product.manufacturedCountryName ?? '') || null,
      attributes,
      synced_at: new Date().toISOString(),
    }
    const { error: cacheError } = await svc.from('teksher_products').upsert(cachedProduct, { onConflict: 'store_id,gtin' })
    if (cacheError) return err(`Не удалось сохранить товар TekSher: ${cacheError.message}`)

    return ok({
      found: true,
      gtin,
      code_id: code.id ?? code.markingCodeId ?? null,
      status: code.status ?? code.state ?? null,
      product: cachedProduct,
    })
  }

  // ── action: operations ──────────────────────────────────────────────────────
  if (action === 'operations') {
    const page = Number(body.page ?? 0)
    const size = Number(body.size ?? 20)
    const params = new URLSearchParams({ page: String(page), size: String(size) })
    const r = await fetch(`${BASE}/operations/filter?${params}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return ok({ items: [], total: 0 })
    const d = await r.json() as Record<string, unknown>
    const rawItems = (d.content ?? d.items ?? []) as Record<string, unknown>[]
    return ok({
      items: rawItems.map((op) => ({ ...op, id: op.operationId ?? op.id, gtin: (op.product as Record<string, unknown>)?.gtin ?? op.gtin })),
      total: (d.page as Record<string, unknown>)?.totalElements ?? d.totalElements ?? 0,
    })
  }

  // Ordinary operations refresh.
  // The newest page is saved when the number is new here, including a finished one.
  // Known open rows walk in priority order, 100 per click, and the place is remembered.
  // An unchanged status is not rewritten. Closed rows already stored are left as they are.
  if (action === 'sync_operations_recent') {
    const startedAt = new Date().toISOString()
    const params = new URLSearchParams({ page: '0', size: String(OPERATION_SYNC_LIMIT) })
    let response: Response | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch(`${BASE}/operations/filter?${params}`, { headers: { Authorization: `Bearer ${token}` } })
      if (response.status !== 502 && response.status !== 503 && response.status !== 504) break
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)))
    }
    if (!response?.ok) return err(`Teksher не отдал список операций (${response?.status ?? 0})`)
    const pageItems = arrayFromResponse(await response.json())
    const pageRows = pageItems
      .map((item) => operationRow(store_id, item, startedAt))
      .filter((row): row is JsonObject => Boolean(row))
    const seenPage = new Set<string>()
    const uniquePage = pageRows.filter((row) => {
      const id = String(row.operation_id)
      if (seenPage.has(id)) return false
      seenPage.add(id)
      return true
    })

    const known = new Map<string, { status: string | null; operation_type: string | null; type: string | null; created_at_teksher: string | null }>()
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await svc.from('teksher_operations')
        .select('id, operation_id, status, operation_type, type, created_at_teksher')
        .eq('store_id', store_id)
        .order('id', { ascending: true })
        .range(from, from + 999)
      if (error) return err(`Не удалось прочитать операции: ${error.message}`)
      for (const row of data ?? []) {
        const id = String(row.operation_id ?? '')
        if (!id) continue
        known.set(id, {
          status: row.status == null ? null : String(row.status),
          operation_type: row.operation_type == null ? null : String(row.operation_type),
          type: row.type == null ? null : String(row.type),
          created_at_teksher: row.created_at_teksher == null ? null : String(row.created_at_teksher),
        })
      }
      if ((data ?? []).length < 1000) break
    }
    const knownBefore = new Set(known.keys())

    const freshById = new Map<string, JsonObject>()
    const writes: JsonObject[] = []
    const writtenIds = new Set<string>()
    const rememberWrite = (row: JsonObject) => {
      const id = String(row.operation_id ?? '')
      if (!id || writtenIds.has(id)) return
      writtenIds.add(id)
      writes.push(row)
    }

    for (const row of uniquePage) {
      const id = String(row.operation_id)
      freshById.set(id, row)
      const previous = known.get(id)
      const status = operationStatus(row.status)
      if (!previous) {
        rememberWrite(row)
        known.set(id, {
          status,
          operation_type: row.operation_type == null ? null : String(row.operation_type),
          type: row.type == null ? null : String(row.type),
          created_at_teksher: row.created_at_teksher == null ? null : String(row.created_at_teksher),
        })
        continue
      }
      if (sameOperationStatus(previous.status, status)) continue
      rememberWrite(row)
      known.set(id, { ...previous, status })
    }

    type LiveOperation = {
      id: string
      status: string | null
      operation_type: string | null
      type: string | null
      created_at_teksher: string | null
    }
    const live: LiveOperation[] = []
    for (const [id, previous] of known) {
      if (!knownBefore.has(id) || isClosedOperation(previous.status)) continue
      live.push({ id, ...previous })
    }
    live.sort((a, b) => {
      const stage = operationStageRank(a.operation_type, a.type) - operationStageRank(b.operation_type, b.type)
      if (stage !== 0) return stage
      const statusRank = operationStatusRank(a.status) - operationStatusRank(b.status)
      if (statusRank !== 0) return statusRank
      const created = (Date.parse(b.created_at_teksher ?? '') || 0) - (Date.parse(a.created_at_teksher ?? '') || 0)
      if (created !== 0) return created
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })

    const { data: cursorRow, error: cursorReadError } = await svc.from('stores')
      .select('teksher_ops_cursor')
      .eq('id', store_id)
      .maybeSingle()
    if (cursorReadError) return err(`Не удалось прочитать место в очереди живых: ${cursorReadError.message}`)
    const cursor = String((cursorRow as { teksher_ops_cursor?: string | null } | null)?.teksher_ops_cursor ?? '')
    let start = 0
    if (cursor) {
      const at = live.findIndex((item) => item.id === cursor)
      start = at >= 0 ? at + 1 : 0
    }
    const liveWindow = start >= live.length ? [] : live.slice(start, start + OPERATION_SYNC_LIMIT)
    const fetched = new Map<string, JsonObject | null>()
    const needFetch = liveWindow.filter((item) => !freshById.has(item.id)).map((item) => item.id)
    for (let index = 0; index < needFetch.length; index += 8) {
      const chunk = needFetch.slice(index, index + 8)
      const loaded = await Promise.all(chunk.map(async (operationId) => {
        const url = `${BASE}/operations/${encodeURIComponent(operationId)}`
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const raw = await teksherJson(url, token)
            return [operationId, operationRow(store_id, operationFromPayload(raw), startedAt)] as const
          } catch (reason) {
            const message = reason instanceof Error ? reason.message : ''
            if (!/502|503|504/.test(message) || attempt === 1) return [operationId, null] as const
            await new Promise((resolve) => setTimeout(resolve, 400))
          }
        }
        return [operationId, null] as const
      }))
      for (const [operationId, row] of loaded) fetched.set(operationId, row)
    }

    let checked = 0
    for (const item of liveWindow) {
      const row = freshById.get(item.id) ?? fetched.get(item.id) ?? null
      if (!row) break
      const status = operationStatus(row.status)
      if (!sameOperationStatus(item.status, status)) rememberWrite(row)
      checked += 1
    }
    const finishedWindow = checked === liveWindow.length
    const reachedEnd = finishedWindow && (live.length === 0 || start + checked >= live.length)
    const nextCursor = !finishedWindow
      ? (checked > 0 ? liveWindow[checked - 1].id : cursor)
      : reachedEnd ? '' : liveWindow[checked - 1].id

    if (writes.length > 0) {
      const { error: writeError } = await svc.from('teksher_operations').upsert(writes, { onConflict: 'store_id,operation_id' })
      if (writeError) return err(`Не удалось записать операции: ${writeError.message}`)
    }
    const { error: cursorWriteError } = await svc.from('stores')
      .update({ teksher_ops_cursor: nextCursor })
      .eq('id', store_id)
    if (cursorWriteError) return err(`Операции записаны, но место в очереди живых не сохранилось: ${cursorWriteError.message}`)
    await syncLinkedTransgranShipments(svc, token, store_id, user.id)
    return ok({ count: writes.length, checked, limit: OPERATION_SYNC_LIMIT })
  }

  // One page of codes or operations is written here. The screen reads the table.
  // The chosen size is sent to Teksher as-is: 10, 20, 50 or 100.
  // A full codes walk drops rows that were not in this refresh. Operations are not dropped.
  if (action === 'sync_codes' || action === 'sync_operations') {
    const page = Number(body.page ?? 0)
    const requested = Number(body.size)
    const size = [10, 20, 50, 100].includes(requested) ? requested : 20
    const batch = 1
    if (!Number.isInteger(page) || page < 0 || page > 2000) return err('Некорректная страница')
    const startedAt = syncStamp(body.started_at)
    const path = action === 'sync_codes' ? 'marking_codes/filter' : 'operations/filter'
    let items: JsonObject[] = []
    let payload: JsonObject = {}
    let finished = false
    for (let step = 0; step < batch; step++) {
      const params = new URLSearchParams({ page: String(page * batch + step), size: String(size) })
      let response: Response | null = null
      for (let attempt = 0; attempt < 3; attempt++) {
        response = await fetch(`${BASE}/${path}?${params}`, { headers: { Authorization: `Bearer ${token}` } })
        if (response.status !== 502 && response.status !== 503 && response.status !== 504) break
        await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)))
      }
      if (!response?.ok) return err(`Teksher не отдал список (${response?.status ?? 0})`)
      payload = await response.json() as JsonObject
      const pageItems = arrayFromResponse(payload)
      items = items.concat(pageItems)
      if (pageLast(payload, pageItems.length, size).last) {
        finished = true
        break
      }
    }
    const rows = items
      .map((item) => action === 'sync_codes' ? codeRow(store_id, item, startedAt) : operationRow(store_id, item, startedAt))
      .filter((row): row is JsonObject => Boolean(row))
    const seen = new Set<string>()
    const unique = rows.filter((row) => {
      const key = String(action === 'sync_codes' ? row.teksher_id : row.operation_id)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    const table = action === 'sync_codes' ? 'teksher_codes' : 'teksher_operations'
    const conflict = action === 'sync_codes' ? 'store_id,teksher_id' : 'store_id,operation_id'
    if (unique.length > 0) {
      const { error: writeError } = await svc.from(table).upsert(unique, { onConflict: conflict })
      if (writeError) return err(`Не удалось записать список в базу: ${writeError.message}`)
    }
    const info = pageLast(payload, items.length, size)
    const last = finished || info.last
    // Operations stay. A short refresh must not delete rows that were not on this page.
    // The codes list still drops rows missing from a full walk.
    if (last && action === 'sync_codes' && body.partial !== true) {
      const { error: dropError } = await svc.from(table).delete().eq('store_id', store_id).lt('synced_at', startedAt)
      if (dropError) return err(`Список записан, но старые строки не убрались: ${dropError.message}`)
    }
    if (action === 'sync_operations') await syncLinkedTransgranShipments(svc, token, store_id, user.id)
    return ok({ page, started_at: startedAt, count: unique.length, total: info.total, last })
  }

  // Codes of one operation. Used for a print file. Does not register application.
  if (action === 'operation_codes') {
    const operationId = firstText(body.operationId, body.orderId)
    if (!operationId) return err('operationId обязателен')
    const size = 100
    const rows: JsonObject[] = []
    for (let page = 0; page < 50; page++) {
      const params = new URLSearchParams({ page: String(page), size: String(size), operationId })
      const response = await fetch(`${BASE}/marking_codes/filter?${params}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!response.ok) {
        if (page === 0) return err(`Teksher не отдал коды операции (${response.status})`)
        break
      }
      const payload = await response.json() as JsonObject
      const items = arrayFromResponse(payload)
      const foreign = items.find((item) => {
        const rowOperation = firstText(item.operationId, asObject(item.operation).operationId, asObject(item.operation).id)
        return rowOperation && rowOperation !== operationId
      })
      if (foreign) return err('Teksher вернул коды другой операции. Печать остановлена.')
      rows.push(...items)
      if (pageLast(payload, items.length, size).last) break
    }
    return ok({
      items: rows.map((item) => ({
        code: firstText(item.code, item.markingCode),
        gtin: firstText(item.gtin),
        serial: firstText(item.serialNumber, item.serial),
      })).filter((item) => item.code),
    })
  }

  // ── action: operation_ready ─────────────────────────────────────────────────
  // Same check as the print-and-apply download. The order API's `{ready}`
  // field answers a different question and hid the button on a fresh emission.
  if (action === 'operation_ready') {
    const orderId = firstText(body.orderId)
    if (!orderId) return err('orderId обязателен')
    try {
      const ready = await emissionAwaitingApply(token, orderId)
      await rememberApplyAwaiting(svc, store_id, orderId, ready)
      return ok({ ready })
    } catch (reason) {
      return err(reason instanceof Error ? reason.message : 'Не удалось проверить заказ в Teksher.')
    }
  }

  // One hundred emission orders from our database. Unknown answers first,
  // then orders still waiting. A saved "already applied" answer stays put.
  if (action === 'check_apply_batch') {
    const { data: picked, error: pickError } = await svc.rpc('next_apply_checks', {
      p_store_id: store_id,
      p_limit: 100,
    })
    if (pickError) return err('Не удалось прочитать очередь нанесения.')
    const ids = ((picked ?? []) as Array<{ operation_id?: string | null }>)
      .map((row) => String(row.operation_id ?? '').trim())
      .filter(Boolean)
    let saved = 0
    for (let index = 0; index < ids.length; index += 8) {
      const chunk = ids.slice(index, index + 8)
      const wrote = await Promise.all(chunk.map(async (operationId) => {
        try {
          const waiting = await emissionAwaitingApply(token, operationId)
          return await rememberApplyAwaiting(svc, store_id, operationId, waiting)
        } catch {
          return false
        }
      }))
      saved += wrote.filter(Boolean).length
    }
    const { data: left, error: leftError } = await svc.rpc('count_apply_checks', { p_store_id: store_id })
    if (leftError) return err('Проверка прошла, но очередь не посчиталась.')
    return ok({ checked: ids.length, saved, remaining: Number(left ?? 0) })
  }

  // ── action: resolve_emission_product ──────────────────────────────────────
  // Resolve the product group on the server. The browser never chooses an
  // arbitrary extension for a paid emission operation.
  if (action === 'resolve_emission_product') {
    try {
      const product = await resolveEmissionProduct(svc, token, store_id, String(body.gtin ?? ''))
      return ok({ product })
    } catch (reason) {
      return err(reason instanceof Error ? reason.message : 'Не удалось проверить товар Teksher')
    }
  }

  // ── action: emit ────────────────────────────────────────────────────────────
  if (action === 'emit') {
    const gtin = String(body.gtin ?? '').trim()
    const quantity = Number(body.quantity)
    if (!gtin) return err('gtin обязателен')
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5000) return err('Количество КИЗов должно быть от 1 до 5000')
    let product: EmissionProduct
    try {
      product = await resolveEmissionProduct(svc, token, store_id, gtin)
    } catch (reason) {
      return err(reason instanceof Error ? reason.message : 'Не удалось определить товарную группу GTIN')
    }
    const r = await fetch(`${ORDER_BASE}/operations/multi`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        extension: product.extension,
        countryId: 199,
        items: [{ gtin, markingCodesAmount: quantity, dataSupplier: 'AUTO', template: 'SHORT' }],
      }),
    })
    const d = await r.json() as Record<string, unknown>
    if (!r.ok) return err((d?.message as string) ?? `Ошибка эмиссии: ${r.status}`)
    const operationIds = Object.keys((d?.data as Record<string, unknown>) ?? {})
    const operationId = firstText(d.operationId, d.id, operationIds[0]) || null
    let mappingWarning: string | null = operationId ? null : 'Операция создана, но Teksher не вернул её ID. Проверьте новую операцию в списке перед повторным заказом.'
    if (operationId) {
      const { error: mappingError } = await svc.from('teksher_emission_operations').upsert({
        store_id,
        operation_id: operationId,
        gtin,
        extension: product.extension,
        product_group_code: product.productGroupCode || null,
        product_group_name: product.productGroupName || null,
        quantity,
        created_by: user.id,
        response_snapshot: d,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'store_id,operation_id' })
      if (mappingError) mappingWarning = `Операция создана, но ELESTET не сохранил её товарную группу: ${mappingError.message}`
    }
    return ok({ success: true, operationId, product, mappingWarning })
  }

  // ── action: utilise ─────────────────────────────────────────────────────────
  if (action === 'utilise') {
    const orderId = body.orderId as string
    if (!orderId) return err('orderId обязателен')
    const readyR = await fetch(`${ORDER_BASE}/operations/${orderId}/ready`, { headers: { Authorization: `Bearer ${token}` } })
    if (readyR.ok) {
      const rd = await readyR.json() as Record<string, unknown>
      if (!rd.ready) return err('Коды ещё не готовы. Попробуйте позже.')
    }
    const { data: savedOperation } = await svc.from('teksher_emission_operations')
      .select('extension').eq('store_id', store_id).eq('operation_id', orderId).maybeSingle()
    let extension = firstText(savedOperation?.extension).toLowerCase()
    if (!extension) {
      try {
        const raw = await teksherJson(`${ORDER_BASE}/operations/${encodeURIComponent(orderId)}`, token)
        extension = operationExtension(asObject(unwrapTeksher(raw))) ?? ''
      } catch { /* older API versions may expose operations only through filter */ }
    }
    if (!extension) {
      try {
        const raw = await teksherJson(`${BASE}/operations/filter?page=0&size=200`, token)
        const operation = arrayFromResponse(raw).find((item) => firstText(item.operationId, item.id) === orderId)
        extension = operation ? operationExtension(operation) ?? '' : ''
      } catch { /* handled by the explicit error below */ }
    }
    if (!extension || !isExtensionAlias(extension)) {
      return err('Не удалось определить товарную группу этой старой операции. Нанесение не отправлено, чтобы не записать КИЗы в неверную группу.')
    }

    const r = await fetch(`${ORDER_BASE}/operations/utilisation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ extension, dataSupplier: 'AUTO', orderId }),
    })
    const d = await r.json() as Record<string, unknown>
    if (!r.ok) return err((d?.message as string) ?? `Ошибка нанесения: ${r.status}`)
    return ok({ success: true })
  }

  // Download the print CSV. The first time Teksher still offers «Печать и нанесение»,
  // the file is saved only after that report is accepted. A refused report does not
  // return the emission file: the client must not mark the row as a full code.
  if (action === 'capture_print_csv') {
    const operationId = firstText(body.operationId, body.orderId)
    if (!operationId) return err('operationId обязателен')
    try {
      const awaitingApply = await emissionAwaitingApply(token, operationId)
      if (awaitingApply && body.confirmApply !== true) return ok({ needsApply: true })

      const fileIds = [operationId]
      let appliedOk = false
      if (awaitingApply) {
        const extension = await extensionForOperation(token, svc, store_id, operationId)
        if (!extension) return err('Печать и нанесение не прошли. Файл не сохранён. Причина: не удалось определить товарную группу. Заказ всё ещё ждёт эту операцию, «Печать и нанесение» можно нажать снова.')
        if (extension !== 'milk' && extension !== 'petfood') {
          const applied = await fetch(`${ORDER_BASE}/operations/utilisation`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ extension, dataSupplier: 'AUTO', orderId: operationId }),
          })
          let appliedBody: Record<string, unknown> = {}
          try {
            appliedBody = await applied.json() as Record<string, unknown>
          } catch { /* Teksher can refuse without a JSON body */ }
          if (!applied.ok) {
            const reason = (firstText(appliedBody.message) || `ошибка нанесения, ответ ${applied.status}`).trim().replace(/\.+$/, '')
            return err(`Печать и нанесение не прошли. Файл не сохранён. Причина: ${reason}. Заказ всё ещё ждёт эту операцию, «Печать и нанесение» можно нажать снова.`)
          }
          appliedOk = true
          const created = createdOperationId(appliedBody)
          if (created) fileIds.unshift(created)
        }
      }

      let file = ''
      let fileOperationId = operationId
      let downloadError = ''
      for (const fileId of [...new Set(fileIds)]) {
        try {
          const candidate = await downloadMarkingCsv(token, fileId)
          if (csvHasCryptoTail(candidate)) {
            file = candidate
            fileOperationId = fileId
            break
          }
          downloadError = 'Teksher отдал файл без хвоста 91/92.'
        } catch (reason) {
          downloadError = reason instanceof Error ? reason.message : 'Teksher не отдал файл печати.'
        }
      }
      if (!file) {
        return err(appliedOk
          ? 'Нанесение уже отправлено, но файл не прочитался. Повторно нанесение не уйдёт. На строке «Нанесение» нажмите «Забрать CSV».'
          : (downloadError || 'Teksher не отдал файл печати.'))
      }
      return ok({ file, applied: appliedOk, fileOperationId })
    } catch (reason) {
      return err(reason instanceof Error ? reason.message : 'Не удалось забрать файл печати.')
    }
  }

  // ── action: create_product ──────────────────────────────────────────────────
  if (action === 'create_product') {
    const {
      gtin, fullName, trademark,
      producerINN, producerName,
    } = body as Record<string, string>
    const countryId = body.countryId != null ? Number(body.countryId) : undefined
    const tnvedId = body.tnvedId != null ? Number(body.tnvedId) : undefined
    const attributes = (body.attributes as Array<{ attributeTypeCode: string; value: string }>) ?? []

    if (!gtin || !fullName) return err('gtin и fullName обязательны')
    const { data: storeRec } = await svc.from('stores').select('teksher_participant_id').eq('id', store_id).single()
    const participantId = (storeRec as Record<string, unknown>)?.teksher_participant_id as string | null

    // Получаем GCP/GLN из данных участника
    let gcp = gtin.slice(1, 10)
    let gln: string | undefined
    if (participantId) {
      const rIds = await fetch(`${BASE}/participants/${participantId}/identifiers`, { headers: { Authorization: `Bearer ${token}` } })
      if (rIds.ok) {
        const ids = await rIds.json() as unknown[]
        const first = (ids[0] as Record<string, unknown>) ?? {}
        if (first.gcp) gcp = String(first.gcp)
        if (first.gln) gln = String(first.gln)
      }
    }

    const payload: Record<string, unknown> = {
      gtin,
      gcp,
      gln,
      fullName,
      trademark: trademark || undefined,
      tnved: tnvedId,
      manufacturerInn: producerINN || undefined,
      manufacturerFullName: producerName || undefined,
      manufacturedCountryId: countryId || undefined,
      attributes,
    }
    if (participantId) payload.participantId = participantId

    const r = await fetch(`${BASE}/products/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const d = await r.json() as Record<string, unknown>
    if (!r.ok) return err((d?.message as string) ?? `Ошибка создания: ${r.status}`)
    return ok({ success: true, product: d })
  }

  // ── action: tnved_list ──────────────────────────────────────────────────────
  if (action === 'tnved_list') {
    const search = (body.search as string) ?? ''
    const page = Number(body.page ?? 0)
    const size = Number(body.size ?? 50)

    // Сначала пробуем локальную БД (быстро, без лишнего API-вызова)
    const { count } = await svc.from('tnved_codes').select('*', { count: 'exact', head: true })
    if (count && count > 0) {
      let query = svc.from('tnved_codes').select('code,sub_position_name,position,position_name,group_name,subgroup_id,subgroup_name,teksher_id')
      if (search) {
        if (/^\d/.test(search)) query = query.ilike('code', `${search}%`)
        else query = query.ilike('sub_position_name', `%${search}%`)
      }
      const { data: rows } = await query.range(page * size, page * size + size - 1)
      if (rows && rows.length > 0) {
        return ok({
          items: rows.map((r) => ({
            fullCode: r.code, subPositionName: r.sub_position_name,
            position: r.position, positionName: r.position_name, groupName: r.group_name,
            subgroupId: r.subgroup_id ?? null,
            subgroupName: r.subgroup_name ?? null,
            teksherTnvedId: r.teksher_id ?? null,
          })),
          total: count,
        })
      }
    }

    // Fallback: Teksher API (если БД ещё не заполнена)
    const params = new URLSearchParams({ page: String(page), size: String(size) })
    if (search) {
      if (/^\d/.test(search)) params.set('fullCode', search)
      else params.set('name', search)
    }
    const r = await fetch(`${BASE}/tnveds?${params}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return ok({ items: [], total: 0 })
    const d = await r.json() as Record<string, unknown>
    const raw = (d.content ?? d.items ?? (Array.isArray(d) ? d : [])) as Record<string, unknown>[]
    const total = (d.page as Record<string, unknown>)?.totalElements ?? d.totalElements ?? 0
    const items = raw.map(item => ({
      id:              item.id,
      fullCode:        item.code ?? item.fullCode,
      subPositionName: item.name ?? item.subPositionName,
      position:        item.rootCode ?? item.position,
      positionName:    item.rootName ?? item.positionName,
      groupName:       (item.productSubgroup as Record<string,unknown>)?.name ?? item.groupName,
      subgroupId:      (item.productSubgroup as Record<string,unknown>)?.id ?? null,
    }))
    return ok({ items, total })
  }

  // ── action: countries ───────────────────────────────────────────────────────
  if (action === 'countries') {
    // DB-first: если кэш есть — возвращаем сразу
    const { data: cached, count } = await svc.from('countries').select('teksher_id,name,code', { count: 'exact' })
    if (count && count > 0 && cached) {
      return ok({ items: (cached as Array<Record<string, unknown>>).map(r => ({ id: r.teksher_id, name: r.name, code: r.code })) })
    }
    // Fallback: Teksher API + upsert в DB
    const r = await fetch(`${BASE}/countries`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return ok({ items: [] })
    const d = await r.json() as unknown
    const raw = (Array.isArray(d) ? d : (d as Record<string, unknown>).content ?? (d as Record<string, unknown>).items ?? []) as Record<string, unknown>[]
    const rows = raw.filter(c => c.id && c.name).map(c => ({
      teksher_id: Number(c.id),
      name: String(c.name ?? ''),
      code: c.code ? String(c.code) : null,
      synced_at: new Date().toISOString(),
    }))
    if (rows.length > 0) void svc.from('countries').upsert(rows, { onConflict: 'teksher_id' })
    return ok({ items: raw.map(c => ({ id: c.id, name: c.name, code: c.code })) })
  }

  // ── action: refresh_countries ───────────────────────────────────────────────
  if (action === 'refresh_countries') {
    const r = await fetch(`${BASE}/countries`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) return err(`Ошибка загрузки стран: ${r.status}`)
    const d = await r.json() as unknown
    const raw = (Array.isArray(d) ? d : (d as Record<string, unknown>).content ?? (d as Record<string, unknown>).items ?? []) as Record<string, unknown>[]
    const rows = raw.filter(c => c.id && c.name).map(c => ({
      teksher_id: Number(c.id),
      name: String(c.name ?? ''),
      code: c.code ? String(c.code) : null,
      synced_at: new Date().toISOString(),
    }))
    if (rows.length > 0) await svc.from('countries').upsert(rows, { onConflict: 'teksher_id' })
    return ok({ items: raw.map(c => ({ id: c.id, name: c.name, code: c.code })), synced: rows.length })
  }

  // ── action: publish_product ─────────────────────────────────────────────────
  if (action === 'publish_product') {
    const productId = body.productId as string
    if (!productId) return err('productId обязателен')
    const r = await fetch(`${BASE}/products/${productId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'PUBLISHED' }),
    })
    if (!r.ok) {
      const d = await r.json() as Record<string, unknown>
      return err((d?.message as string) ?? `Ошибка публикации: ${r.status}`)
    }
    return ok({ success: true })
  }

  // ── action: participant_info ────────────────────────────────────────────────
  if (action === 'participant_info') {
    const { data: storeRec } = await svc.from('stores').select('teksher_participant_id').eq('id', store_id).single()
    const participantId = (storeRec as Record<string, unknown>)?.teksher_participant_id as string | null
    if (!participantId) return err('participantId не найден. Переподключите Teksher.')
    const [rIds, rProfile] = await Promise.all([
      fetch(`${BASE}/participants/${participantId}/identifiers`, { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`${BASE}/participants/${participantId}`, { headers: { Authorization: `Bearer ${token}` } }),
    ])
    const ids = rIds.ok ? await rIds.json() as unknown[] : []
    const first = (ids[0] as Record<string, unknown>) ?? {}
    const profile = rProfile.ok ? await rProfile.json() as Record<string, unknown> : {}
    const inn = profile.inn ?? profile.taxId ?? profile.taxCode ?? ''
    const companyName = profile.fullName ?? profile.name ?? profile.companyName ?? profile.legalName ?? ''
    return ok({ gcp: first.gcp ?? '', gln: first.gln ?? '', participantId, inn, companyName })
  }

  // ── action: topup_qr ────────────────────────────────────────────────────────
  if (action === 'topup_qr') {
    const productGroupAlias = (body.productGroupAlias as string) ?? 'lp'
    const r = await fetch(`${BASE}/qrcode?productGroupAlias=${encodeURIComponent(productGroupAlias)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (!r.ok) return ok({ qrError: `QR код недоступен (${r.status})` })
    const ct = r.headers.get('content-type') ?? ''
    if (ct.includes('image') || ct.includes('octet-stream')) {
      const buf = await r.arrayBuffer()
      const bytes = new Uint8Array(buf)
      let binary = ''
      for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i])
      const mime = ct.split(';')[0] || 'image/png'
      return ok({ qrDataUrl: `data:${mime};base64,${btoa(binary)}` })
    }
    try {
      const d = await r.json() as Record<string, unknown>
      // Teksher returns { data: "<qr-string>", status: "SUCCESS", qrTransactionId: "..." }
      const qrString = d.data ?? d.url ?? d.qrUrl ?? d.qrCode ?? d.image
      if (qrString) return ok({ qrString: String(qrString), qrTransactionId: d.qrTransactionId ?? null })
    } catch { /* ignore */ }
    return ok({ qrError: 'Неизвестный формат QR кода' })
  }

  // ── action: attribute_templates ────────────────────────────────────────────
  if (action === 'attribute_templates') {
    let subgroupId = body.subgroupId != null ? Number(body.subgroupId) : null

    // Если subgroupId не передан, ищем по tnvedCode в БД
    if (!subgroupId && body.tnvedCode) {
      const tnvedCode = body.tnvedCode as string
      const { data: tnvedRow } = await svc
        .from('tnved_codes')
        .select('subgroup_id')
        .eq('code', tnvedCode)
        .maybeSingle()
      subgroupId = (tnvedRow as Record<string, unknown> | null)?.subgroup_id != null
        ? Number((tnvedRow as Record<string, unknown>).subgroup_id)
        : null
    }

    if (!subgroupId) return ok({ attributes: [], subgroupId: null, source: 'no_subgroup' })

    // Проверяем кэш в БД
    const { data: cached } = await svc
      .from('attribute_templates')
      .select('templates')
      .eq('subgroup_id', subgroupId)
      .maybeSingle()
    if (cached && (cached as Record<string, unknown>).templates) {
      const tpls = (cached as Record<string, unknown>).templates
      const arr = Array.isArray(tpls) ? tpls : []
      if (arr.length > 0) {
        return ok({ attributes: arr, subgroupId, source: 'db' })
      }
    }

    // Fallback: запрашиваем у Teksher API (если БД пуста или не заполнена)
    const templatesR = await fetch(`${BASE}/products/attribute_templates?subgroupId=${subgroupId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!templatesR.ok) return ok({ attributes: [], subgroupId, source: 'api_error' })
    const raw = await templatesR.json() as unknown
    const templates = Array.isArray(raw) ? raw : []

    // Сохраняем в БД для следующих вызовов
    void svc.from('attribute_templates').upsert({
      subgroup_id: subgroupId,
      templates,
      synced_at: new Date().toISOString(),
    }, { onConflict: 'subgroup_id' })

    return ok({ attributes: templates, subgroupId, source: 'api', rawType: typeof raw, isArray: Array.isArray(raw) })
  }

  // ── action: product_groups ────────────────────────────────────────────────
  if (action === 'product_groups') {
    const response = await teksherJson(`${BASE}/product_groups?page=0&size=200`, token)
    return ok({ items: arrayFromResponse(response) })
  }

  // ── action: transgran_diagnose ────────────────────────────────────────────
  if (action === 'transgran_diagnose') {
    const shipmentId = String(body.shipment_id ?? '')
    if (!shipmentId) return err('shipment_id обязателен')
    const { data: shipment, error: shipmentError } = await svc.from('transgran_shipments')
      .select('*').eq('id', shipmentId).eq('store_id', store_id).single()
    if (shipmentError || !shipment) return err('Трансгран не найден или относится к другому магазину', 404)

    await svc.from('transgran_shipments').update({ status: 'checking', last_error: null }).eq('id', shipmentId)
    const { data: itemRows, error: itemsError } = await svc.from('transgran_items')
      .select('*').eq('shipment_id', shipmentId).order('created_at')
    if (itemsError) return err(itemsError.message)
    const items = (itemRows ?? []) as JsonObject[]
    if (items.length === 0) return err('В трансгране нет КИЗов')

    const { data: productRows } = await svc.from('products')
      .select('id,store_id,nm_id,vendor_code,name,brand,category,color,composition,country,barcodes,photos,sizes,raw_data')
      .eq('store_id', store_id).limit(10000)
    const products = (productRows ?? []) as JsonObject[]

    const normalizedCodes = [...new Set(items.map((item) => String(item.kiz_normalized ?? '')).filter(Boolean))]
    const previousItems: JsonObject[] = []
    for (const codes of chunk(normalizedCodes, 70)) {
      const { data } = await svc.from('transgran_items')
        .select('id,shipment_id,kiz_normalized,created_at')
        .eq('account_id', String(shipment.account_id)).in('kiz_normalized', codes).neq('shipment_id', shipmentId)
      previousItems.push(...((data ?? []) as JsonObject[]))
    }
    const previousShipmentIds = [...new Set(previousItems.map((item) => String(item.shipment_id)).filter(Boolean))]
    const previousShipments = new Map<string, JsonObject>()
    for (const ids of chunk(previousShipmentIds, 80)) {
      if (ids.length === 0) continue
      const { data } = await svc.from('transgran_shipments')
        .select('id,scheme,wb_supply_id,document_number,destination_city,destination_name,status,teksher_operation_id,teksher_status,shipment_date,created_at')
        .in('id', ids)
      for (const row of (data ?? []) as JsonObject[]) previousShipments.set(String(row.id), row)
    }

    const diagnostics: JsonObject[] = []
    for (const itemBatch of chunk(items, 8)) {
      const batchRows = await Promise.all(itemBatch.map(async (item) => {
        const issues: TransgranIssue[] = []
        const kiz = String(item.kiz_normalized ?? item.kiz_raw ?? '')
        const gtin = extractGtin(kiz)
        if (!gtin) issues.push({ code: 'invalid_gs1', level: 'error', message: 'Не найден обязательный префикс 01 + GTIN-14 + 21. Проверьте полный КИЗ сканером.' })
        else if (!isValidGtin14(gtin)) issues.push({ code: 'invalid_gtin_checksum', level: 'error', message: `GTIN ${gtin} не прошёл проверку контрольной цифры. Повторно отсканируйте исходный DataMatrix.` })
        if (!hasStructuredCryptoTail(kiz)) issues.push({ code: 'crypto_tail_unconfirmed', level: 'warning', message: 'Не удалось структурно подтвердить криптографические части AI 91/92 и их разделители. Сравните код посимвольно с исходным CSV Teksher.' })

        const barcode = String(item.barcode ?? asObject(item.product_snapshot).barcode ?? '')
        const snapshot = asObject(item.product_snapshot)
        const snapshotNmId = String(snapshot.nm_id ?? snapshot.nmId ?? '')
        const productMatches = products.filter((product) => {
          const barcodes = Array.isArray(product.barcodes) ? product.barcodes.map(String) : []
          return (barcode && barcodes.includes(barcode)) || (snapshotNmId && String(product.nm_id ?? '') === snapshotNmId)
        })
        if (productMatches.length === 0) issues.push({ code: 'product_not_found', level: 'warning', message: 'Товар не найден в БД ELESTET по баркоду или артикулу WB. КИЗ сохранён, но карточку нужно сверить вручную.' })
        if (productMatches.length > 1) issues.push({ code: 'multiple_products', level: 'warning', message: `Найдено несколько карточек товара (${productMatches.length}). Показаны возможные совпадения.` })
        const localProduct = productMatches.length === 1 ? {
          ...productMatches[0], photo_url: extractPhoto(productMatches[0]),
        } : null

        const teksher = await findTeksherCode(token, kiz)
        let teksherHistory: JsonObject[] = []
        if (teksher.error) issues.push({ code: 'teksher_unavailable', level: 'warning', message: `Teksher не удалось проверить: ${teksher.error}` })
        else if (!teksher.match) issues.push({ code: 'teksher_code_not_found', level: 'error', message: 'Teksher не вернул точное совпадение этого КИЗа.' })
        else {
          const remoteGtin = String(teksher.match.gtin ?? '')
          const remoteStatus = String(teksher.match.status ?? '').toUpperCase()
          if (gtin && remoteGtin && gtin !== remoteGtin) issues.push({ code: 'gtin_mismatch', level: 'error', message: `GTIN КИЗа ${gtin} не совпадает с GTIN Teksher ${remoteGtin}.` })
          if (!READY_FOR_TRANSGRAN_STATUSES.has(remoteStatus)) {
            issues.push({
              code: remoteStatus === 'IMPORT_REGISTRATION' ? 'already_in_transgran' : 'teksher_status_not_applied',
              level: remoteStatus === 'IMPORT_REGISTRATION' ? 'error' : 'warning',
              message: remoteStatus === 'IMPORT_REGISTRATION'
                ? 'Teksher уже показывает для КИЗа регистрацию импорта/трансграна. Проверьте предыдущий документ.'
                : `Статус КИЗа в Teksher «${remoteStatus || 'неизвестен'}», а по руководству перед отгрузкой нужен статус «Нанесён».`,
            })
          }
          teksherHistory = await loadTeksherCodeHistory(token, teksher.match.id)
        }

        const previous = previousItems
          .filter((row) => String(row.kiz_normalized) === kiz)
          .map((row) => previousShipments.get(String(row.shipment_id)))
          .filter(Boolean) as JsonObject[]
        if (previous.length > 0) issues.push({
          code: 'previous_transgran', level: 'warning',
          message: `КИЗ уже встречался в ${previous.length} трансгран-операц${previous.length === 1 ? 'ии' : 'иях'}. История показана ниже; повтор не блокируется.`,
          details: { shipments: previous },
        })
        const source = asObject(item.source_snapshot)
        const fbsStatus = String(source.pair_status ?? '')
        const supplierStatus = String(source.supplier_status ?? '')
        const wbStatus = String(source.wb_status ?? '')
        if (fbsStatus === 'error') issues.push({ code: 'fbs_send_error', level: 'warning', message: `КИЗ не был передан в WB: ${String(source.pair_error ?? 'ошибка без текста')}` })
        if (fbsStatus === 'cancelled' || ['cancel', 'canceled', 'cancelled'].includes(supplierStatus) || ['canceled', 'cancelled', 'declined_by_client'].includes(wbStatus)) {
          issues.push({ code: 'fbs_order_cancelled', level: 'warning', message: 'Связанный FBS-заказ отменён. Уточните фактическое местонахождение товара.' })
        }

        const level = issues.some((issue) => issue.level === 'error') ? 'error' : issues.length > 0 ? 'warning' : 'ok'
        const remote = teksher.match
        const mergedSnapshot = localProduct ? { ...snapshot, local_product: localProduct } : { ...snapshot, possible_products: productMatches.map((product) => ({ ...product, photo_url: extractPhoto(product) })) }
        await svc.from('transgran_items').update({
          gtin: gtin ?? item.gtin,
          product_snapshot: mergedSnapshot,
          validation_level: level,
          issues,
          teksher_code_id: remote?.id == null ? null : String(remote.id),
          teksher_status: remote?.status == null ? null : String(remote.status),
          teksher_history: teksherHistory,
          checked_at: new Date().toISOString(),
        }).eq('id', String(item.id))
        return { ...item, gtin: gtin ?? item.gtin, product_snapshot: mergedSnapshot, validation_level: level, issues, teksher_code_id: remote?.id ?? null, teksher_status: remote?.status ?? null, teksher_history: teksherHistory, previous_shipments: previous }
      }))
      diagnostics.push(...batchRows)
    }

    const counts = diagnostics.reduce((total, item) => {
      const level = String(item.validation_level)
      if (level === 'error') total.errors += 1
      else if (level === 'warning') total.warnings += 1
      else total.ok += 1
      return total
    }, { ok: 0, warnings: 0, errors: 0 })
    await svc.from('transgran_shipments').update({ status: 'ready', last_error: null }).eq('id', shipmentId)
    await svc.from('transgran_events').insert({
      shipment_id: shipmentId, account_id: shipment.account_id, event_type: 'diagnosed', old_status: shipment.status,
      new_status: 'ready', actor_user_id: user.id, details: counts,
    })
    return ok({ shipment: { ...shipment, status: 'ready' }, items: diagnostics, counts })
  }

  // ── action: transgran_submit ──────────────────────────────────────────────
  if (action === 'transgran_submit') {
    const shipmentId = String(body.shipment_id ?? '')
    if (!shipmentId) return err('shipment_id обязателен')
    const { data: shipment, error: shipmentError } = await svc.from('transgran_shipments')
      .select('*').eq('id', shipmentId).eq('store_id', store_id).single()
    if (shipmentError || !shipment) return err('Трансгран не найден или относится к другому магазину', 404)
    if (shipment.teksher_operation_id) return err('Операция Teksher уже создана. Используйте обновление статуса.')
    if (shipment.movement_kind === 'inside_russia') return err('Это внутренняя перевозка по России. ELESTET сохранит связь FBS с прежним трансграном, но не создаст повторную государственную операцию.')
    const required: Array<[string, unknown]> = [
      ['номер документа', shipment.document_number], ['дата документа', shipment.document_date],
      ['дата отгрузки', shipment.shipment_date], ['получатель', shipment.recipient_name],
      ['ИНН получателя', shipment.recipient_inn], ['КПП получателя', shipment.recipient_kpp],
      ['товарная группа', shipment.product_group_alias],
    ]
    const missing = required.filter(([, value]) => !String(value ?? '').trim()).map(([label]) => label)
    if (missing.length > 0) return err(`Заполните: ${missing.join(', ')}`)
    const { data: itemRows, error: itemsError } = await svc.from('transgran_items')
      .select('id,kiz_raw,kiz_normalized,gtin,validation_level,issues').eq('shipment_id', shipmentId).order('created_at')
    if (itemsError || !itemRows?.length) return err('В трансгране нет КИЗов')
    if (itemRows.length > 30000) return err('В одном документе Teksher не больше 30 000 КИЗ.')
    if (itemRows.some((item) => item.validation_level === 'unchecked')) return err('Сначала проверьте все КИЗы.')
    if (itemRows.some((item) => item.validation_level === 'error' || (Array.isArray(item.issues) && item.issues.some((issue) => asObject(issue).code === 'already_in_transgran')))) return err('Отправка закрыта: в документе есть КИЗы с ошибкой.')
    if (shipment.source_kind !== 'operation' && shipment.scheme === 'fbo') {
      const { data: supply } = await svc.from('fulfillment_supplies').select('wb_supply_id').eq('id', shipment.fulfillment_supply_id).maybeSingle()
      const wbId = String(supply?.wb_supply_id ?? '').trim()
      if (!/^\d+$/.test(wbId)) return err('У FBO-поставки ещё нет числового ID WB. Черновик сохранён, отправка закрыта.')
      if (String(shipment.document_number ?? '').trim() !== wbId) return err('Номер документа должен совпадать с числовым ID поставки WB.')
    }
    if (shipment.source_kind !== 'operation' && shipment.scheme === 'fbs' && String(shipment.document_number ?? '').trim() !== String(shipment.wb_supply_id ?? '').trim()) {
      return err('Номер документа должен совпадать с ID поставки FBS.')
    }

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bishkek', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    if (String(shipment.document_date) > today) return err('Дата документа не может быть позже сегодня')
    if (String(shipment.shipment_date) > today) return err('Дата отгрузки не может быть позже сегодня')
    const expectedGtins = [...new Set(itemRows.map((item) => extractGtin(String(item.kiz_normalized ?? item.kiz_raw ?? ''))).filter(Boolean))] as string[]
    if (expectedGtins.length === 0) return err('В КИЗах не найден ни один корректный GTIN')
    if (SPECIAL_DATE_GROUPS.has(String(shipment.product_group_alias))) {
      const productDates = new Map((Array.isArray(shipment.products_payload) ? shipment.products_payload : []).map((row) => {
        const product = asObject(row)
        return [String(product.gtin ?? ''), product] as const
      }))
      for (const gtin of expectedGtins) {
        const dates = productDates.get(gtin)
        const productionDate = String(dates?.productionDate ?? '')
        const expirationDate = String(dates?.expirationDate ?? '')
        if (!productionDate || !expirationDate) return err(`Для GTIN ${gtin} заполните дату производства и срок годности`)
        if (productionDate > expirationDate) return err(`Для GTIN ${gtin} дата производства позже срока годности`)
      }
    }

    const csvCodes = itemRows.map((item) => String(item.kiz_raw ?? item.kiz_normalized ?? '').replace(/[\r\n]+$/g, ''))
    if (csvCodes.some((code) => !code || !hasStructuredCryptoTail(code))) {
      return err('В CSV можно отправить только полный КМ с блоком проверки 91/92. Короткий код идентификации Teksher для трансграна не принимает.')
    }
    const savedProducts = new Map((Array.isArray(shipment.products_payload) ? shipment.products_payload : []).map((row) => {
      const product = asObject(row)
      return [String(product.gtin ?? ''), product] as const
    }))
    const products = expectedGtins.map((gtin) => {
      const saved = savedProducts.get(gtin)
      const product: JsonObject = { gtin }
      const productionDate = String(saved?.productionDate ?? '').trim()
      const expirationDate = String(saved?.expirationDate ?? '').trim()
      if (productionDate) product.productionDate = productionDate
      if (expirationDate) product.expirationDate = expirationDate
      return product
    })

    await svc.from('transgran_shipments').update({ status: 'submitting', last_error: null }).eq('id', shipmentId)
    try {
      const csv = transgranCsv(csvCodes)
      const form = new FormData()
      form.append('file', new Blob([csv], { type: 'text/csv;charset=utf-8' }), `transgran-${shipmentId}.csv`)
      let uploadRaw: unknown
      try {
        uploadRaw = await teksherJson(`${TRANSGRAN_BASE}/files/marking_code`, token, { method: 'POST', body: form })
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : 'Teksher не принял файл'
        throw new Error(`Загрузка файла: ${message}`)
      }
      const upload = asObject(unwrapTeksher(uploadRaw))
      const fileId = String(upload.id ?? upload.fileId ?? '')
      if (!fileId) throw new Error('Teksher загрузил CSV, но не вернул ID файла')
      const fileGtins = Array.isArray(upload.gtins) ? upload.gtins.map(String) : []
      if (fileGtins.length === 0) throw new Error('Teksher загрузил CSV, но не вернул распознанные GTIN. Операция не создана: проверьте файл и повторите.')
      const expectedGtinSet = new Set(expectedGtins)
      const returnedGtinSet = new Set(fileGtins)
      const missingGtins = expectedGtins.filter((gtin) => !returnedGtinSet.has(gtin))
      const extraGtins = fileGtins.filter((gtin) => !expectedGtinSet.has(gtin))
      if (missingGtins.length > 0 || extraGtins.length > 0) {
        throw new Error(`Teksher распознал другой состав GTIN. Не найдены: ${missingGtins.join(', ') || '—'}; лишние: ${extraGtins.join(', ') || '—'}. Операция не создана.`)
      }
      const payload = {
        countryCode: String(shipment.operation_country_code || 'RU'),
        extension: String(shipment.product_group_alias),
        documentNumber: String(shipment.document_number),
        documentDate: teksherDateTime(shipment.document_date),
        shipmentDate: teksherDateTime(shipment.shipment_date),
        recipientName: String(shipment.recipient_name),
        recipientInn: String(shipment.recipient_inn),
        recipientKpp: String(shipment.recipient_kpp),
        fileId,
        products,
      }
      let createRaw: unknown
      try {
        createRaw = await teksherJson(`${TRANSGRAN_BASE}/operations/create`, token, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        })
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : 'Teksher не создал операцию'
        throw new Error(`Создание операции: ${message}`)
      }
      const operationId = transgranOperationId(createRaw)
      if (!operationId) throw new Error('Teksher создал операцию, но не вернул её ID')
      const responseObject = asObject(unwrapTeksher(createRaw))
      const rawStatus = String(responseObject.status ?? 'WAITING')
      const status = mapTransgranStatus(rawStatus)
      const now = new Date().toISOString()
      await svc.from('transgran_shipments').update({
        file_id: fileId, file_gtins: fileGtins, status, teksher_operation_id: operationId,
        teksher_status: rawStatus, response_snapshot: createRaw, submitted_at: now, last_error: null,
      }).eq('id', shipmentId)
      await svc.from('transgran_events').insert({
        shipment_id: shipmentId, account_id: shipment.account_id, event_type: 'submitted_to_teksher',
        old_status: shipment.status, new_status: status, actor_user_id: user.id,
        details: { operation_id: operationId, file_id: fileId, file_gtins: fileGtins, items: itemRows.length, products: products.length },
      })
      return ok({ success: true, operationId, status, teksherStatus: rawStatus, fileId, fileGtins })
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Не удалось создать трансгран'
      const restoreStatus = shipment.status === 'error' || shipment.status === 'submitting' ? 'ready' : shipment.status
      await svc.from('transgran_shipments').update({ status: restoreStatus, last_error: null }).eq('id', shipmentId)
      await svc.from('transgran_events').insert({ shipment_id: shipmentId, account_id: shipment.account_id, event_type: 'submit_failed', old_status: 'submitting', new_status: restoreStatus, actor_user_id: user.id, details: {} })
      return err(message)
    }
  }

  // ── action: transgran_sync_linked ─────────────────────────────────────────
  if (action === 'transgran_sync_linked') {
    await syncLinkedTransgranShipments(svc, token, store_id, user.id)
    return ok({ synced: true })
  }

  // ── action: transgran_sync ────────────────────────────────────────────────
  if (action === 'transgran_sync') {
    const shipmentId = String(body.shipment_id ?? '')
    const { data: shipment } = await svc.from('transgran_shipments').select('*')
      .eq('id', shipmentId).eq('store_id', store_id).single()
    if (!shipment?.teksher_operation_id) return err('У трансграна ещё нет операции Teksher')
    let raw: unknown
    let operation: JsonObject = {}
    try {
      raw = await teksherJson(`${BASE}/operations/${encodeURIComponent(String(shipment.teksher_operation_id))}`, token)
      operation = operationFromPayload(raw)
    } catch {
      try {
        raw = await teksherJson(`${TRANSGRAN_BASE}/operations/${encodeURIComponent(String(shipment.teksher_operation_id))}`, token)
        operation = asObject(unwrapTeksher(raw))
      } catch {
        const filtered = await teksherJson(`${TRANSGRAN_BASE}/operations/filter?page=0&size=100`, token)
        raw = arrayFromResponse(filtered).find((row) => String(row.operationId ?? row.id) === String(shipment.teksher_operation_id))
        if (!raw) return err('Операция не найдена в актуальном списке Teksher')
        operation = asObject(raw)
      }
    }
    const rawStatus = String(operation.status ?? operation.operationStatus ?? '')
    let description = String(operation.processDescription ?? operation.description ?? '')
    if (!description) {
      try {
        const detail = operationFromPayload(await teksherJson(`${BASE}/operations/${encodeURIComponent(String(shipment.teksher_operation_id))}`, token))
        description = String(detail.processDescription ?? detail.description ?? '')
      } catch { /* причина останется пустой, если Teksher её не отдал */ }
    }
    const status = mapTransgranStatus(rawStatus)
    const updates: JsonObject = {
      status, teksher_status: rawStatus, teksher_process_description: description || null,
      response_snapshot: raw, last_error: null,
    }
    if (status === 'completed') updates.completed_at = new Date().toISOString()
    await svc.from('transgran_shipments').update(updates).eq('id', shipmentId)
    const operationPatch: JsonObject = {}
    if (rawStatus) operationPatch.status = rawStatus
    if (description) operationPatch.process_description = description
    if (Object.keys(operationPatch).length > 0) {
      await svc.from('teksher_operations').update(operationPatch).eq('store_id', store_id).eq('operation_id', String(shipment.teksher_operation_id))
    }
    if (status !== shipment.status || rawStatus !== shipment.teksher_status) await svc.from('transgran_events').insert({
      shipment_id: shipmentId, account_id: shipment.account_id, event_type: 'status_synced',
      old_status: shipment.status, new_status: status, actor_user_id: user.id,
      details: { old_teksher_status: shipment.teksher_status, teksher_status: rawStatus, operation },
    })
    return ok({ status, teksherStatus: rawStatus, operation })
  }

  // ── action: transgran_cancel ──────────────────────────────────────────────
  if (action === 'transgran_cancel') {
    const shipmentId = String(body.shipment_id ?? '')
    const documentNumber = String(body.document_number ?? '').trim()
    if (!documentNumber) return err('Укажите номер документа отмены')
    const { data: shipment } = await svc.from('transgran_shipments').select('*')
      .eq('id', shipmentId).eq('store_id', store_id).single()
    if (!shipment?.teksher_operation_id) return err('У трансграна нет операции Teksher')
    const remoteStatus = String(shipment.teksher_status ?? '').toUpperCase()
    if (!['WAITING', 'PROGRESS'].includes(remoteStatus)) return err('Teksher разрешает запрос отмены только для статусов WAITING или PROGRESS. Сначала обновите статус.')
    const response = await teksherJson(`${TRANSGRAN_BASE}/operations/cancel`, token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        countryCode: String(shipment.operation_country_code || 'RU'),
        extension: String(shipment.product_group_alias),
        transgranOperationId: String(shipment.teksher_operation_id),
        documentNumber,
      }),
    })
    await svc.from('transgran_shipments').update({ status: 'cancel_requested', cancellation_document_number: documentNumber, response_snapshot: response, last_error: null }).eq('id', shipmentId)
    await svc.from('transgran_events').insert({
      shipment_id: shipmentId, account_id: shipment.account_id, event_type: 'cancellation_requested',
      old_status: shipment.status, new_status: 'cancel_requested', actor_user_id: user.id,
      details: { document_number: documentNumber, response },
    })
    return ok({ success: true, status: 'cancel_requested' })
  }

  return err(`Неизвестный action: ${action}`)
})
