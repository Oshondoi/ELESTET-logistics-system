import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ORIGIN = 'https://label.teksher.kg'
const nativeFetch = globalThis.fetch.bind(globalThis)

let cached: { mode: 'direct' | 'courier'; until: number } | null = null

async function mode(): Promise<'direct' | 'courier'> {
  const now = Date.now()
  if (cached && cached.until > now) return cached.mode
  try {
    const url = Deno.env.get('SUPABASE_URL')
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!url || !key) return 'direct'
    const service = createClient(url, key, { auth: { persistSession: false } })
    const { data } = await service.from('teksher_route').select('mode').eq('id', true).maybeSingle()
    const next = data?.mode === 'courier' ? 'courier' : 'direct'
    cached = { mode: next, until: now + 3000 }
    return next
  } catch {
    return 'direct'
  }
}

export async function routedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(ORIGIN)) return nativeFetch(input, init)
  if (await mode() === 'direct') return nativeFetch(input, init)

  const courier = Deno.env.get('TEKSHER_COURIER_URL')?.replace(/\/$/, '')
  if (!courier) {
    return new Response('Курьер не настроен. На странице КИЗ переключите доступ на «Напрямую».', { status: 503 })
  }
  const headers = new Headers(init?.headers)
  const secret = Deno.env.get('TEKSHER_COURIER_SECRET') ?? ''
  return nativeFetch(`${courier}/forward`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-courier-secret': secret },
    body: JSON.stringify({
      url,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      body: typeof init?.body === 'string' ? init.body : null,
    }),
  })
}
