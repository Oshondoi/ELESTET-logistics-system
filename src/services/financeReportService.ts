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

export const financeReportHeader = (accountId: string, storeId: string, reportId: string, dateFrom: string, dateTo: string) =>
  invoke({ action: 'header', account_id: accountId, store_id: storeId, report_id: reportId, date_from: dateFrom, date_to: dateTo })

export const financeReportRows = (accountId: string, storeId: string, reportId: string, dateFrom: string, dateTo: string, reportIds: string[] = []) =>
  invoke({ action: 'rows', account_id: accountId, store_id: storeId, report_id: reportId, date_from: dateFrom, date_to: dateTo, report_ids: reportIds })

export type FinanceSheetKind = 'article' | 'barcode' | 'detail'

export interface FinanceSheetRow {
  article?: string
  title?: string
  nm_id?: string
  barcode?: string | null
  tech_size?: string | null
  sold_qty?: string
  return_qty?: string
  net_qty?: string
  retail_cents?: string
  for_pay_cents?: string
  logistics_cents?: string
  after_logistics_cents?: string
  cost_cents?: string | null
  profit_cents?: string | null
  profit_per_cents?: string | null
  logistics_per_cents?: string | null
  return_amount_cents?: string | null
  penalty_cents?: string | null
  buyout_pct?: string | null
  delivery_qty?: string | null
  ad_cents?: string | null
  net_profit_cents?: string | null
  sale_dt?: string
  doc_type?: string
  operation?: string
  quantity?: string
  storage_cents?: string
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

export const financeProductPhotos = async (storeId: string) => {
  if (!supabase) return {}
  const { data, error } = await supabase.from('products').select('nm_id,photos').eq('store_id', storeId)
  if (error) throw new Error(error.message)
  const photos: Record<string, string> = {}
  for (const row of data ?? []) {
    const url = kizPhotoUrl(row.photos)
    if (row.nm_id != null && url) photos[String(row.nm_id)] = url
  }
  return photos
}
