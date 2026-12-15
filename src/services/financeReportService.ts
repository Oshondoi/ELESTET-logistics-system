import { supabase } from '../lib/supabase'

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
