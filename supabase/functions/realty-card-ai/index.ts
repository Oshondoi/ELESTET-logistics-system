import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const url = Deno.env.get('SUPABASE_URL')!
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ownerEmail = 'sydykovsam@gmail.com'
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

const instruction = `Верни только JSON без пояснений и без markdown:
{"address":null,"rooms":null,"area":null,"floor":null,"floors_total":null,"renovation":null,"housing_class":null,"occupancy":null,"documents":null,"has_elevator":null,"price_usd":null,"price_kgs":null}
Если поля нет в источнике, оставь null. Ничего не додумывай. Цену в долларах положи в price_usd, цену в сомах в price_kgs. Этаж и общее число этажей — отдельные числа. Текстовые поля пиши по-русски, как в источнике.`

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
  try {
    const authorization = request.headers.get('Authorization')
    if (!authorization) return json({ error: 'Не авторизован' }, 401)
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } })
    const { data: { user } } = await userClient.auth.getUser()
    if (!user || user.email?.toLowerCase() !== ownerEmail) return json({ error: 'Недостаточно прав' }, 403)

    const body = await request.json() as { mediaType?: string; data?: string; text?: string }
    const mediaType = body.mediaType ?? ''
    const data = body.data ?? ''
    const note = (body.text ?? '').trim()
    const hasImage = allowedTypes.has(mediaType) && data.length > 0
    if (!hasImage && !note) return json({ error: 'Нужен скриншот или текст объявления' }, 400)
    if (note.length > 20000) return json({ error: 'Текст длиннее 20 000 символов' }, 400)

    const service = createClient(url, serviceKey, { auth: { persistSession: false } })
    const { data: token, error: tokenError } = await service.schema('realty').rpc('read_claude_token')
    if (tokenError) throw tokenError
    const apiKey = typeof token === 'string' ? token : ''
    if (!apiKey) return json({ error: 'Сначала свяжите токен Claude' }, 400)

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1000,
        messages: [{
          role: 'user',
          content: [
            ...(hasImage ? [{ type: 'image', source: { type: 'base64', media_type: mediaType, data } }] : []),
            { type: 'text', text: hasImage ? `Прочитай скриншот объявления о недвижимости.${note ? `\n\nДополнительный текст:\n${note}` : ''}\n${instruction}` : `По этому тексту объявления о недвижимости собери карточку.\n\n${note}\n\n${instruction}` },
          ],
        }],
      }),
    })
    const payload = await response.json().catch(() => ({})) as { content?: Array<{ type: string; text: string }>; error?: { message?: string } }
    if (!response.ok) {
      return json({ error: response.status === 429 ? 'Превышен лимит Claude. Попробуйте позже.' : payload.error?.message || `Claude API error ${response.status}` }, response.status)
    }
    const text = payload.content?.find((item) => item.type === 'text')?.text ?? ''
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end < start) return json({ error: 'Claude не вернул карточку' }, 502)
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
    return json({ card: parsed })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
