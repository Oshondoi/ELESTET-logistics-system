import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '../ui/Modal'
import { PhotoThumb } from '../ui/PhotoThumb'
import { KizLinkExcelDialog } from './KizLinkExcelDialog'
import { KizLinkClearAllDialog } from './KizLinkClearAllDialog'
import { showToast } from '../ui/Toast'
import { planKizLinkWrites, sharedGtinBarcodes } from '../../lib/kizLinkExcel'
import {
  clearKizBarcodeLink,
  fetchKizOrderSources,
  fetchStoreTeksherProducts,
  kizPhotoUrl,
  kizProductMatches,
  kizProductSearchExtras,
  kizSizeRows,
  saveKizBarcodeLink,
  type KizBarcodeLink,
  type KizGtinCard,
  type KizWbProduct,
} from '../../services/kizLinkService'

function GtinField({
  open,
  query,
  saved,
  draft,
  disabled,
  choices,
  onOpen,
  onQuery,
  onPick,
  onClear,
  onClose,
}: {
  open: boolean
  query: string
  saved: string | null
  draft: string | null | undefined
  disabled: boolean
  choices: Array<{ gtin: string; name: string | null; full_name: string | null; linked: boolean }>
  onOpen: () => void
  onQuery: (value: string) => void
  onPick: (gtin: string) => void
  onClear?: () => void
  onClose: () => void
}) {
  const anchorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect()
      const list = listRef.current
      if (!rect || !list) return
      const margin = 12
      const below = window.innerHeight - rect.bottom - margin
      const above = rect.top - margin
      const upward = below < 180 && above > below
      const maxHeight = Math.max(120, Math.min(240, upward ? above : below))
      const savedWidth = list.style.width
      list.style.width = 'max-content'
      const nodes = list.querySelectorAll<HTMLElement>('button, p')
      let content = 0
      nodes.forEach((node) => {
        const previous = node.style.width
        node.style.width = 'max-content'
        content = Math.max(content, node.scrollWidth)
        node.style.width = previous
      })
      list.style.width = savedWidth
      const borderX = parseFloat(getComputedStyle(list).borderLeftWidth) + parseFloat(getComputedStyle(list).borderRightWidth)
      let width = Math.min(Math.ceil(content + borderX), window.innerWidth - margin * 2)
      list.style.width = `${width}px`
      list.style.maxHeight = `${maxHeight}px`
      const scrollbar = list.offsetWidth - list.clientWidth - borderX
      if (scrollbar > 1) {
        width = Math.min(Math.ceil(width + scrollbar), window.innerWidth - margin * 2)
        list.style.width = `${width}px`
      }
      let left = rect.left
      if (left + width > window.innerWidth - margin) left = rect.right - width
      if (left < margin) left = margin
      if (left + width > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - margin - width)
      const top = upward ? rect.top - maxHeight - 4 : rect.bottom + 4
      list.style.left = `${left}px`
      list.style.top = `${top}px`
      setPlace((prev) => (
        prev && prev.left === left && prev.top === top && prev.width === width && prev.maxHeight === maxHeight
          ? prev
          : { left, top, width, maxHeight }
      ))
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open, choices])

  useEffect(() => {
    if (!open) return
    const onWheel = (event: WheelEvent) => {
      const list = listRef.current
      if (!list || event.ctrlKey || event.deltaY === 0) return
      const rect = list.getBoundingClientRect()
      const over = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
      if (!over) return
      event.preventDefault()
      event.stopPropagation()
      const line = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientHeight : 1
      list.scrollTop += event.deltaY * line
    }
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => window.removeEventListener('wheel', onWheel, { capture: true })
  }, [open, place])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchorRef.current?.contains(target) || listRef.current?.contains(target)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open, onClose])

  const shown = draft === undefined ? (saved ?? '') : (draft ?? '')
  const dirty = draft !== undefined && (draft ?? '') !== (saved ?? '')
  return (
    <div ref={anchorRef} className="relative">
      <input
        ref={inputRef}
        value={open ? query : shown}
        disabled={disabled}
        onFocus={onOpen}
        onBlur={(event) => {
          const next = event.relatedTarget
          if (!(next instanceof Node)) return
          if (anchorRef.current?.contains(next) || listRef.current?.contains(next)) return
          onClose()
        }}
        onChange={(event) => onQuery(event.target.value)}
        placeholder="Выберите GTIN"
        className={`w-full rounded-xl border px-3 py-2 font-mono text-sm outline-none placeholder:font-sans placeholder:text-slate-300 focus:border-emerald-400 disabled:bg-slate-50 ${shown && onClear ? 'pr-16' : ''} ${dirty ? 'border-amber-300 bg-amber-50' : shown && saved ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200'}`}
      />
      {shown && onClear && (
        <button type="button" disabled={disabled} onClick={onClear} className="absolute top-1/2 right-2 -translate-y-1/2 text-xs font-semibold text-red-600 hover:underline disabled:opacity-50">
          Снять
        </button>
      )}
      {open && createPortal(
        <div
          ref={listRef}
          className="fixed z-[80] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white shadow-xl"
          style={{
            left: place?.left ?? 0,
            top: place?.top ?? 0,
            width: place?.width,
            maxHeight: place?.maxHeight,
            visibility: place ? 'visible' : 'hidden',
          }}
        >
          {choices.length === 0 && <p className="px-3 py-2 text-xs text-slate-400">GTIN не найден</p>}
          {choices.map((card) => (
            <button
              key={card.gtin}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onPick(card.gtin)
                inputRef.current?.blur()
              }}
              className={`flex w-full flex-col border-b px-3 py-2 text-left last:border-0 ${card.linked ? 'border-emerald-100 bg-emerald-50 hover:bg-emerald-100' : 'border-rose-100 bg-rose-50 hover:bg-rose-100'}`}
            >
              <span className={`truncate text-sm ${card.linked ? 'text-emerald-800' : 'text-rose-700'}`}>{card.full_name || card.name || 'Без названия'}</span>
              <span className={`font-mono text-xs ${card.linked ? 'text-emerald-700' : 'text-rose-600'}`}>{card.gtin}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  )
}

export function KizLinkCard({ storeId, canManage, onOrder }: { storeId: string; canManage: boolean; onOrder?: () => void }) {
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState<number | null>(null)
  const [products, setProducts] = useState<KizWbProduct[]>([])
  const [links, setLinks] = useState<KizBarcodeLink[]>([])
  const [gtins, setGtins] = useState<KizGtinCard[]>([])
  const [query, setQuery] = useState('')
  const [listOpen, setListOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [gtinQuery, setGtinQuery] = useState('')
  const [openGtinBarcode, setOpenGtinBarcode] = useState<string | null>(null)
  const [pending, setPending] = useState<Record<string, string | null>>({})
  const [excelOpen, setExcelOpen] = useState(false)
  const [clearAllOpen, setClearAllOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [catalogReady, setCatalogReady] = useState(false)
  const loadSeq = useRef(0)

  async function reload() {
    const seq = ++loadSeq.current
    try {
      const [sources, storeGtins] = await Promise.all([
        fetchKizOrderSources(storeId),
        fetchStoreTeksherProducts(storeId),
      ])
      if (seq !== loadSeq.current) return
      setProducts(sources.products)
      setLinks(sources.links)
      setGtins(storeGtins)
      setCount(sources.links.length)
      setCatalogReady(true)
    } catch (loadFailure) {
      if (seq !== loadSeq.current) return
      throw loadFailure
    }
  }

  useEffect(() => {
    setCount(null)
    void fetchKizOrderSources(storeId)
      .then((sources) => setCount(sources.links.length))
      .catch(() => setCount(null))
  }, [storeId])

  useEffect(() => {
    if (!open) return
    let active = true
    setCatalogReady(false)
    setError(null)
    setQuery('')
    setListOpen(false)
    setSelectedIds([])
    setGtinQuery('')
    setOpenGtinBarcode(null)
    setPending({})
    setExcelOpen(false)
    setClearAllOpen(false)
    void reload().catch((loadFailure: unknown) => {
      if (!active) return
      setCatalogReady(true)
      setError(loadFailure instanceof Error ? loadFailure.message : 'Не удалось открыть связки.')
    })
    return () => {
      active = false
      loadSeq.current += 1
    }
  }, [open, storeId])

  const linkByBarcode = useMemo(() => new Map(links.map((link) => [link.wb_barcode, link.gtin])), [links])
  const gtinNow = (barcode: string) => (Object.prototype.hasOwnProperty.call(pending, barcode) ? pending[barcode] : linkByBarcode.get(barcode) ?? null)
  const productLinked = (product: KizWbProduct) => kizSizeRows(product).some((row) => Boolean(gtinNow(row.barcode)))
  const cardByGtin = useMemo(() => new Map(gtins.map((card) => [card.gtin, card])), [gtins])
  const linkedGtins = useMemo(() => {
    const byBarcode = new Map(links.map((link) => [link.wb_barcode, link.gtin]))
    for (const [barcode, gtin] of Object.entries(pending)) {
      if (gtin) byBarcode.set(barcode, gtin)
      else byBarcode.delete(barcode)
    }
    return new Set(byBarcode.values())
  }, [links, pending])
  const found = products.filter((product) => !selectedIds.includes(product.id) && kizProductMatches(product, query, kizProductSearchExtras(product, linkByBarcode, cardByGtin))).slice(0, 40)
  const selected = selectedIds
    .map((id) => products.find((product) => product.id === id))
    .filter((product): product is KizWbProduct => Boolean(product))
  const gtinChoices = gtins
    .filter((card) => {
      const needle = gtinQuery.trim().toLowerCase()
      if (!needle) return true
      return [card.gtin, card.name, card.full_name].some((value) => (value ?? '').toLowerCase().includes(needle))
    })
    .map((card) => ({ ...card, linked: linkedGtins.has(card.gtin) }))
    .sort((left, right) => Number(left.linked) - Number(right.linked))

  const visibleBarcodes = new Set(selected.flatMap((product) => kizSizeRows(product).map((row) => row.barcode)))
  const changed = Object.entries(pending).filter(([barcode, gtin]) => visibleBarcodes.has(barcode) && (linkByBarcode.get(barcode) ?? null) !== gtin)
  const clears = changed.filter((entry) => entry[1] === null).map(([barcode]) => barcode)
  const desired = changed
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
    .map(([barcode, gtin]) => ({ barcode, gtin }))
  const currentLinks = links
    .filter((link) => !clears.includes(link.wb_barcode))
    .map((link) => ({ barcode: link.wb_barcode, gtin: link.gtin }))
  const linkPlan = planKizLinkWrites(desired, currentLinks)
  const hasEdits = clears.length > 0 || linkPlan.order.length > 0
  const sharedNotes = [...sharedGtinBarcodes(linkPlan.order, currentLinks)].map(([gtin, barcodes]) => `GTIN ${gtin} будет связан с несколькими баркодами: ${barcodes.join(', ')}.`)

  async function applyPending() {
    if (!canManage || saving || !hasEdits || linkPlan.errors.length > 0) return
    setSaving(true)
    setError(null)
    try {
      for (const barcode of clears) await clearKizBarcodeLink(storeId, barcode)
      for (const row of linkPlan.order) await saveKizBarcodeLink(storeId, row.barcode, row.gtin)
      setPending({})
      setOpenGtinBarcode(null)
      setGtinQuery('')
      await reload()
    } catch (saveFailure: unknown) {
      setError(saveFailure instanceof Error ? saveFailure.message : 'Не удалось сохранить связку.')
      await reload()
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="flex h-full flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
        <div className="text-2xl">🔗</div>
        <p className="mt-2 text-sm font-semibold text-slate-800">GTIN и КИЗы</p>
        <p className="mt-1 text-xl font-bold text-slate-800">{count === null ? '—' : count}</p>
        <p className="text-xs text-slate-500">баркодов с GTIN</p>
        <div className="mt-3 flex flex-col gap-2">
          <button type="button" onClick={() => { setCatalogReady(false); setError(null); setOpen(true) }} className="flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
            {canManage ? 'Связать' : 'Смотреть'}
          </button>
          {onOrder && (
            <button type="button" onClick={onOrder} className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700">
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12l7-7 7 7"/></svg>
              Заказать КИЗы
            </button>
          )}
        </div>
      </div>
      {open && createPortal(
      <>
      <Modal
        open
        tall
        fill
        onClose={() => setOpen(false)}
        title="Связка баркода и GTIN"
        footer={(
          <div className="flex items-center justify-between gap-3">
            {canManage ? (
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" onClick={() => setExcelOpen(true)} className="flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700">
                  Действия с Excel
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <path d="M14 2v6h6" />
                    <path d="m8 13 4 5M12 13l-4 5" />
                    <path d="M15 13h2M15 16h2M15 19h2" />
                  </svg>
                </button>
                <button type="button" disabled={!catalogReady || saving || links.length === 0} onClick={() => setClearAllOpen(true)} className="flex h-10 items-center rounded-xl px-3 text-sm font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 disabled:hover:bg-transparent">
                  Очистить все связки
                </button>
              </div>
            ) : <span />}
            <div className="flex gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
              {canManage && (
                <button type="button" disabled={saving || !hasEdits || linkPlan.errors.length > 0} onClick={() => void applyPending()} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                  {saving ? 'Сохраняем…' : 'Сохранить'}
                </button>
              )}
            </div>
          </div>
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {(error || linkPlan.errors.length > 0 || sharedNotes.length > 0 || !canManage || (catalogReady && (products.length === 0 || gtins.length === 0))) && (
            <div className="shrink-0 space-y-2 border-b border-slate-100 px-4 py-3">
              {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
              {linkPlan.errors.length > 0 && <div className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{linkPlan.errors.map((problem) => <p key={problem}>{problem}</p>)}</div>}
              {sharedNotes.length > 0 && <div className="max-h-32 overflow-y-auto rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{sharedNotes.map((note) => <p key={note}>{note}</p>)}</div>}
              {!canManage && <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-500">Менять связку может владелец, администратор или сотрудник с правом «Связка баркода и GTIN».</p>}
              {catalogReady && !error && products.length === 0 && <p className="text-sm text-slate-500">В этом магазине нет товаров WB. Сначала обновите их на странице товаров.</p>}
              {catalogReady && !error && gtins.length === 0 && <p className="text-sm text-slate-500">В базе нет товаров Teksher. Сначала нажмите «Обновить» на вкладке «Товары (GTIN)».</p>}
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
                placeholder="Название, артикул, баркод или GTIN"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400"
              />
              {listOpen && (
                <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                  {found.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                  {found.map((product) => {
                    const linked = productLinked(product)
                    return (
                    <button
                      key={product.id}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSelectedIds((current) => [...current, product.id])
                        setQuery('')
                        setListOpen(true)
                      }}
                      className={`flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 ${linked ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}
                    >
                      <PhotoThumb url={kizPhotoUrl(product.photos)} previewZIndex={80} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-800">{product.name || 'Без названия'}</span>
                        <span className="block truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || 'без артикула продавца'}</span>
                        {linked
                          ? <span className="block text-xs font-medium text-emerald-700">Есть связка</span>
                          : <span className="block text-xs font-medium text-rose-700">Нет связки с GTIN</span>}
                      </span>
                    </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4" onScroll={() => setOpenGtinBarcode(null)}>
              {selected.length === 0 && <p className="text-sm text-slate-400">Выберите артикул слева. Размеры и GTIN появятся здесь.</p>}
              <div className="space-y-3">
                {selected.map((product) => {
                  const rows = kizSizeRows(product)
                  const linked = productLinked(product)
                  return (
                    <section key={product.id} className={`rounded-2xl border p-3 ${linked ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'}`}>
                      <div className="flex items-start gap-3">
                        <PhotoThumb url={kizPhotoUrl(product.photos)} className="h-14 w-11 rounded-lg" previewZIndex={80} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-slate-800">{product.name || 'Без названия'}</p>
                          <p className="truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || '—'} · {product.color || 'цвет не указан'}</p>
                          <p className={`mt-1 text-xs font-medium ${linked ? 'text-emerald-700' : 'text-rose-700'}`}>{linked ? 'Есть связка' : 'Нет связки с GTIN'}</p>
                        </div>
                        <button
                          type="button"
                          aria-label="Убрать товар"
                          onClick={() => {
                            const barcodes = new Set(kizSizeRows(product).map((row) => row.barcode))
                            setPending((current) => Object.fromEntries(Object.entries(current).filter(([barcode]) => !barcodes.has(barcode))))
                            setSelectedIds((current) => current.filter((id) => id !== product.id))
                          }}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                        </button>
                      </div>
                      <div className="mt-3 space-y-2">
                        {rows.map((row) => {
                          const saved = linkByBarcode.get(row.barcode) ?? null
                          const draft = Object.prototype.hasOwnProperty.call(pending, row.barcode) ? pending[row.barcode] : undefined
                          const choosing = openGtinBarcode === row.barcode
                          return (
                            <div key={row.rowKey} className="flex items-center gap-3">
                              <div className="min-w-0 flex-1 text-sm">
                                <span className="font-medium text-slate-700">{row.techSize}</span>
                                <span className="ml-2 font-mono text-xs text-slate-400">{row.barcode}</span>
                              </div>
                              <div className="w-72 shrink-0">
                                {row.barcode === '—' ? (
                                  <p className="text-xs text-amber-700">Нет баркода</p>
                                ) : (
                                  <GtinField
                                    open={choosing}
                                    query={choosing ? gtinQuery : ''}
                                    saved={saved}
                                    draft={draft}
                                    disabled={!canManage || saving}
                                    choices={choosing ? gtinChoices : []}
                                    onOpen={() => { setOpenGtinBarcode(row.barcode); setGtinQuery('') }}
                                    onClose={() => setOpenGtinBarcode((current) => current === row.barcode ? null : current)}
                                    onQuery={(value) => { setOpenGtinBarcode(row.barcode); setGtinQuery(value) }}
                                    onPick={(gtin) => {
                                      setPending((current) => {
                                        if (gtin === saved) {
                                          const next = { ...current }
                                          delete next[row.barcode]
                                          return next
                                        }
                                        return { ...current, [row.barcode]: gtin }
                                      })
                                      setOpenGtinBarcode(null)
                                      setGtinQuery('')
                                    }}
                                    onClear={() => {
                                      setPending((current) => {
                                        if (!saved) {
                                          const next = { ...current }
                                          delete next[row.barcode]
                                          return next
                                        }
                                        return { ...current, [row.barcode]: null }
                                      })
                                    }}
                                  />
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      </Modal>
      {excelOpen && (
        <KizLinkExcelDialog
          storeId={storeId}
          products={products}
          gtins={gtins}
          links={links}
          onClose={() => setExcelOpen(false)}
          onApplied={async () => { setPending({}); await reload() }}
        />
      )}
      {clearAllOpen && canManage && (
        <KizLinkClearAllDialog
          storeId={storeId}
          count={links.length}
          onClose={() => setClearAllOpen(false)}
          onPartial={async () => { setPending({}); await reload() }}
          onCleared={async (cleared) => {
            setPending({})
            setOpenGtinBarcode(null)
            setGtinQuery('')
            setClearAllOpen(false)
            showToast(`Связки очищены: ${cleared}.`, 'success')
            await reload().catch((failure: unknown) => setError(failure instanceof Error ? failure.message : 'Не удалось обновить связки.'))
          }}
        />
      )}
      </>,
      document.body,
      )}
    </>
  )
}
