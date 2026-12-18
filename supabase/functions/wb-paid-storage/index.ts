/**
 * wb-paid-storage — отчёт платного хранения WB за даты фин-отчёта.
 * warehousePrice в рублях остаётся весом дня, артикула и баркода.
 * Сомы дня берутся из детализации. Курс на клиенте, отдельно на каждый день.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const ANALYTICS_BASE = 'https://seller-analytics-api.wildberries.ru'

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const scalePrice = (value: unknown) => {
  if (value == null || value === '') return 0n
  const text = typeof value === 'number' ? value.toFixed(8) : String(value).trim().replace(',', '.')
  if (!/^-?\d+(\.\d+)?$/.test(text)) return 0n
  const negative = text.startsWith('-')
  const [whole, frac = ''] = text.replace('-', '').split('.')
  const digits = `${whole}${frac.padEnd(8, '0').slice(0, 8)}`.replace(/^0+(?=\d)/, '')
  const amount = BigInt(digits || '0')
  return negative ? -amount : amount
}

async function wbGet(apiKey: string, path: string) {
  const response = await fetch(`${ANALYTICS_BASE}${path}`, { headers: { Authorization: apiKey } })
  if (response.status === 401 || response.status === 403) throw new Error('no_analytics_permission')
  if (response.status === 402) throw new Error('WB просит оплату доступа к отчёту хранения')
  if (response.status === 429) throw new Error('WB ограничил запросы хранения. Подождите минуту и нажмите ещё раз.')
  if (response.status === 204) return null
  const text = await response.text()
  if (!response.ok) throw new Error(`WB ${response.status}: ${text.slice(0, 300)}`)
  if (!text) return null
  return JSON.parse(text) as unknown
}

const asList = (raw: unknown) => {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)) return (raw as { data: unknown[] }).data
  return []
}

const dayOf = (row: Record<string, unknown>) => {
  const text = String(row.date ?? row.originalDate ?? '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

const aggregate = (raw: unknown) => {
  const list = asList(raw)
  const bucket = new Map<string, { date: string; nm_id: string; barcode: string; weight: bigint }>()
  list.forEach((item) => {
    const row = item as Record<string, unknown>
    if (row.nmId == null || row.nmId === '') return
    const date = dayOf(row)
    if (!date) return
    const nm = String(row.nmId)
    const barcode = String(row.barcode ?? '')
    const key = `${date}\t${nm}\t${barcode}`
    const current = bucket.get(key)
    bucket.set(key, { date, nm_id: nm, barcode, weight: (current?.weight ?? 0n) + scalePrice(row.warehousePrice) })
  })
  return [...bucket.values()]
    .filter((row) => row.weight !== 0n)
    .map((row) => ({ date: row.date, nm_id: row.nm_id, barcode: row.barcode, weight: row.weight.toString() }))
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const authHdr = req.headers.get('Authorization')
  if (!authHdr) return err('Не авторизован', 401)
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHdr } } })
  const { data: { user }, error: authErr } = await userClient.auth.getUser()
  if (authErr || !user) return err('Не авторизован', 401)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return err('Неверный JSON') }
  const storeId = String(body.store_id ?? '')
  if (!storeId) return err('store_id обязателен')
  const { data: storeAccess } = await userClient.from('stores').select('id').eq('id', storeId).single()
  if (!storeAccess) return err('Магазин не найден или нет доступа', 403)
  const svc = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
  const { data: apiKey } = await svc.rpc('get_store_wb_api_key', { p_store_id: storeId })
  if (!apiKey) return err('API-ключ не настроен для этого магазина')

  try {
    const dateFrom = String(body.date_from ?? '').slice(0, 10)
    const dateTo = String(body.date_to ?? '').slice(0, 10)
    let taskId = String(body.task_id ?? '')
    if (!taskId) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) return err('Нужны даты')
      const created = await wbGet(apiKey, `/api/v1/paid_storage?dateFrom=${dateFrom}&dateTo=${dateTo}`) as { data?: { taskId?: string } } | null
      taskId = String(created?.data?.taskId ?? '')
      if (!taskId) return err('WB не выдал задание на отчёт хранения')
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await sleep(5000)
      const statusBody = await wbGet(apiKey, `/api/v1/paid_storage/tasks/${taskId}/status`) as { data?: { status?: string } } | null
      const status = String(statusBody?.data?.status ?? '')
      if (status === 'canceled' || status === 'purged') return err('WB отклонил отчёт хранения')
      if (status !== 'done') continue
      const report = await wbGet(apiKey, `/api/v1/paid_storage/tasks/${taskId}/download`)
      const rows = aggregate(report)
      const list = asList(report)
      if (list.length > 0 && rows.length === 0) {
        const keys = Object.keys((list[0] ?? {}) as object).slice(0, 24).join(', ')
        return err(`В отчёте хранения нет даты у строк. Поля: ${keys}`)
      }
      return ok({ status: 'done', rows })
    }
    return ok({ status: 'processing', task_id: taskId })
  } catch (error) {
    const text = error instanceof Error ? error.message : 'Отчёт хранения не получен'
    return err(text === 'no_analytics_permission' ? 'У ключа нет доступа к аналитике' : text)
  }
})
