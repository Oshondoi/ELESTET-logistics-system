import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { supabase } from '../../lib/supabase'
import type { Store } from '../../types'
import { fetchGtinLinkFaces } from '../../services/kizLinkService'
import { printGtinsOnPage } from '../../services/kizCacheService'
import { normalizeKizCode } from '../../lib/kizCode'
import { Modal } from '../ui/Modal'
import { PhotoThumb } from '../ui/PhotoThumb'
import { InfoMark } from '../ui/InfoMark'
import { TEKSHER_TYPE_FILTERS, teksherStatusLabel, teksherTypeLabel } from '../../lib/teksherLabels'
import { parseStickersPath, parseTransgranDocumentKey, stickersHref, transgranShortKey } from '../../lib/stickersRoute'

function bishkekToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bishkek', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

type TransgranSource = 'fbo' | 'fbs' | 'operations'

function transgranSourceKey(storeId: string) {
  return `transgran_source_type:${storeId}`
}

function storedTransgranSource(storeId: string): TransgranSource {
  try {
    const saved = localStorage.getItem(transgranSourceKey(storeId))
    if (saved === 'fbo' || saved === 'fbs' || saved === 'operations') return saved
  } catch { /* the browser can block storage */ }
  return 'fbo'
}

type ShipmentStatus = 'draft' | 'checking' | 'ready' | 'submitting' | 'waiting' | 'progress' | 'completed' | 'rejected' | 'cancel_requested' | 'cancelled' | 'error'

interface Shipment {
  id: string
  short_id: number | null
  account_id: string
  store_id: string
  scheme: 'fbo' | 'fbs'
  source_kind?: 'fulfillment_supply' | 'fbs_supply' | 'operation'
  fulfillment_supply_id: string | null
  wb_supply_id: string | null
  document_number: string | null
  document_date: string | null
  shipment_date: string | null
  recipient_name: string
  recipient_inn: string
  recipient_kpp: string
  destination_city: string | null
  destination_name: string | null
  movement_kind: 'border_crossing' | 'inside_russia'
  physical_status: string
  product_group_id: number | null
  product_group_code: string | null
  product_group_alias: string
  product_group_name: string | null
  part_number?: number
  group_locked?: boolean
  products_payload: Array<{ gtin: string; productionDate?: string; expirationDate?: string }>
  status: ShipmentStatus
  teksher_operation_id: string | null
  teksher_status: string | null
  teksher_process_description: string | null
  last_error: string | null
  spot_channel: 'wb' | 'cargo' | 'direct'
  spot_status: 'not_started' | 'data_ready' | 'requested' | 'qr_ready' | 'crossed' | 'revoked'
  carrier_legal_name: string | null
  carrier_tax_id: string | null
  carrier_country: string
  vehicle_number: string | null
  trailer_number: string | null
  spot_qr_file_url: string | null
  customs_declaration_numbers: string[]
  created_at: string
  updated_at: string
  submitted_at: string | null
  completed_at: string | null
  archived_at?: string | null
  source_snapshot?: Record<string, unknown> | null
}

interface Issue {
  code: string
  level: 'warning' | 'error'
  message: string
  details?: { shipments?: Array<Record<string, unknown>> }
}

interface Item {
  id: string
  shipment_id: string
  source_pair_kind: 'fulfillment' | 'fbs'
  wb_order_id: string | null
  barcode: string | null
  kiz_raw: string
  kiz_normalized: string
  gtin: string | null
  serial_number: string | null
  validation_level: 'unchecked' | 'ok' | 'warning' | 'error'
  issues: Issue[]
  teksher_status: string | null
  product_snapshot: Record<string, unknown>
  source_snapshot: Record<string, unknown>
  previous_shipments?: Array<Record<string, unknown>>
}

interface FboSource {
  id: string
  batch_id: string
  supply_number: number
  warehouse_name: string
  wb_supply_id: string | null
  batch_name: string
  batch_short_id: number | null
}

interface FbsSource {
  wb_supply_id: string
  name: string | null
  done: boolean
  destination_name: string | null
  wb_created_at: string | null
}

interface PrintOperation {
  operation_id: string
  code_count: number
  extension: string
  product_group_name: string | null
  operation_type: string | null
  created_at: string | null
  gtin: string | null
}

const DATE_GROUPS = new Set(['petfood', 'chemistry', 'milk', 'autofluids'])
const WB_RECIPIENT = {
  recipient_name: 'ООО «РВБ»',
  recipient_inn: '9714053621',
  recipient_kpp: '5074010012',
}

function sameRecipient(row: Partial<Shipment>) {
  return row.recipient_name === WB_RECIPIENT.recipient_name
    && row.recipient_inn === WB_RECIPIENT.recipient_inn
    && row.recipient_kpp === WB_RECIPIENT.recipient_kpp
}

const SPOT_STATUS = [
  ['not_started', 'Не начат'],
  ['data_ready', 'Данные перевозчика готовы'],
  ['requested', 'Заявка отправлена в СПОТ'],
  ['qr_ready', 'QR готов'],
  ['crossed', 'Граница пересечена'],
  ['revoked', 'Заявка / QR отозваны'],
] as const

function displayDate(value: string | null | undefined) {
  if (!value) return '—'
  return new Date(value).toLocaleDateString('ru-RU')
}

function matchesDetails(query: string, details: Array<unknown>) {
  if (!query) return true
  return details.some((value) => String(value ?? '').toLowerCase().includes(query))
}

function documentStatus(shipment: Pick<Shipment, 'teksher_operation_id' | 'teksher_status'>) {
  if (!shipment.teksher_operation_id) return { label: 'Черновик', cls: 'bg-slate-100 text-slate-700' }
  const raw = String(shipment.teksher_status ?? '').toUpperCase()
  if (!raw) return { label: 'ушёл в Текшер', cls: 'bg-emerald-50 text-emerald-700' }
  if (raw === 'REJECTED' || raw === 'DECLINED' || raw === 'FAILED') return { label: teksherStatusLabel(raw), cls: 'bg-red-50 text-red-700' }
  if (raw === 'CANCELED' || raw === 'CANCELLED') return { label: teksherStatusLabel(raw), cls: 'bg-slate-100 text-slate-600' }
  if (raw === 'ACCEPTED' || raw === 'COMPLETED') return { label: teksherStatusLabel(raw), cls: 'bg-emerald-50 text-emerald-700' }
  return { label: teksherStatusLabel(raw), cls: 'bg-amber-50 text-amber-700' }
}

function TeksherErrorMark({ text, plaque = false }: { text: string; plaque?: boolean }) {
  return (
    <InfoMark
      active
      markClassName="inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full border border-red-200 bg-red-50 text-[10px] font-semibold leading-none text-red-700"
      tipClassName="pointer-events-none fixed rounded-lg border border-red-100 bg-white p-2 text-left text-[11px] leading-4 text-red-700 shadow-md"
      before={plaque ? <span className="text-[10px] font-medium text-red-700">ошибка</span> : null}
    >
      {text}
    </InfoMark>
  )
}

function shipmentTitle(shipment: Pick<Shipment, 'short_id' | 'scheme' | 'source_kind' | 'document_number' | 'wb_supply_id' | 'part_number'>) {
  const number = shipment.document_number || (shipment.source_kind === 'operation' ? '' : shipment.wb_supply_id) || 'без номера'
  const scheme = shipment.source_kind === 'operation' && !shipment.document_number ? 'Операция' : shipment.scheme.toUpperCase()
  const copyNumber = (shipment.part_number ?? 1) - 1
  const part = copyNumber > 0 ? ` · Копия (${copyNumber})` : ''
  const prefix = shipment.short_id != null ? `${transgranShortKey(shipment.short_id)} · ` : ''
  return `${prefix}${scheme} · ${number}${part}`
}

function shipmentMatchesDocumentKey(shipment: Pick<Shipment, 'id' | 'short_id'>, documentKey: string | null) {
  if (!documentKey) return false
  const parsed = parseTransgranDocumentKey(documentKey)
  if (!parsed) return false
  if ('shortId' in parsed) return shipment.short_id === parsed.shortId
  return shipment.id === parsed.uuid
}

function shipmentDocumentKey(shipment: Pick<Shipment, 'id' | 'short_id'>) {
  return shipment.short_id != null ? transgranShortKey(shipment.short_id) : shipment.id
}

function linkFace(faces: Record<string, string | null>, gtin: string): string | null | undefined {
  if (!gtin) return undefined
  if (Object.prototype.hasOwnProperty.call(faces, gtin)) return faces[gtin]
  const padded = gtin.replace(/\D/g, '').padStart(14, '0')
  if (Object.prototype.hasOwnProperty.call(faces, padded)) return faces[padded]
  for (const [key, url] of Object.entries(faces)) {
    if (key.replace(/\D/g, '').padStart(14, '0') === padded) return url
  }
  return undefined
}

function gtinDigits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '')
}

function rememberGtin(map: Map<string, string[]>, key: string, value: unknown) {
  const gtin = gtinDigits(value)
  if (!key || gtin.length < 8) return
  const list = map.get(key) ?? []
  if (!list.includes(gtin)) list.push(gtin)
  map.set(key, list)
}

function gtinFromSgtin(sgtin: string): string {
  if (!sgtin.startsWith('01')) return ''
  return sgtin.slice(2, 16).replace(/\D/g, '')
}

function PickerPhotos({ gtins, faces, large = false }: { gtins: string[]; faces: Record<string, string | null>; large?: boolean }) {
  const urls: string[] = []
  const seen = new Set<string>()
  for (const gtin of gtins) {
    const face = linkFace(faces, gtin)
    if (!face || seen.has(face)) continue
    seen.add(face)
    urls.push(face)
  }
  const className = large ? 'h-14 w-11 shrink-0 rounded-lg' : 'h-9 w-9 shrink-0 rounded-lg'
  if (urls.length === 0) return <PhotoThumb url={null} className={className} previewZIndex={80} />
  return <span className="flex shrink-0 flex-wrap gap-1">{urls.map((url) => <PhotoThumb key={url} url={url} className={className} previewZIndex={80} />)}</span>
}

function PickerGtinLines({ gtins }: { gtins: string[] }) {
  return <>{gtins.map((gtin) => <span key={gtin} className="mt-0.5 block font-mono text-xs text-emerald-700">{gtin}</span>)}</>
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function invokeError(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'Неизвестная ошибка'
}

async function loadFboSupplyGtins(supplyIds: string[]): Promise<Record<string, string[]>> {
  const map = new Map<string, string[]>()
  if (!supabase || supplyIds.length === 0) return {}
  for (let index = 0; index < supplyIds.length; index += 40) {
    const chunk = supplyIds.slice(index, index + 40)
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await (supabase as any).from('fulfillment_kiz_pairs').select('supply_id,gtin').in('supply_id', chunk).eq('status', 'committed').range(from, from + 999)
      if (error) throw error
      for (const row of (data ?? []) as Array<{ supply_id?: string | null; gtin?: string | null }>) rememberGtin(map, String(row.supply_id ?? ''), row.gtin)
      if (!data || data.length < 1000) break
    }
  }
  return Object.fromEntries(map)
}

async function loadFbsSupplyGtins(storeId: string, supplyIds: string[]): Promise<Record<string, string[]>> {
  const map = new Map<string, string[]>()
  if (!supabase || supplyIds.length === 0) return {}
  const barcodeGtin = new Map<string, string>()
  for (let from = 0; from < 100000; from += 1000) {
    const { data, error } = await (supabase as any).from('fulfillment_product_gtin_links').select('wb_barcode,gtin').eq('store_id', storeId).eq('active', true).range(from, from + 999)
    if (error) throw error
    for (const row of (data ?? []) as Array<{ wb_barcode?: string | null; gtin?: string | null }>) {
      const barcode = String(row.wb_barcode ?? '')
      const gtin = gtinDigits(row.gtin)
      if (barcode && gtin) barcodeGtin.set(barcode, gtin)
    }
    if (!data || data.length < 1000) break
  }
  const orderSupply = new Map<string, string>()
  const orderBarcodes = new Map<string, string[]>()
  for (let index = 0; index < supplyIds.length; index += 40) {
    const chunk = supplyIds.slice(index, index + 40)
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await (supabase as any).from('fbs_orders').select('wb_order_id,supply_id,skus').eq('store_id', storeId).in('supply_id', chunk).range(from, from + 999)
      if (error) throw error
      for (const row of (data ?? []) as Array<{ wb_order_id?: string | null; supply_id?: string | null; skus?: unknown }>) {
        const orderId = String(row.wb_order_id ?? '')
        const supplyId = String(row.supply_id ?? '')
        if (!orderId || !supplyId) continue
        orderSupply.set(orderId, supplyId)
        orderBarcodes.set(orderId, array(row.skus).map(String))
        for (const barcode of orderBarcodes.get(orderId) ?? []) rememberGtin(map, supplyId, barcodeGtin.get(barcode))
      }
      if (!data || data.length < 1000) break
    }
  }
  const orderIds = [...orderSupply.keys()]
  for (let index = 0; index < orderIds.length; index += 80) {
    const chunk = orderIds.slice(index, index + 80)
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await (supabase as any).from('fbs_marking_pairs').select('order_id,sgtin').eq('store_id', storeId).in('order_id', chunk).range(from, from + 999)
      if (error) throw error
      for (const row of (data ?? []) as Array<{ order_id?: string | null; sgtin?: string | null }>) {
        const supplyId = orderSupply.get(String(row.order_id ?? ''))
        if (!supplyId) continue
        rememberGtin(map, supplyId, gtinFromSgtin(String(row.sgtin ?? '')))
      }
      if (!data || data.length < 1000) break
    }
  }
  return Object.fromEntries(map)
}

async function loadOperationGtins(storeId: string, operationIds: string[]): Promise<Record<string, string[]>> {
  const merged: Record<string, string[]> = {}
  for (let index = 0; index < operationIds.length; index += 50) {
    const part = await printGtinsOnPage(storeId, operationIds.slice(index, index + 50))
    Object.assign(merged, part)
  }
  return merged
}

function printCodeKey(gtin: string, serial: string) {
  const digits = gtin.replace(/\D/g, '')
  const code = serial.trim()
  return digits && code ? `${digits}:${code}` : ''
}

function snapshotOperationIds(snapshot: unknown) {
  const row = snapshot && typeof snapshot === 'object' ? snapshot as Record<string, unknown> : {}
  const ids = new Set<string>()
  const one = String(row.operation_id ?? '').trim()
  if (one) ids.add(one)
  if (Array.isArray(row.operation_ids)) {
    for (const value of row.operation_ids) {
      const id = String(value ?? '').trim()
      if (id) ids.add(id)
    }
  }
  return ids
}

async function loadOperationsWithDocument(storeId: string, operationIds: string[], shipments: Shipment[]): Promise<Record<string, boolean>> {
  const ids = [...new Set(operationIds.map((id) => id.trim()).filter(Boolean))]
  const result: Record<string, boolean> = {}
  for (const id of ids) result[id] = false
  if (!supabase || ids.length === 0) return result
  const live = shipments.filter((shipment) => !shipment.archived_at && shipment.status !== 'cancelled' && shipment.status !== 'rejected')
  const marked = new Set<string>()
  for (const shipment of live) {
    for (const id of snapshotOperationIds(shipment.source_snapshot)) marked.add(id)
  }
  const usedCodes = new Set<string>()
  const usedIdentity = new Set<string>()
  const liveIds = live.map((shipment) => shipment.id)
  for (let index = 0; index < liveIds.length; index += 80) {
    const chunk = liveIds.slice(index, index + 80)
    for (let from = 0; from < 200000; from += 1000) {
      const { data, error } = await (supabase as any).from('transgran_items').select('kiz_normalized,gtin,serial_number,source_snapshot').in('shipment_id', chunk).range(from, from + 999)
      if (error) throw error
      for (const row of (data ?? []) as Array<{ kiz_normalized?: string | null; gtin?: string | null; serial_number?: string | null; source_snapshot?: unknown }>) {
        for (const id of snapshotOperationIds(row.source_snapshot)) marked.add(id)
        const kiz = normalizeKizCode(String(row.kiz_normalized ?? ''))
        if (kiz) usedCodes.add(kiz)
        const identity = printCodeKey(String(row.gtin ?? ''), String(row.serial_number ?? ''))
        if (identity) usedIdentity.add(identity)
      }
      if (!data || data.length < 1000) break
    }
  }
  for (let index = 0; index < ids.length; index += 50) {
    const chunk = ids.slice(index, index + 50)
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await (supabase as any).from('kiz_print_codes').select('operation_id,gtin,serial,code').eq('store_id', storeId).in('operation_id', chunk).order('operation_id').range(from, from + 999)
      if (error) throw error
      for (const row of (data ?? []) as Array<{ operation_id?: string | null; gtin?: string | null; serial?: string | null; code?: string | null }>) {
        const operationId = String(row.operation_id ?? '')
        if (!operationId || result[operationId]) continue
        const kiz = normalizeKizCode(String(row.code ?? ''))
        const identity = printCodeKey(String(row.gtin ?? ''), String(row.serial ?? ''))
        if ((kiz && usedCodes.has(kiz)) || (identity && usedIdentity.has(identity))) result[operationId] = true
      }
      if (!data || data.length < 1000) break
    }
  }
  for (const id of ids) if (marked.has(id)) result[id] = true
  return result
}

async function invoke(storeId: string, action: string, extra: Record<string, unknown> = {}) {
  if (!supabase) throw new Error('Supabase не инициализирован')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Сессия истекла. Войдите снова.')
  const { data, error } = await supabase.functions.invoke('teksher-auth', {
    body: { store_id: storeId, action, ...extra },
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (error) {
    try {
      const context = (error as { context?: Response }).context
      const payload = context ? await context.clone().json() as { error?: string } : null
      if (payload?.error) throw new Error(payload.error)
    } catch (nested) { if (nested instanceof Error && nested.message !== 'Unexpected end of JSON input') throw nested }
    throw error
  }
  const result = data as Record<string, unknown>
  if (result?.error) throw new Error(String(result.error))
  return result
}

function productFor(item: Item) {
  const snapshot = object(item.product_snapshot)
  const direct = object(snapshot.local_product)
  const possible = array(snapshot.possible_products).map(object)
  const product = Object.keys(direct).length > 0 ? direct : possible[0] ?? snapshot
  const photos = array(product.photos).map(object)
  const photo = String(product.photo_url ?? photos[0]?.c246x328 ?? photos[0]?.big ?? '') || null
  const sizes = array(product.sizes).map(object)
  const size = sizes.find((entry) => array(entry.skus).map(String).includes(String(item.barcode ?? '')))
  return {
    photo,
    name: String(product.name ?? snapshot.product_name ?? product.article ?? 'Товар не определён'),
    nmId: String(product.nm_id ?? product.nmId ?? snapshot.nm_id ?? '—'),
    vendorCode: String(product.vendor_code ?? product.article ?? snapshot.article ?? '—'),
    barcode: String(item.barcode ?? snapshot.barcode ?? '—'),
    size: String(size?.techSize ?? size?.tech_size ?? snapshot.size ?? '—'),
    color: String(product.color ?? snapshot.color ?? '—'),
    brand: String(product.brand ?? snapshot.brand ?? '—'),
    category: String(product.category ?? snapshot.category ?? '—'),
  }
}

function shownIssueLevel(issue: Issue): Issue['level'] {
  return issue.code === 'already_in_transgran' ? 'error' : issue.level
}

function shownItemLevel(item: Pick<Item, 'validation_level' | 'issues'>): Item['validation_level'] {
  const issues = item.issues ?? []
  if (item.validation_level === 'unchecked') return 'unchecked'
  if (item.validation_level === 'error' || issues.some((issue) => shownIssueLevel(issue) === 'error')) return 'error'
  if (item.validation_level === 'warning' || issues.some((issue) => shownIssueLevel(issue) === 'warning')) return 'warning'
  return item.validation_level
}

type DocumentCheck = 'unchecked' | 'ok' | 'warning' | 'error'

function documentCheckLevel(items: Array<Pick<Item, 'validation_level' | 'issues'>>): DocumentCheck {
  if (items.length === 0 || items.some((item) => shownItemLevel(item) === 'unchecked')) return 'unchecked'
  if (items.some((item) => shownItemLevel(item) === 'error')) return 'error'
  if (items.some((item) => shownItemLevel(item) === 'warning')) return 'warning'
  if (items.every((item) => shownItemLevel(item) === 'ok')) return 'ok'
  return 'unchecked'
}

function documentCheckClass(level: DocumentCheck, selected: boolean) {
  if (level === 'error') return selected ? 'border-red-400 bg-red-50' : 'border-red-200 bg-red-50'
  if (level === 'warning') return selected ? 'border-amber-400 bg-amber-50' : 'border-amber-200 bg-amber-50'
  if (level === 'ok') return selected ? 'border-emerald-400 bg-emerald-50' : 'border-emerald-200 bg-emerald-50'
  return selected ? 'border-blue-300 bg-blue-50' : 'border-slate-100 hover:border-slate-200'
}

function operationTypeFilter(type: string | null | undefined) {
  const key = String(type ?? '').trim().toUpperCase()
  return TEKSHER_TYPE_FILTERS.find((entry) => entry.keys.includes(key))?.value ?? ''
}

function DiagnosticModal({ shipment, items, loading, onClose }: { shipment: Shipment; items: Item[]; loading: boolean; onClose: () => void }) {
  const [expanded, setExpanded] = useState<string | null>(null)
  const totals = items.reduce((sum, item) => {
    const level = shownItemLevel(item)
    sum[level] = (sum[level] ?? 0) + 1
    return sum
  }, {} as Record<string, number>)
  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/40 p-3" onClick={onClose}>
      <div className="flex max-h-[94vh] w-full max-w-7xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between border-b border-slate-100 p-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Поштучная проверка КИЗов</h2>
            <p className="mt-1 text-xs text-slate-500">{shipment.scheme.toUpperCase()} · документ {shipment.document_number || 'не заполнен'} · предупреждение не закрывает отправку, ошибка закрывает</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100">✕</button>
        </div>
        <div className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-3 text-xs">
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-emerald-700">Без замечаний: {totals.ok ?? 0}</span>
          <span className="rounded-full bg-amber-50 px-3 py-1 text-amber-700">Предупреждения: {totals.warning ?? 0}</span>
          <span className="rounded-full bg-red-50 px-3 py-1 text-red-700">Ошибки: {totals.error ?? 0}</span>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-600">Не проверено: {totals.unchecked ?? 0}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {loading && <p className="p-8 text-center text-sm text-blue-600">Проверяем каждый КИЗ в Teksher и в БД ELESTET…</p>}
          {!loading && items.length === 0 && <p className="p-8 text-center text-sm text-slate-400">КИЗы не загружены</p>}
          <table className="w-full min-w-[1100px] text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-slate-500"><tr>
              <th className="px-3 py-2">Товар</th><th className="px-3 py-2">Артикулы и баркод</th><th className="px-3 py-2">Размер / цвет</th><th className="px-3 py-2">Источник</th><th className="px-3 py-2">Teksher</th><th className="px-3 py-2">Результат</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const product = productFor(item)
                const source = object(item.source_snapshot)
                const open = expanded === item.id
                return <tr key={item.id} className="align-top">
                  <td className="px-3 py-3"><div className="flex min-w-[230px] gap-3"><PhotoThumb url={product.photo} className="h-12 w-12 shrink-0 rounded-lg" previewZIndex={180} /><div><p className="max-w-[230px] font-semibold text-slate-800">{product.name}</p><p className="text-slate-400">{product.brand} · {product.category}</p></div></div></td>
                  <td className="px-3 py-3"><p>WB: <span className="font-mono font-semibold">{product.nmId}</span></p><p>Продавец: {product.vendorCode}</p><p className="font-mono">{product.barcode}</p><p className="mt-1 max-w-[220px] truncate font-mono text-[10px] text-slate-400" title={item.kiz_normalized}>КИЗ: {item.kiz_normalized}</p></td>
                  <td className="px-3 py-3"><p>{product.size}</p><p className="text-slate-500">{product.color}</p><p className="mt-1 font-mono text-slate-400">GTIN {item.gtin || '—'}</p></td>
                  <td className="px-3 py-3"><p>{item.source_pair_kind === 'fbs' ? `FBS заказ ${item.wb_order_id || '—'}` : `Партия ${String(source.batch_short_id ?? '—')}`}</p><p>Поставка {String(source.supply_number ?? source.supply_id ?? '—')}</p><p>Короб {String(source.box_number ?? source.box_id ?? '—')}</p></td>
                  <td className="px-3 py-3"><span className="font-semibold">{item.teksher_status || 'Не найден'}</span></td>
                  <td className="px-3 py-3">
                    <button type="button" onClick={() => setExpanded(open ? null : item.id)} className={`rounded-lg px-2 py-1 text-left ${shownItemLevel(item) === 'error' ? 'bg-red-50 text-red-700' : shownItemLevel(item) === 'warning' ? 'bg-amber-50 text-amber-700' : shownItemLevel(item) === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                      {(() => {
                        const errorCount = item.issues.filter((issue) => shownIssueLevel(issue) === 'error').length
                        const warningCount = item.issues.filter((issue) => shownIssueLevel(issue) === 'warning').length
                        const label = [errorCount ? `Ошибок: ${errorCount}` : '', warningCount ? `Замечаний: ${warningCount}` : ''].filter(Boolean).join(' · ')
                          || (shownItemLevel(item) === 'ok' ? 'Всё проверено' : 'Не проверен')
                        return <>{label} {item.issues.length > 0 ? (open ? '▴' : '▾') : ''}</>
                      })()}
                    </button>
                    {open && <div className="mt-2 w-[320px] space-y-2">{item.issues.map((issue, index) => <div key={`${issue.code}-${index}`} className={`rounded-lg border p-2 ${shownIssueLevel(issue) === 'error' ? 'border-red-100 bg-red-50 text-red-700' : 'border-amber-100 bg-amber-50 text-amber-800'}`}><p className="font-semibold">{issue.code}</p><p>{issue.message}</p>{array(issue.details?.shipments).map((previous, previousIndex) => { const row = object(previous); return <p key={previousIndex} className="mt-1 border-t border-current/10 pt-1 text-[10px]">{String(row.scheme ?? '').toUpperCase()} · {String(row.document_number ?? row.wb_supply_id ?? 'без номера')} · {String(row.destination_city ?? row.destination_name ?? 'город не указан')} · {String(row.status ?? '')}</p> })}</div>)}</div>}
                  </td>
                </tr>
              })}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end border-t border-slate-100 p-4"><button type="button" onClick={onClose} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white">Закрыть</button></div>
      </div>
    </div>, document.body,
  )
}

export function TransgranPanel({ store, accountShortId, connected, reloadToken = 0, onNotify, onStoreChange }: { store: Store; accountShortId: number | null; connected: boolean; reloadToken?: number; onNotify?: (type: 'ok' | 'err', text: string) => void; onStoreChange?: (storeId: string) => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const stickersRoute = parseStickersPath(location.pathname)
  const documentId = stickersRoute.documentId
  const routeAccountShortId = stickersRoute.accountShortId
  const companyMismatch = routeAccountShortId != null && accountShortId != null && routeAccountShortId !== accountShortId
  const loadedStoreId = useRef<string | null>(null)
  const shipmentsRef = useRef<Shipment[]>([])
  const loadSeq = useRef(0)
  const [shipments, setShipments] = useState<Shipment[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [fboSources, setFboSources] = useState<FboSource[]>([])
  const [fbsSources, setFbsSources] = useState<FbsSource[]>([])
  const [sourceType, setSourceType] = useState<TransgranSource>(() => storedTransgranSource(store.id))
  const [sourceId, setSourceId] = useState('')
  const [printOperations, setPrintOperations] = useState<PrintOperation[]>([])
  const [operationsReady, setOperationsReady] = useState(true)
  const [operationIds, setOperationIds] = useState<string[]>([])
  const [pickerQuery, setPickerQuery] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [operationTypeFilterIds, setOperationTypeFilterIds] = useState<string[]>([])
  const [documentFilter, setDocumentFilter] = useState<'open' | 'all' | 'created'>('open')
  const [operationsWithDocument, setOperationsWithDocument] = useState<Record<string, boolean>>({})
  const [shipmentChecks, setShipmentChecks] = useState<Record<string, DocumentCheck>>({})
  const [batchDocumentDate, setBatchDocumentDate] = useState('')
  const [batchShipmentDate, setBatchShipmentDate] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [missingDocument, setMissingDocument] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [events, setEvents] = useState<Array<Record<string, unknown>>>([])
  const [form, setForm] = useState<Partial<Shipment>>({})
  const [loading, setLoading] = useState(false)
  const [documentsReady, setDocumentsReady] = useState(false)
  const [checking, setChecking] = useState(false)
  const [modal, setModal] = useState(false)
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null)
  const [submitError, setSubmitError] = useState('')
  const [useWbRecipient, setUseWbRecipient] = useState(false)
  const [reviewIds, setReviewIds] = useState<string[]>([])
  const [linkFaces, setLinkFaces] = useState<Record<string, string | null>>({})
  const [printGtinMap, setPrintGtinMap] = useState<Record<string, string[]>>({})
  const [fboGtinMap, setFboGtinMap] = useState<Record<string, string[]>>({})
  const [fbsGtinMap, setFbsGtinMap] = useState<Record<string, string[]>>({})

  const selected = shipments.find((shipment) => shipment.id === selectedId) ?? null

  useEffect(() => {
    setSourceType(storedTransgranSource(store.id))
    setSourceId('')
    setPickerOpen(false)
    setOperationTypeFilterIds([])
    setDocumentFilter('open')
  }, [store.id])

  const refreshDocuments = useCallback(async () => {
    if (!supabase) return [] as Shipment[]
    const { data: shipmentRows, error: shipmentError } = await (supabase as any).from('transgran_shipments').select('*').eq('store_id', store.id).order('created_at', { ascending: false })
    if (shipmentError) throw shipmentError
    const loaded = (shipmentRows ?? []) as unknown as Shipment[]
    shipmentsRef.current = loaded
    const operationIds = [...new Set(loaded.map((shipment) => String(shipment.teksher_operation_id ?? '')).filter(Boolean))]
    if (operationIds.length > 0) {
      const { data: operationRows } = await (supabase as any).from('teksher_operations').select('operation_id,status,process_description').eq('store_id', store.id).in('operation_id', operationIds)
      const operations = new Map(((operationRows ?? []) as Array<{ operation_id: string; status: string | null; process_description: string | null }>).map((row) => [String(row.operation_id), row]))
      for (const shipment of loaded) {
        const operation = operations.get(String(shipment.teksher_operation_id ?? ''))
        if (!operation) continue
        if (operation.status) shipment.teksher_status = operation.status
        if (!shipment.teksher_process_description && operation.process_description) shipment.teksher_process_description = operation.process_description
      }
    }
    setShipments(loaded)
    return loaded
  }, [store.id])

  const refreshChecks = useCallback(async (loaded: Shipment[], seq: number) => {
    if (!supabase) return
    const ids = loaded.map((shipment) => shipment.id)
    if (ids.length === 0) {
      if (seq === loadSeq.current) {
        setCounts({})
        setShipmentChecks({})
      }
      return
    }
    const nextCounts: Record<string, number> = {}
    const grouped: Record<string, Array<Pick<Item, 'validation_level' | 'issues'>>> = {}
    for (let from = 0; from < 200000; from += 1000) {
      const { data: itemRows, error: itemError } = await (supabase as any).from('transgran_items').select('shipment_id,validation_level,issues').in('shipment_id', ids).range(from, from + 999)
      if (itemError) throw itemError
      for (const row of itemRows ?? []) {
        const shipmentId = String(row.shipment_id)
        nextCounts[shipmentId] = (nextCounts[shipmentId] ?? 0) + 1
        const list = grouped[shipmentId] ?? []
        list.push({ validation_level: row.validation_level, issues: Array.isArray(row.issues) ? row.issues : [] })
        grouped[shipmentId] = list
      }
      if (!itemRows || itemRows.length < 1000) break
    }
    if (seq !== loadSeq.current) return
    const nextChecks: Record<string, DocumentCheck> = {}
    for (const shipmentId of ids) nextChecks[shipmentId] = documentCheckLevel(grouped[shipmentId] ?? [])
    setCounts(nextCounts)
    setShipmentChecks(nextChecks)
  }, [])

  const openDocument = useCallback((id: string | null, history: 'push' | 'replace' = 'push') => {
    setMissingDocument(false)
    setSelectedId(id)
    const shipment = id ? shipmentsRef.current.find((row) => row.id === id) : null
    const next = stickersHref({ main: 'kiz', kizTab: 'transgran', documentId: shipment ? shipmentDocumentKey(shipment) : id, accountShortId })
    if (location.pathname !== next) navigate(next, { replace: history === 'replace' })
  }, [accountShortId, location.pathname, navigate])

  const loadPicker = useCallback(async (loaded: Shipment[], seq: number) => {
    if (!supabase) return
    try {
      const { data: batches, error: batchError } = await (supabase as any).from('fulfillment_batches').select('id,name,short_id').eq('store_id', store.id).is('deleted_at', null)
      if (batchError) throw batchError
      if (seq !== loadSeq.current) return
      const batchRows = (batches ?? []) as Array<{ id: string; name: string; short_id: number | null }>
      const batchMap = new Map(batchRows.map((batch) => [batch.id, batch]))
      let fboIds: string[] = []
      if (batchRows.length > 0) {
        const { data: supplies, error: supplyError } = await (supabase as any).from('fulfillment_supplies').select('id,batch_id,supply_number,warehouse_name,wb_supply_id').in('batch_id', batchRows.map((batch) => batch.id)).eq('destination_type', 'fbo').order('created_at', { ascending: false })
        if (supplyError) throw supplyError
        if (seq !== loadSeq.current) return
        const fboRows = (supplies ?? []).map((row: Record<string, any>) => ({ ...row, wb_supply_id: row.wb_supply_id ?? null, batch_name: batchMap.get(row.batch_id)?.name ?? '', batch_short_id: batchMap.get(row.batch_id)?.short_id ?? null })) as FboSource[]
        fboIds = fboRows.map((row) => row.id)
        setFboSources(fboRows)
      } else setFboSources([])
      const { data: fbs, error: fbsError } = await (supabase as any).from('fbs_supplies').select('wb_supply_id,name,done,wb_created_at,raw_data').eq('store_id', store.id).order('wb_created_at', { ascending: false }).limit(200)
      if (fbsError) throw fbsError
      if (seq !== loadSeq.current) return
      const fbsRows = (fbs ?? []).map((row: Record<string, any>) => ({ wb_supply_id: row.wb_supply_id, name: row.name, done: row.done, wb_created_at: row.wb_created_at, destination_name: String(object(row.raw_data).destinationOfficeName ?? object(row.raw_data).destinationName ?? '') || null })) as FbsSource[]
      setFbsSources(fbsRows)
      const operations = await (supabase as any).rpc('list_transgran_print_operations', { p_store_id: store.id })
      if (seq !== loadSeq.current) return
      let operationIds: string[] = []
      if (operations.error && /list_transgran_print_operations|schema cache|PGRST202/i.test(`${operations.error.code ?? ''} ${operations.error.message ?? ''}`)) {
        setOperationsReady(false)
        setPrintOperations([])
      } else if (!operations.error) {
        const operationRows = (Array.isArray(operations.data) ? operations.data : []) as PrintOperation[]
        operationIds = operationRows.map((row) => row.operation_id)
        setOperationsReady(true)
        setPrintOperations(operationRows)
      } else {
        setPrintOperations([])
        setMessage({ type: 'error', text: String(operations.error.message || 'Не удалось прочитать операции.') })
      }
      const [faces, operationCodes, fboCodes, fbsCodes] = await Promise.all([
        fetchGtinLinkFaces(store.id).catch(() => ({}) as Record<string, string | null>),
        loadOperationGtins(store.id, operationIds).catch(() => ({}) as Record<string, string[]>),
        loadFboSupplyGtins(fboIds).catch(() => ({}) as Record<string, string[]>),
        loadFbsSupplyGtins(store.id, fbsRows.map((row) => row.wb_supply_id)).catch(() => ({}) as Record<string, string[]>),
      ])
      if (seq !== loadSeq.current) return
      setLinkFaces(faces)
      setPrintGtinMap(operationCodes)
      setFboGtinMap(fboCodes)
      setFbsGtinMap(fbsCodes)
      try {
        const marked = await loadOperationsWithDocument(store.id, operationIds, loaded)
        if (seq === loadSeq.current) setOperationsWithDocument(marked)
      } catch { if (seq === loadSeq.current) setOperationsWithDocument({}) }
    } catch (reason) {
      if (seq === loadSeq.current) setMessage({ type: 'error', text: invokeError(reason) })
    }
  }, [store.id])

  const load = useCallback(async () => {
    if (!supabase) return
    const seq = ++loadSeq.current
    try {
      const loaded = await refreshDocuments()
      if (seq !== loadSeq.current) return
      loadedStoreId.current = store.id
      setDocumentsReady(true)
      if (companyMismatch) {
        setSelectedId(null)
        setMissingDocument(true)
      } else if (documentId) {
        const found = loaded.find((shipment) => shipmentMatchesDocumentKey(shipment, documentId))
        setSelectedId(found?.id ?? null)
        setMissingDocument(!found)
        if (found) {
          const canonical = shipmentDocumentKey(found)
          const next = stickersHref({ main: 'kiz', kizTab: 'transgran', documentId: canonical, accountShortId })
          if (location.pathname !== next) navigate(next, { replace: true })
        }
      } else {
        setSelectedId(null)
        setMissingDocument(false)
      }
      void refreshChecks(loaded, seq).catch((reason) => { if (seq === loadSeq.current) setMessage({ type: 'error', text: invokeError(reason) }) })
      void loadPicker(loaded, seq)
    } catch (reason) {
      if (seq !== loadSeq.current) return
      setDocumentsReady(true)
      setMessage({ type: 'error', text: invokeError(reason) })
    }
  }, [accountShortId, companyMismatch, documentId, loadPicker, location.pathname, navigate, refreshChecks, refreshDocuments, store.id])

  useEffect(() => { void load() }, [store.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (reloadToken > 0) void load() }, [reloadToken]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!documentId || !supabase || companyMismatch) return
    let cancelled = false
    void (async () => {
      const parsed = parseTransgranDocumentKey(documentId)
      if (!parsed) return
      const query = (supabase as any).from('transgran_shipments').select('store_id')
      const { data } = 'shortId' in parsed
        ? await query.eq('account_id', store.account_id).eq('short_id', parsed.shortId).maybeSingle()
        : await query.eq('id', parsed.uuid).maybeSingle()
      if (cancelled || !data?.store_id || String(data.store_id) === store.id) return
      onStoreChange?.(String(data.store_id))
    })()
    return () => { cancelled = true }
  }, [companyMismatch, documentId, onStoreChange, store.account_id, store.id])
  useEffect(() => {
    if (loadedStoreId.current !== store.id) return
    if (companyMismatch) {
      setSelectedId(null)
      setMissingDocument(true)
      return
    }
    if (!documentId) {
      setSelectedId(null)
      setMissingDocument(false)
      return
    }
    const found = shipments.find((shipment) => shipmentMatchesDocumentKey(shipment, documentId))
    setSelectedId(found?.id ?? null)
    setMissingDocument(!found)
    if (found) {
      const canonical = shipmentDocumentKey(found)
      const next = stickersHref({ main: 'kiz', kizTab: 'transgran', documentId: canonical, accountShortId })
      if (location.pathname !== next) navigate(next, { replace: true })
    }
  }, [accountShortId, companyMismatch, documentId, location.pathname, navigate, shipments, store.id])

  const loadDetails = useCallback(async (shipmentId: string) => {
    if (!supabase) return
    const [{ data: itemRows, error: itemError }, { data: eventRows, error: eventError }] = await Promise.all([
      (supabase as any).from('transgran_items').select('*').eq('shipment_id', shipmentId).order('created_at'),
      (supabase as any).from('transgran_events').select('*').eq('shipment_id', shipmentId).order('created_at', { ascending: false }),
    ])
    if (itemError) throw itemError
    if (eventError) throw eventError
    const loadedItems = (itemRows ?? []) as unknown as Item[]
    setItems(loadedItems)
    setShipmentChecks((current) => ({ ...current, [shipmentId]: documentCheckLevel(loadedItems) }))
    setEvents((eventRows ?? []) as Array<Record<string, unknown>>)
  }, [])

  useEffect(() => {
    if (!selected) { setItems([]); setEvents([]); setForm({}); setUseWbRecipient(false); return }
    setForm(selected)
    setUseWbRecipient(sameRecipient(selected))
    void loadDetails(selected.id).catch((reason) => setMessage({ type: 'error', text: invokeError(reason) }))
  }, [loadDetails, selectedId, selected?.updated_at]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setSubmitError('') }, [selectedId])

  const run = async (task: () => Promise<void>, success?: string) => {
    setLoading(true); setMessage(null)
    try { await task(); if (success) onNotify?.('ok', success); await load() }
    catch (reason) { setMessage({ type: 'error', text: invokeError(reason) }) }
    finally { setLoading(false) }
  }

  const groupFields = () => ({
    product_group_id: form.product_group_id ?? null,
    product_group_code: form.product_group_code ?? null,
    product_group_alias: String(form.product_group_alias ?? '').trim(),
    product_group_name: form.product_group_name ?? null,
  })

  const createShipment = () => run(async () => {
    if (!supabase) throw new Error('Supabase не инициализирован')
    const limit = bishkekToday()
    if ((batchDocumentDate && batchDocumentDate > limit) || (batchShipmentDate && batchShipmentDate > limit)) {
      throw new Error('Дата не может быть позже сегодня.')
    }
    let ids: string[] = []
    let text = ''
    if (sourceType === 'operations') {
      if (operationIds.length === 0) throw new Error('Выберите хотя бы одну операцию')
      const rpc = await (supabase as any).rpc('prepare_transgran_from_operations', {
        p_store_id: store.id,
        p_operation_ids: operationIds,
        p_document_date: batchDocumentDate || null,
        p_shipment_date: batchShipmentDate || null,
      })
      if (rpc.error) throw new Error(rpc.error.message)
      const payload = (rpc.data ?? {}) as { ids?: string[]; message?: string }
      ids = (payload.ids ?? []).map(String)
      text = payload.message || 'Документы собраны.'
      setOperationIds([])
    } else {
      if (!sourceId) throw new Error('Выберите поставку')
      let rpc = sourceType === 'fbo'
        ? await (supabase as any).rpc('prepare_transgran_from_fbo', { p_supply_id: sourceId })
        : await (supabase as any).rpc('prepare_transgran_from_fbs', { p_store_id: store.id, p_wb_supply_id: sourceId })
      if (rpc.error && /prepare_transgran|schema cache|PGRST202/i.test(`${rpc.error.code ?? ''} ${rpc.error.message ?? ''}`)) {
        rpc = sourceType === 'fbo'
          ? await (supabase as any).rpc('create_transgran_from_fbo', { p_supply_id: sourceId })
          : await (supabase as any).rpc('create_transgran_from_fbs', { p_store_id: store.id, p_wb_supply_id: sourceId })
        if (rpc.error) throw new Error(rpc.error.message)
        ids = [String(rpc.data)]
      } else {
        if (rpc.error) throw new Error(rpc.error.message)
        const payload = (rpc.data ?? {}) as { ids?: string[]; message?: string }
        ids = (payload.ids ?? []).map(String)
        text = payload.message || ''
      }
      if ((batchDocumentDate || batchShipmentDate) && ids.length > 0) {
        const patch: Record<string, string> = {}
        if (batchDocumentDate) patch.document_date = batchDocumentDate
        if (batchShipmentDate) patch.shipment_date = batchShipmentDate
        const { error } = await (supabase as any).from('transgran_shipments').update(patch).in('id', ids)
        if (error) throw error
      }
      setSourceId('')
    }
    if (ids.length === 0) throw new Error(text || 'Документ не создан')
    await refreshDocuments()
    openDocument(ids[0])
    setReviewIds(ids)
    onNotify?.('ok', `${text || 'Черновик сохранён.'} В Teksher ничего не отправлено. Проверьте поля и подтвердите этот документ.`)
  })

  const save = () => run(async () => {
    if (!supabase || !selected) return
    const payload = {
      document_number: form.document_number || null,
      document_date: form.document_date || null,
      shipment_date: form.shipment_date || null,
      destination_city: form.destination_city || null,
      destination_name: form.destination_name || null,
      movement_kind: form.movement_kind || 'border_crossing',
      physical_status: form.physical_status || 'preparing',
      recipient_name: form.recipient_name || '',
      recipient_inn: form.recipient_inn || '',
      recipient_kpp: form.recipient_kpp || '',
      ...groupFields(),
      products_payload: form.products_payload ?? [],
      updated_at: new Date().toISOString(),
    }
    const { error } = await (supabase as any).from('transgran_shipments').update(payload).eq('id', selected.id)
    if (error) throw error
  }, 'Данные документа сохранены')

  const diagnose = () => run(async () => {
    if (!selected) return
    setModal(true); setChecking(true)
    try {
      const result = await invoke(store.id, 'transgran_diagnose', { shipment_id: selected.id })
      setItems(array(result.items) as Item[])
      const counts = object(result.counts)
      const errors = Number(counts.errors ?? 0)
      const warnings = Number(counts.warnings ?? 0)
      if (errors > 0) onNotify?.('err', `Проверено. Ошибок: ${errors}. Они закрывают отправку.`)
      else if (warnings > 0) onNotify?.('ok', `Проверено. Предупреждений: ${warnings}. Они не закрывают отправку.`)
      else onNotify?.('ok', 'Каждый КИЗ проверен, отправка открыта.')
    } finally { setChecking(false) }
  })

  const submit = () => run(async () => {
    if (!selected) return
    if (sendBlock) throw new Error(sendBlock)
    await saveWithoutReload()
    const warningCount = items.filter((item) => item.validation_level === 'warning').length
    const text = warningCount
      ? `Проверка показывает предупреждений: ${warningCount}. Они не закрывают отправку. Подтвердить отправку в Teksher?`
      : 'Создать операцию трансграна в Teksher? После этого редактирование документа будет закрыто.'
    if (!window.confirm(text)) return
    setSubmitError('')
    try {
      await invoke(store.id, 'transgran_submit', { shipment_id: selected.id })
    } catch (reason) {
      setSubmitError(invokeError(reason))
      throw reason
    }
  }, 'Операция создана в Teksher')

  const saveWithoutReload = async () => {
    if (!supabase || !selected) return
    const { error } = await (supabase as any).from('transgran_shipments').update({
      document_number: form.document_number || null, document_date: form.document_date || null,
      shipment_date: form.shipment_date || null, destination_city: form.destination_city || null,
      destination_name: form.destination_name || null, movement_kind: form.movement_kind || 'border_crossing', physical_status: form.physical_status || 'preparing',
      recipient_name: form.recipient_name || '', recipient_inn: form.recipient_inn || '', recipient_kpp: form.recipient_kpp || '',
      ...groupFields(),
      products_payload: form.products_payload ?? [], updated_at: new Date().toISOString(),
    }).eq('id', selected.id)
    if (error) throw error
  }

  const sync = () => run(async () => { if (selected) await invoke(store.id, 'transgran_sync', { shipment_id: selected.id }) }, 'Статус обновлён из Teksher')
  const removeDraft = () => {
    if (!supabase || !selected || selected.teksher_operation_id) return
    if (!window.confirm('Удалить документ? Его КИЗы снова можно будет включить в новый документ.')) return
    const shipmentId = selected.id
    void (async () => {
      setLoading(true)
      setMessage(null)
      try {
        const { error } = await (supabase as any).rpc('delete_transgran_shipment', { p_shipment_id: shipmentId })
        if (error) throw error
        setReviewIds((current) => current.filter((id) => id !== shipmentId))
        const loaded = await refreshDocuments()
        void refreshChecks(loaded, loadSeq.current).catch((reason) => setMessage({ type: 'error', text: invokeError(reason) }))
        openDocument(null, 'replace')
        onNotify?.('ok', 'Документ удалён')
      } catch (reason) {
        setMessage({ type: 'error', text: invokeError(reason) })
      } finally {
        setLoading(false)
      }
    })()
  }

  const copyShipment = () => {
    if (!supabase || !selected) return
    if (!window.confirm('Создать новый черновик с теми же КИЗами и ID поставки? В Teksher ничего не отправится.')) return
    const shipmentId = selected.id
    void (async () => {
      setLoading(true)
      setMessage(null)
      try {
        const { data, error } = await (supabase as any).rpc('copy_transgran_shipment', { p_shipment_id: shipmentId })
        if (error) throw new Error(error.message)
        const copyId = String(data ?? '')
        if (!copyId) throw new Error('Копия не создана')
        const loaded = await refreshDocuments()
        void refreshChecks(loaded, loadSeq.current).catch((reason) => setMessage({ type: 'error', text: invokeError(reason) }))
        openDocument(copyId)
        onNotify?.('ok', 'Черновик-копия создан. В Teksher ничего не отправлено.')
      } catch (reason) {
        setMessage({ type: 'error', text: invokeError(reason) })
      } finally {
        setLoading(false)
      }
    })()
  }

  const cancel = () => run(async () => {
    if (!selected) return
    const number = window.prompt('Номер документа отмены')?.trim()
    if (!number) return
    await invoke(store.id, 'transgran_cancel', { shipment_id: selected.id, document_number: number })
  }, 'Запрос отмены отправлен в Teksher')

  const saveSpot = () => run(async () => {
    if (!supabase || !selected) return
    const declarations = (form.customs_declaration_numbers ?? [])
      .flatMap((value) => value.split(/[\n,;]+/)).map((value) => value.trim()).filter(Boolean)
    const { error } = await (supabase as any).rpc('save_transgran_spot', {
      p_shipment_id: selected.id,
      p_channel: form.spot_channel ?? 'wb',
      p_status: form.spot_status ?? 'not_started',
      p_carrier_legal_name: form.carrier_legal_name ?? '',
      p_carrier_tax_id: form.carrier_tax_id ?? '',
      p_carrier_country: form.carrier_country ?? 'Кыргызстан',
      p_vehicle_number: form.vehicle_number ?? '',
      p_trailer_number: form.trailer_number ?? '',
      p_qr_file_url: form.spot_qr_file_url ?? '',
      p_customs_declaration_numbers: declarations,
    })
    if (error) throw error
  }, 'Данные СПОТ сохранены')

  const gtins = useMemo(() => [...new Set(items.map((item) => item.gtin).filter(Boolean))] as string[], [items])
  const today = bishkekToday()
  const fromOperation = selected?.source_kind === 'operation'
  const selectedOperations = operationIds
    .map((id) => printOperations.find((operation) => operation.operation_id === id))
    .filter((operation): operation is PrintOperation => Boolean(operation))
  const pickerText = pickerQuery.trim().toLowerCase()
  const operationGtinList = (operation: PrintOperation) => {
    const seen = new Set<string>()
    const result: string[] = []
    for (const value of [operation.gtin, ...(printGtinMap[operation.operation_id] ?? [])]) {
      const gtin = gtinDigits(value)
      if (!gtin || seen.has(gtin)) continue
      seen.add(gtin)
      result.push(gtin)
    }
    return result
  }
  const visibleOperations = printOperations.filter((operation) => {
    if (operationIds.includes(operation.operation_id)) return false
    const typeFilter = operationTypeFilter(operation.operation_type)
    if (operationTypeFilterIds.length > 0 && !operationTypeFilterIds.includes(typeFilter)) return false
    if (documentFilter === 'created' && !operationsWithDocument[operation.operation_id]) return false
    if (documentFilter === 'open' && operationsWithDocument[operation.operation_id]) return false
    return matchesDetails(pickerText, [
      ...Object.values(operation),
      ...operationGtinList(operation),
      operation.created_at ? displayDate(operation.created_at) : '',
      `${operation.code_count} КИЗ`,
      teksherTypeLabel(operation.operation_type),
    ])
  })
  const operationTypeCounts = TEKSHER_TYPE_FILTERS.reduce((counts, entry) => {
    counts[entry.value] = printOperations.filter((operation) => !operationIds.includes(operation.operation_id) && operationTypeFilter(operation.operation_type) === entry.value).length
    return counts
  }, {} as Record<string, number>)
  const documentCreatedCount = printOperations.filter((operation) => !operationIds.includes(operation.operation_id) && operationsWithDocument[operation.operation_id]).length
  const documentAllCount = printOperations.filter((operation) => !operationIds.includes(operation.operation_id)).length
  const selectedFbo = fboSources.find((row) => row.id === sourceId) ?? null
  const selectedFbs = fbsSources.find((row) => row.wb_supply_id === sourceId) ?? null
  const visibleFbo = fboSources.filter((row) => row.id === sourceId ? false : matchesDetails(pickerText, [
    ...Object.values(row),
    ...(fboGtinMap[row.id] ?? []),
    `Партия ${row.batch_short_id ?? row.batch_name}`,
    `поставка ${row.supply_number}`,
    row.wb_supply_id ? `WB ${row.wb_supply_id}` : 'ID не привязан',
  ]))
  const visibleFbs = fbsSources.filter((row) => row.wb_supply_id === sourceId ? false : matchesDetails(pickerText, [
    ...Object.values(row),
    ...(fbsGtinMap[row.wb_supply_id] ?? []),
    row.done ? 'закрыта' : 'открыта',
    row.wb_created_at ? displayDate(row.wb_created_at) : '',
    row.name || 'без названия',
    row.destination_name || 'склад не указан',
  ]))
  const openPicker = () => {
    setPickerQuery('')
    setOperationTypeFilterIds([])
    setDocumentFilter('open')
    setPickerOpen(true)
    if (sourceType !== 'operations') return
    void loadOperationsWithDocument(store.id, printOperations.map((operation) => operation.operation_id), shipments)
      .then(setOperationsWithDocument)
      .catch(() => setOperationsWithDocument({}))
  }
  const pickerButton = sourceType === 'operations'
    ? (selectedOperations.length > 0 ? `Операции: ${selectedOperations.length}` : 'Выбрать операции')
    : sourceType === 'fbo' && selectedFbo
      ? `Поставка ${selectedFbo.supply_number}`
      : sourceType === 'fbs' && selectedFbs
        ? selectedFbs.wb_supply_id
        : 'Выбрать поставку'
  const sendBlock = !selected || selected.teksher_operation_id || form.movement_kind === 'inside_russia' ? null
    : items.length === 0 ? 'В документе нет КИЗов.'
    : items.length > 30000 ? 'В одном документе не больше 30 000 КИЗ.'
    : !String(selected.product_group_alias ?? '').trim() ? 'Группа этих КИЗов не найдена в заказах эмиссии Teksher.'
    : items.some((item) => shownItemLevel(item) === 'unchecked') ? 'Сначала проверьте все КИЗы.'
    : items.some((item) => shownItemLevel(item) === 'error') ? 'Отправка закрыта: в документе есть КИЗы с ошибкой.'
    : fromOperation && !String(form.document_number ?? '').trim() ? 'Укажите номер документа. Его можно взять из поставки или вписать вручную.'
    : !fromOperation && selected.scheme === 'fbo' && !/^\d+$/.test(String(selected.wb_supply_id ?? '').trim()) ? 'У FBO-поставки ещё нет числового ID WB.'
    : !fromOperation && selected.scheme === 'fbo' && String(form.document_number ?? '').trim() !== String(selected.wb_supply_id ?? '').trim() ? 'Номер документа должен совпадать с числовым ID поставки WB.'
    : !fromOperation && selected.scheme === 'fbs' && String(form.document_number ?? '').trim() !== String(selected.wb_supply_id ?? '').trim() ? 'Номер документа должен совпадать с ID поставки FBS.'
    : !form.document_date ? 'Укажите дату документа.'
    : !form.shipment_date ? 'Укажите дату отгрузки.'
    : form.document_date > today ? 'Дата документа не может быть позже сегодня.'
    : form.shipment_date > today ? 'Дата отгрузки не может быть позже сегодня.'
    : null
  const reviewBlock = sendBlock === 'Сначала проверьте все КИЗы.' ? null : sendBlock
  const leaveReview = () => {
    const rest = reviewIds.filter((id) => id !== selected?.id)
    setReviewIds(rest)
    if (rest[0]) openDocument(rest[0])
  }
  const confirmReview = () => run(async () => {
    if (!supabase || !selected) return
    if (reviewBlock) throw new Error(reviewBlock)
    await saveWithoutReload()
    await invoke(store.id, 'transgran_diagnose', { shipment_id: selected.id })
    const { data: itemRows, error: itemError } = await (supabase as any).from('transgran_items').select('validation_level,issues').eq('shipment_id', selected.id)
    if (itemError) throw itemError
    const levels = (itemRows ?? []) as Array<{ validation_level: string; issues?: Issue[] }>
    if (levels.some((item) => item.validation_level === 'error' || (item.issues ?? []).some((issue) => issue.code === 'already_in_transgran'))) throw new Error('В документе есть КИЗы с ошибкой.')
    if (levels.some((item) => item.validation_level === 'unchecked')) throw new Error('Проверка не закрыла все КИЗы.')
    setSubmitError('')
    try {
      await invoke(store.id, 'transgran_submit', { shipment_id: selected.id })
    } catch (reason) {
      setSubmitError(invokeError(reason))
      throw reason
    }
    const rest = reviewIds.filter((id) => id !== selected.id)
    setReviewIds(rest)
    if (rest[0]) openDocument(rest[0])
  }, 'Документ отправлен в Teksher.')
  const productsPayload = form.products_payload ?? []
  const setProductDate = (gtin: string, key: 'productionDate' | 'expirationDate', value: string) => {
    const current = new Map(productsPayload.map((row) => [row.gtin, row]))
    current.set(gtin, { ...(current.get(gtin) ?? { gtin }), [key]: value })
    setForm((previous) => ({ ...previous, products_payload: [...current.values()] }))
  }

  if (!connected) return <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center"><p className="font-medium text-slate-700">Сначала подключите Teksher на вкладке «Главная»</p></div>

  return <div className="space-y-3">
    <div className="elestet-section-header">
      <div className="flex gap-2">
        {(['fbo', 'fbs', 'operations'] as const).map((value) => (
          <button key={value} type="button" onClick={() => { setSourceType(value); setSourceId(''); setPickerOpen(false); try { localStorage.setItem(transgranSourceKey(store.id), value) } catch { /* the browser can block storage */ } }} className={sourceType === value ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}>{value === 'operations' ? 'Операции' : value.toUpperCase()}</button>
        ))}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-500">
          Дата документа
          <input type="date" max={today} value={batchDocumentDate} aria-label="Дата документа" onChange={(event) => { const value = event.target.value; if (value && value > today) return; setBatchDocumentDate(value) }} className="h-[34px] rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800 outline-none focus:border-blue-400" />
        </label>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-500">
          Дата отгрузки
          <input type="date" max={today} value={batchShipmentDate} aria-label="Дата отгрузки" onChange={(event) => { const value = event.target.value; if (value && value > today) return; setBatchShipmentDate(value) }} className="h-[34px] rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800 outline-none focus:border-blue-400" />
        </label>
        <button type="button" onClick={() => void sync()} disabled={loading || !selected?.teksher_operation_id} title={selected?.teksher_operation_id ? 'Обновить статус выбранного документа' : 'Сначала выберите отправленный документ'} className="elestet-btn">Обновить статус</button>
        <button type="button" onClick={openPicker} className="elestet-btn max-w-[240px] truncate">{pickerButton}</button>
        <button type="button" onClick={() => void createShipment()} disabled={loading || (sourceType === 'operations' ? operationIds.length === 0 : !sourceId)} className="elestet-btn elestet-btn-primary">Создать документ (черновик)</button>
      </div>
    </div>

    {message?.type === 'error' && <div className="rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700">{message.text}</div>}

    <div className="grid min-h-[520px] gap-4 lg:grid-cols-[330px_1fr]">
      <div className="space-y-2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3">
        <div className="flex items-center justify-between px-1"><h3 className="text-sm font-semibold text-slate-800">Документы</h3><span className="text-xs text-slate-400">{shipments.length}</span></div>
        {shipments.map((shipment) => <button key={shipment.id} type="button" onClick={() => openDocument(shipment.id)} className={`w-full rounded-xl border p-3 text-left transition ${documentCheckClass(shipmentChecks[shipment.id] ?? 'unchecked', selectedId === shipment.id)}`}>
          <div className="flex items-center justify-between gap-2"><span className="font-semibold text-slate-800">{shipmentTitle(shipment)}</span><span className="flex items-center gap-1"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${documentStatus(shipment).cls}`}>{documentStatus(shipment).label}</span>{shipment.teksher_process_description && <TeksherErrorMark text={shipment.teksher_process_description} />}</span></div>
          <p className="mt-1 text-xs text-slate-500">{shipment.destination_city || shipment.destination_name || 'Город/склад не указан'}</p>
          <p className="mt-1 text-[11px] text-slate-400">КИЗов: {counts[shipment.id] ?? 0} · создан {displayDate(shipment.created_at)}</p>
        </button>)}
        {documentsReady && shipments.length === 0 && <p className="p-5 text-center text-xs text-slate-400">Создайте документ из поставки или из операций</p>}
      </div>

      <div className="min-w-0 space-y-4">
      {missingDocument ? <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="py-24 text-center text-sm text-slate-500">Документ удалён</p></div> : <>
      <div className={`rounded-2xl border p-5 shadow-sm ${selected ? documentCheckClass(documentCheckLevel(items), true) : 'border-slate-200 bg-white'}`}>
        {!selected ? <p className="py-24 text-center text-sm text-slate-400">Выберите документ слева</p> : <>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div><div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold text-slate-900">{shipmentTitle(selected)}</h3><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${documentStatus(selected).cls}`}>{documentStatus(selected).label}</span>{selected.teksher_process_description && <TeksherErrorMark text={selected.teksher_process_description} plaque />}</div><p className="mt-1 text-xs text-slate-500">КИЗов: {items.length} · операция Teksher: {selected.teksher_operation_id || 'ещё не создана'}</p></div>
            <div className="flex flex-wrap gap-2">{['rejected', 'cancelled'].includes(selected.status) && <button type="button" onClick={() => copyShipment()} disabled={loading} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40">Создать копию</button>}<button type="button" onClick={() => { setModal(true); if (items.some((item) => shownItemLevel(item) === 'unchecked')) void diagnose() }} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700">Список КИЗов и ошибки</button>{!selected.teksher_operation_id && <button type="button" onClick={() => void removeDraft()} disabled={loading} className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 disabled:opacity-40">Удалить</button>}</div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-500">Номер документа<input value={form.document_number ?? ''} onChange={(event) => setForm((current) => ({ ...current, document_number: event.target.value }))} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
            <label className="text-xs font-medium text-slate-500">Товарная группа<input value={form.product_group_name || form.product_group_alias || 'Группа не найдена'} readOnly className="mt-1 w-full rounded-lg border border-black bg-slate-50 px-3 py-2 text-sm text-slate-700" /></label>
            <label className="text-xs font-medium text-slate-500">Дата документа<input type="date" max={today} value={form.document_date ?? ''} onChange={(event) => { const value = event.target.value; if (value && value > today) return; setForm((current) => ({ ...current, document_date: value })) }} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
            <label className="text-xs font-medium text-slate-500">Дата отгрузки<input type="date" max={today} value={form.shipment_date ?? ''} onChange={(event) => { const value = event.target.value; if (value && value > today) return; setForm((current) => ({ ...current, shipment_date: value })) }} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
          </div>

          <div className="mt-4">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={useWbRecipient} disabled={Boolean(selected.teksher_operation_id)} onChange={(event) => {
                const checked = event.target.checked
                setUseWbRecipient(checked)
                setForm((current) => ({ ...current, ...(checked ? WB_RECIPIENT : { recipient_name: '', recipient_inn: '', recipient_kpp: '' }) }))
              }} className="h-4 w-4 rounded border-slate-300 accent-blue-600" />
              <span className="text-sm text-slate-600">Данные получателя</span>
            </label>
            <div className="mt-3 grid gap-4 sm:grid-cols-3">
              <label className="text-xs font-medium text-slate-500">Получатель<input value={form.recipient_name ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_name: event.target.value }))} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
              <label className="text-xs font-medium text-slate-500">ИНН<input value={form.recipient_inn ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_inn: event.target.value }))} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
              <label className="text-xs font-medium text-slate-500">КПП<input value={form.recipient_kpp ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_kpp: event.target.value }))} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-black px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
            </div>
          </div>
          <p className="mt-4 text-sm text-slate-600">КИЗов в этом документе: {items.length}</p>

          {DATE_GROUPS.has(String(form.product_group_alias)) && <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-semibold text-amber-800">Teksher требует даты по каждому GTIN этой группы</p><div className="mt-2 space-y-2">{gtins.map((gtin) => { const row = productsPayload.find((entry) => entry.gtin === gtin); return <div key={gtin} className="grid items-center gap-2 sm:grid-cols-[160px_1fr_1fr]"><span className="font-mono text-xs text-slate-700">{gtin}</span><input type="date" value={row?.productionDate ?? ''} onChange={(event) => setProductDate(gtin, 'productionDate', event.target.value)} className="rounded-lg border border-black px-2 py-1.5 text-xs" /><input type="date" value={row?.expirationDate ?? ''} onChange={(event) => setProductDate(gtin, 'expirationDate', event.target.value)} className="rounded-lg border border-black px-2 py-1.5 text-xs" /></div> })}</div></div>}

          {submitError && <p className="mt-4 rounded-xl bg-red-50 p-3 text-xs text-red-700">{submitError}</p>}
          {sendBlock && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">{sendBlock}</p>}
          <div className="mt-5 flex flex-wrap gap-2">
            {!selected.teksher_operation_id && <><button type="button" onClick={() => void save()} disabled={loading} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-40">Сохранить</button><button type="button" onClick={() => void diagnose()} disabled={loading || checking} className="rounded-xl border border-blue-200 px-4 py-2 text-sm font-medium text-blue-700 disabled:opacity-40">{checking ? 'Проверяем поштучно…' : 'Проверить все КИЗы'}</button>{form.movement_kind !== 'inside_russia' && <button type="button" onClick={() => void submit()} disabled={loading || Boolean(sendBlock)} title={sendBlock ?? undefined} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Подтвердить отправку</button>}</>}
            {selected.teksher_operation_id && ['WAITING', 'PROGRESS'].includes(String(selected.teksher_status).toUpperCase()) && <button type="button" onClick={() => void cancel()} disabled={loading} className="rounded-xl border border-red-200 px-4 py-2 text-sm font-medium text-red-600 disabled:opacity-40">Запросить отмену</button>}
          </div>

          {events.length > 0 && <details className="mt-5 rounded-xl border border-slate-100 p-3"><summary className="cursor-pointer text-xs font-semibold text-slate-600">Неизменяемая история ({events.length})</summary><div className="mt-3 space-y-2">{events.map((event) => <div key={String(event.id)} className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500"><span>{String(event.event_type)} · {String(event.old_status ?? '—')} → {String(event.new_status ?? '—')}</span><span>{new Date(String(event.created_at)).toLocaleString('ru-RU')}</span></div>)}</div></details>}
        </>}
      </div>
      {selected && (
        <div className="rounded-2xl border border-violet-100 bg-violet-50/50 p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-sm font-semibold text-violet-900">СПОТ — разрешение на автомобильный ввоз</p><p className="mt-1 max-w-3xl text-xs leading-relaxed text-violet-800">Для WB удобный основной путь — оформить QR прямо в поставке WB: сервис передаст ДОПП в ФНС. Здесь ELESTET хранит точные данные, статус и ссылку на готовый QR. Это отдельный процесс от Teksher.</p></div><a href="https://seller.wildberries.ru/instructions/ru/kg/material/how-to-create-a-spot-qr-code-through-wb-kg" target="_blank" rel="noreferrer" className="text-xs font-semibold text-violet-700 underline">Инструкция WB ↗</a></div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <label className="text-xs font-medium text-slate-500">Где оформляется<select value={form.spot_channel ?? 'wb'} onChange={(event) => setForm((current) => ({ ...current, spot_channel: event.target.value as Shipment['spot_channel'] }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900"><option value="wb">Через Wildberries</option><option value="cargo">Оформляет карго</option><option value="direct">Напрямую в ФНС / через ЭДО</option></select></label>
            <label className="text-xs font-medium text-slate-500">Статус СПОТ<select value={form.spot_status ?? 'not_started'} onChange={(event) => setForm((current) => ({ ...current, spot_status: event.target.value as Shipment['spot_status'] }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900">{SPOT_STATUS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="text-xs font-medium text-slate-500">Страна перевозчика<input value={form.carrier_country ?? 'Кыргызстан'} onChange={(event) => setForm((current) => ({ ...current, carrier_country: event.target.value }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">Юридическое название перевозчика<input value={form.carrier_legal_name ?? ''} onChange={(event) => setForm((current) => ({ ...current, carrier_legal_name: event.target.value }))} placeholder="ОсОО / ИП" className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">Налоговый номер перевозчика<input value={form.carrier_tax_id ?? ''} onChange={(event) => setForm((current) => ({ ...current, carrier_tax_id: event.target.value }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">Госномер автомобиля<input value={form.vehicle_number ?? ''} onChange={(event) => setForm((current) => ({ ...current, vehicle_number: event.target.value }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm uppercase text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">Госномер прицепа (необязательно)<input value={form.trailer_number ?? ''} onChange={(event) => setForm((current) => ({ ...current, trailer_number: event.target.value }))} className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm uppercase text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500 sm:col-span-2">Ссылка на сохранённый PDF / QR<input value={form.spot_qr_file_url ?? ''} onChange={(event) => setForm((current) => ({ ...current, spot_qr_file_url: event.target.value }))} placeholder="https://…" className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500 sm:col-span-2 xl:col-span-3">Номера ДТ для товаров, произведённых вне ЕАЭС<textarea value={(form.customs_declaration_numbers ?? []).join('\n')} onChange={(event) => setForm((current) => ({ ...current, customs_declaration_numbers: event.target.value.split('\n') }))} rows={2} placeholder="Один номер на строку; для товара производства ЕАЭС оставьте пустым" className="mt-1 w-full rounded-lg border border-violet-100 bg-white px-3 py-2 text-sm text-slate-900" /></label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3"><button type="button" onClick={() => void saveSpot()} disabled={loading} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Сохранить СПОТ</button><p className="text-[11px] text-violet-700">Все поля перевозчика, кроме прицепа, обязательны в форме WB. Отдельный QR нужен для каждой поставки.</p></div>
        </div>
      )}
      </>}
      </div>
    </div>
    {modal && selected && <DiagnosticModal shipment={selected} items={items} loading={checking} onClose={() => setModal(false)} />}
    <Modal
      open={pickerOpen}
      tall
      fill
      title={sourceType === 'operations' ? 'Операции' : sourceType === 'fbo' ? 'Поставка FBO' : 'Поставка FBS'}
      onClose={() => setPickerOpen(false)}
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setPickerOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
          <button type="button" onClick={() => { setPickerOpen(false); void createShipment() }} disabled={loading || (sourceType === 'operations' ? operationIds.length === 0 : !sourceId)} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40">Создать документ (черновик)</button>
        </div>
      )}
    >
      <div className="flex min-h-0 flex-1">
        {sourceType === 'operations' && (
          <div className="flex w-[24%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
            <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Фильтр</label>
            <div className="mt-2 flex min-h-0 flex-1 flex-col gap-3">
              <div className="flex min-h-0 flex-1 flex-col">
                <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Статус</label>
                <div className="mt-1 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                  {TEKSHER_TYPE_FILTERS.map((entry) => (
                    <button
                      key={entry.value}
                      type="button"
                      onClick={() => setOperationTypeFilterIds((current) => current.includes(entry.value) ? current.filter((id) => id !== entry.value) : [...current, entry.value])}
                      className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 ${operationTypeFilterIds.includes(entry.value) ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}
                    >
                      {entry.label} · {operationTypeCounts[entry.value] ?? 0}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex min-h-0 flex-1 flex-col">
                <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Документы</label>
                <div className="mt-1 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                  <button
                    type="button"
                    onClick={() => setDocumentFilter((current) => current === 'all' ? 'open' : 'all')}
                    className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm ${documentFilter === 'all' ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}
                  >
                    Всё · {documentAllCount}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDocumentFilter((current) => current === 'created' ? 'open' : 'created')}
                    className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 ${documentFilter === 'created' ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}
                  >
                    Документ создан · {documentCreatedCount}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        <div className="flex w-[40%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
          <div className="flex min-h-0 flex-1 flex-col">
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">{sourceType === 'operations' ? `Результат: ${visibleOperations.length}` : 'Поиск'}</label>
            <input
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              placeholder="Поиск"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400"
            />
            <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                {sourceType === 'operations' && <>
                  {!operationsReady && <p className="px-3 py-2 text-sm text-slate-400">Список операций появится после обновления базы.</p>}
                  {operationsReady && visibleOperations.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">{printOperations.length === 0 ? 'Нет выполненных операций «Нанесение» и нет кодов в статусе «Нанесен».' : 'Ничего не найдено'}</p>}
                  {visibleOperations.map((operation) => {
                    const gtins = operationGtinList(operation)
                    return (
                    <button key={operation.operation_id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setOperationIds((current) => current.includes(operation.operation_id) ? current : [...current, operation.operation_id])} className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-50">
                      <PickerPhotos gtins={gtins} faces={linkFaces} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-800">{operation.product_group_name || operation.extension || 'Группа не найдена'}</span>
                        <span className="block truncate text-xs text-slate-400"><span className="font-semibold text-slate-800">{teksherTypeLabel(operation.operation_type)}</span> · <span className="font-semibold text-slate-800">{operation.code_count} КИЗ</span>{operation.created_at ? <> · <span className="font-semibold text-slate-800">{displayDate(operation.created_at)}</span></> : null}</span>
                        <span className="block truncate font-mono text-[10px] text-slate-400">{operation.operation_id}</span>
                        <PickerGtinLines gtins={gtins} />
                      </span>
                    </button>
                    )
                  })}
                </>}
                {sourceType === 'fbo' && <>
                  {visibleFbo.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">{fboSources.length === 0 ? 'Нет поставок FBO.' : 'Ничего не найдено'}</p>}
                  {visibleFbo.map((row) => {
                    const gtins = fboGtinMap[row.id] ?? []
                    return (
                    <button key={row.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setSourceId(row.id)} className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-50">
                      <PickerPhotos gtins={gtins} faces={linkFaces} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-800">Партия {row.batch_short_id ?? row.batch_name} · поставка {row.supply_number}</span>
                        <span className="block truncate text-xs text-slate-400">{row.warehouse_name} · WB {row.wb_supply_id || 'ID не привязан'}</span>
                        <PickerGtinLines gtins={gtins} />
                      </span>
                    </button>
                    )
                  })}
                </>}
                {sourceType === 'fbs' && <>
                  {visibleFbs.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">{fbsSources.length === 0 ? 'Нет поставок FBS.' : 'Ничего не найдено'}</p>}
                  {visibleFbs.map((row) => {
                    const gtins = fbsGtinMap[row.wb_supply_id] ?? []
                    return (
                    <button key={row.wb_supply_id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setSourceId(row.wb_supply_id)} className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-50">
                      <PickerPhotos gtins={gtins} faces={linkFaces} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-800">{row.wb_supply_id}</span>
                        <span className="block truncate text-xs text-slate-400">{row.name || 'без названия'} · {row.destination_name || 'склад не указан'} · {row.done ? 'закрыта' : 'открыта'}</span>
                        <PickerGtinLines gtins={gtins} />
                      </span>
                    </button>
                    )
                  })}
                </>}
              </div>
          </div>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
          {sourceType === 'operations' && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Выбрано: {selectedOperations.length}</p>}
          {sourceType === 'operations' && selectedOperations.length === 0 && <p className="text-sm text-slate-400">Выбранные операции появятся здесь</p>}
          {sourceType !== 'operations' && !sourceId && <p className="text-sm text-slate-400">Выбранная поставка появится здесь</p>}
          <div className="space-y-3">
            {sourceType === 'operations' && selectedOperations.map((operation) => {
              const gtins = operationGtinList(operation)
              return (
              <section key={operation.operation_id} className="rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start gap-3">
                  <PickerPhotos gtins={gtins} faces={linkFaces} large />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">{operation.product_group_name || operation.extension || 'Группа не найдена'}</p>
                    <p className="truncate text-xs text-slate-400"><span className="font-semibold text-slate-800">{operation.code_count} КИЗ</span>{operation.created_at ? <> · <span className="font-semibold text-slate-800">{displayDate(operation.created_at)}</span></> : null}</p>
                    <p className="truncate font-mono text-[10px] text-slate-400">{operation.operation_id}</p>
                    <PickerGtinLines gtins={gtins} />
                  </div>
                  <button type="button" aria-label="Убрать операцию" onClick={() => setOperationIds((current) => current.filter((id) => id !== operation.operation_id))} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                  </button>
                </div>
              </section>
              )
            })}
            {sourceType === 'fbo' && selectedFbo && (
              <section className="rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start gap-3">
                  <PickerPhotos gtins={fboGtinMap[selectedFbo.id] ?? []} faces={linkFaces} large />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">Партия {selectedFbo.batch_short_id ?? selectedFbo.batch_name} · поставка {selectedFbo.supply_number}</p>
                    <p className="truncate text-xs text-slate-400">{selectedFbo.warehouse_name} · WB {selectedFbo.wb_supply_id || 'ID не привязан'}</p>
                    <PickerGtinLines gtins={fboGtinMap[selectedFbo.id] ?? []} />
                  </div>
                  <button type="button" aria-label="Убрать поставку" onClick={() => setSourceId('')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                  </button>
                </div>
              </section>
            )}
            {sourceType === 'fbs' && selectedFbs && (
              <section className="rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start gap-3">
                  <PickerPhotos gtins={fbsGtinMap[selectedFbs.wb_supply_id] ?? []} faces={linkFaces} large />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">{selectedFbs.wb_supply_id}</p>
                    <p className="truncate text-xs text-slate-400">{selectedFbs.name || 'без названия'} · {selectedFbs.destination_name || 'склад не указан'} · {selectedFbs.done ? 'закрыта' : 'открыта'}</p>
                    <PickerGtinLines gtins={fbsGtinMap[selectedFbs.wb_supply_id] ?? []} />
                  </div>
                  <button type="button" aria-label="Убрать поставку" onClick={() => setSourceId('')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </Modal>
    {reviewIds.length > 0 && selected && reviewIds.includes(selected.id) && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-base font-semibold text-slate-900">Черновик {reviewIds.indexOf(selected.id) + 1} из {reviewIds.length}</p>
            <p className="mt-1 text-sm text-slate-500">{shipmentTitle(selected)}. В Teksher документ ещё не отправлен.</p>
          </div>
          <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${documentStatus(selected).cls}`}>{documentStatus(selected).label}</span>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-xs font-medium text-slate-500">Номер документа<input value={form.document_number ?? ''} onChange={(event) => setForm((current) => ({ ...current, document_number: event.target.value }))} disabled={Boolean(selected.teksher_operation_id)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" /></label>
          <label className="text-xs font-medium text-slate-500">Товарная группа<input value={form.product_group_name || form.product_group_alias || 'Группа не найдена'} readOnly className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700" /></label>
          <label className="text-xs font-medium text-slate-500">Дата документа<input type="date" max={today} value={form.document_date ?? ''} onChange={(event) => { const value = event.target.value; if (value && value > today) return; setForm((current) => ({ ...current, document_date: value })) }} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
          <label className="text-xs font-medium text-slate-500">Дата отгрузки<input type="date" max={today} value={form.shipment_date ?? ''} onChange={(event) => { const value = event.target.value; if (value && value > today) return; setForm((current) => ({ ...current, shipment_date: value })) }} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
        </div>
        <div className="mt-4">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={useWbRecipient} onChange={(event) => {
              const checked = event.target.checked
              setUseWbRecipient(checked)
              setForm((current) => ({ ...current, ...(checked ? WB_RECIPIENT : { recipient_name: '', recipient_inn: '', recipient_kpp: '' }) }))
            }} className="h-4 w-4 rounded border-slate-300 accent-blue-600" />
            <span className="text-sm text-slate-600">Данные получателя</span>
          </label>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <label className="text-xs font-medium text-slate-500">Получатель<input value={form.recipient_name ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_name: event.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">ИНН<input value={form.recipient_inn ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_inn: event.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
            <label className="text-xs font-medium text-slate-500">КПП<input value={form.recipient_kpp ?? ''} onChange={(event) => setForm((current) => ({ ...current, recipient_kpp: event.target.value }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
          </div>
        </div>
        <p className="mt-4 text-sm text-slate-600">КИЗов в этом документе: {items.length}</p>
        {reviewBlock && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">{reviewBlock}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={leaveReview} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700">Оставить черновиком</button>
          <button type="button" onClick={() => void save()} disabled={loading} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-40">Сохранить</button>
          <button type="button" onClick={() => void confirmReview()} disabled={loading || Boolean(reviewBlock)} title={reviewBlock ?? undefined} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Подтвердить отправку</button>
        </div>
      </div>
    </div>}
  </div>
}
