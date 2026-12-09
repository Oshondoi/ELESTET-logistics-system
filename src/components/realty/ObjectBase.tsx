import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

interface HomeRow {
  id: string
  short_id: number
  address: string | null
  rooms: number | null
  area: number | null
  floor: number | null
  floors_total: number | null
  renovation: string | null
  housing_class: string | null
  occupancy: string | null
  documents: string | null
  has_elevator: boolean | null
  price_usd: number | null
  price_kgs: number | null
}

interface HomeDraft {
  address: string
  rooms: string
  area: string
  floor: string
  floorsTotal: string
  renovation: string
  housingClass: string
  occupancy: string
  documents: string
  elevator: '' | 'yes' | 'no'
  priceUsd: string
  priceKgs: string
}

const emptyDraft = (): HomeDraft => ({
  address: '',
  rooms: '',
  area: '',
  floor: '',
  floorsTotal: '',
  renovation: '',
  housingClass: '',
  occupancy: '',
  documents: '',
  elevator: '',
  priceUsd: '',
  priceKgs: '',
})

const draftFromHome = (home: HomeRow): HomeDraft => ({
  address: home.address ?? '',
  rooms: home.rooms == null ? '' : String(home.rooms),
  area: home.area == null ? '' : String(home.area),
  floor: home.floor == null ? '' : String(home.floor),
  floorsTotal: home.floors_total == null ? '' : String(home.floors_total),
  renovation: home.renovation ?? '',
  housingClass: home.housing_class ?? '',
  occupancy: home.occupancy ?? '',
  documents: home.documents ?? '',
  elevator: home.has_elevator == null ? '' : home.has_elevator ? 'yes' : 'no',
  priceUsd: home.price_usd == null ? '' : String(home.price_usd),
  priceKgs: home.price_kgs == null ? '' : String(home.price_kgs),
})

const optionalNumber = (value: string) => {
  const trimmed = value.trim().replace(',', '.')
  if (!trimmed) return null
  const number = Number(trimmed)
  return Number.isFinite(number) ? number : null
}

const priceLabel = (usd: number | null, kgs: number | null) => {
  if (usd == null && kgs == null) return '—'
  const dollar = usd == null ? '—' : `$ ${money(usd)}`
  const som = kgs == null ? '—' : `${money(kgs)} сом`
  return `${dollar} / ${som}`
}

const money = (value: number | null) => {
  if (value == null) return '—'
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(value)
}

const floorLabel = (floor: number | null, total: number | null) => {
  if (floor == null && total == null) return '—'
  return `${floor ?? '—'}/${total ?? '—'}`
}

const elevatorLabel = (value: boolean | null) => {
  if (value == null) return '—'
  return value ? 'Есть' : 'Нет'
}

const realty = () => (supabase as unknown as {
  schema: (name: string) => {
    from: (table: string) => any
    rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>
  }
  functions: { invoke: (name: string, args: { body: unknown }) => Promise<{ data: unknown; error: { message: string } | null }> }
}).schema('realty')

const homes = () => realty().from('homes')

const functionError = async (invokeError: { message: string; context?: { text?: () => Promise<string> } }) => {
  try {
    const raw = await invokeError.context?.text?.()
    if (!raw?.trim()) return invokeError.message
    try {
      const body = JSON.parse(raw) as { error?: unknown; message?: unknown }
      if (typeof body.error === 'string' && body.error.trim()) return body.error
      if (typeof body.message === 'string' && body.message.trim()) return body.message
    } catch {
      return raw.trim().slice(0, 300)
    }
  } catch {
    return invokeError.message
  }
  return invokeError.message
}

const prepareShot = async (file: File) => {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Не удалось подготовить скрин')
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Не удалось подготовить скрин')), 'image/jpeg', 0.85)
  })
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.readAsDataURL(blob)
  })
  const match = dataUrl.match(/^data:image\/jpeg;base64,(.+)$/)
  if (!match) throw new Error('Нужен скриншот JPEG, PNG или WebP')
  return { mediaType: 'image/jpeg', data: match[1] }
}

const textOrEmpty = (value: unknown) => typeof value === 'string' ? value.trim() : value == null ? '' : String(value)
const numberOrEmpty = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : ''

const draftFromAi = (card: Record<string, unknown>): HomeDraft => ({
  address: textOrEmpty(card.address),
  rooms: numberOrEmpty(card.rooms),
  area: numberOrEmpty(card.area),
  floor: numberOrEmpty(card.floor),
  floorsTotal: numberOrEmpty(card.floors_total),
  renovation: textOrEmpty(card.renovation),
  housingClass: textOrEmpty(card.housing_class),
  occupancy: textOrEmpty(card.occupancy),
  documents: textOrEmpty(card.documents),
  elevator: card.has_elevator === true ? 'yes' : card.has_elevator === false ? 'no' : '',
  priceUsd: numberOrEmpty(card.price_usd),
  priceKgs: numberOrEmpty(card.price_kgs),
})

export const ObjectBase = () => {
  const [rows, setRows] = useState<HomeRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<HomeRow | null | undefined>(undefined)
  const [draft, setDraft] = useState<HomeDraft>(emptyDraft)
  const [saving, setSaving] = useState(false)
  const [tokenLinked, setTokenLinked] = useState(false)
  const [screenOpen, setScreenOpen] = useState(false)
  const [tokenValue, setTokenValue] = useState('')
  const [tokenSaving, setTokenSaving] = useState(false)
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState('')
  const [shot, setShot] = useState<File | null>(null)
  const [shotUrl, setShotUrl] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pasteRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    if (!supabase) {
      setError('База не подключена')
      setLoading(false)
      return
    }
    setLoading(true)
    const { data, error: readError } = await homes().select('*').order('short_id', { ascending: true })
    if (readError) setError(readError.message)
    else {
      setError(null)
      setRows((data ?? []) as HomeRow[])
    }
    setLoading(false)
  }, [])

  const loadToken = useCallback(async () => {
    if (!supabase) return
    const { data, error: statusError } = await realty().rpc('claude_token_linked')
    if (!statusError) setTokenLinked(data === true)
  }, [])

  useEffect(() => { void load(); void loadToken() }, [load, loadToken])

  const openCreate = () => {
    setEditing(null)
    setDraft(emptyDraft())
    setError(null)
  }

  const openEdit = (home: HomeRow) => {
    setEditing(home)
    setDraft(draftFromHome(home))
    setError(null)
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    const payload = {
      address: draft.address.trim() || null,
      rooms: optionalNumber(draft.rooms),
      area: optionalNumber(draft.area),
      floor: optionalNumber(draft.floor),
      floors_total: optionalNumber(draft.floorsTotal),
      renovation: draft.renovation.trim() || null,
      housing_class: draft.housingClass.trim() || null,
      occupancy: draft.occupancy.trim() || null,
      documents: draft.documents.trim() || null,
      has_elevator: draft.elevator === '' ? null : draft.elevator === 'yes',
      price_usd: optionalNumber(draft.priceUsd),
      price_kgs: optionalNumber(draft.priceKgs),
    }
    const result = editing
      ? await homes().update(payload).eq('id', editing.id)
      : await homes().insert(payload)
    setSaving(false)
    if (result.error) {
      setError(result.error.message)
      return
    }
    setEditing(undefined)
    await load()
  }

  const remove = async () => {
    if (!editing) return
    setSaving(true)
    const result = await homes().delete().eq('id', editing.id)
    setSaving(false)
    if (result.error) {
      setError(result.error.message)
      return
    }
    setEditing(undefined)
    await load()
  }

  const set = (key: keyof HomeDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }))

  const saveToken = async () => {
    setTokenSaving(true)
    setError(null)
    const { error: saveError } = await realty().rpc('save_claude_token', { p_api_key: tokenValue })
    setTokenSaving(false)
    if (saveError) {
      setError(saveError.message)
      return
    }
    setTokenValue('')
    setTokenLinked(true)
  }

  const clearToken = async () => {
    setTokenSaving(true)
    setError(null)
    const { error: clearError } = await realty().rpc('clear_claude_token')
    setTokenSaving(false)
    if (clearError) {
      setError(clearError.message)
      return
    }
    setTokenValue('')
    setTokenLinked(false)
  }

  const askClaude = async (body: { mediaType?: string; data?: string; text?: string }) => {
    if (!supabase) throw new Error('База не подключена')
    const { data, error: invokeError } = await supabase.functions.invoke('realty-card-ai', { body })
    const payload = data as { error?: string; card?: Record<string, unknown> } | null
    if (invokeError) throw new Error(await functionError(invokeError) || payload?.error || 'Не удалось создать карточку')
    if (payload?.error) throw new Error(payload.error)
    if (!payload?.card) throw new Error('Claude не вернул карточку')
    setEditing(null)
    setDraft(draftFromAi(payload.card))
  }

  const holdImage = (file: File | null | undefined) => {
    if (!file || !file.type.startsWith('image/')) return
    setError(null)
    setShot(file)
  }

  const createCard = async () => {
    const text = note.trim()
    if (!tokenLinked) {
      setError('Сначала свяжите токен Claude')
      return
    }
    if (!shot && !text) return
    setReading(true)
    setError(null)
    try {
      if (shot) {
        const image = await prepareShot(shot)
        await askClaude({ ...image, ...(text ? { text } : {}) })
      } else {
        await askClaude({ text })
      }
      setNote('')
      setShot(null)
      setScreenOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось создать карточку')
    } finally {
      setReading(false)
    }
  }

  useEffect(() => {
    if (!shot) {
      setShotUrl(null)
      return
    }
    const url = URL.createObjectURL(shot)
    setShotUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [shot])

  useEffect(() => {
    if (!screenOpen) return
    const onPaste = (event: ClipboardEvent) => {
      const image = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))?.getAsFile()
      if (!image) return
      event.preventDefault()
      setError(null)
      setShot(image)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [screenOpen])

  return (
    <div className="h-full overflow-y-auto px-4 py-4 sm:px-6">
      <div className="mb-4 flex justify-end gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) holdImage(file)
          }}
        />
        <Button type="button" variant="secondary" onClick={() => { setError(null); setScreenOpen(true) }} disabled={reading}>
          {reading ? 'Читаю…' : 'Из скрина'}
        </Button>
        <Button type="button" onClick={openCreate}>Добавить объект</Button>
      </div>
      {error && editing === undefined && <p className="mb-3 text-sm text-rose-600">{error}</p>}
      {loading ? <p className="text-sm text-slate-500">Загрузка…</p> : rows.length === 0 ? (
        <p className="text-sm text-slate-500">Объектов пока нет.</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((home) => (
            <button
              key={home.id}
              type="button"
              onClick={() => openEdit(home)}
              className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-slate-300"
            >
              <div className="text-2xl font-semibold tracking-tight text-slate-900">{home.short_id}</div>
              <dl className="mt-3 space-y-1.5 text-sm">
                <CardLine label="Адрес" value={home.address || '—'} />
                <CardLine label="Комнаты" value={home.rooms == null ? '—' : String(home.rooms)} />
                <CardLine label="Площадь" value={home.area == null ? '—' : `${home.area} м²`} />
                <CardLine label="Этаж" value={floorLabel(home.floor, home.floors_total)} />
                <CardLine label="Ремонт" value={home.renovation || '—'} />
                <CardLine label="Класс" value={home.housing_class || '—'} />
                <CardLine label="Эксплуатация" value={home.occupancy || '—'} />
                <CardLine label="Документы" value={home.documents || '—'} />
                <CardLine label="Лифт" value={elevatorLabel(home.has_elevator)} />
                <CardLine label="Цена" value={priceLabel(home.price_usd, home.price_kgs)} />
              </dl>
            </button>
          ))}
        </div>
      )}

      <Modal
        open={editing !== undefined}
        title={editing ? `Объект ${editing.short_id}` : 'Новый объект'}
        onClose={() => { if (!saving) setEditing(undefined) }}
        footer={(
          <div className="flex items-center justify-between gap-3">
            {editing ? (
              <button type="button" onClick={() => void remove()} disabled={saving} className="text-sm font-medium text-rose-600 disabled:opacity-40">Удалить</button>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(undefined)} disabled={saving}>Отмена</Button>
              <Button type="button" onClick={() => void save()} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</Button>
            </div>
          </div>
        )}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field className="sm:col-span-2" label="Адрес" value={draft.address} onChange={(value) => set('address', value)} />
          <Field label="Количество комнат" value={draft.rooms} onChange={(value) => set('rooms', value)} inputMode="decimal" />
          <Field label="Площадь, м²" value={draft.area} onChange={(value) => set('area', value)} inputMode="decimal" />
          <Field label="Этаж" value={draft.floor} onChange={(value) => set('floor', value)} inputMode="decimal" />
          <Field label="Этажей в доме" value={draft.floorsTotal} onChange={(value) => set('floorsTotal', value)} inputMode="decimal" />
          <Field label="Тип ремонта" value={draft.renovation} onChange={(value) => set('renovation', value)} />
          <Field label="Класс" value={draft.housingClass} onChange={(value) => set('housingClass', value)} />
          <Field className="sm:col-span-2" label="Статус эксплуатации" value={draft.occupancy} onChange={(value) => set('occupancy', value)} placeholder="Сдан, проживают" />
          <Field className="sm:col-span-2" label="Документы" value={draft.documents} onChange={(value) => set('documents', value)} placeholder="Красная книга, ДДУ" />
          <label className="text-xs font-medium text-slate-500">
            Лифт
            <select value={draft.elevator} onChange={(event) => set('elevator', event.target.value as HomeDraft['elevator'])} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900">
              <option value="">Не указано</option>
              <option value="yes">Есть</option>
              <option value="no">Нет</option>
            </select>
          </label>
          <span />
          <Field label="Цена, доллар" value={draft.priceUsd} onChange={(value) => set('priceUsd', value)} inputMode="decimal" />
          <Field label="Цена, сом" value={draft.priceKgs} onChange={(value) => set('priceKgs', value)} inputMode="decimal" />
          {error && editing !== undefined && <p className="sm:col-span-2 text-sm text-rose-600">{error}</p>}
        </div>
      </Modal>

      <Modal
        open={screenOpen}
        frame={70}
        fill
        title="Из скрина"
        onClose={() => { if (!tokenSaving && !reading) setScreenOpen(false) }}
        footer={(
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()} disabled={!tokenLinked || reading}>Выбрать скрин</Button>
            <Button type="button" onClick={() => void createCard()} disabled={!tokenLinked || reading || (!note.trim() && !shot)}>{reading ? 'Создаю…' : 'Создать карточку'}</Button>
          </div>
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5">
          <div>
          <p className="text-xs font-medium text-slate-500">Токен Claude</p>
          <div className="mt-1 flex items-center gap-2">
            <input
              type={tokenLinked ? 'text' : 'password'}
              value={tokenLinked ? 'Токен связан' : tokenValue}
              disabled={tokenLinked}
              autoComplete="off"
              onChange={(event) => setTokenValue(event.target.value)}
              className={`min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm ${tokenLinked ? 'cursor-not-allowed bg-slate-100 text-slate-400' : 'text-slate-900'}`}
            />
            <a
              href="https://platform.claude.com/keys/api-keys"
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center justify-center rounded-[18px] border border-transparent bg-[#F3F6FD] px-4 py-1.5 text-sm font-medium leading-none text-slate-900 transition-colors duration-150 ease-out hover:bg-[#E9EEF8]"
            >
              Взять токен
            </a>
            <Button type="button" className="shrink-0" onClick={() => void (tokenLinked ? clearToken() : saveToken())} disabled={tokenSaving || (!tokenLinked && !tokenValue.trim())}>{tokenSaving ? 'Сохранение…' : tokenLinked ? 'Отвязать токен' : 'Связать токен'}</Button>
          </div>
          </div>
          {error && screenOpen && <p className="text-sm text-rose-600">{error}</p>}
          <div
            ref={pasteRef}
            tabIndex={0}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              holdImage(event.dataTransfer.files?.[0])
            }}
            className="relative flex min-h-28 flex-1 cursor-text items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 text-center text-sm text-slate-500 outline-none focus:border-slate-400"
          >
            {shotUrl ? (
              <>
                <img src={shotUrl} alt="Скрин объявления" className="max-h-full max-w-full object-contain" />
                <button type="button" onClick={() => setShot(null)} className="absolute right-3 top-3 rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-600 shadow-sm">Убрать</button>
              </>
            ) : (
              'Скрин из буфера. Нажмите сюда и вставьте Ctrl+V, либо перетащите файл. Отправка — кнопкой «Создать карточку».'
            )}
          </div>
          <label className="flex min-h-28 flex-1 flex-col text-xs font-medium text-slate-500">
            Или текст объявления
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Вставьте или напишите текст объявления"
              className="mt-1 min-h-0 w-full flex-1 resize-none rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal text-slate-900"
            />
          </label>
        </div>
      </Modal>
    </div>
  )
}

const CardLine = ({ label, value }: { label: string; value: string }) => (
  <div className="flex gap-3">
    <dt className="w-28 shrink-0 text-slate-400">{label}</dt>
    <dd className="min-w-0 text-slate-800">{value}</dd>
  </div>
)

const Field = ({ label, value, onChange, className, placeholder, inputMode }: {
  label: string
  value: string
  onChange: (value: string) => void
  className?: string
  placeholder?: string
  inputMode?: 'decimal'
}) => (
  <label className={`text-xs font-medium text-slate-500 ${className ?? ''}`}>
    {label}
    <input
      value={value}
      placeholder={placeholder}
      inputMode={inputMode}
      onChange={(event) => onChange(event.target.value)}
      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
    />
  </label>
)
