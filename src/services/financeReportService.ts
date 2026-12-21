import { supabase } from '../lib/supabase'
import { kizPhotoUrl } from './kizLinkService'

export interface FinanceMoneyLine {
  retail: string
  for_pay: string
  delivery: string
  storage: string
  acceptance: string
  deduction: string
  penalty: string
  additional: string
  cashback: string
  loyalty_fee: string
  bank: string
}

export interface FinanceDocumentCheck {
  found: boolean
  report_id?: string
  rows_complete?: boolean
  row_count?: number
  currency?: string | null
  seller?: string | null
  period_from?: string | null
  period_to?: string | null
  created?: string | null
  report_type?: string | null
  payment_schedule?: string | null
  cashback_discount?: string | null
  retail_before_spp?: string | null
  return_before_spp?: string | null
  acquiring_cents?: string | null
  sale_qty?: string | null
  header_formula?: string | null
  header?: FinanceMoneyLine
  detail?: FinanceMoneyLine
  diff?: FinanceMoneyLine
}

interface FinanceResponse {
  ok?: boolean
  error?: string
  retry?: boolean
  wait_seconds?: number
  done?: boolean
  report_ids?: string[]
  check?: FinanceDocumentCheck
  checks?: FinanceDocumentCheck[]
}

const invoke = async (body: Record<string, unknown>) => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  const { data, error } = await supabase.functions.invoke<FinanceResponse>('wb-finance-report', { body })
  if (error) {
    const context = error as { context?: Response; message?: string }
    if (context.context) {
      const payload = await context.context.json().catch(() => null) as FinanceResponse | null
      if (payload?.error) return payload
    }
    throw new Error(context.message || 'Не удалось вызвать забор отчёта')
  }
  return data ?? { error: 'Пустой ответ' }
}

export const financeReportStatus = (accountId: string, storeId: string, reportId: string, dateFrom: string, dateTo: string) =>
  invoke({ action: 'status', account_id: accountId, store_id: storeId, report_id: reportId, date_from: dateFrom, date_to: dateTo })

export const financeReportList = async (storeId: string, reportId: string, dateFrom: string, dateTo: string) => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  const db = supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          range: (from: number, to: number) => Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>
        }
      }
    }
  }
  const rows: Record<string, unknown>[] = []
  for (let from = 0; ; from += 1000) {
    const page = await db.from('wb_finance_documents').select('report_id, rows_complete, row_count, raw').eq('store_id', storeId).range(from, from + 999)
    if (page.error) throw new Error(page.error.message)
    const list = page.data ?? []
    rows.push(...list)
    if (list.length < 1000) break
  }
  return rows.flatMap((row) => {
    const raw = row.raw && typeof row.raw === 'object' ? row.raw as Record<string, unknown> : {}
    const id = String(row.report_id ?? '')
    const from = String(raw.dateFrom ?? '').slice(0, 10)
    const to = String(raw.dateTo ?? '').slice(0, 10)
    if (reportId) {
      if (id !== reportId) return []
    } else if (!from || !to || from > dateTo || to < dateFrom) return []
    const text = (value: unknown) => value == null || value === '' ? null : String(value)
    return [{
      found: true,
      report_id: id,
      rows_complete: row.rows_complete === true,
      row_count: Number(row.row_count ?? 0),
      currency: text(raw.currency),
      seller: text(raw.sellerFinanceName),
      period_from: text(raw.dateFrom),
      period_to: text(raw.dateTo),
      created: text(raw.createDate),
      report_type: text(raw.reportType),
      payment_schedule: text(raw.paymentSchedule),
    } satisfies FinanceDocumentCheck]
  })
}

export const financeReportHeader = (accountId: string, storeId: string, reportId: string, dateFrom: string, dateTo: string) =>
  invoke({ action: 'header', account_id: accountId, store_id: storeId, report_id: reportId, date_from: dateFrom, date_to: dateTo })

export const financeReportRows = (accountId: string, storeId: string, reportId: string, dateFrom: string, dateTo: string, reportIds: string[] = []) =>
  invoke({ action: 'rows', account_id: accountId, store_id: storeId, report_id: reportId, date_from: dateFrom, date_to: dateTo, report_ids: reportIds })

export type FinanceSheetKind = 'article' | 'barcode' | 'detail'

export interface FinanceSaleLine {
  size?: string | null
  price?: string | number | null
}

export interface FinanceCompensationLine {
  size?: string | null
  qty?: string | number | null
  cents?: string | number | null
}

export interface FinancePenaltyLine {
  reason?: string | null
  cents?: string | number | null
}

export interface FinanceCostLine {
  qty?: string | number | null
  cents?: string | number | null
  layer?: string | null
}

export interface FinanceSheetRow {
  article?: string
  title?: string
  nm_id?: string
  barcode?: string | null
  tech_size?: string | null
  sold_qty?: string
  return_qty?: string
  compensation_qty?: string
  compensation_cents?: string
  compensation_lines?: FinanceCompensationLine[] | null
  sale_lines?: FinanceSaleLine[] | null
  net_qty?: string
  retail_cents?: string
  for_pay_cents?: string
  logistics_cents?: string
  logistics_from_cents?: string | null
  logistics_to_cents?: string | null
  logistics_from_qty?: string | null
  logistics_to_qty?: string | null
  logistics_sum_cents?: string | null
  logistics_sum_qty?: string | null
  logistics_sum_rate?: string | null
  acquiring_cents?: string | null
  acquiring_rate?: string | null
  commission_cents?: string | null
  commission_rate?: string | null
  after_logistics_cents?: string
  cost_cents?: string | null
  cost_lines?: FinanceCostLine[] | null
  unit_cost_cents?: string | null
  profit_cents?: string | null
  profit_per_cents?: string | null
  logistics_per_cents?: string | null
  sold_amount_cents?: string | null
  return_amount_cents?: string | null
  penalty_cents?: string | null
  penalty_lines?: FinancePenaltyLine[] | null
  buyout_pct?: string | null
  delivery_qty?: string | null
  ad_cents?: string | null
  ad_summary_cents?: string | null
  net_profit_cents?: string | null
  sale_dt?: string
  doc_type?: string
  operation?: string
  quantity?: string
  storage_cents?: string
  storage_only?: boolean
  acceptance_cents?: string
  deduction_cents?: string
  supply_id?: string
}

const sheetRpc = () => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  return supabase as unknown as {
    rpc: (name: string, args: Record<string, string | number>) => Promise<{ data: unknown; error: { message: string } | null }>
  }
}

export const DETAIL_PAGE_SIZE = 100

export const financeReportSheet = async (storeId: string, reportId: string, sheet: FinanceSheetKind) => {
  const { data, error } = await sheetRpc().rpc('wb_finance_report_sheet', {
    p_store_id: storeId,
    p_report_id: reportId,
    p_sheet: sheet,
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as FinanceSheetRow[]
}

export const financeReportDetail = async (storeId: string, reportId: string, offset: number) => {
  const { data, error } = await sheetRpc().rpc('wb_finance_report_sheet', {
    p_store_id: storeId,
    p_report_id: reportId,
    p_sheet: 'detail',
    p_limit: DETAIL_PAGE_SIZE,
    p_offset: offset,
  })
  if (error) throw new Error(error.message)
  const payload = (data ?? {}) as { rows?: FinanceSheetRow[]; total?: number | string }
  return { rows: payload.rows ?? [], total: Number(payload.total ?? 0) }
}

export const financeStorageDays = async (storeId: string, reportId: string) => {
  const { data, error } = await sheetRpc().rpc('wb_finance_storage_days', {
    p_store_id: storeId,
    p_report_id: reportId,
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as FinanceStorageDay[]
}

export const financeReportDeductions = async (storeId: string, reportId: string) => {
  const { data, error } = await sheetRpc().rpc('wb_finance_report_deductions', {
    p_store_id: storeId,
    p_report_id: reportId,
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as { label: string; cents: string }[]
}

export const financeAdvertByArticle = async (storeId: string, dateFrom: string, dateTo: string) => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  const { data, error } = await supabase.functions.invoke<{ rows?: { nm_id: string; sum_cents: string }[]; unsplit_cents?: string; error?: string }>('wb-advert', {
    body: { action: 'nm_spend', store_id: storeId, date_from: dateFrom, date_to: dateTo },
  })
  if (error) throw new Error(error.message)
  if (data?.error) throw new Error(data.error === 'no_adv_permission' ? 'У ключа нет доступа к продвижению' : data.error)
  return { rows: data?.rows ?? [], unsplitCents: data?.unsplit_cents ?? '0' }
}

type AdsChain = {
  eq: (column: string, value: string) => AdsChain
  maybeSingle: () => Promise<{ data: { unsplit_cents?: string | number | null } | null; error: { message: string } | null }>
  not: (column: string, op: string, value: string) => Promise<{ error: { message: string } | null }>
} & Promise<{ data: { report_id?: string; nm_id?: string | number; ad_cents?: string | number }[] | null; error: { message: string } | null }>

type AdsTable = {
  from: (table: string) => {
    select: (columns: string) => AdsChain
    upsert: (values: unknown[] | unknown, options: { onConflict: string }) => Promise<{ error: { message: string } | null }>
    delete: () => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => {
          not: (column: string, op: string, value: string) => Promise<{ error: { message: string } | null }>
        } & Promise<{ error: { message: string } | null }>
      }
    }
  }
}

const adsTable = () => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  return supabase as unknown as AdsTable
}

export const financeSavedAdReports = async (storeId: string) => {
  const { data, error } = await adsTable().from('wb_finance_report_ad_fetches').select('report_id').eq('store_id', storeId) as {
    data: { report_id?: string }[] | null
    error: { message: string } | null
  }
  if (error) throw new Error(error.message)
  return (data ?? []).map((row) => row.report_id ?? '').filter(Boolean)
}

export const financeLoadReportAds = async (storeId: string, reportId: string) => {
  const header = await adsTable().from('wb_finance_report_ad_fetches').select('unsplit_cents').eq('store_id', storeId).eq('report_id', reportId).maybeSingle()
  if (header.error) throw new Error(header.error.message)
  if (!header.data) return null
  const rows = await adsTable().from('wb_finance_report_ads').select('nm_id, ad_cents').eq('store_id', storeId).eq('report_id', reportId) as {
    data: { nm_id?: string | number; ad_cents?: string | number }[] | null
    error: { message: string } | null
  }
  if (rows.error) throw new Error(rows.error.message)
  return {
    rows: (rows.data ?? []).map((row) => ({ nm_id: String(row.nm_id ?? ''), sum_cents: String(row.ad_cents ?? '0') })),
    unsplitCents: String(header.data.unsplit_cents ?? '0'),
  }
}

export const financeSaveReportAds = async (storeId: string, reportId: string, dateFrom: string, dateTo: string) => {
  const result = await financeAdvertByArticle(storeId, dateFrom, dateTo)
  const table = adsTable()
  const rows = result.rows.filter((row) => row.nm_id).map((row) => ({
    store_id: storeId,
    report_id: reportId,
    nm_id: row.nm_id,
    ad_cents: row.sum_cents,
  }))
  if (rows.length) {
    const saved = await table.from('wb_finance_report_ads').upsert(rows, { onConflict: 'store_id,report_id,nm_id' })
    if (saved.error) throw new Error(saved.error.message)
    const removed = await table.from('wb_finance_report_ads').delete().eq('store_id', storeId).eq('report_id', reportId).not('nm_id', 'in', `(${rows.map((row) => row.nm_id).join(',')})`)
    if (removed.error) throw new Error(removed.error.message)
  } else {
    const removed = await table.from('wb_finance_report_ads').delete().eq('store_id', storeId).eq('report_id', reportId)
    if (removed.error) throw new Error(removed.error.message)
  }
  const header = await table.from('wb_finance_report_ad_fetches').upsert({
    store_id: storeId,
    report_id: reportId,
    date_from: dateFrom.slice(0, 10),
    date_to: dateTo.slice(0, 10),
    unsplit_cents: result.unsplitCents,
    fetched_at: new Date().toISOString(),
  }, { onConflict: 'store_id,report_id' })
  if (header.error) throw new Error(header.error.message)
  return result
}

export type FinanceSummaryAdResult = {
  rows: { nm_id: string; sum_cents: string }[]
  unsplitCents: string
  chargedCents: string
  documentCents: string
  dateFrom: string
  dateTo: string
}

export const financeSummaryAdvertByArticle = async (storeId: string, dateFrom: string, dateTo: string, updNums: string[]) => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  const { data, error } = await supabase.functions.invoke<{
    rows?: { nm_id: string; sum_cents: string }[]
    unsplit_cents?: string
    charged_cents?: string
    date_from?: string
    date_to?: string
    error?: string
  }>('wb-advert', {
    body: { action: 'summary_spend', store_id: storeId, date_from: dateFrom, date_to: dateTo, upd_nums: updNums },
  })
  if (error) throw new Error(error.message)
  if (data?.error) throw new Error(data.error === 'no_adv_permission' ? 'У ключа нет доступа к продвижению' : data.error)
  return {
    rows: data?.rows ?? [],
    unsplitCents: data?.unsplit_cents ?? '0',
    chargedCents: data?.charged_cents ?? '0',
    dateFrom: data?.date_from ?? dateFrom,
    dateTo: data?.date_to ?? dateTo,
  }
}

export const financeLoadReportSummaryAds = async (storeId: string, reportId: string): Promise<FinanceSummaryAdResult | null> => {
  const header = await adsTable().from('wb_finance_report_summary_ad_fetches').select('date_from, date_to, document_cents, charged_cents, unsplit_cents').eq('store_id', storeId).eq('report_id', reportId).maybeSingle() as {
    data: { date_from?: string; date_to?: string; document_cents?: string | number | null; charged_cents?: string | number | null; unsplit_cents?: string | number | null } | null
    error: { message: string } | null
  }
  if (header.error) throw new Error(header.error.message)
  if (!header.data) return null
  const rows = await adsTable().from('wb_finance_report_summary_ads').select('nm_id, ad_cents').eq('store_id', storeId).eq('report_id', reportId) as {
    data: { nm_id?: string | number; ad_cents?: string | number }[] | null
    error: { message: string } | null
  }
  if (rows.error) throw new Error(rows.error.message)
  return {
    rows: (rows.data ?? []).map((row) => ({ nm_id: String(row.nm_id ?? ''), sum_cents: String(row.ad_cents ?? '0') })),
    unsplitCents: String(header.data.unsplit_cents ?? '0'),
    chargedCents: String(header.data.charged_cents ?? '0'),
    documentCents: String(header.data.document_cents ?? '0'),
    dateFrom: String(header.data.date_from ?? ''),
    dateTo: String(header.data.date_to ?? ''),
  }
}

export const financeSaveReportSummaryAds = async (
  storeId: string,
  reportId: string,
  result: { rows: { nm_id: string; sum_cents: string }[]; unsplitCents: string; chargedCents: string; dateFrom: string; dateTo: string },
  documentCents: string,
) => {
  const table = adsTable()
  const rows = result.rows.filter((row) => row.nm_id).map((row) => ({
    store_id: storeId,
    report_id: reportId,
    nm_id: row.nm_id,
    ad_cents: row.sum_cents,
  }))
  if (rows.length) {
    const saved = await table.from('wb_finance_report_summary_ads').upsert(rows, { onConflict: 'store_id,report_id,nm_id' })
    if (saved.error) throw new Error(saved.error.message)
    const removed = await table.from('wb_finance_report_summary_ads').delete().eq('store_id', storeId).eq('report_id', reportId).not('nm_id', 'in', `(${rows.map((row) => row.nm_id).join(',')})`)
    if (removed.error) throw new Error(removed.error.message)
  } else {
    const removed = await table.from('wb_finance_report_summary_ads').delete().eq('store_id', storeId).eq('report_id', reportId)
    if (removed.error) throw new Error(removed.error.message)
  }
  const header = await table.from('wb_finance_report_summary_ad_fetches').upsert({
    store_id: storeId,
    report_id: reportId,
    date_from: result.dateFrom.slice(0, 10),
    date_to: result.dateTo.slice(0, 10),
    document_cents: documentCents,
    charged_cents: result.chargedCents,
    unsplit_cents: result.unsplitCents,
    fetched_at: new Date().toISOString(),
  }, { onConflict: 'store_id,report_id' })
  if (header.error) throw new Error(header.error.message)
}

export type FinanceStorageWeight = { nm_id: string; barcode: string; weight: string; date?: string }
export type FinanceStorageDay = { date: string; cents: string }

type StorageResult = { data: Record<string, unknown>[] | null; error: { message: string } | null }

type StorageFilter = {
  eq: (column: string, value: string) => StorageFilter
  gte: (column: string, value: string) => StorageFilter
  lte: (column: string, value: string) => StorageFilter
  range: (from: number, to: number) => Promise<StorageResult>
} & Promise<StorageResult>

const storageDb = () => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  return supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => StorageFilter
      upsert: (values: unknown[] | unknown, options: { onConflict: string }) => Promise<{ error: { message: string } | null }>
      delete: () => StorageFilter
    }
  }
}

export const eachStorageDate = (dateFrom: string, dateTo: string) => {
  const dates: string[] = []
  let cursor = dateFrom.slice(0, 10)
  const end = dateTo.slice(0, 10)
  while (cursor && cursor <= end && dates.length < 400) {
    dates.push(cursor)
    const [year, month, day] = cursor.split('-').map(Number)
    cursor = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
  }
  return dates
}

export const paidStorageCovers = (dates: string[], dateFrom: string, dateTo: string) => {
  if (!dateFrom || !dateTo) return false
  const have = new Set(dates)
  return eachStorageDate(dateFrom, dateTo).every((date) => have.has(date))
}

export const paidStorageDates = async (storeId: string) => {
  const db = storageDb()
  const dates: string[] = []
  for (let from = 0; ; from += 1000) {
    const page = await db.from('wb_paid_storage_days').select('storage_date').eq('store_id', storeId).range(from, from + 999)
    if (page.error) throw new Error(page.error.message)
    const list = page.data ?? []
    list.forEach((row) => {
      const date = String(row.storage_date ?? '').slice(0, 10)
      if (date) dates.push(date)
    })
    if (list.length < 1000) break
  }
  return dates
}

export const loadPaidStorage = async (storeId: string, dateFrom: string, dateTo: string) => {
  const db = storageDb()
  const covered = await db.from('wb_paid_storage_days').select('storage_date').eq('store_id', storeId).gte('storage_date', dateFrom.slice(0, 10)).lte('storage_date', dateTo.slice(0, 10))
  if (covered.error) throw new Error(covered.error.message)
  const have = new Set((covered.data ?? []).map((row) => String(row.storage_date ?? '').slice(0, 10)))
  if (!eachStorageDate(dateFrom, dateTo).every((date) => have.has(date))) return null
  const rows: FinanceStorageWeight[] = []
  for (let from = 0; ; from += 1000) {
    const page = await db.from('wb_paid_storage').select('nm_id,barcode,weight,storage_date').eq('store_id', storeId).gte('storage_date', dateFrom.slice(0, 10)).lte('storage_date', dateTo.slice(0, 10)).range(from, from + 999)
    if (page.error) throw new Error(page.error.message)
    const list = page.data ?? []
    list.forEach((row) => rows.push({
      nm_id: String(row.nm_id ?? ''),
      barcode: String(row.barcode ?? ''),
      weight: String(row.weight ?? '0'),
      date: row.storage_date ? String(row.storage_date).slice(0, 10) : undefined,
    }))
    if (list.length < 1000) break
  }
  return rows
}

export const financeFetchPaidStorage = async (storeId: string, dateFrom: string, dateTo: string, taskId = '') => {
  if (!supabase) throw new Error('База не настроена. Обновите страницу.')
  const { data, error } = await supabase.functions.invoke<{
    status?: string
    task_id?: string
    rows?: FinanceStorageWeight[]
    error?: string
  }>('wb-paid-storage', {
    body: { store_id: storeId, date_from: dateFrom, date_to: dateTo, task_id: taskId },
  })
  if (error) {
    let message = error.message
    try {
      const body = await (error as { context?: { json?: () => Promise<{ error?: string }> } }).context?.json?.()
      if (body?.error) message = body.error
    } catch { /* ответ без JSON */ }
    throw new Error(message)
  }
  if (data?.error) throw new Error(data.error)
  if (data?.status === 'done') return { status: 'done' as const, rows: data.rows ?? [] }
  if (data?.status === 'processing' && data.task_id) return { status: 'processing' as const, taskId: data.task_id }
  throw new Error('Отчёт хранения не получен')
}

export const savePaidStorage = async (storeId: string, dateFrom: string, dateTo: string, rows: FinanceStorageWeight[]) => {
  const db = storageDb()
  const from = dateFrom.slice(0, 10)
  const to = dateTo.slice(0, 10)
  const removed = await db.from('wb_paid_storage').delete().eq('store_id', storeId).gte('storage_date', from).lte('storage_date', to)
  if (removed.error) throw new Error(removed.error.message)
  const accepted = rows.filter((row) => row.nm_id && row.date && row.date >= from && row.date <= to)
  for (let index = 0; index < accepted.length; index += 400) {
    const chunk = accepted.slice(index, index + 400).map((row) => ({
      store_id: storeId,
      storage_date: row.date,
      nm_id: row.nm_id,
      barcode: row.barcode,
      weight: row.weight,
    }))
    const saved = await db.from('wb_paid_storage').upsert(chunk, { onConflict: 'store_id,storage_date,nm_id,barcode' })
    if (saved.error) throw new Error(saved.error.message)
  }
  const fetchedAt = new Date().toISOString()
  const days = eachStorageDate(from, to).map((date) => ({ store_id: storeId, storage_date: date, fetched_at: fetchedAt }))
  if (days.length) {
    const marked = await db.from('wb_paid_storage_days').upsert(days, { onConflict: 'store_id,storage_date' })
    if (marked.error) throw new Error(marked.error.message)
  }
}

export type FinanceCatalogItem = { name: string; vendor: string; barcodes: string[]; brand: string; subject: string }

const textList = (value: unknown) => Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter((item) => item && item !== '—') : []

export const financeProductPhotos = async (storeId: string) => {
  const empty = { photos: {} as Record<string, string>, catalog: {} as Record<string, FinanceCatalogItem> }
  if (!supabase) return empty
  const { data, error } = await supabase.from('products').select('nm_id,name,vendor_code,brand,category,barcodes,photos,sizes').eq('store_id', storeId)
  if (error) throw new Error(error.message)
  const photos: Record<string, string> = {}
  const catalog: Record<string, FinanceCatalogItem> = {}
  for (const row of data ?? []) {
    if (row.nm_id == null) continue
    const nm = String(row.nm_id)
    const url = kizPhotoUrl(row.photos)
    if (url) photos[nm] = url
    const barcodes = new Set(textList(row.barcodes))
    const sizes = Array.isArray(row.sizes) ? row.sizes as Array<{ skus?: unknown }> : []
    sizes.forEach((size) => textList(size?.skus).forEach((sku) => barcodes.add(sku)))
    catalog[nm] = { name: row.name ?? '', vendor: row.vendor_code ?? '', barcodes: [...barcodes], brand: row.brand ?? '', subject: row.category ?? '' }
  }
  return { photos, catalog }
}
