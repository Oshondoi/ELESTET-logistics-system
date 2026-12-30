import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { invokeFbs } from '../../services/fbsApi'
import { kizValidationError, normalizeKizCode } from '../../lib/kizCode'
import { playScannerSound as signal } from '../../lib/scannerSound'
import { showToast } from '../ui/Toast'

export type ScannerMode = 'classic' | 'fast'
type PrintMode = 'button' | 'auto'

export type FastPair = {
  id: string
  session_id?: string
  order_id: string
  wb_qr: string
  sgtin: string
  status: 'draft' | 'sending' | 'sent' | 'error' | 'cancelled'
  product_snapshot: { nm_id?: number; chrt_id?: number; article?: string; barcode?: string; supply_id?: string; source_box_id?: string; warehouse_id?: number }
  error: string | null
  created_at: string
  fast_print?: boolean
  local_only?: boolean
  replace_sgtin?: string | null
  printed_at?: string | null
  print_count?: number
  stock_warehouse_name?: string | null
  stock_before?: number | null
  stock_after?: number | null
  device_name?: string | null
  user_name?: string
}

type FastOrder = {
  order_id: string
  supplier_status: string
  supply_id: string | null
  supply_name: string | null
  warehouse_id: number
  office_id?: string | null
  cargo_type?: string | null
  cross_border_type?: string | null
  is_b2b?: string | null
  article?: string | null
}

type StockContext = { outsource: boolean; warehouse_id: string | null; warehouse_name: string | null; quantity?: number }

type StoreSettings = {
  include_new?: boolean
  supply_id?: string
  wb_warehouse_id?: string
  last_supplies?: Record<string, string>
}

type SettingsResponse = {
  settings: { scanner_mode?: ScannerMode; print_mode?: PrintMode; stores?: Record<string, StoreSettings> }
  stock: StockContext
  warehouses: Array<{ id: string; name: string }>
  can_release: boolean
  user_id: string
}

type Supply = {
  wb_supply_id: string
  name: string | null
  destination_office_id: number | null
  cargo_type: number | null
  cross_border_type: number | null
  is_b2b: boolean | null
}

type Pending = { barcode: string; order: FastOrder; stock: StockContext }
type Duplicate = { pair: FastPair; same_store: boolean; supplier_status?: string; wb_status?: string }

export type FastOrderView = {
  id: string
  productName: string | null
  productSize: string | null
  supply_id: string | null
  warehouseId?: number
  cargoType?: number | null
  crossBorderType?: number | null
  isB2b?: boolean | null
  supplierStatus?: string
  wbSystemStatus?: string
}

export function rpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message
    : typeof error === 'object' && error !== null ? String((error as { message?: unknown }).message ?? JSON.stringify(error))
      : String(error)
  return raw.replace(/^.*?message["']?\s*:\s*["']?/i, '').replace(/["'}]+$/g, '')
}

export async function fbsRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Нет соединения с базой')
  const { data, error } = await (supabase as any).rpc(name, args)
  if (error) throw new Error(rpcError(error))
  return data as T
}

function printStickerImage(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none'
    document.body.appendChild(frame)
    const doc = frame.contentDocument
    const win = frame.contentWindow
    if (!doc || !win) {
      frame.remove()
      reject(new Error('Не удалось открыть печать'))
      return
    }
    doc.open()
    doc.write('<!doctype html><html><head><title>Стикер WB</title><style>@page{size:58mm 40mm;margin:0}html,body{margin:0;padding:0}img{display:block;width:58mm;height:40mm}</style></head><body></body></html>')
    doc.close()
    const image = doc.createElement('img')
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      window.setTimeout(() => frame.remove(), 500)
      resolve()
    }
    image.onload = () => {
      win.addEventListener('afterprint', finish, { once: true })
      try {
        win.focus()
        win.print()
        window.setTimeout(finish, 300)
      } catch (printError) {
        frame.remove()
        reject(printError)
      }
    }
    image.onerror = () => {
      frame.remove()
      reject(new Error('Не удалось открыть изображение стикера'))
    }
    image.src = `data:image/png;base64,${file}`
    doc.body.appendChild(image)
  })
}

function supplyLabel(supply: Supply) {
  return supply.name && supply.name !== supply.wb_supply_id ? `${supply.name} · ${supply.wb_supply_id}` : supply.wb_supply_id
}

export function useFbsFastPrint(options: {
  storeId: string
  storeName: string
  deviceId: string
  sessionId: string | null
  sessionReady: boolean
  pendingOrderId: string | null
  pendingFast: boolean
  initialMode?: ScannerMode
  orders: FastOrderView[]
  warehouseNames: Record<string, string>
  refresh: () => Promise<void>
  onOrdersChanged?: () => void | Promise<void>
}) {
  const { storeId, storeName, deviceId, sessionId, sessionReady, pendingOrderId, pendingFast, initialMode, orders, warehouseNames, refresh, onOrdersChanged } = options
  const [config, setConfig] = useState<SettingsResponse | null>(null)
  const [mode, setModeState] = useState<ScannerMode>(initialMode ?? 'classic')
  const [supplies, setSupplies] = useState<Supply[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [warehouseChoice, setWarehouseChoice] = useState<{ barcodes: string[]; warehouses: Array<{ warehouse_id: number; count: number }> } | null>(null)
  const [move, setMove] = useState<{ order: FastOrder; kiz: string } | null>(null)
  const [moveSupply, setMoveSupply] = useState('')
  const [newSupplyName, setNewSupplyName] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null)
  const [replacing, setReplacing] = useState<FastPair | null>(null)
  const [lastPair, setLastPair] = useState<FastPair | null>(null)
  const [printError, setPrintError] = useState<{ pair: FastPair; message: string } | null>(null)
  const [printing, setPrinting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [allPairs, setAllPairs] = useState<FastPair[]>([])
  const stickerCache = useRef(new Map<string, string>())
  const printingRef = useRef(false)
  const foundRef = useRef<Pending | null>(null)

  const storeSettings = config?.settings.stores?.[storeId] ?? {}
  const printMode: PrintMode = config?.settings.print_mode === 'auto' ? 'auto' : 'button'
  const includeNew = storeSettings.include_new ?? true
  const supplyFilter = storeSettings.supply_id ?? ''
  const warehouseFilter = storeSettings.wb_warehouse_id ?? ''

  const warehouseName = useCallback((id: number | string | null | undefined) => {
    const key = String(id ?? '')
    return warehouseNames[key] || (key && key !== '0' ? `Склад WB #${key}` : 'Склад WB не определён')
  }, [warehouseNames])

  useEffect(() => {
    let cancelled = false
    void fbsRpc<SettingsResponse>('get_fbs_scanner_settings', { p_store_id: storeId })
      .then((result) => {
        if (cancelled) return
        setConfig(result)
        if (!initialMode) setModeState(result.settings.scanner_mode === 'fast' ? 'fast' : 'classic')
      })
      .catch((loadError) => { if (!cancelled) showToast(rpcError(loadError), 'error') })
    return () => { cancelled = true }
  }, [initialMode, storeId])

  const saveSettings = useCallback(async (patch: Record<string, unknown>) => {
    try {
      setConfig(await fbsRpc<SettingsResponse>('save_fbs_scanner_settings', { p_store_id: storeId, p_patch: patch }))
    } catch (saveError) {
      showToast(rpcError(saveError), 'error')
    }
  }, [storeId])

  const setMode = (next: ScannerMode) => {
    if (next === mode) return
    if (pendingOrderId) {
      showToast('Сначала завершите или сбросьте текущую пару', 'error')
      return
    }
    setReplacing(null)
    setModeState(next)
    void saveSettings({ scanner_mode: next })
  }

  const loadSupplies = useCallback(async () => {
    if (!supabase) return [] as Supply[]
    const { data, error } = await (supabase as any)
      .from('fbs_supplies')
      .select('wb_supply_id,name,destination_office_id,cargo_type,cross_border_type,is_b2b')
      .eq('store_id', storeId)
      .eq('done', false)
      .eq('available_on_wb', true)
      .order('wb_created_at', { ascending: false })
      .limit(1000)
    if (error) throw new Error(rpcError(error))
    const rows = (data ?? []) as Supply[]
    setSupplies(rows)
    return rows
  }, [storeId])

  useEffect(() => {
    if (mode === 'fast') void loadSupplies().catch(() => undefined)
  }, [loadSupplies, mode])

  useEffect(() => {
    if (!sessionId || !sessionReady) return
    void fbsRpc('set_fbs_marking_timezone', {
      p_session_id: sessionId, p_device_id: deviceId,
      p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).catch(() => undefined)
  }, [deviceId, sessionId, sessionReady])

  useEffect(() => {
    if (!sessionId || !sessionReady) return
    if (!pendingOrderId || !pendingFast) {
      setPending(null)
      return
    }
    setModeState('fast')
    if (pending?.order.order_id === pendingOrderId || foundRef.current?.order.order_id === pendingOrderId) return
    let cancelled = false
    void fbsRpc<Pending | null>('get_fbs_fast_print_pending', { p_session_id: sessionId, p_device_id: deviceId })
      .then((result) => { if (!cancelled && result) setPending(result) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [deviceId, pending?.order.order_id, pendingFast, pendingOrderId, sessionId, sessionReady])

  const loadAllPairs = useCallback(async () => {
    setAllPairs(await fbsRpc<FastPair[]>('get_fbs_marking_all_pairs', { p_store_id: storeId }))
  }, [storeId])

  useEffect(() => {
    if (!showAll || !supabase) return
    void loadAllPairs().catch((loadError) => showToast(rpcError(loadError), 'error'))
    const client = supabase
    const channel = client.channel(`fbs-fast-all-${storeId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fbs_marking_pairs', filter: `store_id=eq.${storeId}` }, () => {
        void loadAllPairs().catch(() => undefined)
      })
      .subscribe()
    return () => { void client.removeChannel(channel) }
  }, [loadAllPairs, showAll, storeId])

  const sync = async () => {
    await refresh()
    if (showAll) await loadAllPairs()
  }

  const printPair = async (pair: FastPair) => {
    if (!sessionId || printingRef.current) return
    printingRef.current = true
    setPrinting(true)
    setPrintError(null)
    try {
      let file = stickerCache.current.get(pair.order_id) ?? ''
      if (!file) {
        const response = await invokeFbs(storeId, { action: 'get_sticker', order_ids: [pair.order_id], fmt: 'png', w: 58, h: 40 })
        const sticker = ((response.stickers ?? []) as Array<{ orderId: string | number; file?: string }>)
          .find((row) => String(row.orderId) === pair.order_id)
        file = sticker?.file ?? ''
        if (!file) throw new Error(`Wildberries не вернул стикер заказа №${pair.order_id}`)
        stickerCache.current.set(pair.order_id, file)
      }
      await printStickerImage(file)
      const updated = await fbsRpc<FastPair>('mark_fbs_fast_print_printed', { p_session_id: sessionId, p_device_id: deviceId, p_pair_id: pair.id })
      setLastPair((current) => current?.id === updated.id ? updated : current)
      await sync()
    } catch (error) {
      setPrintError({ pair, message: rpcError(error) })
      signal(false)
    } finally {
      printingRef.current = false
      setPrinting(false)
    }
  }

  const findOrder = async (barcodes: string[], chosenWarehouse?: number) => {
    const result = await fbsRpc<Pending & { result: string; warehouses?: Array<{ warehouse_id: number; count: number }> }>('scan_fbs_fast_print_barcode', {
      p_session_id: sessionId,
      p_device_id: deviceId,
      p_barcodes: barcodes,
      p_include_new: includeNew,
      p_supply_id: supplyFilter || null,
      p_wb_warehouse_id: warehouseFilter ? Number(warehouseFilter) : null,
      p_chosen_warehouse_id: chosenWarehouse ?? null,
    })
    if (result.result === 'not_found') {
      throw new Error(warehouseFilter
        ? `На складе WB „${warehouseName(warehouseFilter)}“ нет FBS-заказа с этим баркодом`
        : 'Среди FBS-заказов WB нет заказа с этим баркодом')
    }
    if (result.result === 'choose_warehouse') {
      setWarehouseChoice({ barcodes, warehouses: result.warehouses ?? [] })
      return
    }
    setWarehouseChoice(null)
    setLastPair(null)
    setPrintError(null)
    foundRef.current = result
    try {
      await refresh()
      setPending(result)
    } finally {
      foundRef.current = null
    }
    signal(true)
  }

  const compatibleSupplies = useCallback((order: FastOrder, list: Supply[]) => list.filter((supply) => {
    const members = orders.filter((item) => item.supply_id === supply.wb_supply_id)
    const office = Number(supply.destination_office_id ?? 0)
    const orderOffice = Number(order.office_id ?? 0)
    if (members.length > 0 && members.some((item) => item.warehouseId != null && Number(item.warehouseId) !== Number(order.warehouse_id))) return false
    if (members.length === 0 && office > 0 && orderOffice > 0 && office !== orderOffice) return false
    const cargo = Number(order.cargo_type ?? 0)
    if (cargo > 0 && Number(supply.cargo_type ?? 0) > 0 && cargo !== Number(supply.cargo_type)) return false
    if (order.cross_border_type != null && supply.cross_border_type != null && Number(order.cross_border_type) !== Number(supply.cross_border_type)) return false
    if (order.is_b2b != null && supply.is_b2b != null && (order.is_b2b === 'true') !== supply.is_b2b) return false
    return true
  }), [orders])

  const commitKiz = async (kiz: string, order: FastOrder) => {
    if (order.supplier_status !== 'new') {
      try {
        const prepared = await invokeFbs(storeId, { action: 'prepare_fast_print_order', order_id: order.order_id })
        if (typeof prepared.file === 'string' && prepared.file) stickerCache.current.set(order.order_id, prepared.file)
      } catch (prepareError) {
        console.warn('Не удалось заранее получить данные заказа WB:', prepareError)
      }
    }
    const result = await fbsRpc<{ result: string; pair?: FastPair; order?: FastOrder; order_id?: string } & Partial<Duplicate>>('scan_fbs_fast_print_kiz', {
      p_session_id: sessionId, p_device_id: deviceId, p_sgtin: kiz,
    })
    if (result.result === 'duplicate') {
      setDuplicate(result as Duplicate)
      signal(false)
      return
    }
    if (result.result === 'need_supply' && result.order) {
      const list = compatibleSupplies(result.order, await loadSupplies())
      const remembered = storeSettings.last_supplies?.[String(result.order.warehouse_id)] ?? ''
      setMoveSupply(list.some((supply) => supply.wb_supply_id === remembered) ? remembered : '')
      setNewSupplyName(`${storeName} ${new Date().toLocaleDateString('ru', { day: '2-digit', month: '2-digit', year: 'numeric' })}`)
      setMove({ order: result.order, kiz })
      return
    }
    if (result.result === 'cancelled' || result.result === 'taken') {
      setPending(null)
      await refresh()
      throw new Error(result.result === 'cancelled'
        ? `Заказ №${result.order_id} отменён. Отсканируйте баркод заново`
        : `У заказа №${result.order_id} уже есть КИЗ в WB. Отсканируйте баркод заново`)
    }
    const pair = result.pair!
    setPending(null)
    setMove(null)
    setLastPair(pair)
    await sync()
    signal(true)
    if (printMode === 'auto') await printPair(pair)
  }

  const handleScan = async (raw: string, candidates: string[]) => {
    if (!sessionId || printingRef.current) return
    const kiz = normalizeKizCode(raw)
    const kizError = kizValidationError(kiz)
    if (replacing) {
      if (kizError) throw new Error(kizError)
      const updated = await fbsRpc<FastPair>('replace_fbs_fast_print_kiz', {
        p_session_id: sessionId, p_device_id: deviceId, p_pair_id: replacing.id, p_sgtin: kiz,
      })
      setReplacing(null)
      setLastPair((current) => current?.id === updated.id ? updated : current)
      await sync()
      showToast(`КИЗ заказа №${updated.order_id} заменён`, 'success')
      signal(true)
      return
    }
    if (!pendingOrderId) {
      if (!kizError) {
        const found = await fbsRpc<Duplicate | null>('find_fbs_fast_print_kiz', { p_store_id: storeId, p_sgtin: kiz })
        if (found) {
          setDuplicate(found)
          signal(false)
          return
        }
        throw new Error('Сначала отсканируйте баркод товара')
      }
      if (candidates.length === 0) return
      await findOrder(candidates)
      return
    }
    if (pending && candidates.includes(pending.barcode)) throw new Error('Вы отсканировали баркод товара. Сейчас нужен КИЗ товара.')
    if (kizError) throw new Error(kizError)
    const order = pending?.order ?? (await fbsRpc<Pending>('get_fbs_fast_print_pending', { p_session_id: sessionId, p_device_id: deviceId })).order
    await commitKiz(kiz, order)
  }

  const releasePending = async () => {
    await fbsRpc('release_fbs_marking_pending', { p_session_id: sessionId, p_device_id: deviceId })
    setPending(null)
    await refresh()
  }

  const confirmMove = async () => {
    if (!move || !moveSupply) return
    let supplyId = moveSupply
    if (supplyId === '__new__') {
      const created = await invokeFbs(storeId, { action: 'create_supply', name: newSupplyName.trim() || storeName })
      supplyId = String(created.id ?? '')
      if (!supplyId) throw new Error('WB не вернул ID поставки')
      setMoveSupply(supplyId)
      await loadSupplies().catch(() => undefined)
    }
    const added = await invokeFbs(storeId, { action: 'add_order_to_supply', supply_id: supplyId, order_id: move.order.order_id })
    if (added.success === false) {
      await loadSupplies().catch(() => undefined)
      throw new Error(String(added.failure?.message ?? 'Wildberries не разрешил перенести заказ в эту поставку.'))
    }
    await saveSettings({ last_supply: { warehouse_id: String(move.order.warehouse_id), supply_id: supplyId } })
    void Promise.resolve(onOrdersChanged?.()).catch(() => undefined)
    const moved = { ...move.order, supplier_status: 'confirm', supply_id: supplyId }
    setPending((current) => current ? { ...current, order: moved } : current)
    const kiz = move.kiz
    setMove(null)
    await commitKiz(kiz, moved)
  }

  const cancelPair = async (pair: FastPair) => {
    const inWb = !pair.local_only && (pair.status === 'sent' || Boolean(pair.replace_sgtin))
    if (!window.confirm(inWb
      ? `Отменить пару заказа №${pair.order_id}? КИЗ будет удалён в ELESTET и в WB.`
      : `Отменить пару заказа №${pair.order_id}?`)) return
    await invokeFbs(storeId, { action: 'cancel_fast_print_pair', pair_id: pair.id, session_id: sessionId, device_id: deviceId })
    setLastPair((current) => current?.id === pair.id ? null : current)
    setPrintError((current) => current?.pair.id === pair.id ? null : current)
    await sync()
    if (inWb) void Promise.resolve(onOrdersChanged?.()).catch(() => undefined)
    showToast(`Пара заказа №${pair.order_id} отменена`, 'success')
  }

  const warehouseOptions = useMemo(() => {
    const ids = new Set(Object.keys(warehouseNames))
    orders.forEach((order) => { if (order.warehouseId) ids.add(String(order.warehouseId)) })
    if (warehouseFilter) ids.add(warehouseFilter)
    return [...ids].map((id) => ({ id, name: warehouseName(id) }))
  }, [orders, warehouseFilter, warehouseName, warehouseNames])

  const dialogOpen = Boolean(warehouseChoice || move || duplicate || settingsOpen)

  return {
    mode, setMode, config, printMode, includeNew, supplyFilter, warehouseFilter, supplies, warehouseOptions, warehouseName,
    pending, warehouseChoice, setWarehouseChoice, move, setMove, moveSupply, setMoveSupply, newSupplyName, setNewSupplyName,
    confirmReset, setConfirmReset, duplicate, setDuplicate, replacing, setReplacing, lastPair, printError, printing,
    settingsOpen, setSettingsOpen, showAll, setShowAll, allPairs, dialogOpen, sessionId,
    saveSettings, handleScan, findOrder, printPair, confirmMove, releasePending, cancelPair, compatibleSupplies,
    expectsKiz: Boolean(replacing || pendingOrderId),
  }
}

export type FastPrintState = ReturnType<typeof useFbsFastPrint>
type Runner = (task: () => Promise<void>) => Promise<void>

const selectClass = 'h-10 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-800 outline-none focus:border-violet-500'
const btn = 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40'
const primary = 'rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-40'

export function FbsModeSwitch({ fast, disabled }: { fast: FastPrintState; disabled: boolean }) {
  return (
    <div className="mt-2 inline-flex rounded-xl bg-slate-100 p-1">
      {([['classic', 'Сканирование КИЗ'], ['fast', 'Быстрая печать']] as const).map(([key, label]) => (
        <button key={key} type="button" disabled={disabled} onClick={() => fast.setMode(key)}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${fast.mode === key ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
          {label}
        </button>
      ))}
    </div>
  )
}

export function FbsFastPrintControls({ fast, disabled }: { fast: FastPrintState; disabled: boolean }) {
  const stock = fast.config?.stock
  return (
    <div className="mx-auto grid max-w-2xl grid-cols-2 gap-2 sm:gap-3">
      <div className="flex items-center justify-between gap-2 rounded-xl border border-violet-200 bg-white px-3 py-2 text-left sm:rounded-2xl">
        <span className="text-xs font-semibold text-slate-800 sm:text-sm">Печать</span>
        <select value={fast.printMode} disabled={disabled} onChange={(event) => void fast.saveSettings({ print_mode: event.target.value })}
          className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700">
          <option value="button">По кнопке</option>
          <option value="auto">Автопечать</option>
        </select>
      </div>
      <button type="button" disabled={disabled} onClick={() => fast.setSettingsOpen(true)}
        className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-violet-200 bg-white px-3 py-2 text-left disabled:opacity-50 sm:rounded-2xl">
        <span className="text-xs font-semibold text-slate-800 sm:text-sm">Настройки</span>
        <span className="truncate text-xs text-slate-500">{stock?.warehouse_name || 'Без учёта склада'}</span>
      </button>
    </div>
  )
}

export function FbsFastPrintStatus({ fast, orders, busy, run }: { fast: FastPrintState; orders: Map<string, FastOrderView>; busy: boolean; run: Runner }) {
  const pending = fast.pending
  const order = pending ? orders.get(pending.order.order_id) : null
  const last = fast.lastPair
  const lastOrder = last ? orders.get(last.order_id) : null
  return (
    <div className="mx-auto mt-3 max-w-2xl space-y-2 text-left">
      {fast.replacing && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>Отсканируйте новый КИЗ для заказа № <b>{fast.replacing.order_id}</b></span>
          <button type="button" className={btn} onClick={() => fast.setReplacing(null)}>Отмена</button>
        </div>
      )}
      {pending && (
        <div className="rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm text-slate-700">
          <div className="font-semibold text-slate-900">Заказ № {pending.order.order_id}{order?.productName ? ` · ${order.productName}` : pending.order.article ? ` · ${pending.order.article}` : ''}{order?.productSize ? ` · ${order.productSize}` : ''}</div>
          <div className="mt-1">Склад WB: <b>{fast.warehouseName(pending.order.warehouse_id)}</b></div>
          <div className="mt-0.5">{pending.order.supplier_status === 'new'
            ? 'Заказ в «Новых» — после КИЗ предложим перенести на сборку'
            : <>Поставка: <b>{pending.order.supply_name && pending.order.supply_name !== pending.order.supply_id ? pending.order.supply_name : pending.order.supply_id || '—'}</b></>}</div>
          <div className="mt-0.5 text-xs text-slate-500">Баркод: <span className="font-mono">{pending.barcode}</span></div>
          {pending.stock.warehouse_id && (
            <div className={`mt-1 text-xs font-semibold ${Number(pending.stock.quantity ?? 0) > 0 ? 'text-slate-500' : 'text-amber-700'}`}>
              {Number(pending.stock.quantity ?? 0) > 0
                ? `${pending.stock.warehouse_name}: остаток ${pending.stock.quantity}`
                : `На складе «${pending.stock.warehouse_name}» этого товара нет. Можно продолжить без списания.`}
            </div>
          )}
        </div>
      )}
      {!pending && last && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-200 bg-white px-4 py-3 text-sm text-slate-700">
          <div className="min-w-0">
            <div className="font-semibold text-slate-900">Заказ № {last.order_id}{lastOrder?.productName ? ` · ${lastOrder.productName}` : ''}</div>
            <div className="text-xs text-slate-500">
              {last.printed_at ? `Стикер напечатан${(last.print_count ?? 0) > 1 ? ` · ${last.print_count} раз` : ''}` : 'Стикер не напечатан'}
              {last.local_only ? ' · WB не принимает КИЗ для этого заказа, пара сохранена в ELESTET' : ''}
            </div>
            {last.stock_warehouse_name && (
              <div className={`text-xs ${last.stock_before === 0 ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>
                {last.stock_before === 0 ? `На складе «${last.stock_warehouse_name}» остаток 0, списание не выполнено` : `${last.stock_warehouse_name}: ${last.stock_before} → ${last.stock_after}`}
              </div>
            )}
          </div>
          <button type="button" disabled={busy || fast.printing} className={last.printed_at ? btn : primary}
            onClick={() => void run(() => fast.printPair(last))}>
            {fast.printing ? 'Печать…' : last.printed_at ? 'Напечатать ещё раз' : 'Напечатать стикер'}
          </button>
        </div>
      )}
      {fast.printError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{fast.printError.message}. Пара сохранена.</span>
          <button type="button" disabled={busy || fast.printing} className={btn} onClick={() => void run(() => fast.printPair(fast.printError!.pair))}>Повторить</button>
        </div>
      )}
    </div>
  )
}

export function FbsFastPrintPairs({ fast, pairs, orders, busy, disabled, run }: {
  fast: FastPrintState; pairs: FastPair[]; orders: Map<string, FastOrderView>; busy: boolean; disabled: boolean; run: Runner
}) {
  const list = fast.showAll ? fast.allPairs : pairs
  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-slate-200 sm:mt-5">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3">
        <span className="text-sm font-semibold text-slate-700">Отсканированные пары</span>
        <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
          {([[false, 'Мои'], [true, 'Все']] as const).map(([value, label]) => (
            <button key={label} type="button" onClick={() => fast.setShowAll(value)}
              className={`rounded-md px-3 py-1 text-xs font-semibold ${fast.showAll === value ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500'}`}>{label}</button>
          ))}
        </div>
      </div>
      {list.length === 0 ? <div className="px-4 py-8 text-center text-sm text-slate-400">Пока ничего не отсканировано</div> : (
        <div className="divide-y divide-slate-100">
          {list.map((pair) => {
            const order = orders.get(pair.order_id)
            const own = !pair.session_id || pair.session_id === fast.sessionId
            const cancelled = pair.status === 'cancelled'
            const onAssembly = order ? order.supplierStatus === 'confirm' && order.wbSystemStatus === 'waiting' : true
            const inWb = !pair.local_only && (pair.status === 'sent' || Boolean(pair.replace_sgtin))
            const statusLabel = cancelled ? 'Отменён'
              : pair.status === 'error' ? 'Ошибка'
                : pair.local_only ? 'В ELESTET'
                  : pair.status === 'sent' ? 'В WB'
                    : pair.replace_sgtin ? 'Замена ждёт отправки' : 'Готово'
            return (
              <div key={pair.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${cancelled ? 'bg-red-50' : ''}`}>
                <div className="min-w-[220px] flex-1">
                  <div className="text-sm font-semibold text-slate-800">Заказ № {pair.order_id}</div>
                  <div className="mt-0.5 truncate text-xs text-slate-500">{order?.productName || pair.product_snapshot.article || 'Товар'}{order?.productSize ? ` · ${order.productSize}` : ''} · КИЗ: <span className="font-mono">{pair.sgtin}</span></div>
                  {fast.showAll && <div className="mt-0.5 text-xs text-slate-400">{pair.user_name} · {pair.device_name}</div>}
                  {pair.error && <div className="mt-1 text-xs font-medium text-red-600">{pair.error}</div>}
                </div>
                {!cancelled && pair.fast_print && (
                  <span className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${pair.printed_at ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>
                    {pair.printed_at ? 'Напечатан' : 'Не напечатан'}
                  </span>
                )}
                <span className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${cancelled ? 'bg-red-600 text-white' : pair.status === 'sent' ? 'bg-emerald-100 text-emerald-700' : pair.status === 'error' ? 'bg-red-100 text-red-700' : 'bg-violet-100 text-violet-700'}`}>{statusLabel}</span>
                {!cancelled && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" disabled={disabled || busy || fast.printing} onClick={() => void run(() => fast.printPair(pair))}
                      className="rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-40">
                      {pair.printed_at ? 'Ещё раз' : 'Печать'}
                    </button>
                    {own && onAssembly && (
                      <button type="button" disabled={disabled || busy || Boolean(fast.pending)} onClick={() => fast.setReplacing(pair)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">Заменить КИЗ</button>
                    )}
                    {own && (!inWb || onAssembly) && (
                      <button type="button" title="Отменить пару" disabled={disabled || busy} onClick={() => void run(() => fast.cancelPair(pair))}
                        className="px-1 text-lg text-slate-300 hover:text-red-500 disabled:opacity-40">×</button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  return (
    <div className="fixed inset-0 z-[130] flex h-[100dvh] items-end justify-center bg-slate-950/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-5" role="dialog" aria-modal="true" aria-label={title}
      onClick={() => onClose?.()}>
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-6" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <h3 className="text-lg font-bold text-slate-900">{title}</h3>
          {onClose && <button type="button" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xl text-slate-500 hover:bg-slate-200">×</button>}
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  )
}

export function FbsFastPrintDialogs({ fast, busy, run }: { fast: FastPrintState; busy: boolean; run: Runner }) {
  const move = fast.move
  const duplicate = fast.duplicate
  const stock = fast.config?.stock
  return (
    <>
      {fast.settingsOpen && (
        <Dialog title="Настройки быстрой печати" onClose={() => fast.setSettingsOpen(false)}>
          <div className="space-y-4 text-sm text-slate-700">
            <label className="flex items-center justify-between gap-3">
              <span className="font-semibold">Искать в «Новых»</span>
              <input type="checkbox" className="h-5 w-5 accent-violet-600" checked={fast.includeNew} onChange={(event) => void fast.saveSettings({ include_new: event.target.checked })} />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold">Поставка</span>
              <select className={selectClass} value={fast.supplyFilter} onChange={(event) => void fast.saveSettings({ supply_id: event.target.value })}>
                <option value="">Все поставки</option>
                {fast.supplyFilter && !fast.supplies.some((s) => s.wb_supply_id === fast.supplyFilter) && <option value={fast.supplyFilter}>{fast.supplyFilter} (закрыта)</option>}
                {fast.supplies.map((supply) => <option key={supply.wb_supply_id} value={supply.wb_supply_id}>{supplyLabel(supply)}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold">Склад WB</span>
              <select className={selectClass} value={fast.warehouseFilter} onChange={(event) => void fast.saveSettings({ wb_warehouse_id: event.target.value })}>
                <option value="">Все склады WB</option>
                {fast.warehouseOptions.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold">Склад ELESTET для списания</span>
              {stock?.outsource ? (
                <div className="rounded-xl bg-slate-50 px-3 py-2">{stock.warehouse_name || 'Без учёта склада'} <span className="text-xs text-slate-400">· задан владельцем</span></div>
              ) : (
                <select className={selectClass} value={stock?.warehouse_id ?? 'none'} onChange={(event) => void fast.saveSettings({ stock_warehouse: event.target.value })}>
                  <option value="none">Без учёта склада</option>
                  {(fast.config?.warehouses ?? []).map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
                </select>
              )}
            </label>
          </div>
        </Dialog>
      )}

      {fast.warehouseChoice && (
        <Dialog title="Выберите склад WB" onClose={() => fast.setWarehouseChoice(null)}>
          <p className="mb-3 text-sm text-slate-500">Заказы с этим баркодом есть на нескольких складах WB.</p>
          <div className="space-y-2">
            {fast.warehouseChoice.warehouses.map((warehouse) => (
              <button key={warehouse.warehouse_id} type="button" disabled={busy}
                onClick={() => void run(() => fast.findOrder(fast.warehouseChoice!.barcodes, Number(warehouse.warehouse_id)))}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-4 py-3 text-left text-sm font-semibold text-slate-800 hover:border-violet-300 hover:bg-violet-50 disabled:opacity-40">
                <span>{fast.warehouseName(warehouse.warehouse_id)}</span>
                <span className="text-xs text-slate-400">заказов: {warehouse.count}</span>
              </button>
            ))}
          </div>
        </Dialog>
      )}

      {move && !fast.confirmReset && (
        <Dialog title="Перенести заказ на сборку?" onClose={() => { if (!busy) fast.setConfirmReset(true) }}>
          <div className="space-y-3 text-sm text-slate-700">
            <div className="rounded-xl bg-violet-50 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-violet-600">Склад WB</div>
              <div className="mt-0.5 font-semibold text-slate-900">{fast.warehouseName(move.order.warehouse_id)}</div>
              <div className="mt-1 text-xs text-slate-500">Заказ № {move.order.order_id} находится в «Новых»</div>
            </div>
            <label className="block">
              <span className="mb-1 block font-semibold">Поставка</span>
              <select className={selectClass} value={fast.moveSupply} disabled={busy} onChange={(event) => fast.setMoveSupply(event.target.value)}>
                <option value="">Выберите поставку</option>
                {fast.compatibleSupplies(move.order, fast.supplies).map((supply) => <option key={supply.wb_supply_id} value={supply.wb_supply_id}>{supplyLabel(supply)}</option>)}
                <option value="__new__">Создать новую поставку</option>
              </select>
            </label>
            {fast.moveSupply === '__new__' && (
              <input className={selectClass} value={fast.newSupplyName} disabled={busy} onChange={(event) => fast.setNewSupplyName(event.target.value)} placeholder="Название поставки" />
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className={btn} disabled={busy} onClick={() => fast.setConfirmReset(true)}>Не переносить</button>
              <button type="button" className={primary} disabled={busy || !fast.moveSupply} onClick={() => void run(fast.confirmMove)}>{busy ? 'Переносим…' : 'Перенести'}</button>
            </div>
          </div>
        </Dialog>
      )}

      {move && fast.confirmReset && (
        <Dialog title="Сбросить сканирование?" onClose={() => fast.setConfirmReset(false)}>
          <p className="text-sm text-slate-700">Заказ не будет перенесён на сборку. Отсканированные баркод и КИЗ сбросятся</p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => fast.setConfirmReset(false)}>Отмена</button>
            <button type="button" disabled={busy} className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40"
              onClick={() => void run(async () => { await fast.releasePending(); fast.setMove(null); fast.setConfirmReset(false) })}>Сбросить</button>
          </div>
        </Dialog>
      )}

      {duplicate && (
        <Dialog title="КИЗ уже привязан" onClose={() => fast.setDuplicate(null)}>
          <p className="text-sm text-slate-700">
            {duplicate.same_store
              ? `Этот КИЗ уже привязан к заказу №${duplicate.pair.order_id}. Напечатать стикер ещё раз?`
              : `Этот КИЗ уже привязан к заказу №${duplicate.pair.order_id} другого магазина.`}
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => fast.setDuplicate(null)}>Закрыть</button>
            {duplicate.same_store && duplicate.supplier_status === 'confirm' && duplicate.wb_status === 'waiting' && (
              <button type="button" className={btn} disabled={busy} onClick={() => void run(async () => {
                if (fast.pending) await fast.releasePending()
                fast.setReplacing(duplicate.pair)
                fast.setDuplicate(null)
              })}>Заменить КИЗ</button>
            )}
            {duplicate.same_store && (
              <button type="button" className={primary} disabled={busy} onClick={() => void run(async () => {
                fast.setDuplicate(null)
                await fast.printPair(duplicate.pair)
              })}>Напечатать ещё раз</button>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
