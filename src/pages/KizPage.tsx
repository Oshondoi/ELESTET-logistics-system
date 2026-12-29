import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { QRCodeSVG } from 'qrcode.react'
import { supabase } from '../lib/supabase'
import { toUserMessage, USER_MESSAGE_DURATION } from '../lib/userMessage'
import { ChromeTabs } from '../components/ui/ChromeTabs'
import { FbsStoreSelect } from '../components/fbs/FbsStoreSelect'
import { KizLinkCard } from '../components/kiz/KizLinkCard'
import { KizOperationPrint } from '../components/kiz/KizOperationPrint'
import { operationCanPrint, operationIsEmission, operationIsMarking, TEKSHER_STATUS_FILTERS, TEKSHER_TYPE_FILTERS, teksherStatusClass, teksherStatusLabel, teksherTypeLabel } from '../lib/teksherLabels'
import { parsePrintFileBytes } from '../lib/kizPrintFile'
import { checkApplyBatch, fetchCachedCodes, fetchCachedOperations, fetchOperationReady, fetchPrintCsv, linkPrintCodesOnPage, loadPrintCodeCoverage, printGtinsOnPage, printOperationIdsOnPage, savePrintCodes, syncAllOperations, syncCachedCodes, syncCachedCodesQuick, syncCachedOperations, TEKSHER_PAGE_SIZES, teksherPageSize, type CachedOperation, type PrintCode, type TeksherPageSize } from '../services/kizCacheService'
import { fetchFilteredCatalogGtins, fetchGtinLinkFaces, fetchTeksherCatalog, refreshGtinCardsInBatches, syncStoreTeksherCatalog } from '../services/kizLinkService'
import { KizSelectiveRefreshModal } from '../components/kiz/KizSelectiveRefreshModal'
import { PhotoThumb } from '../components/ui/PhotoThumb'
import { InfoMark } from '../components/ui/InfoMark'
import { Modal } from '../components/ui/Modal'
import { KizOrderModal, type KizOrderLine } from '../components/kiz/KizOrderModal'
import { TransgranPanel } from '../components/kiz/TransgranPanel'
import { getStoreSelectorLabel } from '../lib/storeDisplay'
import { parseStickersPath, stickersHref } from '../lib/stickersRoute'
import type { Store } from '../types'

// ── Типы ─────────────────────────────────────────────────────────────────────

interface TeksherStats {
  connected: true
  participantName: string
  participantId: string
  balanceMoney: number  // деньги
  course?: number       // курс: 1 сом = course КИЗ-кодов
  productGroup?: string // productGroupAlias (lp, etc)
}

interface TeksherProduct {
  id: string | number
  gtin: string
  name?: string
  fullName?: string
  status?: string
  codesCount?: number
  productGroupCode?: string
  trademark?: string
  size?: string
}

interface TeksherCode {
  id: string | number
  code?: string
  barcode?: string
  gtin?: string
  status?: string
  issueDate?: string
  createdDate?: string
  emissionDate?: string
}

type TeksherOperation = CachedOperation

interface EmissionProduct {
  gtin: string
  name: string
  status: string
  productGroupCode: string
  productGroupName: string
  extension: string
}

interface TnvedItem {
  id?: string | number
  fullCode?: string
  code?: string
  subPositionName?: string
  positionName?: string
  position?: string
  groupName?: string
  productGroup?: string
  subgroupId?: number | null
  teksherTnvedId?: number | null
  [key: string]: unknown
}

interface AttrTemplate {
  // Актуальная структура API Teksher
  dataType?: number
  position?: number
  isRequired?: boolean
  multiplication?: boolean
  attributeType?: {
    code?: string
    name?: string
    values?: Array<string | { id?: number; value?: string; code?: string; name?: string }>
    unitCodes?: string[]
  }
  // Старая структура (запасной вариант)
  attributeTypeCode?: string; code?: string; typeCode?: string
  name?: string; attributeTypeName?: string; required?: boolean
  allowedValues?: Array<string | { value?: string; name?: string }>
  values?: Array<string | { value?: string; name?: string }>
  dictionaryValues?: Array<string | { value?: string; name?: string }>
}


interface CountryItem {
  id?: string | number
  name?: string
  nameRu?: string
  code?: string
  numericCode?: string | number
  [key: string]: unknown
}

interface KizPageProps {
  stores: Store[]
  selectedStoreId: string
  accountShortId: number | null
  onStoreChange: (id: string) => void
  isAdmin?: boolean
  canManage?: boolean
  canManageLinks?: boolean
  canDisconnectTeksher?: boolean
  onCombinedPrint?: (storeId: string, gtin: string, codes: PrintCode[], kizTemplate?: import('../lib/labelSheet').LabelTemplate) => Promise<void>
}

// ── Утилиты ───────────────────────────────────────────────────────────────────

function statusBadge(status: string | undefined): { label: string; cls: string } {
  const map: Record<string, { label: string; cls: string }> = {
    PUBLISHED:           { label: 'Опубликован',        cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    ACTIVE:              { label: 'Активен',             cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    DRAFT:               { label: 'Черновик',            cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    ARCHIVED:            { label: 'Архивирован',         cls: 'bg-slate-100 text-slate-500 border-slate-200' },
    WITHDRAWN:           { label: 'Отозван',             cls: 'bg-red-50 text-red-700 border-red-200' },
    ISSUED:              { label: 'Эмиттирован',         cls: 'bg-blue-50 text-blue-700 border-blue-200' },
    MARKED:              { label: 'Нанесён (не оплач.)', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    PAYED:               { label: 'Нанесён',             cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    APPLIED:             { label: 'Нанесён',             cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    SOLD:                { label: 'Продан',              cls: 'bg-violet-50 text-violet-700 border-violet-200' },
    WRITTEN_OFF:         { label: 'Списан',              cls: 'bg-slate-100 text-slate-500 border-slate-200' },
    COMPLETED:           { label: 'Выполнена',           cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    PENDING:             { label: 'Ожидание',            cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    IN_PROGRESS:         { label: 'В обработке',         cls: 'bg-blue-50 text-blue-700 border-blue-200' },
    FAILED:              { label: 'Ошибка',              cls: 'bg-red-50 text-red-700 border-red-200' },
    CANCELLED:           { label: 'Отменена',            cls: 'bg-slate-100 text-slate-500 border-slate-200' },
    IMPORT_REGISTRATION: { label: 'Трансгран',           cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  }
  if (!status) return { label: '—', cls: 'bg-slate-100 text-slate-400 border-slate-200' }
  return map[status] ?? { label: status, cls: 'bg-slate-100 text-slate-600 border-slate-200' }
}


function fmtDate(d: string | undefined): string {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' }) }
  catch { return d }
}

function fmtTeksherDate(d: string | undefined): string {
  if (!d) return '—'
  const date = new Date(d)
  if (Number.isNaN(date.getTime())) return d
  const day = date.toLocaleDateString('ru-RU', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: '2-digit' })
  const time = date.toLocaleTimeString('ru-RU', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })
  return `${day} ${time}`
}

function operationFace(faces: Record<string, string | null>, gtin: string): string | null | undefined {
  if (!gtin) return undefined
  if (Object.prototype.hasOwnProperty.call(faces, gtin)) return faces[gtin]
  const padded = gtin.replace(/\D/g, '').padStart(14, '0')
  if (Object.prototype.hasOwnProperty.call(faces, padded)) return faces[padded]
  for (const [key, url] of Object.entries(faces)) {
    if (key.replace(/\D/g, '').padStart(14, '0') === padded) return url
  }
  return undefined
}

function pairedMarkingId(emission: CachedOperation, rows: CachedOperation[]): string {
  const count = emission.kmsCount ?? emission.codesCount
  const gtin = (emission.gtin ?? '').replace(/\D/g, '')
  const group = String(emission.productGroupCode ?? '').trim().toLowerCase()
  const emissionAt = Date.parse(emission.createdAt ?? emission.createdDate ?? '') || 0
  const candidates = rows.filter((row) => {
    if (!operationIsMarking(row.operationType ?? row.type)) return false
    const rowCount = row.kmsCount ?? row.codesCount
    if (count != null && rowCount != null && rowCount !== count) return false
    const rowGtin = (row.gtin ?? '').replace(/\D/g, '')
    if (gtin && rowGtin && rowGtin !== gtin) return false
    const rowGroup = String(row.productGroupCode ?? '').trim().toLowerCase()
    if (group && rowGroup && rowGroup !== group) return false
    const at = Date.parse(row.createdAt ?? row.createdDate ?? '') || 0
    return at + 60_000 >= emissionAt
  })
  candidates.sort((left, right) => (Date.parse(right.createdAt ?? right.createdDate ?? '') || 0) - (Date.parse(left.createdAt ?? left.createdDate ?? '') || 0))
  return candidates[0]?.operationId ?? ''
}

function operationsDayRange(day: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const from = new Date(`${day}T00:00:00.000Z`)
  const to = new Date(from.getTime() + 24 * 60 * 60 * 1000)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null
  return { from: from.toISOString(), to: to.toISOString() }
}

// ── Компоненты ────────────────────────────────────────────────────────────────

const StatusBadge = ({ status }: { status: string | undefined }) => {
  const { label, cls } = statusBadge(status)
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      {label}
    </span>
  )
}

const Skeleton = ({ rows = 5 }: { rows?: number }) => (
  <div className="animate-pulse space-y-2 p-4">
    {Array.from({ length: rows }).map((_, i) => (
      <div key={i} className="h-10 rounded-lg bg-slate-100" />
    ))}
  </div>
)

const ConnectionPending = () => (
  <div className="flex w-full flex-1 items-center justify-center gap-3 text-sm text-slate-400">
    <svg viewBox="0 0 24 24" className="h-5 w-5 animate-spin text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12a9 9 0 1 1-6-8.485"/><path d="M21 3v5h-5"/></svg>
    Проверяем подключение…
  </div>
)

const NotConnectedPlug = ({ onGoToMain }: { onGoToMain: () => void }) => (
  <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100">
      <svg viewBox="0 0 24 24" className="h-6 w-6 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
    </div>
    <p className="text-sm font-medium text-slate-600">Teksher не подключён</p>
    <p className="text-xs text-slate-400">Подключите Teksher чтобы работать с КИЗами</p>
    <button type="button" onClick={onGoToMain} className="mt-1 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
      Подключить →
    </button>
  </div>
)

function PageSizeSelect({ value, disabled, onChange }: { value: TeksherPageSize; disabled?: boolean; onChange: (size: TeksherPageSize) => void }) {
  return (
    <label className="flex items-center gap-1 text-xs text-slate-500">
      По
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(teksherPageSize(Number(event.target.value)))}
        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-50"
      >
        {TEKSHER_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
      </select>
    </label>
  )
}

function ListPager({ page, pageSize, total, pages: pageCount, onPage }: { page: number; pageSize: number; total: number; pages?: number; onPage: (page: number) => void }) {
  const pages = pageCount ?? Math.ceil(total / pageSize)
  if (pages <= 1) return null
  return (
    <div className="flex items-center justify-center gap-3 border-t border-slate-100 p-3 text-xs text-slate-500">
      <button type="button" disabled={page === 0} onClick={() => onPage(page - 1)} className="font-medium text-blue-600 disabled:text-slate-300">Назад</button>
      <span>{page + 1} / {pages}</span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)} className="font-medium text-blue-600 disabled:text-slate-300">Дальше</button>
    </div>
  )
}

const EmptyState = ({ text, sub }: { text: string; sub?: string }) => (
  <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100">
      <svg viewBox="0 0 24 24" className="h-5 w-5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>
    </div>
    <p className="text-sm font-medium text-slate-600">{text}</p>
    {sub && <p className="text-xs text-slate-400 max-w-xs">{sub}</p>}
  </div>
)

// ── Invoke helper ─────────────────────────────────────────────────────────────

async function invoke(body: Record<string, unknown>): Promise<{ data: Record<string, unknown> | null; error: string | null }> {
  if (!supabase) return { data: null, error: 'Supabase не инициализирован' }
  // Принудительно обновляем сессию перед вызовом edge function
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return { data: null, error: 'Сессия истекла. Войдите снова.' }
  const { data, error } = await supabase.functions.invoke('teksher-auth', {
    body,
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (error) {
    try {
      const ctx = (error as { context?: Response }).context
      if (ctx) {
        const j = await ctx.clone().json() as { error?: string }
        if (j?.error) return { data: null, error: j.error }
      }
    } catch { /* ignore */ }
    return { data: null, error: (error as { message?: string }).message ?? 'Неизвестная ошибка' }
  }
  const d = data as Record<string, unknown>
  if (d?.error) return { data: null, error: d.error as string }
  return { data: d, error: null }
}

// ── Searchable Select ───────────────────────────────────────────────────────────
function SearchableSelect({ value, options, placeholder = '— Выберите —', onChange, className }: {
  value: string; options: string[]; placeholder?: string; onChange: (v: string) => void; className?: string
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const dropRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [dropPos, setDropPos] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null)

  useEffect(() => { if (open) { setSearch(''); inputRef.current?.focus() } }, [open])

  useLayoutEffect(() => {
    if (!open || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const above = spaceBelow < 220 && rect.top > 220
    setDropPos({
      top: above ? undefined : rect.bottom + 4,
      bottom: above ? window.innerHeight - rect.top + 4 : undefined,
      left: rect.left,
      width: rect.width,
    })
  }, [open])

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !dropRef.current?.contains(e.target as Node)) {
        setOpen(false); setSearch('')
      }
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (dropRef.current?.contains(e.target as Node)) return
      setOpen(false); setSearch('')
    }
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [open])

  const filtered = search ? options.filter(o => o.toLowerCase().includes(search.toLowerCase())) : options

  const dropdown = open && dropPos ? (
    <div ref={dropRef} style={{ position: 'fixed', top: dropPos.top, bottom: dropPos.bottom, left: dropPos.left, width: dropPos.width, zIndex: 9999 }}
      className="rounded-lg border border-slate-200 bg-white shadow-lg max-h-52 overflow-y-auto">
      {filtered.length === 0
        ? <div className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</div>
        : filtered.map(opt => (
          <button key={opt} type="button" onClick={() => { onChange(opt); setOpen(false); setSearch('') }}
            className={`w-full text-left px-3 py-2 text-sm hover:bg-blue-50 hover:text-blue-700 ${opt === value ? 'bg-blue-50 text-blue-700 font-medium' : ''}`}>
            {opt}
          </button>
        ))
      }
    </div>
  ) : null

  return (
    <div ref={ref} className={`relative ${className ?? ''}`}>
      {open ? (
        <input ref={inputRef} type="text" value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Поиск..." className="w-full rounded-lg border border-blue-500 px-3 py-2 text-sm outline-none ring-1 ring-blue-500" />
      ) : (
        <button type="button" onClick={() => setOpen(true)}
          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-left flex items-center justify-between bg-white hover:border-slate-300 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500">
          <span className={value ? 'text-slate-900' : 'text-slate-400'}>{value || placeholder}</span>
          <svg viewBox="0 0 24 24" className="h-4 w-4 text-slate-400 shrink-0 ml-2" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 9 6 6 6-6"/></svg>
        </button>
      )}
      {createPortal(dropdown, document.body)}
    </div>
  )
}

// ── Основной компонент ────────────────────────────────────────────────────────

const TEKSHER_ROUTE_KEY = 'elestet-teksher-route'

function savedTeksherRoute(): 'direct' | 'courier' {
  try {
    return localStorage.getItem(TEKSHER_ROUTE_KEY) === 'courier' ? 'courier' : 'direct'
  } catch {
    return 'direct'
  }
}

function rememberTeksherRoute(mode: 'direct' | 'courier') {
  try { localStorage.setItem(TEKSHER_ROUTE_KEY, mode) } catch { /* выбор остаётся на экране */ }
}

export const KizPage = ({ stores, selectedStoreId, accountShortId, onStoreChange, canManage = false, canManageLinks = false, canDisconnectTeksher = false, onCombinedPrint }: KizPageProps) => {
  const sortedStores = [...stores].sort((a, b) => {
    const aConn = a.teksher_login ? 0 : 1
    const bConn = b.teksher_login ? 0 : 1
    if (aConn !== bConn) return aConn - bConn
    return getStoreSelectorLabel(a).localeCompare(getStoreSelectorLabel(b), 'ru')
  })
  const activeStore = sortedStores.find((store) => store.id === selectedStoreId) ?? sortedStores[0]
  const location = useLocation()
  const navigate = useNavigate()
  const stickersRoute = parseStickersPath(location.pathname)
  const tab = stickersRoute.main === 'kiz' ? stickersRoute.kizTab : 'main'

  const handleSetTab = (t: 'main' | 'products' | 'codes' | 'operations' | 'transgran') => {
    const next = stickersHref({ main: 'kiz', kizTab: t, documentId: t === 'transgran' ? stickersRoute.documentId : null, accountShortId: t === 'transgran' ? (stickersRoute.accountShortId ?? accountShortId) : null })
    if (location.pathname !== next) navigate(next)
  }

  const changeStore = (id: string) => {
    if (stickersRoute.documentId) navigate(stickersHref({ main: 'kiz', kizTab: 'transgran' }), { replace: true })
    onStoreChange(id)
  }

  // Connection / stats
  const [stats, setStats] = useState<TeksherStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [channelByStore, setChannelByStore] = useState<Record<string, boolean>>({})
  const [connectForm, setConnectForm] = useState({ login: '', password: '' })
  const [connectLoading, setConnectLoading] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)

  // ТН ВЭД sync
  const [tnvedSyncing, setTnvedSyncing] = useState(false)
  const [teksherRoute, setTeksherRoute] = useState<'direct' | 'courier'>(savedTeksherRoute)

  // Products
  const [products, setProducts] = useState<TeksherProduct[]>([])
  const [productsTotal, setProductsTotal] = useState(0)
  const [productsPage, setProductsPage] = useState(0)
  const [productsLoading, setProductsLoading] = useState(false)
  const [productsSearch, setProductsSearch] = useState('')
  const [selectiveOpen, setSelectiveOpen] = useState(false)
  const [refreshChoiceOpen, setRefreshChoiceOpen] = useState(false)
  const [filterRefreshing, setFilterRefreshing] = useState(false)
  const [linkFilter, setLinkFilter] = useState<'all' | 'yes' | 'no'>('all')
  const [linkFaces, setLinkFaces] = useState<Record<string, string | null>>({})

  // Codes
  const [codes, setCodes] = useState<TeksherCode[]>([])
  const [codesTotal, setCodesTotal] = useState(0)
  const [codesPage, setCodesPage] = useState(0)
  const [codesLoading, setCodesLoading] = useState(false)
  const [codesStatusFilter, setCodesStatusFilter] = useState('')
  const [codesSyncing, setCodesSyncing] = useState(false)
  const [fullSyncing, setFullSyncing] = useState(false)
  const [transgranReload, setTransgranReload] = useState(0)

  // Operations
  const [operations, setOperations] = useState<TeksherOperation[]>([])
  const [operationsTotal, setOperationsTotal] = useState(0)
  const [operationsPages, setOperationsPages] = useState(1)
  const [operationsOffset, setOperationsOffset] = useState(0)
  const [operationsPage, setOperationsPage] = useState(0)
  const [operationsDate, setOperationsDate] = useState('')
  const [operationsType, setOperationsType] = useState('')
  const [operationsStatus, setOperationsStatus] = useState('')
  const [operationsFilterOpen, setOperationsFilterOpen] = useState(false)
  const operationsFilterRef = useRef<HTMLDivElement>(null)
  const [operationsLoading, setOperationsLoading] = useState(false)
  const [operationsSyncing, setOperationsSyncing] = useState(false)
  const [applyChecking, setApplyChecking] = useState(false)
  const [printFileBusy, setPrintFileBusy] = useState(false)
  const [captureOperationId, setCaptureOperationId] = useState<string | null>(null)
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false)
  const applyConfirmRef = useRef<((agreed: boolean) => void) | null>(null)
  const [printOperationIds, setPrintOperationIds] = useState<Set<string>>(new Set())
  const [emissionAwaiting, setEmissionAwaiting] = useState<Record<string, boolean>>({})
  const [printGtins, setPrintGtins] = useState<Record<string, string[]>>({})
  const printFileRef = useRef<HTMLInputElement>(null)
  const [listSyncNote, setListSyncNote] = useState('')
  const [syncPageSize, setSyncPageSize] = useState<TeksherPageSize>(20)

  // Emit modal
  const [emitModal, setEmitModal] = useState(false)
  const [emitSeed, setEmitSeed] = useState('')
  const [emitLoading, setEmitLoading] = useState(false)
  const [emitError, setEmitError] = useState<string | null>(null)
  const [emitSuccess, setEmitSuccess] = useState<string | null>(null)

  // Create product modal
  const [createProductModal, setCreateProductModal] = useState(false)
  const [cpGtin, setCpGtin] = useState('')
  const [cpName, setCpName] = useState('')
  const [cpTrademark, setCpTrademark] = useState('')
  const [cpTnved, setCpTnved] = useState('')
  const [cpLoading, setCpLoading] = useState(false)
  const [cpError, setCpError] = useState<string | null>(null)

  // Create product - extended form
  const [cpTab, setCpTab] = useState(0)
  const [cpTnvedName, setCpTnvedName] = useState('')
  const [cpTnvedPos, setCpTnvedPos] = useState('')
  const [cpTnvedPosName, setCpTnvedPosName] = useState('')
  const [cpHasMfr, setCpHasMfr] = useState(true)
  const [cpCountry, setCpCountry] = useState('КЫРГЫЗСТАН')
  const [cpCountryId, setCpCountryId] = useState<number | null>(null)
  const [cpMfrINN, setCpMfrINN] = useState('')
  const [cpMfrName, setCpMfrName] = useState('')
  const [cpAttrValues, setCpAttrValues] = useState<Record<string, string | string[]>>({})
  const [cpAttrUnits, setCpAttrUnits] = useState<Record<string, string | string[]>>({})
  const [cpTeksherTnvedId, setCpTeksherTnvedId] = useState<number | null>(null)
  const [cpMpArticle, setCpMpArticle] = useState('')
  // Атрибуты (динамические — загружаются при выборе ТН ВЭД)
  const [cpAttrTemplates, setCpAttrTemplates] = useState<AttrTemplate[]>([])
  const [cpAttrLoading, setCpAttrLoading] = useState(false)
  // ТН ВЭД selector
  const [tnvedModal, setTnvedModal] = useState(false)
  const [tnvedSearch, setTnvedSearch] = useState('')
  const [tnvedList, setTnvedList] = useState<TnvedItem[]>([])
  const [tnvedLoading, setTnvedLoading] = useState(false)
  const [tnvedDropOpen, setTnvedDropOpen] = useState(false)
  const tnvedDropRef = useRef<HTMLDivElement>(null)
  const tnvedLockedCode = useRef<string | null>(null) // код выбран из списка — не запускать поиск
  // Countries ref
  const [countries, setCountries] = useState<CountryItem[]>([])
  const [participantInfo, setParticipantInfo] = useState<{ gcp: string; gln: string; participantId: string; inn: string; companyName: string } | null>(null)
  const [participantLoading, setParticipantLoading] = useState(false)

  // Topup modal
  const [topupModal, setTopupModal] = useState(false)
  const [topupAmount, setTopupAmount] = useState('')
  const [topupQty, setTopupQty] = useState('')
  const [topupQrData, setTopupQrData] = useState<string | null>(null)
  const [topupQrLoading, setTopupQrLoading] = useState(false)
  const [topupQrError, setTopupQrError] = useState<string | null>(null)

  // Toast
  const [actionResult, setActionResult] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null)
  const actionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  function showAction(type: 'ok' | 'err', msg: string) {
    if (actionTimerRef.current) clearTimeout(actionTimerRef.current)
    setActionResult({ type, msg })
    actionTimerRef.current = setTimeout(
      () => setActionResult(null),
      USER_MESSAGE_DURATION[type === 'ok' ? 'success' : 'error'],
    )
  }

  // Password visibility
  const [showPassword, setShowPassword] = useState(false)

  // Блокировка скролла фона при открытой модалке
  useEffect(() => {
    if (createProductModal) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [createProductModal])

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!tnvedDropRef.current?.contains(e.target as Node)) setTnvedDropOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // ── Загрузка QR для пополнения ─────────────────────────────────────────
  const loadTopupQr = useCallback(async () => {
    if (!activeStore?.id) return
    setTopupQrLoading(true)
    setTopupQrData(null)
    setTopupQrError(null)
    const productGroupAlias = stats?.productGroup ?? 'lp'
    const { data, error } = await invoke({ store_id: activeStore.id, action: 'topup_qr', productGroupAlias })
    setTopupQrLoading(false)
    if (error) { setTopupQrError(error); return }
    if (data?.qrError) { setTopupQrError(data.qrError as string); return }
    if (data?.qrString) setTopupQrData(data.qrString as string)
  }, [activeStore?.id])

  // ── Загрузка статистики ──────────────────────────────────────────────────
  const loadStats = useCallback(async (storeId: string) => {
    if (!storeId) return false
    setStatsLoading(true)
    setStats(null)
    const { data, error } = await invoke({ store_id: storeId, action: 'stats' })
    setStatsLoading(false)
    const connected = !error && !!data && data.connected !== false
    setChannelByStore((current) => ({ ...current, [storeId]: connected }))
    if (!connected) { setStats(null); return false }
    setStats(data as unknown as TeksherStats)
    return true
  }, [])

  useEffect(() => {
    if (!activeStore?.id) {
      setStatsLoading(false)
      setStats(null)
      return
    }
    setProducts([])
    setCodes([])
    setOperations([])
    setPrintOperationIds(new Set())
    setPrintGtins({})
    setParticipantInfo(null)
    void loadStats(activeStore.id)
  }, [activeStore?.id, loadStats])

  // ── Загрузка товаров ─────────────────────────────────────────────────────
  const loadProducts = useCallback(async (page = 0, search = '') => {
    if (!activeStore?.id) return
    setProductsLoading(true)
    try {
      const result = await fetchTeksherCatalog(activeStore.id, page, search, linkFilter, Object.keys(linkFaces))
      if (page === 0) setProducts(result.items)
      else setProducts((prev) => [...prev, ...result.items])
      setProductsTotal(result.total)
      setProductsPage(page)
    } catch (loadFailure: unknown) {
      showAction('err', loadFailure instanceof Error ? loadFailure.message : 'Не удалось загрузить товары.')
    } finally {
      setProductsLoading(false)
    }
  }, [activeStore?.id, linkFilter, linkFaces])

  useEffect(() => {
    if (!activeStore?.id || (tab !== 'products' && tab !== 'codes' && tab !== 'operations')) return
    let active = true
    void fetchGtinLinkFaces(activeStore.id)
      .then((faces) => { if (active) setLinkFaces(faces) })
      .catch(() => { if (active) setLinkFaces({}) })
    return () => { active = false }
  }, [tab, activeStore?.id])

  useEffect(() => {
    if (tab === 'products' && activeStore?.id) void loadProducts(0, productsSearch)
  }, [tab, activeStore?.id, loadProducts, productsSearch])

  // ── Коды и операции читаются из базы. Teksher вызывается только «Обновить».
  const loadCodes = useCallback(async (page = codesPage, statusFilter = codesStatusFilter) => {
    if (!activeStore?.id) return
    setCodesLoading(true)
    try {
      const result = await fetchCachedCodes(activeStore.id, page, statusFilter)
      setCodes(result.items)
      setCodesTotal(result.total)
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось прочитать коды из базы.')
    } finally {
      setCodesLoading(false)
    }
  }, [activeStore?.id, codesPage, codesStatusFilter])

  useEffect(() => {
    if (tab === 'codes' && activeStore?.id) void loadCodes(codesPage, codesStatusFilter)
  }, [tab, activeStore?.id, loadCodes, codesPage, codesStatusFilter])

  const loadOperations = useCallback(async (page = operationsPage, day = operationsDate, typeValue = operationsType, statusValue = operationsStatus) => {
    if (!activeStore?.id) return
    setOperationsLoading(true)
    try {
      const result = await fetchCachedOperations(
        activeStore.id,
        page,
        operationsDayRange(day),
        TEKSHER_TYPE_FILTERS.find((item) => item.value === typeValue)?.keys ?? null,
        TEKSHER_STATUS_FILTERS.find((item) => item.value === statusValue)?.keys ?? null,
      )
      setOperations(result.items)
      setOperationsTotal(result.total)
      setOperationsPages(result.pages)
      setOperationsOffset(result.offset)
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось прочитать операции из базы.')
    } finally {
      setOperationsLoading(false)
    }
  }, [activeStore?.id, operationsPage, operationsDate, operationsType, operationsStatus])

  useEffect(() => {
    if (!operationsFilterOpen) return
    const close = (event: MouseEvent) => {
      if (!operationsFilterRef.current?.contains(event.target as Node)) setOperationsFilterOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [operationsFilterOpen])

  useEffect(() => {
    if (tab === 'operations' && activeStore?.id) void loadOperations(operationsPage)
  }, [tab, activeStore?.id, loadOperations, operationsPage])

  const refreshPrintCoverage = useCallback(async (storeId: string, operationIds: string[]) => {
    const coverage = await loadPrintCodeCoverage(storeId)
    const known = new Set(coverage.operationIds)
    setPrintOperationIds(known)
    if (coverage.saved === 0 || operationIds.length === 0) {
      return { saved: coverage.saved, operationIds: [...known], gateway: false }
    }
    const linked = await linkPrintCodesOnPage(storeId, operationIds)
    const ids = new Set(linked.operationIds)
    setPrintOperationIds(ids)
    try {
      setPrintGtins(await printGtinsOnPage(storeId, operationIds))
    } catch {
      // файл уже сохранён, номер дочитается при следующей загрузке страницы
    }
    return { saved: coverage.saved, operationIds: [...ids], gateway: linked.gateway }
  }, [])

  useEffect(() => {
    if (tab !== 'operations' || !activeStore?.id) return
    let cancel = false
    const operationIds = operations.map((op) => String(op.operationId ?? op.id))
    void printOperationIdsOnPage(activeStore.id, operationIds)
      .then((ids) => {
        if (!cancel) setPrintOperationIds(new Set(ids))
      })
      .catch(() => {
        if (!cancel) setPrintOperationIds(new Set())
      })
    void printGtinsOnPage(activeStore.id, operationIds)
      .then((gtins) => {
        if (!cancel) setPrintGtins(gtins)
      })
      .catch(() => {
        if (!cancel) setPrintGtins({})
      })
    return () => { cancel = true }
  }, [tab, activeStore?.id, operations])

  const readEmissionAwaiting = useCallback(async (storeId: string, operationId: string) => {
    try {
      const waiting = await fetchOperationReady(storeId, operationId)
      setEmissionAwaiting((current) => ({ ...current, [operationId]: waiting }))
    } catch {
      // Ошибка проверки не означает, что нанесение уже принято.
    }
  }, [])

  const refreshCodesQuick = async () => {
    if (!activeStore?.id || codesSyncing || fullSyncing) return
    const size = syncPageSize
    setCodesSyncing(true)
    try {
      const count = await syncCachedCodesQuick(activeStore.id, size)
      setCodesPage(0)
      await loadCodes(0, codesStatusFilter)
      showAction('ok', `Быстрое обновление кодов: записано ${count}. Остальной список не трогался.`)
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось обновить коды.')
    } finally {
      setCodesSyncing(false)
    }
  }

  const refreshCodesFull = async () => {
    if (!activeStore?.id || codesSyncing || fullSyncing) return
    setFullSyncing(true)
    setListSyncNote('Полное обновление кодов…')
    try {
      await syncCachedCodes(activeStore.id, 100, (page, total) => {
        setListSyncNote(total ? `Полное обновление кодов: страница ${page}, всего ${total}` : `Полное обновление кодов: страница ${page}`)
      })
      setCodesPage(0)
      await loadCodes(0, codesStatusFilter)
      showAction('ok', 'Полный список кодов записан в базу')
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось обновить коды.')
    } finally {
      setFullSyncing(false)
      setListSyncNote('')
    }
  }

  const checkApplyQueue = async () => {
    if (!activeStore?.id || applyChecking || operationsSyncing || fullSyncing) return
    setApplyChecking(true)
    try {
      const result = await checkApplyBatch(activeStore.id)
      setEmissionAwaiting({})
      await loadOperations(operationsPage)
      if (result.checked === 0) {
        showAction('ok', 'Проверять нечего.')
        return
      }
      const missed = result.checked - result.saved
      const tail = missed > 0 ? ` Не ответили ${missed}, они остались в очереди.` : ''
      showAction('ok', `Проверено ${result.saved}. В очереди ещё ${result.remaining}.${tail}`)
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось проверить нанесение.')
    } finally {
      setApplyChecking(false)
    }
  }

  const refreshOperations = async () => {
    if (!activeStore?.id || operationsSyncing || fullSyncing || applyChecking) return
    setOperationsSyncing(true)
    try {
      const result = await syncCachedOperations(activeStore.id)
      setOperationsPage(0)
      await loadOperations(0)
      setTransgranReload((value) => value + 1)
      showAction('ok', `Быстрое обновление. Записано: ${result.written}. Живых проверено: ${result.checked}.`)
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось обновить операции.')
    } finally {
      setOperationsSyncing(false)
    }
  }

  const refreshOperationsFull = async () => {
    if (!activeStore?.id || operationsSyncing || fullSyncing || applyChecking) return
    setFullSyncing(true)
    setListSyncNote('Полное обновление операций…')
    try {
      await syncAllOperations(activeStore.id, (page, total) => {
        setListSyncNote(total ? `Полное обновление операций: страница ${page}, всего ${total}` : `Полное обновление операций: страница ${page}`)
      })
      setOperationsPage(0)
      await loadOperations(0)
      setTransgranReload((value) => value + 1)
      showAction('ok', 'Полный список операций записан. Старые строки не стирались.')
    } catch (reason) {
      showAction('err', reason instanceof Error ? reason.message : 'Не удалось обновить операции.')
    } finally {
      setFullSyncing(false)
      setListSyncNote('')
    }
  }

  // ── Подключить Teksher ───────────────────────────────────────────────────
  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeStore?.id) return
    setConnectLoading(true)
    setConnectError(null)
    const { data, error } = await invoke({
      store_id: activeStore.id,
      action: 'connect',
      login: connectForm.login,
      password: connectForm.password,
    })
    setConnectLoading(false)
    if (error) { setConnectError(error); return }
    setConnectForm({ login: '', password: '' })
    if (data?.connected) showAction('ok', 'Teksher подключён!')
    void loadStats(activeStore.id)
  }

  // ── Отключить ────────────────────────────────────────────────────────────
  const handleDisconnect = async () => {
    if (!activeStore?.id || !confirm('Отключить Teksher от этого магазина?')) return
    const { error } = await invoke({ store_id: activeStore.id, action: 'disconnect' })
    if (error) { showAction('err', error); return }
    setStats(null)
    setChannelByStore((current) => ({ ...current, [activeStore.id]: false }))
    showAction('ok', 'Teksher отключён')
  }

  // ── Синхронизировать ─────────────────────────────────────────────────────
  const handleFullSync = async () => {
    if (!activeStore?.id || fullSyncing) return
    if (tab === 'codes') {
      await refreshCodesFull()
      return
    }
    if (tab === 'operations') {
      await refreshOperationsFull()
      return
    }
    if (tab === 'main') {
      setFullSyncing(true)
      setListSyncNote('Полное обновление…')
      try {
        const connected = await loadStats(activeStore.id)
        showAction(connected ? 'ok' : 'err', connected ? 'Данные главной обновлены' : 'Teksher не подключён')
      } catch (syncFailure: unknown) {
        showAction('err', syncFailure instanceof Error ? syncFailure.message : 'Не удалось обновить главную.')
      } finally {
        setFullSyncing(false)
        setListSyncNote('')
      }
      return
    }
    if (tab === 'transgran') {
      setTransgranReload((value) => value + 1)
      showAction('ok', 'Список трансграна обновлён')
      return
    }
    if (tab !== 'products') return
    setFullSyncing(true)
    setListSyncNote('Полное обновление товаров…')
    try {
      const saved = await syncStoreTeksherCatalog(activeStore.id)
      await loadProducts(0, productsSearch)
      const missed = saved.failed > 0 ? ` Не открылось карточек: ${saved.failed}.` : ''
      showAction('ok', `Товары записаны. Карточки с параметрами: ${saved.cards}.${missed}`)
    } catch (syncFailure: unknown) {
      showAction('err', syncFailure instanceof Error ? syncFailure.message : 'Не удалось обновить товары Teksher.')
    } finally {
      setFullSyncing(false)
      setListSyncNote('')
    }
  }

  useEffect(() => {
    if (!supabase) return
    void (supabase as unknown as { rpc: (fn: string) => Promise<{ data: unknown }> }).rpc('teksher_route_mode').then(({ data }) => {
      if (data === 'courier' || data === 'direct') {
        rememberTeksherRoute(data)
        setTeksherRoute(data)
      }
    })
  }, [])

  const chooseTeksherRoute = async (next: 'direct' | 'courier') => {
    if (next === teksherRoute) return
    setTeksherRoute(next)
    rememberTeksherRoute(next)
    if (!supabase) return
    const { error } = await (supabase as unknown as { rpc: (fn: string, args: { p_mode: string }) => Promise<{ error: { message: string } | null }> }).rpc('set_teksher_route_mode', { p_mode: next })
    if (!error) showAction('ok', next === 'courier' ? 'Teksher: через курьер' : 'Teksher: напрямую')
  }

  // ── Обновить базу ТН ВЭД ─────────────────────────────────────────────────
  const handleTnvedSync = async () => {
    setTnvedSyncing(true)
    try {
      if (!supabase) { showAction('err', 'Supabase не инициализирован'); setTnvedSyncing(false); return }
      const { data, error } = await supabase.functions.invoke('tnved-sync')
      if (error) { showAction('err', `ТН ВЭД: ${error.message}`); return }
      const d = data as { success?: boolean; synced?: number; error?: string } | null
      if (d?.error) { showAction('err', `ТН ВЭД: ${d.error}`); return }
      // Также обновляем справочник стран
      if (activeStore?.id) {
        const { data: cd } = await invoke({ store_id: activeStore.id, action: 'refresh_countries' })
        if (cd?.items) setCountries(cd.items as CountryItem[])
      }
      showAction('ok', `Справочники обновлены: ТН ВЭД ${(d?.synced ?? 0).toLocaleString('ru')} кодов`)
    } catch (e) {
      showAction('err', `Ошибка: ${(e as Error).message}`)
    } finally {
      setTnvedSyncing(false)
    }
  }

  // ── Опубликовать товар ───────────────────────────────────────────────────
  const handlePublishProduct = async (productId: string | number) => {
    if (!activeStore?.id) return
    const { error } = await invoke({ store_id: activeStore.id, action: 'publish_product', productId: String(productId) })
    if (error) { showAction('err', error); return }
    try { await syncStoreTeksherCatalog(activeStore.id) }
    catch (syncFailure: unknown) {
      showAction('err', syncFailure instanceof Error ? syncFailure.message : 'Товар опубликован, но база не обновилась. Нажмите «Обновить».')
      return
    }
    showAction('ok', 'Товар опубликован')
    void loadProducts(productsPage, productsSearch)
  }

  const askApplyConfirm = () => new Promise<boolean>((resolve) => {
    applyConfirmRef.current = resolve
    setApplyConfirmOpen(true)
  })

  const closeApplyConfirm = (agreed: boolean) => {
    setApplyConfirmOpen(false)
    const resolve = applyConfirmRef.current
    applyConfirmRef.current = null
    resolve?.(agreed)
  }

  useEffect(() => {
    if (!applyConfirmOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeApplyConfirm(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [applyConfirmOpen])

  const capturePrintFile = async (operationId: string) => {
    if (!canManage || !activeStore?.id || captureOperationId) return
    setCaptureOperationId(operationId)
    let appliedSent = false
    try {
      let result = await fetchPrintCsv(activeStore.id, operationId, false)
      if (result.needsApply) {
        const agreed = await askApplyConfirm()
        if (!agreed) return
        result = await fetchPrintCsv(activeStore.id, operationId, true)
      }
      appliedSent = result.applied
      const binary = atob(result.file)
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
      const parsed = parsePrintFileBytes(bytes)
      if (parsed.full.length === 0) {
        showAction('err', appliedSent
          ? 'Нанесение уже отправлено, но файл не прочитался. Повторно нанесение не уйдёт. На строке «Нанесение» нажмите «Забрать CSV».'
          : parsed.short > 0
            ? 'Teksher отдал короткие коды без хвоста 91/92. Файл в базу не записан.'
            : 'В файле печати нет полного кода.')
        return
      }
      const clicked = operations.find((op) => String(op.operationId ?? op.id) === operationId)
      const emissionClick = clicked ? operationIsEmission(clicked.operationType ?? clicked.type) : false
      let saveId = result.fileOperationId && result.fileOperationId !== operationId ? result.fileOperationId : operationId
      let listNote = ''
      if (appliedSent) {
        try {
          await syncCachedOperations(activeStore.id)
          setOperationsPage(0)
          await loadOperations(0)
          if (emissionClick && saveId === operationId && clicked) {
            const fresh = await fetchCachedOperations(activeStore.id, 0, null)
            const markingId = pairedMarkingId(clicked, fresh.items)
            if (markingId) saveId = markingId
          }
        } catch {
          listNote = ' Список обновите кнопкой «Быстрое обновление», чтобы увидеть нанесение.'
        }
      }
      await savePrintCodes(activeStore.account_id, activeStore.id, parsed.full, saveId)
      const operationIds = operations.map((op) => String(op.operationId ?? op.id))
      if (saveId !== operationId) operationIds.push(saveId)
      await refreshPrintCoverage(activeStore.id, operationIds)
      const savedOnMarking = emissionClick && saveId !== operationId
      const saved = savedOnMarking
        ? `Файл на строке «Нанесение»: ${parsed.full.length}. Печать включается там.`
        : `Полный файл сохранён: ${parsed.full.length}.`
      showAction('ok', appliedSent
        ? `Нанесение отправлено. ${saved}${listNote}`
        : emissionClick
          ? `Нанесение по этому заказу уже есть, повторно не отправляем. ${saved}`
          : saved)
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : 'Не удалось забрать CSV.'
      showAction('err', appliedSent ? `Нанесение уже отправлено. ${detail}` : detail)
    } finally {
      const storeId = activeStore?.id
      const clicked = operations.find((op) => String(op.operationId ?? op.id) === operationId)
      if (storeId && clicked && operationIsEmission(clicked.operationType ?? clicked.type)) {
        await readEmissionAwaiting(storeId, operationId)
      }
      setCaptureOperationId(null)
    }
  }

  // ── Заказать КИЗы ────────────────────────────────────────────────────────
  const emitBusy = useRef(false)
  const handleEmitLines = async (lines: KizOrderLine[]) => {
    if (!activeStore?.id || emitBusy.current) return { ok: [] }
    emitBusy.current = true
    setEmitLoading(true)
    setEmitError(null)
    setEmitSuccess(null)
    const ok: string[] = []
    const ordered: string[] = []
    const failed: string[] = []
    try {
      for (const line of lines) {
        const { data, error } = await invoke({ store_id: activeStore.id, action: 'emit', gtin: line.gtin, quantity: line.quantity })
        if (error) {
          failed.push(`${line.label}: ${error}`)
          continue
        }
        const product = data?.product as unknown as EmissionProduct | undefined
        const group = product?.productGroupName || product?.extension
        ok.push(line.key)
        ordered.push(`${line.label}${group ? `, ${group}` : ''}`)
      }
      if (ordered.length > 0) setEmitSuccess(`Заказано: ${ordered.join('; ')}. Уже принятые строки повторно не отправляем.`)
      if (failed.length > 0) setEmitError(failed.join(' '))
      if (ok.length > 0) void loadStats(activeStore.id)
      return { ok }
    } finally {
      emitBusy.current = false
      setEmitLoading(false)
    }
  }

  // ── Создать товар ─────────────────────────────────────────────────────────
  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeStore?.id) return
    setCpLoading(true)
    setCpError(null)
    // Собираем атрибуты из динамических полей
    const attributes: Array<{ attributeTypeCode: string; value: string; unitCode?: string }> = []
    for (const [code, val] of Object.entries(cpAttrValues)) {
      const unitVal = cpAttrUnits[code]
      if (Array.isArray(val)) {
        val.forEach((v, i) => {
          if (v) {
            const u = Array.isArray(unitVal) ? unitVal[i] : unitVal
            attributes.push({ attributeTypeCode: code, value: v, ...(u ? { unitCode: u } : {}) })
          }
        })
      } else {
        if (val) {
          const u = typeof unitVal === 'string' ? unitVal : undefined
          attributes.push({ attributeTypeCode: code, value: val, ...(u ? { unitCode: u } : {}) })
        }
      }
    }
    const { error } = await invoke({
      store_id: activeStore.id,
      action: 'create_product',
      gtin: cpGtin,
      fullName: cpName,
      trademark: cpTrademark,
      tnvedId: cpTeksherTnvedId,
      producerINN: cpHasMfr ? cpMfrINN : undefined,
      producerName: cpHasMfr ? cpMfrName : undefined,
      countryId: cpCountryId ?? undefined,
      attributes,
    })
    setCpLoading(false)
    if (error) { setCpError(error); return }
    setCreateProductModal(false)
    setCpGtin(''); setCpName(''); setCpTrademark(''); setCpTnved(''); setCpMpArticle('')
    setCpAttrValues({}); setCpAttrUnits({}); setCpAttrTemplates([]); setCpTeksherTnvedId(null); setCpCountryId(null)
    try { await syncStoreTeksherCatalog(activeStore.id) }
    catch (syncFailure: unknown) {
      showAction('err', syncFailure instanceof Error ? syncFailure.message : 'Товар создан, но база не обновилась. Нажмите «Обновить».')
      return
    }
    showAction('ok', 'Товар создан (статус DRAFT)')
    void loadProducts(0, productsSearch)
  }

  // ── Инфо об участнике ────────────────────────────────────────────────────
  const loadParticipantInfo = async () => {
    if (!activeStore?.id) return
    setParticipantLoading(true)
    const { data, error } = await invoke({ store_id: activeStore.id, action: 'participant_info' })
    setParticipantLoading(false)
    if (error) { showAction('err', error); return }
    setParticipantInfo(data as { gcp: string; gln: string; participantId: string; inn: string; companyName: string })
  }

  // ── Загрузка списка ТН ВЭД ──────────────────────────────────────────────
  const loadTnvedList = useCallback(async (search: string) => {
    if (!activeStore?.id) return
    setTnvedLoading(true)
    const { data } = await invoke({ store_id: activeStore.id, action: 'tnved_list', search, page: 0, size: 50 })
    setTnvedLoading(false)
    setTnvedList((data?.items ?? []) as TnvedItem[])
  }, [activeStore?.id])

  // ── Загрузка шаблонов атрибутов по коду ТН ВЭД ──────────────────────────
  const loadAttributeTemplates = useCallback(async (tnvedCode: string, subgroupId?: number | null) => {
    if (!activeStore?.id || !tnvedCode) return
    setCpAttrLoading(true)
    const payload: Record<string, unknown> = { store_id: activeStore.id, action: 'attribute_templates', tnvedCode }
    if (subgroupId) payload.subgroupId = subgroupId
    const { data } = await invoke(payload)
    setCpAttrLoading(false)
    const raw = data?.attributes ?? []
    const list: AttrTemplate[] = Array.isArray(raw) ? raw as AttrTemplate[] : []
    console.log('[attr_templates] source:', data?.source, 'subgroupId:', data?.subgroupId, 'count:', list.length)
    if (list.length > 0) {
      console.log('[attr_templates] ВСЕ АТРИБУТЫ:', list.map((t) => `"${t.attributeType?.name ?? t.name ?? t.attributeTypeCode ?? '?'}" values:${(t.attributeType?.values ?? []).length}`).join(' | '))
    }
    setCpAttrValues({})
    setCpAttrUnits({})
    setCpAttrTemplates(list)
  }, [activeStore?.id])

  // ── Загрузка стран ──────────────────────────────────────────────────────
  const loadCountries = useCallback(async () => {
    if (!activeStore?.id || countries.length > 0) return
    const { data } = await invoke({ store_id: activeStore.id, action: 'countries' })
    if (data?.items) {
      const items = data.items as CountryItem[]
      setCountries(items)
      // Инициализируем ID для дефолтного значения
      const found = items.find(c => (c.name ?? c.nameRu ?? String(c.code ?? '')) === 'КЫРГЫЗСТАН')
      if (found?.id != null) setCpCountryId(Number(found.id))
    }
  }, [activeStore?.id, countries.length])

  // ── Debounce-поиск ТН ВЭД при вводе (модал) ──────────────────────────────
  useEffect(() => {
    if (!tnvedModal) return
    const timer = setTimeout(() => { void loadTnvedList(tnvedSearch) }, 500)
    return () => clearTimeout(timer)
  }, [tnvedSearch, tnvedModal, loadTnvedList])

  // ── Inline autocomplete при вводе в поле формы ──────────────────────────
  useEffect(() => {
    if (tnvedModal) return
    // Если значение поля совпадает с выбранным из списка — не искать снова
    if (cpTnved === tnvedLockedCode.current) { setTnvedDropOpen(false); return }
    if (cpTnved.length < 1) { setTnvedDropOpen(false); return }
    const timer = setTimeout(() => { void loadTnvedList(cpTnved).then(() => setTnvedDropOpen(true)) }, 400)
    return () => clearTimeout(timer)
  }, [cpTnved, tnvedModal, loadTnvedList])

  // ── Автозаполнение полей производителя после загрузки данных ───────────────
  useEffect(() => {
    if (cpHasMfr && participantInfo) {
      setCpMfrINN(participantInfo.inn ?? '')
      setCpMfrName(participantInfo.companyName ?? '')
    }
  }, [participantInfo, cpHasMfr])

  const isConnected = stats !== null
  const storesForSelect = sortedStores.map((store) => {
    const known = channelByStore[store.id]
    const connected = store.id === activeStore?.id && !statsLoading ? isConnected : known
    if (connected === undefined) return store
    return { ...store, teksher_login: connected ? (store.teksher_login || '__configured__') : null }
  })

  // ── Render ────────────────────────────────────────────────────────────────
  const kizTabs = [
    { key: 'main' as const, label: 'Главная' },
    { key: 'products' as const, label: 'Товары (GTIN)' },
    { key: 'codes' as const, label: 'КИЗ-коды' },
    { key: 'operations' as const, label: 'Операции' },
    { key: 'transgran' as const, label: 'Трансгран' },
  ]

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">

      {/* Магазин и общие действия — над вкладками, на каждом разделе */}
      <div className="elestet-main-header">
        {/* Выбор магазина */}
        <FbsStoreSelect
          value={activeStore?.id ?? ''}
          stores={storesForSelect}
          onChange={changeStore}
          groupConnected
          labelOnBorder
        />

        {/* Статус */}
        {statsLoading ? (
          <span className="elestet-status text-slate-400 animate-pulse">Проверяем…</span>
        ) : isConnected ? (
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span className="elestet-status text-emerald-700">Teksher подключён</span>
            {stats.participantName && <span className="elestet-status text-slate-400">· {stats.participantName}</span>}
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-slate-300" />
            <span className="elestet-status text-slate-500">Не подключён</span>
          </div>
        )}

        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-2" title="Как запросы ходят в Teksher. Одинаково для всех магазинов.">
            <button
              type="button"
              onClick={() => void chooseTeksherRoute('direct')}
              className={teksherRoute === 'direct' ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}
            >
              Напрямую
            </button>
            <button
              type="button"
              onClick={() => void chooseTeksherRoute('courier')}
              className={teksherRoute === 'courier' ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}
            >
              Через курьер
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleTnvedSync()}
            disabled={tnvedSyncing || !activeStore || (!statsLoading && !isConnected)}
            title="Обновить базу кодов ТН ВЭД из Teksher"
            className="elestet-btn"
          >
            <svg viewBox="0 0 24 24" className={tnvedSyncing ? 'animate-spin' : undefined} fill="none" stroke="currentColor"><path d="M21 12a9 9 0 1 1-6-8.485"/><path d="M21 3v5h-5"/></svg>
            {tnvedSyncing ? 'Загрузка ТН ВЭД…' : 'Обновить ТН ВЭД'}
          </button>
          <button
            type="button"
            onClick={() => void handleFullSync()}
            disabled={fullSyncing || codesSyncing || operationsSyncing || !activeStore || (!statsLoading && !isConnected)}
            className="elestet-btn elestet-btn-primary"
          >
            <svg viewBox="0 0 24 24" className={fullSyncing ? 'animate-spin' : undefined} fill="none" stroke="currentColor"><path d="M21 12a9 9 0 1 1-6-8.485"/><path d="M21 3v5h-5"/></svg>
            {listSyncNote || 'Полное обновление'}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="elestet-section-tabs">
        <ChromeTabs tabs={kizTabs.map((item) => ({ id: item.key, label: item.label }))} value={tab} onChange={handleSetTab} />
      </div>

      {/* Toast — fixed overlay, top-right, не двигает контент */}
      {actionResult && (
        <div className={`fixed top-4 right-4 z-[9999] flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg pointer-events-none select-none ${
          actionResult.type === 'ok'
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
            : 'border-red-200 bg-red-50 text-red-800'
        }`}>
          {actionResult.type === 'ok'
            ? <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6 9 17l-5-5"/></svg>
            : <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-red-500" fill="none" stroke="currentColor" strokeWidth="2.5"><circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/></svg>
          }
          {toUserMessage(actionResult.msg, actionResult.type === 'ok' ? 'success' : 'error')}
        </div>
      )}

      {/* Лист активной вкладки */}
      <div className="elestet-inset flex min-w-0 flex-1 flex-col py-4">
        {statsLoading && !isConnected ? <ConnectionPending /> : <>

        {/* ══════ ГЛАВНАЯ ══════ */}
        {tab === 'main' && (
          <div className="w-full space-y-5">
            {!isConnected && !statsLoading && (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="mb-5 flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50">
                    <svg viewBox="0 0 24 24" className="h-5 w-5 text-blue-600" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-slate-800">Подключить Teksher</h2>
                    <p className="text-xs text-slate-500">Данные от аккаунта на label.teksher.kg</p>
                  </div>
                </div>
                <form onSubmit={(e) => void handleConnect(e)} className="space-y-3 max-w-sm" autoComplete="off" data-lpignore="true" data-1p-ignore>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">Логин</label>
                    <input
                      type="text"
                      name="teksher-account-reference"
                      autoComplete="off"
                      data-lpignore="true"
                      data-1p-ignore
                      value={connectForm.login}
                      onChange={(e) => setConnectForm((f) => ({ ...f, login: e.target.value }))}
                      placeholder="Логин в Teksher"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">Пароль</label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        name="teksher-integration-secret"
                        autoComplete="new-password"
                        data-lpignore="true"
                        data-1p-ignore
                        value={connectForm.password}
                        onChange={(e) => setConnectForm((f) => ({ ...f, password: e.target.value }))}
                        placeholder="Пароль в Teksher"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 pr-10 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        tabIndex={-1}
                      >
                        {showPassword ? (
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M1 1l22 22"/></svg>
                        ) : (
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                        )}
                      </button>
                    </div>
                  </div>
                  {connectError && (
                    <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{connectError}</p>
                  )}
                  <button
                    type="submit"
                    disabled={connectLoading}
                    className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {connectLoading ? 'Подключение…' : 'Подключить Teksher'}
                  </button>
                </form>
                <div className="mt-5 rounded-xl bg-slate-50 border border-slate-100 p-4 max-w-sm">
                  <p className="text-xs font-semibold text-slate-600 mb-2">Как получить данные?</p>
                  <ol className="space-y-1 text-xs text-slate-500 list-decimal list-inside">
                    <li>Зарегистрируйтесь на <span className="font-medium text-blue-600">label.teksher.kg</span></li>
                    <li>Получите учётные данные после одобрения</li>
                    <li>Введите логин и пароль выше</li>
                  </ol>
                </div>
              </div>
            )}

            {isConnected && (
              <>
                {/* Баланс */}
                <div className="grid w-full grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="flex h-full flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                    <div className="text-2xl">💰</div>
                    <p className="mt-2 text-sm font-semibold text-slate-800">Денежный баланс</p>
                    <p className="mt-1 text-xl font-bold text-slate-800">
                      {stats.balanceMoney.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    <p className="text-xs text-slate-500">Сом</p>
                  </div>
                  <div className="flex h-full flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                    <div className="text-2xl">👤</div>
                    <p className="mt-2 text-sm font-semibold text-slate-800">Участник маркировки</p>
                    <p className="mt-1 text-sm font-semibold text-slate-800 break-words">{stats.participantName || '—'}</p>
                    <p className="text-xs text-slate-400 break-all">ID: {stats.participantId || '—'}</p>
                    <div className="mt-3 flex gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void loadParticipantInfo()}
                        disabled={participantLoading}
                        className="text-xs font-medium text-blue-600 hover:underline disabled:opacity-50"
                      >
                        {participantLoading ? 'Загрузка…' : 'GCP / GLN'}
                      </button>
                      {canDisconnectTeksher && (
                        <button
                          type="button"
                          onClick={() => void handleDisconnect()}
                          className="text-xs text-red-500 hover:underline"
                        >
                          Отключить
                        </button>
                      )}
                    </div>
                    {participantInfo && (
                      <div className="mt-2 text-xs text-slate-600 space-y-0.5 border-t border-slate-100 pt-2">
                        <div>GCP: <span className="font-mono font-semibold">{participantInfo.gcp || '—'}</span></div>
                        <div>GLN: <span className="font-mono font-semibold">{participantInfo.gln || '—'}</span></div>
                      </div>
                    )}
                  </div>
                  {activeStore?.id && (
                    <KizLinkCard
                      storeId={activeStore.id}
                      canManage={canManageLinks}
                      onOrder={() => { setEmitSeed(''); setEmitModal(true); setEmitError(null); setEmitSuccess(null) }}
                    />
                  )}
                  <div className="flex h-full flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                    <div className="text-2xl">💳</div>
                    <p className="mt-2 text-sm font-semibold text-slate-800">Пополнить баланс</p>
                    <p className="mt-1 text-xs text-slate-500">Через Teksher</p>
                    {stats.course ? (
                      <p className="text-[11px] text-emerald-700 mt-1">1 сом = {stats.course} КИЗ</p>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => { setTopupModal(true); setTopupAmount(''); setTopupQty(''); void loadTopupQr() }}
                      className="mt-3 flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                    >
                      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14"/></svg>
                      Пополнить
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* ══════ ТОВАРЫ (GTIN) ══════ */}
        {tab === 'products' && (
          <div className="w-full min-w-0 space-y-3">
            {!statsLoading && !isConnected ? (
              <NotConnectedPlug onGoToMain={() => handleSetTab('main')} />
            ) : (
              <>
                <div className="elestet-section-header">
                  <div className="elestet-search w-52">
                    <input
                      type="text"
                      value={productsSearch}
                      onChange={(e) => setProductsSearch(e.target.value)}
                      placeholder=" "
                      className="elestet-search-input"
                    />
                    <span className="elestet-search-label">Поиск</span>
                  </div>
                  <div className="flex gap-2">
                    {([
                      { id: 'all', label: 'Все' },
                      { id: 'yes', label: 'Есть связка' },
                      { id: 'no', label: 'Нет связки' },
                    ] as const).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setLinkFilter(item.id)}
                        className={linkFilter === item.id ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex gap-2">
                    <button
                      type="button"
                      onClick={() => setRefreshChoiceOpen(true)}
                      disabled={productsLoading || fullSyncing || filterRefreshing || !activeStore?.id}
                      className="elestet-btn"
                    >
                      {filterRefreshing ? 'Обновляем фильтр…' : 'Выборочное обновление'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadParticipantInfo()}
                      disabled={participantLoading}
                      className="elestet-btn"
                    >
                      {participantLoading ? '…' : 'Инфо об участнике'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCreateProductModal(true)
                        setCpError(null)
                        setCpTab(0)
                        // Инициализируем ID страны если список уже загружен
                        const defCountry = 'КЫРГЫЗСТАН'
                        setCpCountry(defCountry)
                        const found = countries.find(c => String(c.name ?? c.code ?? '') === defCountry)
                        if (found?.id != null) setCpCountryId(Number(found.id))
                        if (!participantInfo) void loadParticipantInfo()
                        void loadCountries()
                      }}
                      className="elestet-btn elestet-btn-primary"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 5v14M5 12h14"/></svg>
                      Новый товар
                    </button>
                  </div>
                </div>

                {participantInfo && (
                  <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-2.5 text-xs text-blue-800 flex gap-4 flex-wrap">
                    <span>GCP: <span className="font-mono font-semibold">{participantInfo.gcp || '—'}</span></span>
                    <span>GLN: <span className="font-mono font-semibold">{participantInfo.gln || '—'}</span></span>
                    <span>Participant ID: <span className="font-mono">{participantInfo.participantId}</span></span>
                  </div>
                )}

                {productsLoading && products.length === 0 ? (
                  <Skeleton rows={6} />
                ) : products.length === 0 ? (
                  <EmptyState
                    text={productsSearch || linkFilter !== 'all' ? 'Ничего не найдено' : 'Товаров пока нет'}
                    sub={productsSearch || linkFilter !== 'all' ? 'Смените поиск или фильтр связки.' : '«Выборочное обновление» забирает карточки отмеченных размеров. «Полное обновление» забирает весь каталог из Teksher.'}
                  />
                ) : (
                  <div className="w-full overflow-x-auto rounded-2xl border border-slate-100 bg-white shadow-sm">
                    <table className="w-full min-w-[960px] text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50">
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">#</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Фото</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">GTIN</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Название</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Размер</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Связка</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Статус</th>
                          <th className="px-4 py-2.5 text-right text-xs font-semibold text-slate-500">Коды</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Действия</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {products.map((p, idx) => {
                          const linked = Object.prototype.hasOwnProperty.call(linkFaces, p.gtin)
                          return (
                          <tr key={String(p.id ?? p.gtin)} className="hover:bg-slate-50/50 transition-colors">
                            <td className="px-4 py-3 text-xs text-slate-400">{productsPage * 20 + idx + 1}</td>
                            <td className="px-4 py-2"><PhotoThumb url={linked ? linkFaces[p.gtin] : null} /></td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-700">{p.gtin}</td>
                            <td className="px-4 py-3 text-xs text-slate-700" title={p.fullName ?? p.name ?? ''}>
                              {p.fullName ?? p.name ?? '—'}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-700">{p.size || '—'}</td>
                            <td className="px-4 py-3">
                              <span className={`text-xs font-semibold ${linked ? 'text-emerald-700' : 'text-slate-400'}`}>{linked ? 'Есть' : 'Нет'}</span>
                            </td>
                            <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                            <td className="px-4 py-3 text-right text-xs text-slate-600">{p.codesCount ?? '—'}</td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                {p.status === 'DRAFT' && (
                                  <button type="button" onClick={() => void handlePublishProduct(p.id)} className="text-xs font-medium text-blue-600 hover:underline">
                                    Опубликовать
                                  </button>
                                )}
                                {p.status === 'PUBLISHED' && (
                                  <button
                                    type="button"
                                    onClick={() => { setEmitSeed(p.gtin); setEmitModal(true); setEmitError(null); setEmitSuccess(null) }}
                                    className="text-xs font-medium text-emerald-600 hover:underline"
                                  >
                                    Заказать КИЗы
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {products.length < productsTotal && (
                      <div className="border-t border-slate-100 p-3 text-center">
                        <button
                          type="button"
                          onClick={() => void loadProducts(productsPage + 1, productsSearch)}
                          disabled={productsLoading}
                          className="text-xs font-medium text-blue-600 hover:underline disabled:opacity-50"
                        >
                          {productsLoading ? 'Загрузка…' : `Загрузить ещё (показано ${products.length} из ${productsTotal})`}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ══════ ТРАНСГРАН ══════ */}
        {tab === 'transgran' && activeStore && (
          <TransgranPanel store={activeStore} accountShortId={accountShortId} connected={isConnected} reloadToken={transgranReload} onNotify={showAction} onStoreChange={onStoreChange} />
        )}

        {/* ══════ КИЗ-КОДЫ ══════ */}
        {tab === 'codes' && (
          <div className="w-full min-w-0 space-y-3">
            {!statsLoading && !isConnected ? (
              <NotConnectedPlug onGoToMain={() => handleSetTab('main')} />
            ) : (
              <>
                <div className="elestet-section-header">
                  <div className="flex gap-1.5 flex-wrap">
                    {[
                      { val: '', label: 'Все' },
                      { val: 'ISSUED', label: 'Эмиттированы' },
                      { val: 'APPLIED', label: 'Нанесены' },
                      { val: 'SOLD', label: 'Проданы' },
                      { val: 'WRITTEN_OFF', label: 'Списаны' },
                    ].map(({ val, label }) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => { setCodesPage(0); setCodesStatusFilter(val) }}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                          codesStatusFilter === val
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className="ml-auto text-xs text-slate-400">Всего: {codesTotal}</span>
                  <PageSizeSelect value={syncPageSize} disabled={codesSyncing || fullSyncing} onChange={setSyncPageSize} />
                  <button
                    type="button"
                    onClick={() => void refreshCodesQuick()}
                    disabled={codesSyncing || fullSyncing}
                    className="elestet-btn"
                  >
                    {codesSyncing ? 'Быстрое обновление…' : 'Быстрое обновление'}
                  </button>
                </div>

                {codesLoading ? (
                  <Skeleton rows={8} />
                ) : codes.length === 0 ? (
                  <EmptyState
                    text={codesStatusFilter ? 'По этому статусу кодов нет' : 'В базе нет кодов'}
                    sub={codesStatusFilter ? 'Снимите фильтр или обновите список из Teksher.' : '«Быстрое обновление» берёт одну свежую страницу. «Полное обновление» проходит весь список.'}
                  />
                ) : (
                  <div className="rounded-2xl border border-slate-100 bg-white shadow-sm overflow-hidden">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50">
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">#</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Фото</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Код (DataMatrix)</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">GTIN</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Статус</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Дата</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {codes.map((c, idx) => {
                          const gtin = c.gtin || (/^01(\d{14})/.exec(c.code ?? '')?.[1] ?? '')
                          const linked = Boolean(gtin) && Object.prototype.hasOwnProperty.call(linkFaces, gtin)
                          return (
                          <tr key={String(c.id)} className="hover:bg-slate-50/50 transition-colors">
                            <td className="px-4 py-3 text-xs text-slate-400">{codesPage * 20 + idx + 1}</td>
                            <td className="px-4 py-2"><PhotoThumb url={linked ? linkFaces[gtin] : null} /></td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-700 max-w-[220px] truncate" title={c.barcode ?? c.code ?? ''}>
                              {c.barcode ?? c.code ?? String(c.id)}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-500">{gtin || '—'}</td>
                            <td className="px-4 py-3"><StatusBadge status={c.status} /></td>
                            <td className="px-4 py-3 text-xs text-slate-500">{fmtDate(c.issueDate ?? c.createdDate ?? c.emissionDate)}</td>
                          </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    <ListPager page={codesPage} pageSize={20} total={codesTotal} onPage={setCodesPage} />
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ══════ ОПЕРАЦИИ ══════ */}
        {tab === 'operations' && (
          <div className="w-full min-w-0 space-y-3">
            {!statsLoading && !isConnected ? (
              <NotConnectedPlug onGoToMain={() => handleSetTab('main')} />
            ) : (
              <>
                <div className="elestet-section-header">
                  <span className="text-xs text-slate-500">Всего: {operationsTotal}</span>
                  <div className="ml-auto flex items-center gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-500">
                      Дата
                      <input
                        type="date"
                        value={operationsDate}
                        aria-label="Дата операций"
                        onChange={(event) => {
                          setOperationsDate(event.target.value)
                          setOperationsPage(0)
                        }}
                        className="h-[34px] rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800 outline-none focus:border-blue-400"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!operationsDate}
                      onClick={() => {
                        setOperationsDate('')
                        setOperationsPage(0)
                      }}
                      className="elestet-btn"
                    >
                      Все даты
                    </button>
                    <div ref={operationsFilterRef} className="relative">
                      <button
                        type="button"
                        aria-expanded={operationsFilterOpen}
                        onClick={() => setOperationsFilterOpen((open) => !open)}
                        className={operationsType || operationsStatus ? 'elestet-btn elestet-btn-primary' : 'elestet-btn'}
                      >
                        Фильтр
                      </button>
                      {operationsFilterOpen && (
                        <div className="absolute right-0 z-30 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
                          <label className="block text-xs font-medium text-slate-500">
                            Тип
                            <select
                              value={operationsType}
                              onChange={(event) => {
                                setOperationsType(event.target.value)
                                setOperationsPage(0)
                              }}
                              className="mt-1 h-[34px] w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800 outline-none focus:border-blue-400"
                            >
                              <option value="">Все типы</option>
                              {TEKSHER_TYPE_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                            </select>
                          </label>
                          <label className="mt-3 block text-xs font-medium text-slate-500">
                            Статус
                            <select
                              value={operationsStatus}
                              onChange={(event) => {
                                setOperationsStatus(event.target.value)
                                setOperationsPage(0)
                              }}
                              className="mt-1 h-[34px] w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800 outline-none focus:border-blue-400"
                            >
                              <option value="">Все статусы</option>
                              {TEKSHER_STATUS_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                            </select>
                          </label>
                          {(operationsType || operationsStatus) && (
                            <button
                              type="button"
                              onClick={() => {
                                setOperationsType('')
                                setOperationsStatus('')
                                setOperationsPage(0)
                              }}
                              className="mt-3 text-xs font-medium text-blue-600 hover:underline"
                            >
                              Сбросить
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {canManage && <>
                    <input
                      ref={printFileRef}
                      type="file"
                      accept=".csv,.txt,.pdf,text/csv,text/plain,application/pdf"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        if (!file || !activeStore) return
                        setPrintFileBusy(true)
                        void file.arrayBuffer()
                          .then((buffer) => {
                            const parsed = parsePrintFileBytes(new Uint8Array(buffer))
                            if (parsed.full.length === 0) {
                              showAction('err', parsed.short > 0
                                ? `В файле ${parsed.short} коротких кодов и ни одного с хвостом 91/92. Нужен файл печати, а не список из кабинета.`
                                : 'В файле нет кода маркировки с хвостом 91/92.')
                              return
                            }
                            const storeName = getStoreSelectorLabel(activeStore)
                            const operationIds = operations.map((op) => String(op.operationId ?? op.id))
                            return savePrintCodes(activeStore.account_id, activeStore.id, parsed.full)
                              .then(() => refreshPrintCoverage(activeStore.id, operationIds))
                              .then((coverage) => showAction('ok', coverage.operationIds.length > 0
                                ? `Файл сохранён в магазине «${storeName}». Совпавшие строки подсвечены: ${coverage.operationIds.length}.`
                                : `Файл сохранён в магазине «${storeName}». Это тот же магазин. Строка подсветится, когда Текшер отдаст коды операции.`))
                          })
                          .catch((reason) => showAction('err', reason instanceof Error ? reason.message : 'Не удалось прочитать файл.'))
                          .finally(() => setPrintFileBusy(false))
                      }}
                    />
                    <button
                      type="button"
                      disabled={printFileBusy}
                      onClick={() => printFileRef.current?.click()}
                      className="elestet-btn"
                    >
                      {printFileBusy ? 'Читаем файл…' : 'Загрузить файл кодов'}
                    </button>
                    </>}
                    <button
                      type="button"
                      onClick={() => void checkApplyQueue()}
                      disabled={operationsLoading || operationsSyncing || fullSyncing || applyChecking}
                      className="elestet-btn"
                      title="Проверить 100 заказов: нанесение есть или ждёт"
                      aria-label="Проверить нанесение"
                    >
                      <svg viewBox="0 0 24 24" className={applyChecking ? 'animate-pulse' : undefined} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
                        <rect x="9" y="3" width="6" height="4" rx="1" />
                        <path d="m9 14 2 2 4-4" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => void refreshOperations()}
                      disabled={operationsLoading || operationsSyncing || fullSyncing || applyChecking}
                      className="elestet-btn"
                    >
                      <svg viewBox="0 0 24 24" className={operationsSyncing ? 'animate-spin' : undefined} fill="none" stroke="currentColor"><path d="M21 12a9 9 0 1 1-6-8.485"/><path d="M21 3v5h-5"/></svg>
                      {operationsSyncing ? 'Быстрое обновление…' : 'Быстрое обновление'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setEmitSeed(''); setEmitModal(true); setEmitError(null); setEmitSuccess(null) }}
                      className="elestet-btn elestet-btn-primary"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 5v14M5 12h14"/></svg>
                      Заказать КИЗы
                    </button>
                  </div>
                </div>
                {operationsLoading ? (
                  <Skeleton rows={6} />
                ) : operations.length === 0 ? (
                  <EmptyState
                    text={operationsDate || operationsType || operationsStatus ? 'По этому фильтру операций нет' : 'В базе нет операций'}
                    sub={operationsDate || operationsType || operationsStatus ? 'Снимите дату или фильтр, чтобы вернуть весь список.' : '«Быстрое обновление» берёт свежую сотню и следующих живых. «Полное обновление» проходит весь список.'}
                  />
                ) : (
                  <div className="w-full overflow-x-auto rounded-2xl border border-slate-100 bg-white shadow-sm">
                    <table className="w-full min-w-[860px] text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50">
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">#</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Фото</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">ID операции</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Тип</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Статус</th>
                          <th className="px-4 py-2.5 text-right text-xs font-semibold text-slate-500">Кол-во</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">GTIN</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Дата</th>
                          <th className="px-4 py-2.5 text-left text-xs font-semibold text-slate-500">Действия</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {operations.map((op, idx) => {
                          const opId = String(op.operationId ?? op.id)
                          const opType = op.operationType ?? op.type
                          const emission = operationIsEmission(opType)
                          const hasPrintCode = printOperationIds.has(opId)
                          const showFullCode = hasPrintCode && !emission
                          const showApply = emission && canManage
                          const storedAwaiting = op.applyAwaiting === true || op.applyAwaiting === false ? op.applyAwaiting : undefined
                          const awaitingApply = Object.prototype.hasOwnProperty.call(emissionAwaiting, opId) ? emissionAwaiting[opId] : storedAwaiting
                          const nestedGtin = typeof op.product?.gtin === 'string' ? op.product.gtin : ''
                          const storedGtin = (op.gtin || nestedGtin).trim()
                          const gtins = storedGtin ? [storedGtin] : (printGtins[opId] ?? [])
                          const gtin = gtins[0] ?? ''
                          const face = gtins.map((value) => operationFace(linkFaces, value)).find((url) => url !== undefined)
                          return (
                            <tr key={opId} className={showFullCode ? 'bg-emerald-50 transition-colors hover:bg-emerald-100' : 'transition-colors hover:bg-slate-50/50'}>
                              <td className="px-4 py-3 text-xs text-slate-400">{operationsOffset + idx + 1}</td>
                              <td className="px-4 py-2"><PhotoThumb url={face ?? null} /></td>
                              <td className="px-4 py-3" title={opId}>
                                <div className="flex items-center gap-2">
                                  <span className="max-w-[120px] truncate font-mono text-xs text-slate-600">{opId.slice(0, 14)}…</span>
                                  {showFullCode && (
                                    <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">Полный код</span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-700">{teksherTypeLabel(opType)}</td>
                              <td className="px-4 py-3">
                                <span className="inline-flex items-center gap-1">
                                  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${teksherStatusClass(op.status)}`} title={op.status ?? ''}>
                                    {teksherStatusLabel(op.status)}
                                  </span>
                                  {op.processDescription && (
                                    <InfoMark
                                      active
                                      markClassName="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-red-200 bg-red-50 text-[10px] font-semibold leading-none text-red-700"
                                      tipClassName="pointer-events-none fixed rounded-lg border border-red-100 bg-white p-2 text-left text-[11px] leading-4 text-red-700 shadow-md"
                                    >
                                      {op.processDescription}
                                    </InfoMark>
                                  )}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right text-xs text-slate-700">{op.kmsCount ?? op.codesCount ?? '—'}</td>
                              <td className="px-4 py-3 font-mono text-xs text-slate-500">{gtins.length === 0 ? '—' : gtins.map((value) => <span key={value} className="block">{value}</span>)}</td>
                              <td className="px-4 py-3 text-xs text-slate-500">{fmtTeksherDate(op.createdAt ?? op.createdDate)}</td>
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                  {activeStore?.id && operationCanPrint(opType) && (
                                    <>
                                      <KizOperationPrint
                                        accountId={activeStore.account_id}
                                        storeId={activeStore.id}
                                        operationId={String(opId)}
                                        gtin={gtin}
                                        expectedCount={op.kmsCount ?? op.codesCount ?? 0}
                                        product={op.product}
                                        enabled={hasPrintCode}
                                        onCombinedPrint={onCombinedPrint}
                                        onError={(message) => showAction('err', message)}
                                        onDone={(message) => {
                                          showAction('ok', message)
                                          if (!activeStore?.id) return
                                          void loadPrintCodeCoverage(activeStore.id).then((coverage) => {
                                            setPrintOperationIds(new Set(coverage.operationIds))
                                          })
                                        }}
                                      />
                                      {!hasPrintCode && canManage && (
                                        <button
                                          type="button"
                                          disabled={captureOperationId !== null}
                                          onClick={() => void capturePrintFile(opId)}
                                          className="text-xs font-medium text-blue-600 hover:underline disabled:text-slate-300"
                                        >
                                          {captureOperationId === opId ? 'Забираем…' : 'Забрать CSV'}
                                        </button>
                                      )}
                                    </>
                                  )}
                                  {activeStore?.id && showApply && (
                                    <>
                                      {awaitingApply === true && (
                                        <span className="text-[11px] font-medium text-amber-700">Ждёт нанесение</span>
                                      )}
                                      {awaitingApply === false && (
                                        <span className="text-[11px] font-medium text-slate-500">Нанесение есть</span>
                                      )}
                                      <button
                                        type="button"
                                        disabled={captureOperationId !== null || awaitingApply === false}
                                        title={awaitingApply === false ? 'Нанесение уже принято Teksher' : undefined}
                                        onClick={() => void capturePrintFile(opId)}
                                        className="text-xs font-medium text-blue-600 hover:underline disabled:cursor-default disabled:text-slate-300 disabled:no-underline"
                                      >
                                        {captureOperationId === opId ? 'Печатаем и наносим…' : 'Печать и нанесение'}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    <ListPager page={operationsPage} pageSize={20} total={operationsTotal} pages={operationsPages} onPage={setOperationsPage} />
                  </div>
                )}
              </>
            )}
          </div>
        )}
        </>}
      </div>
      </div>

      {activeStore?.id && (
        <KizOrderModal
          open={emitModal}
          storeId={activeStore.id}
          initialGtin={emitSeed}
          ordering={emitLoading}
          error={emitError}
          success={emitSuccess}
          onClose={() => setEmitModal(false)}
          onOrder={handleEmitLines}
          onShowOperations={() => { setEmitModal(false); handleSetTab('operations'); void loadOperations() }}
        />
      )}
      {activeStore?.id && (
        <Modal
          open={refreshChoiceOpen}
          onClose={() => { if (!filterRefreshing) setRefreshChoiceOpen(false) }}
          title="Выборочное обновление"
          className="max-w-lg"
        >
          <div className="space-y-3">
            <button
              type="button"
              disabled={filterRefreshing || (!productsSearch.trim() && linkFilter === 'all')}
              onClick={() => {
                const storeId = activeStore?.id
                if (!storeId || filterRefreshing) return
                setFilterRefreshing(true)
                void fetchFilteredCatalogGtins(storeId, productsSearch, linkFilter, Object.keys(linkFaces))
                  .then(async (gtins) => {
                    if (gtins.length === 0) {
                      showAction('err', 'По этому фильтру товаров нет.')
                      return
                    }
                    const result = await refreshGtinCardsInBatches(storeId, gtins)
                    setRefreshChoiceOpen(false)
                    await loadProducts(0, productsSearch)
                    const missed = result.failed > 0 ? ` Не открылось: ${result.failed}.` : ''
                    const absent = result.missing > 0 ? ` Нет в каталоге: ${result.missing}.` : ''
                    showAction('ok', result.cards > 0
                      ? `Карточки фильтра обновлены: ${result.cards}.${missed}${absent}`
                      : `Карточки фильтра не обновились.${missed}${absent}`)
                  })
                  .catch((reason) => showAction('err', reason instanceof Error ? reason.message : 'Не удалось обновить фильтр.'))
                  .finally(() => setFilterRefreshing(false))
              }}
              className="w-full rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {filterRefreshing ? 'Обновляем…' : 'Обновить по фильтру'}
            </button>
            <p className="text-xs text-slate-500">
              {!productsSearch.trim() && linkFilter === 'all'
                ? 'Поиск пустой и стоит «Все». Это весь каталог, его берёт «Полное обновление».'
                : `Обновятся все карточки фильтра: ${productsTotal}. Не только строки на экране.`}
            </p>
            <button
              type="button"
              disabled={filterRefreshing}
              onClick={() => { setRefreshChoiceOpen(false); setSelectiveOpen(true) }}
              className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Выбрать детально
            </button>
            <p className="text-xs text-slate-500">Откроется окно с фото и размерами. Отмеченные размеры обновятся отдельно.</p>
          </div>
        </Modal>
      )}
      {activeStore?.id && (
        <KizSelectiveRefreshModal
          open={selectiveOpen}
          storeId={activeStore.id}
          onClose={() => setSelectiveOpen(false)}
          onUpdated={(result) => {
            setSelectiveOpen(false)
            void loadProducts(productsPage, productsSearch)
            const missed = result.failed > 0 ? ` Не открылось: ${result.failed}.` : ''
            const absent = result.missing > 0 ? ` Нет в каталоге: ${result.missing}.` : ''
            showAction('ok', result.cards > 0
              ? `Карточки обновлены: ${result.cards}.${missed}${absent}`
              : `Карточки не обновились.${missed}${absent}`)
          }}
        />
      )}

      {/* ══ МОДАЛ: Регистрация нового товара ══════════════════════════════════ */}
      {createProductModal && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 shrink-0">
              <h3 className="text-base font-semibold text-slate-800">Регистрация нового товара</h3>
              <button type="button" onClick={() => setCreateProductModal(false)} className="text-slate-400 hover:text-slate-600">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateProduct(e)} className="flex flex-col flex-1 min-h-0">
              {/* ── Двухколоночный layout ── */}
              <div className="grid grid-cols-[2fr_3fr] divide-x divide-slate-100 flex-1 min-h-0 overflow-hidden">
                {/* ══ Левая колонка ══ */}
                <div className="overflow-y-auto p-6 space-y-6">
                  {/* ИДЕНТИФИКАТОРЫ */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">Идентификаторы</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block text-xs text-slate-500">GCP</label>
                        <input type="text" value={participantInfo?.gcp ?? ''} readOnly placeholder={participantLoading ? 'Загрузка...' : '—'} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 cursor-not-allowed" />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-slate-500">GLN</label>
                        <input type="text" value={participantInfo?.gln ?? ''} readOnly placeholder="—" className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 cursor-not-allowed" />
                      </div>
                    </div>
                  </div>
                  {/* ОПИСАНИЕ ТОВАРА */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">Описание товара</span>
                    </div>
                    <div className="space-y-3">
                      <div>
                        <label className="mb-1 block text-xs text-slate-500">GTIN <span className="text-red-500">*</span></label>
                        <input type="text" value={cpGtin} onChange={(e) => setCpGtin(e.target.value)} placeholder="04706020291553" className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" required />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-slate-500">Полное наименование товара <span className="text-red-500">*</span></label>
                        <input type="text" value={cpName} onChange={(e) => setCpName(e.target.value)} placeholder="Пиджак женский" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" required />
                      </div>
                    </div>
                  </div>
                  {/* АРТИКУЛ МАРКЕТПЛЕЙСА */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">Артикул маркетплейса</span>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-500">Артикул МП</label>
                      <input type="text" value={cpMpArticle} onChange={(e) => setCpMpArticle(e.target.value)} placeholder="ART-001" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                      <p className="mt-1 text-[11px] text-slate-400">Необязательно. Используется для привязки к карточке товара.</p>
                    </div>
                  </div>
                  {/* ПРОИЗВОДИТЕЛЬ И СТРАНА */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">Производитель и страна</span>
                    </div>
                    <div className="space-y-3">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={cpHasMfr} onChange={(e) => {
                          const checked = e.target.checked
                          setCpHasMfr(checked)
                          if (checked && participantInfo) {
                            setCpMfrINN(participantInfo.inn ?? '')
                            setCpMfrName(participantInfo.companyName ?? '')
                          } else if (!checked) {
                            setCpMfrINN('')
                            setCpMfrName('')
                          }
                        }} className="h-4 w-4 rounded border-slate-300 accent-blue-600" />
                        <span className="text-sm text-slate-600">Данные производителя</span>
                      </label>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">Наименование производителя</label>
                          <input type="text" value={cpMfrName} readOnly={cpHasMfr} onChange={(e) => { if (!cpHasMfr) setCpMfrName(e.target.value) }} placeholder='ОсОО "Например"' className={`w-full rounded-lg border px-3 py-2 text-sm ${cpHasMfr ? 'border-slate-200 bg-slate-50 text-slate-600 cursor-not-allowed' : 'border-slate-200 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500'}`} />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">ИНН производителя</label>
                          <input type="text" value={cpMfrINN} readOnly={cpHasMfr} onChange={(e) => { if (!cpHasMfr) setCpMfrINN(e.target.value) }} placeholder="01234567891234" className={`w-full rounded-lg border px-3 py-2 text-sm ${cpHasMfr ? 'border-slate-200 bg-slate-50 text-slate-600 cursor-not-allowed' : 'border-slate-200 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500'}`} />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">Страна производства <span className="text-red-500">*</span></label>
                          <SearchableSelect
                            value={cpCountry}
                            options={countries.map(c => String(c.name ?? c.code ?? ''))}
                            placeholder={countries.length === 0 ? 'Загрузка…' : '— Страна —'}
                            onChange={(name) => {
                              setCpCountry(name)
                              const found = countries.find(c => String(c.name ?? c.code ?? '') === name)
                              setCpCountryId(found?.id != null ? Number(found.id) : null)
                            }}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">Товарный знак</label>
                          <input type="text" value={cpTrademark} onChange={(e) => setCpTrademark(e.target.value)} placeholder="Ваш бренд" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* ══ Правая колонка ══ */}
                <div className="overflow-y-auto p-6 space-y-6">
                  {/* ТН ВЭД */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">ТН ВЭД</span>
                    </div>
                    <div className="space-y-3">
                      <div className="relative" ref={tnvedDropRef}>
                        <label className="mb-1 block text-xs text-slate-500">Код ТН ВЭД <span className="text-red-500">*</span></label>
                        <div className="flex gap-2">
                          <input type="text" value={cpTnved} onChange={(e) => { setCpTnved(e.target.value); if (e.target.value.length < 3) { setTnvedDropOpen(false) } }} placeholder="Введите код или название (мин. 3 символа)…" className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                          <button type="button" onClick={() => { setTnvedModal(true); setTnvedSearch(''); void loadTnvedList('') }} className="flex items-center justify-center rounded-lg border border-slate-200 px-3 py-2 text-slate-400 hover:text-blue-600 hover:border-blue-300 transition-colors">
                            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                          </button>
                        </div>
                        {tnvedDropOpen && tnvedList.length > 0 && (
                          <div className="absolute left-0 right-0 top-full z-[70] mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                            {tnvedLoading && <div className="px-3 py-2 text-xs text-slate-400">Поиск…</div>}
                            {tnvedList.map((item, i) => {
                              const code = String(item.fullCode ?? item.code ?? '')
                              const name = String(item.subPositionName ?? item.name ?? '')
                              const pos  = String(item.position ?? '')
                              const posName = String(item.positionName ?? '')
                              return (
                                <div key={i} onClick={() => { tnvedLockedCode.current = code; setCpTnved(code); setCpTnvedName(name); setCpTnvedPos(pos); setCpTnvedPosName(posName); setCpTeksherTnvedId(item.teksherTnvedId ?? null); setTnvedDropOpen(false); void loadAttributeTemplates(code, item.subgroupId ?? undefined) }}
                                  className="cursor-pointer border-b border-slate-50 px-3 py-2 hover:bg-blue-50 last:border-0">
                                  <div className="text-xs font-bold text-slate-800">{code}</div>
                                  <div className="truncate text-xs text-slate-500">{name}</div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">Позиция ТН ВЭД</label>
                          <input type="text" value={cpTnvedPos} readOnly placeholder="—" className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 cursor-not-allowed" />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-500">Наименование ТН ВЭД</label>
                          <input type="text" value={cpTnvedName} readOnly placeholder="—" className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 cursor-not-allowed" />
                        </div>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-slate-500">Наименование товарной позиции по ТН ВЭД</label>
                        <input type="text" value={cpTnvedPosName} readOnly placeholder="—" className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 cursor-not-allowed" />
                      </div>
                    </div>
                  </div>
                  {/* ХАРАКТЕРИСТИКИ — динамически из шаблонов по ТН ВЭД */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 text-blue-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
                      <span className="text-xs font-semibold uppercase tracking-wider text-blue-500">Характеристики (атрибуты)</span>
                      {cpAttrLoading && <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-200 border-t-blue-500" />}
                    </div>
                    {!cpTnved ? (
                      <p className="text-xs text-slate-400 italic">Сначала укажите код ТН ВЭД</p>
                    ) : cpAttrLoading ? (
                      <p className="text-xs text-slate-400">Загрузка атрибутов…</p>
                    ) : cpAttrTemplates.length === 0 ? (
                      <p className="text-xs text-slate-400 italic">Атрибуты не найдены для данного ТН ВЭД</p>
                    ) : (
                      <div className="space-y-3">
                        {cpAttrTemplates
                          .filter((t) => t.attributeType?.code !== '13933' && t.attributeType?.code !== '2630' && t.attributeType?.code !== '2478')
                          .sort((a, b) => (a.position ?? 99) - (b.position ?? 99))
                          .map((tpl) => {
                            const at = tpl.attributeType
                            if (!at?.code || !at?.name) return null
                            const code = at.code
                            const label = at.name
                            const isRequired = tpl.isRequired === true
                            const isMulti = tpl.multiplication === true
                            const vals = (at.values ?? [])
                              .map((v) => (typeof v === 'string' ? v : String(v.value ?? v.name ?? v.code ?? '')))
                              .filter(Boolean)
                            const unitCodes = (at.unitCodes ?? []).map(u => String(u)).filter(Boolean)
                            if (isMulti) {
                              const arr = (cpAttrValues[code] as string[] | undefined) ?? ['']
                              const unitArr = unitCodes.length > 0 ? ((cpAttrUnits[code] as string[] | undefined) ?? arr.map(() => '')) : []
                              return (
                                <div key={code}>
                                  <label className="mb-1 block text-xs text-slate-500">
                                    {label}{isRequired && <span className="text-red-500 ml-0.5">*</span>}
                                  </label>
                                  <div className="space-y-1">
                                    {arr.map((v, idx) => (
                                      <div key={idx} className="flex gap-1">
                                        {vals.length > 0 ? (
                                          <SearchableSelect value={v} options={vals} className="flex-1"
                                            onChange={(opt) => {
                                              const n = [...arr]; n[idx] = opt
                                              setCpAttrValues((prev) => ({ ...prev, [code]: n }))
                                            }} />
                                        ) : (
                                          <input type="text" value={v}
                                            onChange={(e) => {
                                              const n = [...arr]; n[idx] = e.target.value
                                              setCpAttrValues((prev) => ({ ...prev, [code]: n }))
                                            }}
                                            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                                          />
                                        )}
                                        {unitCodes.length > 0 && (
                                          <SearchableSelect
                                            value={unitArr[idx] ?? ''}
                                            options={unitCodes}
                                            placeholder="Тип"
                                            className="w-28"
                                            onChange={(u) => {
                                              const nu = [...unitArr]; nu[idx] = u
                                              setCpAttrUnits((prev) => ({ ...prev, [code]: nu }))
                                            }}
                                          />
                                        )}
                                        {arr.length > 1 && (
                                          <button type="button"
                                            onClick={() => {
                                              setCpAttrValues((prev) => ({ ...prev, [code]: arr.filter((_, i) => i !== idx) }))
                                              if (unitCodes.length > 0) setCpAttrUnits((prev) => ({ ...prev, [code]: unitArr.filter((_, i) => i !== idx) }))
                                            }}
                                            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:text-red-500 hover:border-red-300">
                                            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
                                          </button>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                  <button type="button"
                                    onClick={() => {
                                      setCpAttrValues((prev) => ({ ...prev, [code]: [...arr, ''] }))
                                      if (unitCodes.length > 0) setCpAttrUnits((prev) => ({ ...prev, [code]: [...unitArr, ''] }))
                                    }}
                                    className="mt-1 flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700">
                                    <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14"/></svg>
                                    Добавить
                                  </button>
                                </div>
                              )
                            }
                            const singleVal = (cpAttrValues[code] as string | undefined) ?? ''
                            const singleUnit = (cpAttrUnits[code] as string | undefined) ?? ''
                            if (vals.length > 0) {
                              return (
                                <div key={code}>
                                  <label className="mb-1 block text-xs text-slate-500">
                                    {label}{isRequired && <span className="text-red-500 ml-0.5">*</span>}
                                  </label>
                                  <div className={unitCodes.length > 0 ? 'flex gap-1' : ''}>
                                    <SearchableSelect value={singleVal} options={vals} className={unitCodes.length > 0 ? 'flex-1' : undefined}
                                      onChange={(v) => setCpAttrValues((prev) => ({ ...prev, [code]: v }))} />
                                    {unitCodes.length > 0 && (
                                      <SearchableSelect value={singleUnit} options={unitCodes} placeholder="Тип" className="w-28"
                                        onChange={(u) => setCpAttrUnits((prev) => ({ ...prev, [code]: u }))} />
                                    )}
                                  </div>
                                </div>
                              )
                            }
                            return (
                              <div key={code}>
                                <label className="mb-1 block text-xs text-slate-500">
                                  {label}{isRequired && <span className="text-red-500 ml-0.5">*</span>}
                                </label>
                                <div className={unitCodes.length > 0 ? 'flex gap-1' : ''}>
                                  <input type="text" value={singleVal}
                                    onChange={(e) => setCpAttrValues((prev) => ({ ...prev, [code]: e.target.value }))}
                                    className={`rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 ${unitCodes.length > 0 ? 'flex-1' : 'w-full'}`}
                                  />
                                  {unitCodes.length > 0 && (
                                    <SearchableSelect value={singleUnit} options={unitCodes} placeholder="Тип" className="w-28"
                                      onChange={(u) => setCpAttrUnits((prev) => ({ ...prev, [code]: u }))} />
                                  )}
                                </div>
                              </div>
                            )
                          })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {/* Footer */}
              <div className="border-t border-slate-100 px-6 py-4 flex items-center justify-between">
                <div>
                  {cpError && <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{cpError}</p>}
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setCreateProductModal(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Отмена</button>
                  <button type="submit" disabled={cpLoading} className="flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                    {cpLoading
                      ? <><div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />Сохраняем…</>
                      : <><svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>Создать товар</>}
                  </button>
                </div>
              </div>
            </form>
        </div>
      )}

      {/* ══ МОДАЛ: Выбор ТН ВЭД ════════════════════════════════════════════════ */}
      {tnvedModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={() => setTnvedModal(false)}>
          <div className="w-full max-w-4xl rounded-2xl bg-white shadow-2xl flex flex-col max-h-[80vh]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 shrink-0">
              <h3 className="text-base font-semibold text-slate-800">Выбор кода ТН ВЭД</h3>
              <button type="button" onClick={() => setTnvedModal(false)} className="text-slate-400 hover:text-slate-600">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
              </button>
            </div>
            <div className="px-6 py-3 border-b border-slate-100 shrink-0">
              <div className="relative">
                <svg viewBox="0 0 24 24" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" value={tnvedSearch} onChange={(e) => setTnvedSearch(e.target.value)} placeholder="Поиск по коду или названию…" className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" autoFocus />
              </div>
            </div>
            <div className="overflow-y-auto flex-1">
              {tnvedLoading ? (
                <div className="flex items-center justify-center py-12"><div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" /></div>
              ) : tnvedList.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">{tnvedSearch ? 'Ничего не найдено' : 'Введите запрос для поиска или подождите загрузки'}</div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white border-b border-slate-100">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-slate-500 w-32">Полный код ТН</th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-blue-600">Название товара (по субпозиции ТН ВЭД)</th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-slate-500 w-28">Позиция ТН ВЭД</th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-slate-500 w-44">Товарная группа</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tnvedList.map((item, i) => {
                      const code = String(item.fullCode ?? item.code ?? '')
                      const subName = String(item.subPositionName ?? item.name ?? '')
                      const position = String(item.position ?? '')
                      const posName = String(item.positionName ?? '')
                      const group = String(item.groupName ?? item.productGroup ?? '')
                      return (
                        <tr key={i} onClick={() => { setCpTnved(code); setCpTnvedName(subName); setCpTnvedPos(position); setCpTnvedPosName(posName); setCpTeksherTnvedId(item.teksherTnvedId ?? null); setTnvedModal(false); void loadAttributeTemplates(code, item.subgroupId ?? undefined) }} className="border-b border-slate-50 hover:bg-blue-50 cursor-pointer transition-colors">
                          <td className="px-4 py-3 font-mono text-xs text-slate-700">{code}</td>
                          <td className="px-4 py-3 text-xs text-slate-700">{subName}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">{position}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">{group}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ══ МОДАЛ: Пополнение баланса ══════════════════════════════════════════ */}
      {topupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setTopupModal(false)}>
          <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <div className="flex items-center gap-3">
                <h3 className="text-lg font-semibold text-slate-800">Пополнение баланса</h3>
                {activeStore && (
                  <span className="rounded-full bg-emerald-50 px-3 py-0.5 text-sm font-medium text-emerald-700 border border-emerald-100">
                    {activeStore.name}
                  </span>
                )}
              </div>
              <button type="button" onClick={() => setTopupModal(false)} className="text-slate-400 hover:text-slate-600">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
              </button>
            </div>

            <div className="p-6 grid grid-cols-2 gap-6">
              {/* Левая колонка: QR */}
              <div className="flex flex-col items-center gap-3">
                {topupQrLoading ? (
                  <div className="h-56 w-56 animate-pulse rounded-2xl bg-slate-100" />
                ) : topupQrData ? (
                  <QRCodeSVG value={topupQrData} size={224} className="rounded-2xl border border-slate-200 p-2 bg-white" />
                ) : (
                  <div className="flex h-56 w-56 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 text-center px-4">
                    <svg viewBox="0 0 24 24" className="h-12 w-12 text-slate-200 mb-3" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>
                      <path d="M14 14h.01M17 14h.01M20 14v3M14 17h3M17 20h3M20 20h.01"/>
                    </svg>
                    <p className="text-sm text-slate-400 leading-tight">{topupQrError ?? 'QR недоступен'}</p>
                    <a href="https://label.teksher.kg" target="_blank" rel="noopener noreferrer"
                      className="mt-2 text-sm font-medium text-blue-600 hover:underline">
                      Открыть Teksher →
                    </a>
                  </div>
                )}
                <p className="text-xs text-slate-500 text-center">Отсканируйте QR-код для пополнения баланса маркировки</p>
              </div>

              {/* Правая колонка: калькулятор + предупреждения */}
              <div className="flex flex-col gap-4">
                {/* Calculator */}
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                  <p className="text-sm font-semibold text-slate-600 mb-3">Калькулятор пополнения</p>
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <label className="mb-1 block text-xs text-slate-500">Сумма (сом)</label>
                      <input
                        type="number"
                        value={topupAmount}
                        onChange={(e) => {
                          const val = e.target.value
                          setTopupAmount(val)
                          if (val && stats?.course) {
                            setTopupQty(String(Math.floor(Number(val) * stats.course)))
                          } else {
                            setTopupQty('')
                          }
                        }}
                        placeholder="0"
                        min="0"
                        max="150000"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                    <div className="pb-2 text-slate-400 font-bold text-xl">=</div>
                    <div className="flex-1">
                      <label className="mb-1 block text-xs text-slate-500">Количество (шт.)</label>
                      <input
                        type="number"
                        value={topupQty}
                        onChange={(e) => {
                          const val = e.target.value
                          setTopupQty(val)
                          if (val && stats?.course) {
                            setTopupAmount(String(Math.round((Number(val) / stats.course) * 100) / 100))
                          } else {
                            setTopupAmount('')
                          }
                        }}
                        placeholder="0"
                        min="0"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                  {stats?.course ? (
                    <p className="mt-2 text-xs text-slate-400">Курс: 1 сом = {stats.course} КИЗ-кодов</p>
                  ) : null}
                </div>

                {/* Warning */}
                <div className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4">
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4m0 4h.01"/>
                  </svg>
                  <p className="text-xs text-amber-800">Возврат денежных средств после подтверждения транзакции невозможен. Максимальная сумма одной транзакции 150&nbsp;000 сом.</p>
                </div>

                {/* Info */}
                <div className="flex gap-2.5 rounded-xl border border-blue-200 bg-blue-50 p-4">
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-blue-500 mt-0.5" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/>
                  </svg>
                  <p className="text-xs text-blue-800">Оплата происходит напрямую в Teksher. Мы не занимаемся обработкой платежа и не несём ответственности за его проведение.</p>
                </div>
              </div>{/* /правая колонка */}
            </div>{/* /grid */}
          </div>
        </div>
      )}
      {applyConfirmOpen && createPortal(
        <div
          className="fixed inset-0 z-[12000] flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="apply-confirm-title"
          onClick={() => closeApplyConfirm(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="apply-confirm-title" className="text-lg font-semibold text-slate-900">Печать и нанесение</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Нанесения по этому заказу ещё не было. Отправить нанесение и забрать файл? Печать откроется на строке «Нанесение».</p>
            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => closeApplyConfirm(false)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => closeApplyConfirm(true)}
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Печать и нанесение
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
