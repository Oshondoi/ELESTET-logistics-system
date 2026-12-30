import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { supabase } from '../../lib/supabase'
import { toUserMessage } from '../../lib/userMessage'
import { invokeFbs } from '../../services/fbsApi'
import { PhotoThumb } from '../ui/PhotoThumb'
import { FbsWarehouseSelect } from './FbsWarehouseSelect'

interface WbWarehouse {
  id: number
  name: string
  displayName?: string
}

interface FbsSourceWarehouse {
  id: string
  name: string
}

interface StockCatalogRow {
  product_id: string
  nm_id: number
  chrt_id: number
  barcode: string
  tech_size: string
  product_name: string
  vendor_code: string | null
  brand: string | null
  color: string | null
  photo_url: string | null
  physical_quantity: number
  reserved_quantity: number
  awaiting_quantity: number
  available_quantity: number
  unassigned_quantity: number
}

interface StockUpdateRow {
  operation_id: string
  status: 'confirmed' | 'mismatch' | 'failed'
  created_at: string
}

type StockFilter = 'all' | 'positive' | 'changed' | 'difference' | 'zero' | 'errors'

interface Props {
  accountId: string
  storeId: string
  warehouses: WbWarehouse[]
  sourceWarehouses: FbsSourceWarehouse[]
  canManage: boolean
  warehouseControlsContainerId: string
}

const PAGE_SIZE = 1000

function splitIntoChunks<T>(values: T[], size: number) {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

function parseAmount(value: string) {
  if (!/^\d+$/.test(value)) return null
  const amount = Number(value)
  return Number.isSafeInteger(amount) && amount >= 0 && amount <= 1_000_000_000 ? amount : null
}

export function FbsStocksPanel({ accountId, storeId, warehouses, sourceWarehouses, canManage, warehouseControlsContainerId }: Props) {
  const warehouseStorageKey = `fbs_stock_warehouse_${accountId}_${storeId}`
  const sourceWarehouseStorageKey = `fbs_stock_source_warehouse_${accountId}_${storeId}`
  const [warehouseId, setWarehouseId] = useState<number>(0)
  const [sourceWarehouseId, setSourceWarehouseId] = useState('')
  const [boxCatalog, setCatalog] = useState<StockCatalogRow[]>([])
  const [stockSource, setStockSource] = useState<'boxes' | 'general'>('boxes')
  const [generalStock, setGeneralStock] = useState<Record<number, number> | null>(null)
  const catalog = useMemo(() => stockSource === 'general' && generalStock
    ? boxCatalog.map((row) => ({ ...row, available_quantity: generalStock[row.chrt_id] ?? 0, unassigned_quantity: 0 }))
    : boxCatalog, [boxCatalog, generalStock, stockSource])
  const [wbAmounts, setWbAmounts] = useState<Record<number, number>>({})
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [errorChrtIds, setErrorChrtIds] = useState<Set<number>>(new Set())
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<StockFilter>('all')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null)
  const [history, setHistory] = useState<StockUpdateRow[]>([])
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null)
  const [warehouseControlsTarget, setWarehouseControlsTarget] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setWarehouseControlsTarget(document.getElementById(warehouseControlsContainerId))
  }, [warehouseControlsContainerId])

  useEffect(() => {
    const saved = Number(localStorage.getItem(warehouseStorageKey))
    const next = warehouses.some((warehouse) => warehouse.id === saved) ? saved : (warehouses[0]?.id ?? 0)
    setWarehouseId(next)
  }, [warehouseStorageKey, warehouses])

  useEffect(() => {
    const saved = localStorage.getItem(sourceWarehouseStorageKey) ?? ''
    const next = sourceWarehouses.some((warehouse) => warehouse.id === saved)
      ? saved
      : (sourceWarehouses[0]?.id ?? '')
    setSourceWarehouseId(next)
  }, [sourceWarehouseStorageKey, sourceWarehouses])

  // Parent background updates recreate warehouse arrays without changing the
  // selected warehouse. Discard edits only when the actual stock scope changes.
  useEffect(() => {
    setDrafts({})
    setErrorChrtIds(new Set())
    setFilter('all')
    setConfirmOpen(false)
  }, [accountId, storeId, warehouseId, sourceWarehouseId])

  const loadHistory = useCallback(async (selectedWarehouseId: number) => {
    if (!supabase || !storeId || !selectedWarehouseId) return
    const { data, error } = await (supabase as any)
      .from('fbs_stock_updates')
      .select('operation_id,status,created_at')
      .eq('store_id', storeId)
      .eq('wb_warehouse_id', selectedWarehouseId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) throw error
    setHistory((data ?? []) as StockUpdateRow[])
  }, [storeId])

  const loadStocks = useCallback(async () => {
    if (!supabase || !accountId || !storeId || !warehouseId || !sourceWarehouseId) return
    setLoading(true)
    setNotice(null)
    try {
      const rows: StockCatalogRow[] = []
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await (supabase as any)
          .rpc('get_fbs_stock_catalog_for_warehouse', {
            p_account_id: accountId,
            p_store_id: storeId,
            p_wms_warehouse_id: sourceWarehouseId,
          })
          .range(from, from + PAGE_SIZE - 1)
        if (error) throw error
        const page = (data ?? []) as StockCatalogRow[]
        rows.push(...page)
        if (page.length < PAGE_SIZE) break
      }

      const amounts: Record<number, number> = {}
      for (const chrtIds of splitIntoChunks(rows.map((row) => Number(row.chrt_id)), PAGE_SIZE)) {
        const response = await invokeFbs(storeId, {
          action: 'get_stocks',
          wb_warehouse_id: warehouseId,
          chrt_ids: chrtIds,
        })
        for (const stock of response.stocks ?? []) amounts[Number(stock.chrtId)] = Number(stock.amount) || 0
      }
      const normalizedRows = rows.map((row) => ({
        ...row,
        physical_quantity: Number(row.physical_quantity ?? 0),
        reserved_quantity: Number(row.reserved_quantity ?? 0),
        awaiting_quantity: Number(row.awaiting_quantity ?? 0),
        available_quantity: Number(row.available_quantity ?? 0),
        unassigned_quantity: Number(row.unassigned_quantity ?? 0),
      }))
      setCatalog(normalizedRows)
      setWbAmounts(amounts)
      setDrafts({})
      setErrorChrtIds(new Set())
      setLastLoadedAt(new Date())
      await loadHistory(warehouseId)
      const unassignedUnits = normalizedRows.reduce((total, row) => total + row.unassigned_quantity, 0)
      if (unassignedUnits > 0) {
        setNotice({
          kind: 'error',
          text: `${unassignedUnits} шт. находятся в старых партиях без внутреннего склада. Массовая подстановка заблокирована: сначала укажите склад у этих партий.`,
        })
      }
    } catch (loadError) {
      setNotice({ kind: 'error', text: toUserMessage(loadError) })
    } finally {
      setLoading(false)
    }
  }, [accountId, loadHistory, sourceWarehouseId, storeId, warehouseId])

  useEffect(() => {
    if (warehouseId) void loadStocks()
  }, [loadStocks, warehouseId])

  useEffect(() => {
    setGeneralStock(null)
    if (stockSource !== 'general' || !supabase || !accountId || !storeId || !sourceWarehouseId) return
    let cancelled = false
    void (async () => {
      const next: Record<number, number> = {}
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await (supabase as any)
          .rpc('get_fbs_general_stock', { p_account_id: accountId, p_store_id: storeId, p_wms_warehouse_id: sourceWarehouseId })
          .order('chrt_id')
          .range(from, from + PAGE_SIZE - 1)
        if (error) throw error
        const page = (data ?? []) as Array<{ chrt_id: number; quantity: number }>
        for (const row of page) next[Number(row.chrt_id)] = Number(row.quantity) || 0
        if (page.length < PAGE_SIZE) break
      }
      if (!cancelled) setGeneralStock(next)
    })().catch((loadError) => {
      if (cancelled) return
      setStockSource('boxes')
      setNotice({ kind: 'error', text: toUserMessage(loadError) })
    })
    return () => { cancelled = true }
  }, [accountId, boxCatalog, sourceWarehouseId, stockSource, storeId])

  const changedRows = useMemo(() => catalog.flatMap((row) => {
    const draft = drafts[row.chrt_id]
    if (draft == null) return []
    const amount = parseAmount(draft)
    if (amount == null || amount === (wbAmounts[row.chrt_id] ?? 0)) return []
    return [{ row, amount }]
  }), [catalog, drafts, wbAmounts])

  const invalidCount = useMemo(() => Object.entries(drafts).filter(([, value]) => parseAmount(value) == null).length, [drafts])

  const wbSummary = useMemo(() => {
    let positions = 0
    let units = 0
    for (const row of catalog) {
      const amount = wbAmounts[row.chrt_id] ?? 0
      if (amount > 0) positions += 1
      units += amount
    }
    return { positions, units }
  }, [catalog, wbAmounts])

  const visibleRows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('ru-RU')
    const rows = catalog.filter((row) => {
      const current = wbAmounts[row.chrt_id] ?? 0
      const isChanged = drafts[row.chrt_id] != null && parseAmount(drafts[row.chrt_id]) !== current
      const matchesFilter = filter === 'all'
        || (filter === 'positive' && current > 0)
        || (filter === 'changed' && isChanged)
        || (filter === 'difference' && row.available_quantity !== current)
        || (filter === 'zero' && current === 0)
        || (filter === 'errors' && errorChrtIds.has(row.chrt_id))
      if (!matchesFilter) return false
      if (!query) return true
      return [row.product_name, row.vendor_code, row.brand, row.barcode, row.nm_id, row.chrt_id, row.tech_size, row.color]
        .some((value) => String(value ?? '').toLocaleLowerCase('ru-RU').includes(query))
    })

    // В первую очередь показываем реальные ненулевые остатки WB. Иначе при
    // большом каталоге первые сотни нулевых строк выглядят как пустой склад.
    return rows.sort((left, right) => {
      const amountDifference = (wbAmounts[right.chrt_id] ?? 0) - (wbAmounts[left.chrt_id] ?? 0)
      if (amountDifference !== 0) return amountDifference
      return String(left.product_name ?? '').localeCompare(String(right.product_name ?? ''), 'ru-RU')
    })
  }, [catalog, drafts, errorChrtIds, filter, search, wbAmounts])

  const historyOperations = useMemo(() => {
    const grouped = new Map<string, { id: string; createdAt: string; confirmed: number; mismatch: number; failed: number }>()
    for (const row of history) {
      const operation = grouped.get(row.operation_id) ?? { id: row.operation_id, createdAt: row.created_at, confirmed: 0, mismatch: 0, failed: 0 }
      operation[row.status] += 1
      grouped.set(row.operation_id, operation)
    }
    return Array.from(grouped.values()).slice(0, 5)
  }, [history])

  const applyAvailableAmounts = () => {
    if (!canManage) return
    const unassignedUnits = catalog.reduce((total, row) => total + row.unassigned_quantity, 0)
    if (unassignedUnits > 0) {
      setNotice({ kind: 'error', text: `Нельзя безопасно подставить остатки: ${unassignedUnits} шт. ещё не распределены по внутренним складам.` })
      return
    }
    const next: Record<number, string> = {}
    for (const row of catalog) {
      if (row.available_quantity !== (wbAmounts[row.chrt_id] ?? 0)) next[row.chrt_id] = String(row.available_quantity)
    }
    setDrafts(next)
    setErrorChrtIds(new Set())
    setFilter('changed')
    setNotice({ kind: 'info', text: stockSource === 'general'
      ? 'Общий остаток склада ELESTET только подставлен в форму. Для отправки в WB нажмите «Сохранить в WB».'
      : 'Количество товаров в коробах ELESTET только подставлено в форму. Для отправки в WB нажмите «Сохранить в WB».' })
  }

  const saveChanges = async () => {
    if (!canManage || saving || !warehouseId || !changedRows.length || invalidCount > 0) return
    setSaving(true)
    setConfirmOpen(false)
    setNotice(null)
    try {
      const mismatches = new Set<number>()
      let confirmedCount = 0
      const nextAmounts = { ...wbAmounts }
      for (const part of splitIntoChunks(changedRows, 5000)) {
        const response = await invokeFbs(storeId, {
          action: 'update_stocks',
          wb_warehouse_id: warehouseId,
          stocks: part.map(({ row, amount }) => ({ chrtId: row.chrt_id, amount, productBarcode: row.barcode })),
        })
        for (const result of response.results ?? []) {
          const chrtId = Number(result.chrtId)
          nextAmounts[chrtId] = Number(result.confirmedAmount) || 0
          if (result.status === 'confirmed') confirmedCount += 1
          else mismatches.add(chrtId)
        }
      }
      setWbAmounts(nextAmounts)
      setErrorChrtIds(mismatches)
      setDrafts((current) => {
        const next = { ...current }
        for (const { row } of changedRows) if (!mismatches.has(row.chrt_id)) delete next[row.chrt_id]
        return next
      })
      await loadHistory(warehouseId)
      setLastLoadedAt(new Date())
      if (mismatches.size) {
        setFilter('errors')
        setNotice({ kind: 'error', text: `WB подтвердил ${confirmedCount} позиций. Не совпали после проверки: ${mismatches.size}. Они оставлены в фильтре «Ошибки».` })
      } else {
        setNotice({ kind: 'success', text: `Wildberries подтвердил обновление ${confirmedCount} позиций.` })
      }
    } catch (saveError) {
      setNotice({ kind: 'error', text: toUserMessage(saveError) })
    } finally {
      setSaving(false)
    }
  }

  if (!warehouses.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <div className="max-w-md rounded-3xl border border-amber-200 bg-amber-50 px-6 py-5">
          <p className="font-semibold text-amber-900">У магазина нет склада продавца WB</p>
          <p className="mt-2 text-sm leading-6 text-amber-700">Создайте и привяжите FBS-склад в кабинете Wildberries, затем обновите страницу.</p>
        </div>
      </div>
    )
  }

  if (!sourceWarehouses.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <div className="max-w-md rounded-3xl border border-amber-200 bg-amber-50 px-6 py-5">
          <p className="font-semibold text-amber-900">Нет склада ELESTET для FBS</p>
          <p className="mt-2 text-sm leading-6 text-amber-700">На странице «Склад» включите режим FBS хотя бы у одного внутреннего склада.</p>
        </div>
      </div>
    )
  }

  const zeroChanges = changedRows.filter(({ amount }) => amount === 0).length
  const unassignedUnits = catalog.reduce((total, row) => total + row.unassigned_quantity, 0)
  const selectedWarehouse = warehouses.find((warehouse) => warehouse.id === warehouseId)
  const selectedSourceWarehouse = sourceWarehouses.find((warehouse) => warehouse.id === sourceWarehouseId)

  return (
    <div className="elestet-inset flex min-h-0 min-w-0 flex-1 flex-col gap-3 pb-4">
      {warehouseControlsTarget && createPortal(
        <>
          <FbsWarehouseSelect
            label="Со склада ELESTET"
            value={sourceWarehouseId}
            onChange={(value) => {
              setSourceWarehouseId(value)
              localStorage.setItem(sourceWarehouseStorageKey, value)
              setDrafts({})
              setErrorChrtIds(new Set())
            }}
            options={sourceWarehouses.map((warehouse) => ({
              value: warehouse.id,
              label: warehouse.name,
            }))}
          />
          <FbsWarehouseSelect
            value={warehouseId}
            onChange={(value) => {
              const next = Number(value)
              setWarehouseId(next)
              localStorage.setItem(warehouseStorageKey, String(next))
              setDrafts({})
              setErrorChrtIds(new Set())
            }}
            options={warehouses.map((warehouse) => ({
              value: warehouse.id,
              label: warehouse.displayName || warehouse.name,
            }))}
          />
        </>,
        warehouseControlsTarget,
      )}
      <div className="elestet-section-header shrink-0">
        <div className="elestet-search w-52">
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder=" " title="Товар, артикул, баркод, размер…" aria-label="Поиск" className="elestet-search-input" />
          <span className="elestet-search-label">Поиск</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {([
            { id: 'all', label: 'Все товары' },
            { id: 'positive', label: `Есть на WB (${wbSummary.positions})` },
            { id: 'changed', label: `Изменённые (${changedRows.length})` },
            { id: 'difference', label: 'Расхождения с ELESTET' },
            { id: 'zero', label: 'Нулевые на WB' },
            { id: 'errors', label: `Ошибки (${errorChrtIds.size})` },
          ] as Array<{ id: StockFilter; label: string }>).map((item) => (
            <button key={item.id} type="button" onClick={() => setFilter(item.id)} className={filter === item.id ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}>{item.label}</button>
          ))}
        </div>

        <div className="elestet-row ml-auto">
        <FbsWarehouseSelect
          label="Источник остатка"
          value={stockSource}
          onChange={(value) => setStockSource(value === 'general' ? 'general' : 'boxes')}
          options={[{ value: 'boxes', label: 'Сумма по коробам' }, { value: 'general', label: 'Общий остаток' }]}
        />
        <button type="button" onClick={() => void loadStocks()} disabled={loading || saving} className="elestet-btn">
          <svg viewBox="0 0 24 24" className={loading ? 'animate-spin' : ''} fill="none" stroke="currentColor"><path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/></svg>
          Обновить из WB
        </button>

        {canManage && (
          <button type="button" onClick={applyAvailableAmounts} disabled={loading || saving || !catalog.length || unassignedUnits > 0 || (stockSource === 'general' && !generalStock)} title={unassignedUnits > 0 ? 'Сначала распределите старые партии без склада' : 'Только подставляет количество товаров в коробах, но не отправляет его автоматически'} className="elestet-btn">
            Подставить из ELESTET
          </button>
        )}

        {canManage && (
          <button type="button" onClick={() => setConfirmOpen(true)} disabled={loading || saving || !changedRows.length || invalidCount > 0} className="elestet-btn elestet-btn-primary">
            {saving ? 'Отправка…' : `Сохранить в WB${changedRows.length ? ` (${changedRows.length})` : ''}`}
          </button>
        )}
        </div>
      </div>

      <div className="elestet-row shrink-0 justify-between text-xs text-slate-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>Остаток WB задаётся абсолютным количеством для каждого размера товара.</span>
          {!loading && lastLoadedAt && (
            <strong className="text-emerald-700">
              Сейчас на WB: {wbSummary.positions} позиций · {wbSummary.units.toLocaleString('ru-RU')} шт.
            </strong>
          )}
        </div>
        <span>{lastLoadedAt ? `Проверено: ${lastLoadedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'Ещё не загружено'}</span>
      </div>

      {notice && (
        <div className={`flex shrink-0 items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${notice.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : notice.kind === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 text-current opacity-60 hover:opacity-100">×</button>
        </div>
      )}

      {!canManage && <div className="shrink-0 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">Доступен только просмотр. Для изменения нужно право «Управление остатками на складах WB».</div>}

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="max-h-[calc(100vh-17rem)] overflow-auto [scrollbar-gutter:stable]">
            <table className="w-full min-w-[1220px] text-center text-xs">
              <thead className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50 text-center text-[10px] uppercase tracking-[0.08em] text-slate-500">
                <tr>
                  <th className="w-14 px-3 py-2.5" />
                  <th className="px-3 py-2.5 text-left">Товар</th>
                  <th className="px-3 py-2.5">Артикулы</th>
                  <th className="px-3 py-2.5">Размер / цвет</th>
                  <th className="px-3 py-2.5">Баркод</th>
                  <th className="px-3 py-2.5" title="Единицы, которые сейчас находятся в коробах выбранного склада ELESTET">{stockSource === 'general' ? 'Общий остаток' : 'В коробах'}</th>
                  <th className="px-3 py-2.5" title="Единицы, физически взятые из коробов и привязанные к FBS-заказам">Привязано к заказам</th>
                  <th className="px-3 py-2.5">Сейчас WB</th>
                  <th className="sticky right-0 z-30 min-w-[170px] border-l border-slate-200 bg-slate-50 px-3 py-2.5 text-center shadow-[-8px_0_12px_-12px_rgba(15,23,42,0.45)]">Новый остаток WB</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={9} className="py-14 text-center text-sm text-slate-400">Загрузка товаров и остатков Wildberries…</td></tr>
                ) : visibleRows.length === 0 ? (
                  <tr><td colSpan={9} className="py-14 text-center text-sm text-slate-400">По выбранному фильтру товаров нет</td></tr>
                ) : visibleRows.map((row) => {
                  const current = wbAmounts[row.chrt_id] ?? 0
                  const value = drafts[row.chrt_id] ?? String(current)
                  const parsed = parseAmount(value)
                  const changed = parsed != null && parsed !== current
                  const hasError = errorChrtIds.has(row.chrt_id)
                  const reserve = row.reserved_quantity + row.awaiting_quantity
                  return (
                    <tr key={row.chrt_id} className={`${hasError ? 'bg-rose-50/50' : changed ? 'bg-violet-50/40' : ''} align-middle hover:bg-slate-50`}>
                      <td className="px-3 py-2"><PhotoThumb url={row.photo_url} className="h-9 w-9 rounded-lg" /></td>
                      <td className="px-3 py-2 text-left"><div className="max-w-[300px] font-semibold text-slate-800">{row.product_name || 'Без названия'}</div><div className="mt-0.5 text-[11px] text-slate-400">{row.brand || '—'}</div></td>
                      <td className="px-3 py-2"><div className="font-mono text-blue-600">{row.nm_id}</div><div className="mt-0.5 text-slate-400">{row.vendor_code || '—'} · chrt {row.chrt_id}</div></td>
                      <td className="px-3 py-2 text-slate-600">{row.tech_size || '—'}{row.color ? ` / ${row.color}` : ''}</td>
                      <td className="px-3 py-2 font-mono text-slate-500">{row.barcode || '—'}</td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-emerald-700">{row.available_quantity}</div>
                        {row.unassigned_quantity > 0 && <div className="mt-0.5 text-[10px] font-semibold text-amber-600">{row.unassigned_quantity} без склада</div>}
                      </td>
                      <td className="px-3 py-2 font-semibold text-violet-700">{reserve}</td>
                      <td className="px-3 py-2 text-base font-bold text-slate-800">{current}</td>
                      <td className={`sticky right-0 z-10 border-l px-3 py-2 shadow-[-8px_0_12px_-12px_rgba(15,23,42,0.35)] ${hasError ? 'border-rose-200 bg-rose-50' : changed ? 'border-violet-200 bg-violet-50' : 'border-slate-100 bg-white'}`}>
                        <div className="flex items-center justify-center gap-2">
                          <button type="button" disabled={!canManage || saving} onClick={() => setDrafts((currentDrafts) => ({ ...currentDrafts, [row.chrt_id]: String(row.available_quantity) }))} title="Подставить количество в коробах ELESTET" className="h-8 rounded-lg border border-slate-200 px-2 text-[11px] text-slate-500 hover:bg-slate-50 disabled:opacity-40">={row.available_quantity}</button>
                          <input type="text" inputMode="numeric" disabled={!canManage || saving} value={value} onChange={(event) => setDrafts((currentDrafts) => ({ ...currentDrafts, [row.chrt_id]: event.target.value.replace(/\s/g, '') }))} aria-label={`Новый остаток ${row.product_name}, размер ${row.tech_size}`} className={`h-9 w-24 rounded-xl border bg-white px-3 text-center text-sm font-semibold outline-none disabled:bg-slate-100 ${parsed == null ? 'border-rose-400 text-rose-700' : changed ? 'border-violet-400 text-violet-800 ring-2 ring-violet-100' : 'border-slate-200 text-slate-700'}`} />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>

        {historyOperations.length > 0 && (
          <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-800">Последние отправки на этот склад</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-5">
              {historyOperations.map((operation) => (
                <div key={operation.id} className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                  <div className="font-medium text-slate-700">{new Date(operation.createdAt).toLocaleString('ru-RU')}</div>
                  <div className="mt-1 text-emerald-700">Подтверждено: {operation.confirmed}</div>
                  {(operation.mismatch > 0 || operation.failed > 0) && <div className="text-rose-600">Проблемы: {operation.mismatch + operation.failed}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4" onClick={() => setConfirmOpen(false)}>
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h2 className="text-lg font-bold text-slate-900">Отправить остатки в Wildberries?</h2>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              По количеству в коробах склада ELESTET «{selectedSourceWarehouse?.name}» будут отправлены изменения для <strong>{changedRows.length}</strong> позиций на склад WB «{selectedWarehouse?.displayName || selectedWarehouse?.name}».
            </p>
            {zeroChanges > 0 && <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">У {zeroChanges} позиций остаток станет нулевым — они перестанут быть доступны для новых заказов FBS.</div>}
            <p className="mt-3 text-xs leading-5 text-slate-400">ELESTET после отправки повторно запросит данные WB и покажет несовпадения.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50">Отмена</button>
              <button type="button" onClick={() => void saveChanges()} className="rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-700">Отправить в WB</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
