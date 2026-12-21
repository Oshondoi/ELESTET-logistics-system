import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ORIGINS = ['https://label.teksher.kg', 'https://mzkm-facade.teksher.kg']
const nativeFetch = globalThis.fetch.bind(globalThis)

function isTeksher(url: string): boolean {
  return ORIGINS.some((origin) => url === origin || url.startsWith(`${origin}/`))
}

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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

async function courierPayload(init: RequestInit | undefined, headers: Headers): Promise<{ body: string | null; body_base64: string | null }> {
  const raw = init?.body
  if (raw == null) return { body: null, body_base64: null }
  if (typeof raw === 'string') return { body: raw, body_base64: null }

  let bytes: Uint8Array
  if (raw instanceof FormData) {
    const packed = new Request('https://courier.local/body', { method: 'POST', body: raw })
    const contentType = packed.headers.get('content-type')
    if (contentType) headers.set('Content-Type', contentType)
    bytes = new Uint8Array(await packed.arrayBuffer())
  } else if (raw instanceof Blob) {
    if (raw.type && !headers.has('Content-Type')) headers.set('Content-Type', raw.type)
    bytes = new Uint8Array(await raw.arrayBuffer())
  } else if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw)
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } else {
    return { body: null, body_base64: null }
  }
  return { body: null, body_base64: bytesToBase64(bytes) }
}

export async function routedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!isTeksher(url)) return nativeFetch(input, init)
  if (await mode() === 'direct') return nativeFetch(input, init)

  const courier = Deno.env.get('TEKSHER_COURIER_URL')?.replace(/\/$/, '')
  if (!courier) {
    return new Response('Курьер не настроен. На странице КИЗ переключите доступ на «Напрямую».', { status: 503 })
  }
  const headers = new Headers(init?.headers)
  const secret = Deno.env.get('TEKSHER_COURIER_SECRET') ?? ''
  const payload = await courierPayload(init, headers)
  const forwarded = await nativeFetch(`${courier}/forward`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-courier-secret': secret },
    body: JSON.stringify({
      url,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      body: payload.body,
      body_base64: payload.body_base64,
    }),
  })
  if (forwarded.status === 403) {
    const text = await forwarded.clone().text()
    if (text.trim() === 'forbidden') return nativeFetch(input, init)
  }
  return forwarded
}
