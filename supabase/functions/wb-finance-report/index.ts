import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const FINANCE_API = 'https://finance-api.wildberries.ru'
const PAGE_LIMIT = 10000

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const digits = (value: string) => /^\d+$/.test(value)

const parseWb = (text: string): unknown => {
  const safe = text.replace(/(:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
  return safe ? JSON.parse(safe) : null
}

const asRows = (payload: unknown): Record<string, unknown>[] => {
  if (Array.isArray(payload)) return payload as Record<string, unknown>[]
  if (payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)) {
    return (payload as { data: Record<string, unknown>[] }).data
  }
  return []
}

const idText = (value: unknown) => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return ''
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
  try {
    const authorization = req.headers.get('Authorization')
    if (!authorization) return json({ error: 'Не авторизован' }, 401)
    const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authorization } } })
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'Не авторизован' }, 401)

    const body = await req.json() as Record<string, unknown>
    const action = String(body.action ?? '')
    const storeId = String(body.store_id ?? '')
    const accountId = String(body.account_id ?? '')
    const reportId = String(body.report_id ?? '').trim()
    const requestedIds = Array.isArray(body.report_ids) ? body.report_ids.map((id) => String(id)).filter(digits) : []
    const dateFrom = String(body.date_from ?? '').trim()
    const dateTo = String(body.date_to ?? '').trim()
    if (!storeId || !accountId) return json({ error: 'Нужны компания и магазин' }, 400)
    if (reportId && !digits(reportId)) return json({ error: 'Номер отчёта должен быть числом' }, 400)
    if (!dateFrom || !dateTo) return json({ error: 'Нужны даты периода' }, 400)

    const svc = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
    const { data: store, error: storeError } = await svc
      .from('stores')
      .select('id, account_id')
      .eq('id', storeId)
      .is('deleted_at', null)
      .maybeSingle()
    if (storeError || !store || store.account_id !== accountId) return json({ error: 'Магазин не найден в этой компании' }, 404)

    const { data: profile } = await svc.from('profiles').select('platform_role').eq('user_id', user.id).maybeSingle()
    const platformAdmin = profile?.platform_role === 'superadmin' || profile?.platform_role === 'admin'
    if (!platformAdmin) {
      const { data: allowed } = await svc.rpc('server_user_has_store_permission', {
        p_user_id: user.id,
        p_store_id: storeId,
        p_permission: 'stores_view',
      })
      if (!allowed) return json({ error: 'Нет права на магазин' }, 403)
    }

    const readCheck = async (id: string) => {
      const { data, error } = await svc.rpc('wb_finance_document_check', { p_store_id: storeId, p_report_id: id })
      if (error) throw new Error(error.message)
      return data && typeof data === 'object' ? { ...data as Record<string, unknown>, report_id: id } : data
    }

    const docsInRange = async () => {
      const { data, error } = await svc
        .from('wb_finance_documents')
        .select('id, report_id, last_rrd_id, rows_complete, raw')
        .eq('store_id', storeId)
      if (error) throw new Error(error.message)
      return (data ?? []).filter((doc) => {
        const raw = doc.raw as { dateFrom?: string; dateTo?: string } | null
        const from = String(raw?.dateFrom ?? '').slice(0, 10)
        const to = String(raw?.dateTo ?? '').slice(0, 10)
        if (reportId) return doc.report_id === reportId
        if (requestedIds.length) return requestedIds.includes(String(doc.report_id))
        if (!from || !to || from > dateTo || to < dateFrom) return false
        return true
      })
    }

    if (action === 'status') {
      const docs = await docsInRange()
      const checks = []
      for (const doc of docs) checks.push(await readCheck(String(doc.report_id)))
      return json({ ok: true, checks, check: checks[0] ?? { found: false } })
    }

    const { data: apiKey } = await svc.rpc('get_store_wb_api_key', { p_store_id: storeId })
    if (!apiKey) return json({ error: 'API-ключ WB не настроен' }, 400)

    const callWb = async (path: string, payload: Record<string, unknown>, rrdId: string | null) => {
      const request = rrdId == null
        ? JSON.stringify(payload)
        : JSON.stringify({ ...payload, rrdId: 0 }).replace('"rrdId":0', `"rrdId":${rrdId}`)
      const response = await fetch(`${FINANCE_API}${path}`, {
        method: 'POST',
        headers: { Authorization: String(apiKey), 'Content-Type': 'application/json' },
        body: request,
      })
      const text = await response.text()
      const retryAfter = Number(response.headers.get('Retry-After') || 65)
      if (response.status === 429) return { retry: true, wait_seconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 65 }
      if (response.status === 204) return { done: true, rows: [] as Record<string, unknown>[] }
      if (!response.ok) {
        let details: unknown = text
        try { details = text ? parseWb(text) : null } catch { /* keep text */ }
        if (response.status === 403) return { error: 'У ключа WB этого магазина нет доступа к финансовым отчётам' }
        return { error: `Ошибка WB API: ${response.status}`, details }
      }
      const parsed = parseWb(text)
      const wrapped = Boolean(parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown }).data))
      if (!Array.isArray(parsed) && !wrapped) return { error: 'WB прислал не список строк', details: parsed }
      return { rows: asRows(parsed) }
    }

    const checksFor = async (ids: string[]) => {
      const checks = []
      for (const id of ids) checks.push(await readCheck(id))
      return checks
    }

    if (action === 'header') {
      const listed = await callWb('/api/finance/v1/sales-reports/list', {
        dateFrom,
        dateTo,
        period: 'weekly',
        limit: 100,
        offset: 0,
      }, null)
      if (listed.retry) return json({ error: 'WB разрешает один запрос в минуту', retry: true, wait_seconds: listed.wait_seconds }, 429)
      if (listed.error) return json({ error: listed.error, details: listed.details }, 502)
      const headers = (listed.rows ?? []).filter((row) => {
        const id = idText(row.reportId)
        return digits(id) && (!reportId || id === reportId)
      })
      if (!headers.length) {
        const ids = (listed.rows ?? []).map((row) => idText(row.reportId)).filter(Boolean)
        return json({ error: reportId ? 'Этого номера нет в списке WB за выбранные даты' : 'За выбранные даты WB не прислал еженедельных отчётов', report_ids: ids }, 404)
      }
      const ids: string[] = []
      for (const header of headers) {
        const id = idText(header.reportId)
        ids.push(id)
        const { error: saveError } = await svc.from('wb_finance_documents').upsert({
          account_id: accountId,
          store_id: storeId,
          report_id: id,
          raw: header,
          rows_complete: false,
          last_rrd_id: '0',
          row_count: 0,
          fetched_at: new Date().toISOString(),
        }, { onConflict: 'store_id,report_id' })
        if (saveError) return json({ error: saveError.message }, 500)
        const { error: resetError } = await svc.from('wb_finance_document_rows').delete().eq('store_id', storeId).eq('report_id', id)
        if (resetError) return json({ error: resetError.message }, 500)
      }
      const checks = await checksFor(ids)
      return json({ ok: true, wait_seconds: 65, report_ids: ids, checks, check: checks[0] })
    }

    if (action === 'rows') {
      const docs = await docsInRange()
      if (!docs.length) return json({ error: 'Сначала заберите шапку отчёта' }, 400)
      const ids = docs.map((doc) => String(doc.report_id))
      if (docs.every((doc) => doc.rows_complete)) {
        const checks = await checksFor(ids)
        return json({ ok: true, done: true, checks, check: checks[0] })
      }
      const cursor = docs
        .map((doc) => digits(String(doc.last_rrd_id)) ? String(doc.last_rrd_id) : '0')
        .sort((left, right) => left.length - right.length || left.localeCompare(right))[0] ?? '0'
      const byReport = new Map(docs.map((doc) => [String(doc.report_id), doc.id as string]))
      const page = await callWb('/api/finance/v1/sales-reports/detailed', {
        dateFrom,
        dateTo,
        period: 'weekly',
        limit: PAGE_LIMIT,
      }, cursor)
      if (page.retry) return json({ error: 'WB разрешает один запрос в минуту', retry: true, wait_seconds: page.wait_seconds }, 429)
      if (page.error) return json({ error: page.error, details: page.details }, 502)

      const rows = page.rows ?? []
      const last = rows.length ? idText(rows[rows.length - 1]?.rrdId) : ''
      if (rows.length > 0 && !digits(last)) return json({ error: 'WB не прислал rrdId у последней строки' }, 502)
      if (rows.length > 0 && last === cursor) return json({ error: 'WB повторил ту же страницу' }, 502)

      const payload = rows.flatMap((row) => {
        const id = idText(row.reportId)
        const documentId = byReport.get(id)
        const rrdId = idText(row.rrdId)
        if (!documentId || !digits(rrdId)) return []
        return [{ document_id: documentId, store_id: storeId, report_id: id, rrd_id: rrdId, raw: row }]
      })
      for (let index = 0; index < payload.length; index += 200) {
        const { error } = await svc.from('wb_finance_document_rows').upsert(payload.slice(index, index + 200), {
          onConflict: 'store_id,report_id,rrd_id',
        })
        if (error) return json({ error: error.message }, 500)
      }

      const done = page.done === true || rows.length === 0
      for (const doc of docs) {
        const { count, error: countError } = await svc
          .from('wb_finance_document_rows')
          .select('id', { count: 'exact', head: true })
          .eq('document_id', doc.id)
        if (countError) return json({ error: countError.message }, 500)
        const { error: progressError } = await svc.from('wb_finance_documents').update({
          last_rrd_id: rows.length ? last : cursor,
          rows_complete: done,
          row_count: count ?? 0,
          fetched_at: new Date().toISOString(),
        }).eq('id', doc.id)
        if (progressError) return json({ error: progressError.message }, 500)
      }
      const checks = await checksFor(ids)
      return json({ ok: true, done, wait_seconds: done ? 0 : 65, checks, check: checks[0] })
    }

    return json({ error: 'Неизвестная операция' }, 400)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
