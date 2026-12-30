import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { Modal } from '../ui/Modal'
import { PhotoThumb } from '../ui/PhotoThumb'
import { showToast } from '../ui/Toast'
import { supabase } from '../../lib/supabase'
import { applyExcelWorksheetStandards } from '../../lib/excelStandards'
import { fbsRpc, rpcError } from '../fbs/FbsFastPrint'
import { ArchiveChange, archiveTime, dayInput, dayRange } from '../fbs/FbsMarkingWorks'

type Product = {
  id: string
  store_id: string
  store_name: string
  nm_id: number
  name: string | null
  vendor_code: string | null
  color: string | null
  photo_url: string | null
  sizes: Array<{ size: string; skus: string[] }>
}
type StockRow = { barcode: string; quantity: number; updated_at: string }
type StockData = { can_manage: boolean; rows: StockRow[]; catalog: Product[] }
type Mode = 'add' | 'replace'
type Item = { barcode: string; quantity: number }
type HistoryRow = { id: number; occurred_at: string; barcode: string; event_type: string; old_quantity: number; new_quantity: number; actor_name: string | null; device_name: string | null; timezone: string | null; details: Record<string, unknown> }

const HISTORY_LABELS: Record<string, string> = {
  manual_add: 'Прибавлено вручную', manual_replace: 'Заменено вручную', fbs_scan: 'Списание «Быстрой печати»',
  fbs_return: 'Возврат при отмене пары', box_item: 'Изменение в коробе', box_move: 'Перенос короба',
  batch_cancel: 'Отмена партии', batch_warehouse: 'Склад партии', shipment: 'Отгрузка',
}
const SOURCE_LABELS: Record<string, string> = { catalog: 'Каталог', excel: 'Excel', paste: 'Массовый ввод' }

const digits = (value: string) => value.replace(/\D/g, '').slice(0, 7)

function parseRows(entries: Array<{ row: number; barcode: string; quantity: string }>) {
  const items: Item[] = []
  const errors: string[] = []
  for (const entry of entries) {
    const barcode = entry.barcode.trim()
    const quantity = entry.quantity.trim().replace(/\s/g, '')
    if (!barcode && !quantity) continue
    if (!barcode) { errors.push(`Строка ${entry.row}: нет баркода.`); continue }
    if (!/^\d{1,7}$/.test(quantity)) { errors.push(`Строка ${entry.row}: количество должно быть целым числом от 0.`); continue }
    items.push({ barcode, quantity: Number(quantity) })
  }
  if (items.length === 0 && errors.length === 0) errors.push('Нет ни одной строки.')
  return { items, errors }
}

function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  return (
    <div className="inline-flex rounded-xl bg-slate-100 p-1">
      {([['add', 'Прибавить'], ['replace', 'Заменить']] as const).map(([key, label]) => (
        <button key={key} type="button" aria-pressed={mode === key} onClick={() => onChange(key)}
          className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${mode === key ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500'}`}>{label}</button>
      ))}
    </div>
  )
}

function SaveFooter({ mode, setMode, error, saving, disabled, onSave, onClose }: {
  mode: Mode; setMode: (mode: Mode) => void; error: string; saving: boolean; disabled: boolean; onSave: () => void; onClose: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <ModeSwitch mode={mode} onChange={setMode} />
      <p className="min-w-0 flex-1 text-sm text-red-600">{error}</p>
      <div className="flex shrink-0 gap-2">
        <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
        <button type="button" onClick={onSave} disabled={saving || disabled} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          {saving ? 'Сохраняем…' : mode === 'add' ? 'Прибавить' : 'Заменить'}
        </button>
      </div>
    </div>
  )
}

function useSave(warehouseId: string, source: string, onSaved: () => Promise<void>) {
  const [mode, setMode] = useState<Mode>('add')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async (items: Item[]) => {
    if (saving || items.length === 0) return
    if (mode === 'replace' && new Set(items.map((item) => item.barcode)).size !== items.length) {
      setError('Для замены каждый баркод укажите один раз')
      return
    }
    setSaving(true)
    setError('')
    try {
      const count = await fbsRpc<number>('update_wms_general_stock', {
        p_warehouse_id: warehouseId, p_mode: mode, p_items: items, p_source: source,
        p_device_name: (localStorage.getItem('elestet-site-device-name') ?? '').trim() || null,
        p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
      showToast(`Общий остаток обновлён: ${count}`, 'success')
      await onSaved()
    } catch (saveError) {
      setError(rpcError(saveError))
    } finally {
      setSaving(false)
    }
  }
  return { mode, setMode, saving, error, setError, save }
}

function CatalogDialog({ warehouseId, catalog, stock, onClose, onSaved }: {
  warehouseId: string; catalog: Product[]; stock: Map<string, number>; onClose: () => void; onSaved: () => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string>>({})
  const saver = useSave(warehouseId, 'catalog', onSaved)
  const found = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('ru-RU')
    const list = q ? catalog.filter((p) => [p.name, p.vendor_code, p.nm_id, p.store_name, ...p.sizes.flatMap((s) => s.skus)]
      .some((v) => String(v ?? '').toLocaleLowerCase('ru-RU').includes(q))) : catalog
    return list.slice(0, 200)
  }, [catalog, query])
  const selected = selectedIds.map((id) => catalog.find((p) => p.id === id)).filter((p): p is Product => Boolean(p))
  const items = Object.entries(values).filter(([, v]) => v !== '').map(([barcode, v]) => ({ barcode, quantity: Number(v) }))
  const targetSku = (skus: string[]) => skus.find((sku) => (stock.get(sku) ?? 0) > 0) ?? skus[0]
  const submitItems = () => {
    if (saver.mode !== 'replace') return items
    const extra = selected.flatMap((p) => p.sizes).flatMap((size) => {
      const sku = targetSku(size.skus)
      return values[sku] ? size.skus.filter((s) => s !== sku && (stock.get(s) ?? 0) > 0).map((s) => ({ barcode: s, quantity: 0 })) : []
    })
    return [...items, ...extra]
  }

  return (
    <Modal open tall fill priority onClose={onClose} title="Общий остаток: каталог"
      footer={<SaveFooter {...saver} disabled={items.length === 0} onSave={() => void saver.save(submitItems())} onClose={onClose} />}>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[40%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Артикул</label>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название, артикул или баркод"
            className="mt-1 w-full shrink-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400" />
          <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
            {found.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
            {found.map((product) => (
              <button key={product.id} type="button" onClick={() => setSelectedIds((cur) => cur.includes(product.id) ? cur : [...cur, product.id])}
                className={`flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 ${selectedIds.includes(product.id) ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}>
                <PhotoThumb url={product.photo_url} previewZIndex={90} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-slate-800">{product.name || 'Без названия'}</span>
                  <span className="block truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || 'без артикула продавца'} · {product.store_name}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
          {selected.length === 0 && <p className="text-sm text-slate-400">Выберите артикул слева. Размеры и количество появятся здесь.</p>}
          <div className="space-y-3">
            {selected.map((product) => (
              <section key={product.id} className="rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start gap-3">
                  <PhotoThumb url={product.photo_url} className="h-14 w-11 rounded-lg" previewZIndex={90} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-800">{product.name || 'Без названия'}</p>
                    <p className="truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || '—'} · {product.color || 'цвет не указан'}</p>
                  </div>
                  <button type="button" aria-label="Убрать товар" onClick={() => {
                    const skus = new Set(product.sizes.flatMap((s) => s.skus))
                    setValues((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !skus.has(k))))
                    setSelectedIds((cur) => cur.filter((id) => id !== product.id))
                  }} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
                  </button>
                </div>
                <div className="mt-3 space-y-2">
                  {product.sizes.map((size, index) => {
                    const sku = targetSku(size.skus)
                    const current = size.skus.reduce((sum, s) => sum + (stock.get(s) ?? 0), 0)
                    return (
                      <div key={`${sku}-${index}`} className="flex items-center gap-3">
                        <div className="min-w-0 flex-1 text-sm">
                          <span className="font-medium text-slate-700">{size.size}</span>
                          <span className="ml-2 font-mono text-xs text-slate-400">{sku}</span>
                        </div>
                        <span className="shrink-0 text-xs text-slate-500">Сейчас: <b className="text-slate-800">{current}</b></span>
                        <input value={values[sku] ?? ''} onChange={(event) => setValues((cur) => ({ ...cur, [sku]: digits(event.target.value) }))}
                          placeholder="0" inputMode="numeric" aria-label={`Количество ${size.size}`}
                          className="w-28 rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-sm outline-none placeholder:text-slate-300 focus:border-emerald-400" />
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  )
}

function ExcelDialog({ warehouseId, stock, onClose, onSaved }: { warehouseId: string; stock: Map<string, number>; onClose: () => void; onSaved: () => Promise<void> }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [items, setItems] = useState<Item[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const saver = useSave(warehouseId, 'excel', onSaved)

  const download = async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([['Баркод', 'Количество'], ...Array.from({ length: 30 }, () => ['', ''])])
    applyExcelWorksheetStandards(XLSX.utils, sheet, { textColumnHeaders: ['Баркод'], minWidth: 18 })
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Общий остаток')
    XLSX.writeFile(book, 'Общий остаток.xlsx')
  }

  const read = async (file: File) => {
    setFileName(file.name)
    setItems([])
    setErrors([])
    try {
      const XLSX = await import('xlsx')
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const sheet = book.Sheets[book.SheetNames[0]]
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', blankrows: false })
      const norm = (v: unknown) => String(v ?? '').trim().toLocaleLowerCase('ru-RU')
      const headerIndex = matrix.findIndex((row) => row.some((c) => norm(c) === 'баркод') && row.some((c) => norm(c) === 'количество'))
      if (headerIndex < 0) { setErrors(['Не найдены колонки «Баркод» и «Количество».']); return }
      const headers = matrix[headerIndex].map(norm)
      const b = headers.indexOf('баркод')
      const q = headers.indexOf('количество')
      const parsed = parseRows(matrix.slice(headerIndex + 1).map((row, i) => ({
        row: headerIndex + i + 2, barcode: String(row[b] ?? ''), quantity: String(row[q] ?? ''),
      })))
      setErrors(parsed.errors)
      if (parsed.errors.length === 0) setItems(parsed.items)
    } catch {
      setErrors(['Не удалось прочитать Excel-файл.'])
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <Modal open priority onClose={onClose} title="Общий остаток: Excel"
      footer={<SaveFooter {...saver} disabled={items.length === 0} onSave={() => void saver.save(items)} onClose={onClose} />}>
      <div className="space-y-4">
        <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void read(file) }} />
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" onClick={() => void download()} className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-left hover:border-emerald-400">
            <span className="block text-sm font-black text-emerald-800">Скачать шаблон</span>
            <span className="mt-1 block text-xs leading-relaxed text-emerald-700">Две колонки: «Баркод» и «Количество».</span>
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} className="rounded-2xl border border-slate-200 bg-white p-5 text-left hover:border-slate-400">
            <span className="block text-sm font-black text-slate-800">Загрузить Excel</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500">Количество запишется в общий остаток склада.</span>
          </button>
        </div>
        {fileName && <p className="truncate text-sm font-medium text-slate-700">{fileName}</p>}
        {errors.length > 0 && <div className="max-h-40 overflow-y-auto rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errors.map((e) => <p key={e}>{e}</p>)}</div>}
        {items.length > 0 && (
          <div className="max-h-64 overflow-y-auto rounded-2xl border border-slate-200">
            {items.map((item, i) => (
              <div key={i} className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2 text-sm last:border-0">
                <span className="font-mono text-xs text-slate-600">{item.barcode}</span>
                <span className="text-xs text-slate-400">Сейчас: {stock.get(item.barcode) ?? 0}</span>
                <span className="font-semibold text-emerald-700">{item.quantity}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

const blank = () => ({ barcode: '', quantity: '' })

function PasteDialog({ warehouseId, onClose, onSaved }: { warehouseId: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [rows, setRows] = useState(() => Array.from({ length: 10 }, blank))
  const [errors, setErrors] = useState<string[]>([])
  const saver = useSave(warehouseId, 'paste', onSaved)
  const write = (index: number, key: 'barcode' | 'quantity', value: string) =>
    setRows((cur) => cur.map((row, i) => i === index ? { ...row, [key]: value } : row))
  const onPaste = (event: ClipboardEvent<HTMLInputElement>, index: number, column: 0 | 1) => {
    const text = event.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return
    event.preventDefault()
    const lines = text.replace(/\r/g, '').split('\n').filter((line) => line.trim())
      .map((line) => line.split('\t'))
      .filter((cells) => cells[0]?.trim().toLocaleLowerCase('ru-RU') !== 'баркод')
    setRows((cur) => {
      const next = [...cur]
      lines.forEach((cells, offset) => {
        const at = index + offset
        const row = { ...(next[at] ?? blank()) }
        if (column === 0) {
          row.barcode = (cells[0] ?? '').trim()
          if (cells[1] != null) row.quantity = cells[1].trim()
        } else row.quantity = (cells[0] ?? '').trim()
        next[at] = row
      })
      return next
    })
  }
  const submit = () => {
    const parsed = parseRows(rows.map((row, i) => ({ row: i + 1, ...row })))
    setErrors(parsed.errors)
    if (parsed.errors.length === 0) void saver.save(parsed.items)
  }
  return (
    <Modal open priority onClose={onClose} title="Общий остаток: массовый ввод"
      footer={<SaveFooter {...saver} disabled={false} onSave={submit} onClose={onClose} />}>
      <div className="space-y-3">
        <p className="text-sm text-slate-500">Две колонки: «Баркод» и «Количество». Ctrl+V вставляет скопированный блок. Пустые строки не записываются.</p>
        {errors.length > 0 && <div className="max-h-36 overflow-y-auto rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errors.map((e) => <p key={e}>{e}</p>)}</div>}
        <div className="overflow-hidden rounded-2xl border border-slate-200">
          <div className="grid grid-cols-[3rem_1fr_11rem] border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <div className="border-r border-slate-200 px-2 py-2 text-right">№</div>
            <div className="border-r border-slate-200 px-3 py-2">Баркод</div>
            <div className="px-3 py-2 text-right">Количество</div>
          </div>
          <div className="max-h-[46vh] overflow-y-auto">
            {rows.map((row, index) => (
              <div key={index} className="grid grid-cols-[3rem_1fr_11rem] border-b border-slate-200 last:border-b-0">
                <div className="border-r border-slate-200 px-2 py-2 text-right text-xs text-slate-400">{index + 1}</div>
                <input value={row.barcode} onChange={(e) => write(index, 'barcode', e.target.value)} onPaste={(e) => onPaste(e, index, 0)}
                  aria-label={`Баркод, строка ${index + 1}`} className="min-w-0 border-r border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:bg-emerald-50" />
                <input value={row.quantity} onChange={(e) => write(index, 'quantity', digits(e.target.value))} onPaste={(e) => onPaste(e, index, 1)}
                  inputMode="numeric" aria-label={`Количество, строка ${index + 1}`} className="min-w-0 px-3 py-2 text-right text-sm outline-none focus:bg-emerald-50" />
              </div>
            ))}
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setRows((cur) => [...cur, ...Array.from({ length: 10 }, blank)])} className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Добавить строки</button>
          <button type="button" onClick={() => { setRows(Array.from({ length: 10 }, blank)); setErrors([]) }} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-50">Очистить</button>
        </div>
      </div>
    </Modal>
  )
}

function HistoryDialog({ warehouseId, onClose }: { warehouseId: string; onClose: () => void }) {
  const [from, setFrom] = useState(dayInput)
  const [to, setTo] = useState(dayInput)
  const [rows, setRows] = useState<HistoryRow[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!from || !to) return
    let cancelled = false
    setLoading(true)
    void fbsRpc<HistoryRow[]>('get_wms_general_stock_history', { p_warehouse_id: warehouseId, ...dayRange(from, to) })
      .then((data) => { if (!cancelled) setRows(data ?? []) })
      .catch((error) => { if (!cancelled) showToast(rpcError(error), 'error') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [from, to, warehouseId])
  return (
    <Modal open tall priority onClose={onClose} title="Архив общего остатка">
      <div className="mb-3 flex items-center gap-2 text-sm">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-1" />
        <span className="text-slate-400">—</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-1" />
      </div>
      {loading ? <p className="py-8 text-center text-sm text-slate-400">Загрузка…</p>
        : rows.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">За выбранные даты изменений нет</p>
          : (
            <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
              {rows.map((row) => (
                <div key={row.id} className="px-4 py-2.5 text-xs text-slate-600">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="font-semibold text-slate-800">{HISTORY_LABELS[row.event_type] ?? row.event_type}
                      {row.details?.source ? ` · ${SOURCE_LABELS[String(row.details.source)] ?? ''}` : ''}
                      {row.details?.order_id ? ` · заказ №${String(row.details.order_id)}` : ''}</span>
                    <ArchiveChange before={row.old_quantity} after={row.new_quantity} />
                  </div>
                  <div className="mt-0.5 font-mono">{row.barcode}</div>
                  <div className="mt-1 text-slate-400">{row.actor_name || 'Система'}{row.device_name ? ` · ${row.device_name}` : ''} · {archiveTime(row.occurred_at, row.timezone)}</div>
                </div>
              ))}
            </div>
          )}
    </Modal>
  )
}

export function WmsGeneralStockModal({ warehouseId, warehouseName, onClose }: { warehouseId: string; warehouseName: string; onClose: () => void }) {
  const [data, setData] = useState<StockData | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'catalog' | 'excel' | 'paste' | 'history' | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await fbsRpc<StockData>('get_wms_general_stock', { p_warehouse_id: warehouseId }))
      setError('')
    } catch (loadError) {
      setError(rpcError(loadError))
    }
  }, [warehouseId])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    const channel = client.channel(`wms-general-stock-${warehouseId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wms_general_stock', filter: `warehouse_id=eq.${warehouseId}` }, (payload) => {
        const row = payload.new as StockRow | undefined
        if (!row?.barcode) return
        setData((cur) => cur ? { ...cur, rows: [...cur.rows.filter((r) => r.barcode !== row.barcode), row].sort((a, b) => a.barcode.localeCompare(b.barcode)) } : cur)
      })
      .subscribe()
    return () => { void client.removeChannel(channel) }
  }, [warehouseId])

  const stock = useMemo(() => new Map((data?.rows ?? []).map((r) => [r.barcode, r.quantity])), [data])
  const catalog = useMemo(() => (data?.catalog ?? []).filter((p) => p.sizes.length > 0), [data?.catalog])
  const bySku = useMemo(() => {
    const map = new Map<string, { product: Product; size: string }>()
    for (const product of catalog) for (const size of product.sizes) for (const sku of size.skus) if (!map.has(sku)) map.set(sku, { product, size: size.size })
    return map
  }, [catalog])
  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('ru-RU')
    return (data?.rows ?? []).filter((row) => {
      if (!q) return true
      const info = bySku.get(row.barcode)
      return [row.barcode, info?.product.name, info?.product.vendor_code, info?.product.nm_id, info?.size].some((v) => String(v ?? '').toLocaleLowerCase('ru-RU').includes(q))
    })
  }, [bySku, data, query])
  const total = (data?.rows ?? []).reduce((sum, r) => sum + r.quantity, 0)
  const saved = async () => { await load(); setDialog(null) }

  return (
    <>
      <Modal open tall fill priority onClose={onClose} title="Общий остаток склада" description={warehouseName}>
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Название, артикул или баркод"
              className="min-w-[220px] flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-400" />
            <span className="px-2 text-sm font-semibold text-slate-700">Всего: {total}</span>
            {data?.can_manage && (
              <>
                <button type="button" className="elestet-btn elestet-btn-primary" onClick={() => setDialog('catalog')}>Каталог</button>
                <button type="button" className="elestet-btn" onClick={() => setDialog('excel')}>Excel</button>
                <button type="button" className="elestet-btn" onClick={() => setDialog('paste')}>Массовый ввод</button>
              </>
            )}
            <button type="button" className="elestet-btn is-quiet" onClick={() => setDialog('history')}>Архив</button>
          </div>
          {error && <p className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200">
            {!data && !error ? <p className="py-8 text-center text-sm text-slate-400">Загрузка…</p>
              : visible.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">Общий остаток пуст</p>
                : visible.map((row) => {
                  const info = bySku.get(row.barcode)
                  return (
                    <div key={row.barcode} className="flex items-center gap-3 border-b border-slate-100 px-4 py-2 last:border-0">
                      <PhotoThumb url={info?.product.photo_url ?? null} previewZIndex={90} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-800">{info?.product.name || 'Товар вне каталога'}{info ? ` · ${info.size}` : ''}</p>
                        <p className="truncate text-xs text-slate-400"><span className="font-mono">{row.barcode}</span>{info?.product.vendor_code ? ` · ${info.product.vendor_code}` : ''}</p>
                      </div>
                      <span className="text-sm font-semibold text-slate-800">{row.quantity}</span>
                    </div>
                  )
                })}
          </div>
        </div>
      </Modal>
      {dialog === 'catalog' && <CatalogDialog warehouseId={warehouseId} catalog={catalog} stock={stock} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog === 'excel' && <ExcelDialog warehouseId={warehouseId} stock={stock} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog === 'paste' && <PasteDialog warehouseId={warehouseId} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog === 'history' && <HistoryDialog warehouseId={warehouseId} onClose={() => setDialog(null)} />}
    </>
  )
}
