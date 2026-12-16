import { useEffect, useState } from 'react'
import { Modal } from '../ui/Modal'
import { FinanceCostExcelDialog } from './FinanceCostExcelDialog'
import { FinanceCostPasteDialog } from './FinanceCostPasteDialog'
import { PhotoThumb } from '../ui/PhotoThumb'
import { supabase } from '../../lib/supabase'
import { updateProductsCost } from '../../services/productService'
import {
  kizPhotoUrl,
  kizProductMatches,
  kizSizeRows,
  type KizWbProduct,
} from '../../services/kizLinkService'

const costText = (raw: string) => {
  const cleaned = raw.replace(/[^\d,]/g, '')
  const [whole, ...rest] = cleaned.split(',')
  if (rest.length === 0) return whole
  return `${whole},${rest.join('').slice(0, 2)}`
}

const asStrings = (value: unknown) => Array.isArray(value) ? value.map((item) => String(item)) : []

const formatCost = (value: number | string | null | undefined) => {
  if (value == null || value === '') return ''
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return ''
  return String(parsed).replace('.', ',')
}

const parseCost = (value: string) => {
  const normalized = value.trim().replace(',', '.')
  if (!normalized) return null
  const parsed = Number(normalized)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Себестоимость должна быть числом 0 или больше')
  return Math.round(parsed * 100) / 100
}

export function FinanceCostModal({
  open,
  scope,
  storeId,
  reportId,
  onClose,
}: {
  open: boolean
  scope: 'all' | 'report'
  storeId: string
  reportId: string
  onClose: () => void
}) {
  const [products, setProducts] = useState<KizWbProduct[]>([])
  const [barcodes, setBarcodes] = useState<Set<string>>(new Set())
  const [nmIds, setNmIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [listOpen, setListOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [costs, setCosts] = useState<Record<string, string>>({})
  const [bySize, setBySize] = useState(false)
  const [sizeOverride, setSizeOverride] = useState<Record<string, boolean>>({})
  const [storedCost, setStoredCost] = useState<Record<string, number | null>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [excelOpen, setExcelOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)

  useEffect(() => {
    if (!open || !storeId) return
    setQuery('')
    setListOpen(false)
    setSelectedIds([])
    setCosts({})
    setBySize(false)
    setSizeOverride({})
    setStoredCost({})
    setSaveError(null)
    setExcelOpen(false)
    setPasteOpen(false)
    setBarcodes(new Set())
    setNmIds(new Set())
    setLoading(true)
    setLoadError(null)
    if (!supabase) {
      setLoadError('База не настроена. Обновите страницу.')
      setLoading(false)
      return
    }
    const client = supabase as unknown as {
      from: (table: string) => {
        select: (columns: string) => {
          eq: (column: string, value: string) => {
            eq: (column: string, value: string) => Promise<{ data: Array<{ nm_id: number; cost_price: number | string | null }> | null; error: { message: string } | null }>
          } & Promise<{ data: unknown; error: { message: string } | null }>
        }
      }
      rpc: (name: string, args: Record<string, string>) => Promise<{ data: unknown; error: { message: string } | null }>
    }
    void Promise.all([
      client.from('products').select('id,nm_id,vendor_code,name,brand,color,barcodes,photos,sizes,cost_price').eq('store_id', storeId),
      scope === 'report' && reportId
        ? client.rpc('wb_finance_report_presence', { p_store_id: storeId, p_report_id: reportId })
        : Promise.resolve({ data: null, error: null }),
      scope === 'report' && reportId
        ? client.from('wb_finance_report_costs').select('nm_id,cost_price').eq('store_id', storeId).eq('report_id', reportId)
        : Promise.resolve({ data: [] as Array<{ nm_id: number; cost_price: number | string | null }>, error: null }),
    ]).then(([productsResult, presenceResult, reportCostsResult]) => {
      if (productsResult.error) {
        setLoadError('Не удалось загрузить товары магазина.')
        setProducts([])
        return
      }
      const rows = (productsResult.data ?? []) as Array<KizWbProduct & { cost_price?: number | string | null }>
      setProducts(rows)
      const overrideByNm = new Map((reportCostsResult.data ?? []).map((row) => [String(row.nm_id), row.cost_price]))
      const nextCosts: Record<string, string> = {}
      const nextStored: Record<string, number | null> = {}
      rows.forEach((product) => {
        const own = overrideByNm.has(String(product.nm_id)) ? overrideByNm.get(String(product.nm_id)) : product.cost_price
        const text = formatCost(own)
        nextCosts[product.id] = text
        nextStored[product.id] = text ? parseCost(text) : null
        kizSizeRows(product).forEach((row) => { nextCosts[row.rowKey] = text })
      })
      setCosts(nextCosts)
      setStoredCost(nextStored)
      const presence = presenceResult.data as { barcodes?: unknown; nm_ids?: unknown } | null
      setBarcodes(new Set(asStrings(presence?.barcodes)))
      setNmIds(new Set(asStrings(presence?.nm_ids)))
    }).finally(() => setLoading(false))
  }, [open, scope, storeId, reportId])

  const inReport = (product: KizWbProduct) =>
    nmIds.has(String(product.nm_id)) || kizSizeRows(product).some((row) => row.barcode !== '—' && barcodes.has(row.barcode))

  const selected = selectedIds
    .map((id) => products.find((product) => product.id === id))
    .filter((product): product is KizWbProduct => Boolean(product))
  const found = products
    .map((product, index) => ({ product, index, here: inReport(product) }))
    .filter((item) => !selectedIds.includes(item.product.id) && kizProductMatches(item.product, query))
    .sort((a, b) => Number(b.here) - Number(a.here) || a.index - b.index)
    .slice(0, 40)

  const save = async () => {
    const patches: { id: string; cost_price: number | null }[] = []
    const problems: string[] = []
    selected.forEach((product) => {
      const rows = kizSizeRows(product)
      const cardBySize = sizeOverride[product.id] ?? bySize
      let draft = costs[product.id] ?? ''
      if (cardBySize) {
        const values = rows.map((row) => costs[row.rowKey] ?? '')
        if (!values.every((value) => value === values[0])) {
          problems.push(`${product.name || product.nm_id}: у размеров разная цена`)
          return
        }
        draft = values[0] ?? ''
      }
      try {
        const price = parseCost(draft)
        if (price !== (storedCost[product.id] ?? null)) patches.push({ id: product.id, cost_price: price })
      } catch (error) {
        problems.push(error instanceof Error ? `${product.name || product.nm_id}: ${error.message}` : 'Не удалось прочитать цену')
      }
    })
    if (problems.length) {
      setSaveError(problems.join('. '))
      if (!patches.length) return
    } else {
      setSaveError(null)
    }
    if (!patches.length) return
    setSaving(true)
    try {
      if (scope === 'report') {
        if (!reportId || !supabase) throw new Error('Отчёт не выбран')
        const rows = patches.flatMap((patch) => {
          const product = selected.find((item) => item.id === patch.id)
          if (!product) return []
          return [{ store_id: storeId, report_id: reportId, nm_id: product.nm_id, cost_price: patch.cost_price }]
        })
        const { error } = await (supabase as unknown as {
          from: (table: string) => {
            upsert: (values: unknown[], options: { onConflict: string }) => Promise<{ error: { message: string } | null }>
          }
        }).from('wb_finance_report_costs').upsert(rows, { onConflict: 'store_id,report_id,nm_id' })
        if (error) throw new Error(error.message)
      } else {
        await updateProductsCost(patches)
      }
      setStoredCost((current) => {
        const next = { ...current }
        patches.forEach((patch) => { next[patch.id] = patch.cost_price })
        return next
      })
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Не удалось сохранить себестоимость')
    } finally {
      setSaving(false)
    }
  }

  const applyExcel = (saved: { nmId: string; cost: number }[]) => {
    const text = (cost: number) => String(cost).replace('.', ',')
    setCosts((current) => {
      const next = { ...current }
      saved.forEach((row) => {
        const product = products.find((item) => String(item.nm_id) === row.nmId)
        if (!product) return
        next[product.id] = text(row.cost)
        kizSizeRows(product).forEach((size) => { next[size.rowKey] = text(row.cost) })
      })
      return next
    })
    setStoredCost((current) => {
      const next = { ...current }
      saved.forEach((row) => {
        const product = products.find((item) => String(item.nm_id) === row.nmId)
        if (product) next[product.id] = row.cost
      })
      return next
    })
    setSaveError(null)
  }

  return (
    <>
    <Modal
      open={open}
      tall
      fill
      onClose={onClose}
      title={scope === 'all' ? 'Себестоимость всех отчётов' : 'Себестоимость отчёта'}
      footer={(
        <div className="flex items-center justify-between gap-3">
          <div className="flex shrink-0 items-center">
            <button type="button" onClick={() => setExcelOpen(true)} className="flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700">
              Действия с Excel
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
                <path d="m8 13 4 5M12 13l-4 5" />
                <path d="M15 13h2M15 16h2M15 19h2" />
              </svg>
            </button>
            <button type="button" onClick={() => setPasteOpen(true)} className="flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700">
              Массовый ввод
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="8" y="8" width="12" height="12" rx="2" />
                <path d="M4 16V6a2 2 0 0 1 2-2h10" />
              </svg>
            </button>
          </div>
          <p className="min-w-0 flex-1 text-sm text-red-600">{saveError}</p>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
            <button type="button" onClick={() => void save()} disabled={saving || selected.length === 0} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
              {saving ? 'Сохраняем…' : 'Сохранить'}
            </button>
          </div>
        </div>
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {loadError && (
          <div className="shrink-0 border-b border-slate-100 px-4 py-3">
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[40%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Артикул</label>
            <input
              value={query}
              onMouseDown={() => setListOpen(true)}
              onFocus={() => setListOpen(true)}
              onChange={(event) => { setQuery(event.target.value); setListOpen(true) }}
              placeholder="Название, артикул или баркод"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400"
            />
            {listOpen && (
              <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                {loading && <p className="px-3 py-2 text-sm text-slate-400">Загружаем товары…</p>}
                {!loading && found.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                {found.map(({ product, here }) => (
                  <button
                    key={product.id}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setSelectedIds((current) => [...current, product.id])
                      setQuery('')
                      setListOpen(true)
                    }}
                    className={`flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 ${here ? 'bg-emerald-50 hover:bg-emerald-100' : 'hover:bg-slate-50'}`}
                  >
                    <PhotoThumb url={kizPhotoUrl(product.photos)} previewZIndex={80} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-800">{product.name || 'Без названия'}</span>
                      <span className="block truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || 'без артикула продавца'}</span>
                      {here && <span className="block text-xs font-medium text-emerald-700">Присутствует</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center justify-end px-4 pt-4">
              <button
                type="button"
                aria-pressed={bySize}
                onClick={() => {
                  setBySize((current) => {
                    if (current) {
                      setCosts((costsNow) => {
                        const next = { ...costsNow }
                        selected.forEach((product) => {
                          const values = kizSizeRows(product).map((row) => costsNow[row.rowKey] ?? '')
                          next[product.id] = values.every((value) => value === values[0]) ? values[0] : ''
                        })
                        return next
                      })
                    }
                    return !current
                  })
                  setSizeOverride({})
                }}
                className={`elestet-btn${bySize ? ' is-on' : ''}`}
              >
                По размерам
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            {selected.length === 0 && <p className="text-sm text-slate-400">Выберите артикул слева. Размеры и себестоимость появятся здесь.</p>}
            <div className="space-y-3">
              {selected.map((product) => {
                const here = inReport(product)
                const rows = kizSizeRows(product)
                const cardBySize = sizeOverride[product.id] ?? bySize
                const writeArticle = (raw: string) => {
                  const text = costText(raw)
                  setCosts((current) => {
                    const next = { ...current, [product.id]: text }
                    rows.forEach((row) => { next[row.rowKey] = text })
                    return next
                  })
                }
                return (
                <section key={product.id} className={`rounded-2xl border p-3 ${here ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'}`}>
                  <div className="flex items-start gap-3">
                    <PhotoThumb url={kizPhotoUrl(product.photos)} className="h-14 w-11 rounded-lg" previewZIndex={80} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{product.name || 'Без названия'}</p>
                      <p className="truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || '—'} · {product.color || 'цвет не указан'}</p>
                      {here && <p className="mt-1 text-xs font-medium text-emerald-700">Присутствует</p>}
                    </div>
                    <button
                      type="button"
                      aria-pressed={cardBySize}
                      onClick={() => {
                        if (cardBySize) {
                          const values = rows.map((row) => costs[row.rowKey] ?? '')
                          const shared = values.every((value) => value === values[0]) ? values[0] : ''
                          setCosts((current) => ({ ...current, [product.id]: shared }))
                        }
                        setSizeOverride((current) => ({ ...current, [product.id]: !cardBySize }))
                      }}
                      className={`elestet-btn elestet-btn-compact${cardBySize ? ' is-on' : ''}`}
                    >
                      По размерам
                    </button>
                    <button
                      type="button"
                      aria-label="Убрать товар"
                      onClick={() => {
                        const keys = new Set([product.id, ...rows.map((row) => row.rowKey)])
                        setCosts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.has(key))))
                        setSizeOverride((current) => {
                          const next = { ...current }
                          delete next[product.id]
                          return next
                        })
                        setSelectedIds((current) => current.filter((id) => id !== product.id))
                      }}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                    </button>
                  </div>
                  {cardBySize ? (
                  <div className="mt-3 space-y-2">
                    {rows.map((row) => (
                      <div key={row.rowKey} className="flex items-center gap-3">
                        <div className="min-w-0 flex-1 text-sm">
                          <span className="font-medium text-slate-700">{row.techSize}</span>
                          <span className="ml-2 font-mono text-xs text-slate-400">{row.barcode}</span>
                        </div>
                        <input
                          value={costs[row.rowKey] ?? ''}
                          onChange={(event) => setCosts((current) => ({ ...current, [row.rowKey]: costText(event.target.value) }))}
                          placeholder="0"
                          inputMode="decimal"
                          aria-label={`Себестоимость ${row.techSize}`}
                          className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-sm outline-none placeholder:text-slate-300 focus:border-emerald-400"
                        />
                      </div>
                    ))}
                  </div>
                  ) : (
                  <div className="mt-3 flex justify-end">
                    <input
                      value={costs[product.id] ?? ''}
                      onChange={(event) => writeArticle(event.target.value)}
                      placeholder="0"
                      inputMode="decimal"
                      aria-label="Себестоимость артикула"
                      className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-sm outline-none placeholder:text-slate-300 focus:border-emerald-400"
                    />
                  </div>
                  )}
                </section>
                )
              })}
            </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
    {excelOpen && (
      <FinanceCostExcelDialog
        scope={scope}
        storeId={storeId}
        reportId={reportId}
        products={products}
        onClose={() => setExcelOpen(false)}
        onApplied={applyExcel}
      />
    )}
    {pasteOpen && (
      <FinanceCostPasteDialog
        scope={scope}
        storeId={storeId}
        reportId={reportId}
        products={products}
        onClose={() => setPasteOpen(false)}
        onApplied={applyExcel}
      />
    )}
    </>
  )
}
