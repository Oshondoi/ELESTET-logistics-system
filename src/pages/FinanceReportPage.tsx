import { Fragment, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { financeHref, parseFinancePath } from '../lib/appRoute'
import { FinanceCostModal } from '../components/finance/FinanceCostModal'
import { FinanceReportSheets, REPORT_COLUMN_GROUPS, financeSheetWithStorage, reportCellText } from '../components/finance/FinanceReportSheets'
import { supabase } from '../lib/supabase'
import { FbsStoreSelect } from '../components/fbs/FbsStoreSelect'
import { Card } from '../components/ui/Card'
import { Modal } from '../components/ui/Modal'
import { PhotoThumb } from '../components/ui/PhotoThumb'
import { showToast } from '../components/ui/Toast'
import { ChromeTabs } from '../components/ui/ChromeTabs'
import {
  financeFetchPaidStorage,
  financeLoadReportAds,
  loadPaidStorage,
  financeStorageDays,
  financeLoadReportSummaryAds,
  paidStorageCovers,
  paidStorageDates,
  savePaidStorage,
  financeSaveReportSummaryAds,
  financeSummaryAdvertByArticle,
  DETAIL_PAGE_SIZE,
  financeReportDeductions,
  financeReportDetail,
  financeReportHeader,
  financeReportRows,
  financeProductPhotos,
  type FinanceCatalogItem,
  financeReportSheet,
  financeSaveReportAds,
  financeSavedAdReports,
  financeReportList,
  financeReportStatus,
  type FinanceDocumentCheck,
  type FinanceStorageDay,
  type FinanceStorageWeight,
  type FinanceMoneyLine,
  type FinanceSheetKind,
  type FinanceSheetRow,
} from '../services/financeReportService'
import { fetchStoreBrandSubject } from '../services/productService'
import type { Store } from '../types'

const LINES: { key: keyof FinanceMoneyLine; label: string }[] = [
  { key: 'retail', label: 'Продажа' },
  { key: 'for_pay', label: 'К перечислению' },
  { key: 'delivery', label: 'Стоимость доставки' },
  { key: 'storage', label: 'Хранение' },
  { key: 'acceptance', label: 'Стоимость обработки товара' },
  { key: 'deduction', label: 'Прочие удержания' },
  { key: 'penalty', label: 'Штрафы' },
  { key: 'additional', label: 'Корректировка ВВ' },
  { key: 'cashback', label: 'Баллы лояльности' },
  { key: 'loyalty_fee', label: 'Участие в лояльности' },
  { key: 'bank', label: 'Итого к оплате' },
]

const minusCents = (left: string, right: string) => (BigInt(left) - BigInt(right)).toString()

const commissionText = (revenue: string | null, forPay: string | null | undefined, acquiring: string | null | undefined, currency: string) => {
  if (revenue == null || forPay == null || forPay === '' || acquiring == null || acquiring === '') return '—'
  const kept = (BigInt(forPay) + BigInt(acquiring)).toString()
  const percent = commissionPercent(revenue, kept)
  if (percent == null) return '—'
  return `${money(minusCents(revenue, kept), currency)} / ${percent}`
}

const commissionPercent = (retail: string | null | undefined, forPay: string | null | undefined) => {
  if (retail == null || retail === '' || forPay == null || forPay === '') return null
  const base = BigInt(retail)
  if (base === 0n) return null
  const diff = base - BigInt(forPay)
  const absBase = base < 0n ? -base : base
  const absDiff = diff < 0n ? -diff : diff
  const hundredths = (absDiff * 10000n + absBase / 2n) / absBase
  const whole = (hundredths / 100n).toString()
  const frac = (hundredths % 100n).toString().padStart(2, '0')
  return `${diff < 0n ? '−' : ''}${whole},${frac}%`
}

const pieces = (value: string | null | undefined) => {
  if (value == null || value === '') return null
  const negative = value.startsWith('-')
  const digits = value.replace('-', '')
  return `${negative ? '−' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} шт`
}

const money = (cents: string | null | undefined, currency: string) => {
  if (cents == null || cents === '') return '—'
  const negative = cents.startsWith('-')
  const digits = cents.replace('-', '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${negative ? '−' : ''}${whole},${digits.slice(-2)} ${currency}`.trim()
}

const shareText = (amount: string | null | undefined, base: string | null, currency: string) => {
  if (amount == null || amount === '' || base == null || base === '') return '—'
  const percent = commissionPercent(base, minusCents(base, amount))
  if (percent == null) return '—'
  return `${money(amount, currency)} / ${percent}`
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const dotDate = (value: string | null | undefined) => {
  const [year, month, day] = (value ?? '').slice(0, 10).split('-')
  return year && month && day ? `${day}.${month}.${year}` : ''
}

const DASHBOARD_GROUPS: { title: string; columns: string; cards: { label: string; hint: string }[] }[] = [
  {
    title: 'Доходы и прибыль',
    columns: 'lg:grid-cols-3',
    cards: [
      { label: 'Выручка', hint: 'Продажи и возвраты' },
      { label: 'Продано на WB', hint: 'По розничной цене' },
      { label: 'Чистая прибыль', hint: 'Маржа' },
    ],
  },
  {
    title: 'Склад и оборачиваемость',
    columns: 'xl:grid-cols-4',
    cards: [
      { label: 'Капитализация склада', hint: 'Штук на складе' },
      { label: 'Оборачиваемость', hint: 'Чистых продаж' },
      { label: 'Процент выкупа', hint: 'Доставлено до ПВЗ' },
      { label: 'Потенциал прибыли', hint: 'Капитализация и отдача' },
    ],
  },
  {
    title: 'Расходы WB',
    columns: 'xl:grid-cols-4',
    cards: [
      { label: 'Комиссия WB', hint: 'Доля от выручки' },
      { label: 'Логистика', hint: 'Доставки' },
      { label: 'Реклама', hint: 'Внутренняя реклама WB' },
      { label: 'Хранение', hint: 'Платное хранение' },
      { label: 'Прочие расходы', hint: 'Штрафы и приёмка' },
    ],
  },
]

const FinanceDashboard = () => (
  <div className="elestet-inset flex min-w-0 flex-1 flex-col gap-6 px-4 pb-8 pt-4">
    {DASHBOARD_GROUPS.map((group) => (
      <section key={group.title}>
        <h2 className="text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">{group.title}</h2>
        <div className={`mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 ${group.columns}`}>
          {group.cards.map((card) => (
            <Card key={card.label} className="min-h-[112px] rounded-2xl p-3 sm:min-h-0 sm:rounded-3xl sm:p-4">
              <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-slate-400 sm:text-[11px] sm:tracking-[0.16em]">{card.label}</div>
              <div className="mt-1 text-2xl font-semibold text-slate-900 sm:mt-1.5">0</div>
              <div className="mt-1 text-[11px] leading-snug text-slate-500 sm:text-xs">{card.hint}</div>
            </Card>
          ))}
        </div>
      </section>
    ))}
  </div>
)

interface FinanceReportPageProps {
  accountId: string
  stores: Store[]
}

type FinanceTab = 'dashboard' | 'report'
type FinanceSection = 'weekly'
type ReportView = 'summary' | FinanceSheetKind

const REPORT_VIEWS: { id: ReportView; label: string }[] = [
  { id: 'summary', label: 'Сводная' },
  { id: 'article', label: 'По артикулам' },
  { id: 'detail', label: 'Детальный' },
  { id: 'barcode', label: 'По баркодам' },
]

const PLACE_KEY = 'elestet-finance-report-place'
const COLUMNS_KEY = 'elestet-finance-report-columns'
const FILTERS_KEY = 'elestet-finance-report-filters'

const SUMMARY_FILTERS: { id: string; label: string }[] = [
  { id: 'before_spp', label: 'Продажа без вычета СПП' },
  { id: 'returns', label: 'Возвраты' },
  { id: 'revenue', label: 'Выручка без вычета СПП' },
  { id: 'spp', label: 'СПП' },
  { id: 'retail', label: 'Продажа' },
  { id: 'commission', label: 'Комиссия' },
  { id: 'acquiring', label: 'Эквайринг' },
  { id: 'for_pay', label: 'К перечислению' },
  { id: 'delivery', label: 'Стоимость доставки' },
  { id: 'storage', label: 'Хранение' },
  { id: 'acceptance', label: 'Стоимость обработки товара' },
  { id: 'deduction', label: 'Прочие удержания' },
  { id: 'penalty', label: 'Штрафы' },
  { id: 'additional', label: 'Корректировка ВВ' },
  { id: 'cashback', label: 'Баллы лояльности' },
  { id: 'loyalty_fee', label: 'Участие в лояльности' },
  { id: 'bank', label: 'Итого к оплате' },
  { id: 'cost', label: 'Общая себестоимость' },
  { id: 'profit', label: 'Чистая прибыль' },
]

type ValueFilters = Record<string, string[]>
type SavedFilters = Record<ReportView, ValueFilters>

type HiddenColumns = Record<FinanceSheetKind, string[]>

const emptyColumns = (): HiddenColumns => ({ article: [], barcode: [], detail: [] })

const readColumns = (): HiddenColumns => {
  try {
    const parsed = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? '') as Partial<HiddenColumns>
    const lists = emptyColumns()
    ;(['article', 'barcode', 'detail'] as const).forEach((kind) => {
      lists[kind] = Array.isArray(parsed[kind]) ? parsed[kind].filter((id) => typeof id === 'string') : []
    })
    return lists
  } catch {
    return emptyColumns()
  }
}

const emptyFilters = (): SavedFilters => ({ summary: {}, article: {}, barcode: {}, detail: {} })

const readFilters = (): SavedFilters => {
  try {
    const parsed = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '') as Partial<SavedFilters>
    const next = emptyFilters()
    ;(['summary', 'article', 'barcode', 'detail'] as const).forEach((view) => {
      const bucket = parsed[view]
      if (!bucket || typeof bucket !== 'object') return
      Object.entries(bucket).forEach(([columnId, values]) => {
        if (Array.isArray(values)) next[view][columnId] = values.filter((item) => typeof item === 'string')
      })
    })
    return next
  } catch {
    return emptyFilters()
  }
}

const articleTexts = (row: FinanceSheetRow) => [row.nm_id, row.article, row.title].filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index)

const cellMatches = (row: FinanceSheetRow, columnId: string, values: string[], currency: string) => {
  if (columnId === 'article') return articleTexts(row).some((text) => values.includes(text))
  return values.includes(reportCellText(row, columnId, currency))
}

const FilterCopyValue = ({ value, label }: { value: string; label: string }) => {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      title={copied ? 'Скопировано' : label}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1600)
        }).catch(() => showToast('Не удалось скопировать. Разрешите сайту доступ к буферу обмена и повторите попытку.'))
      }}
      className={`cursor-copy rounded px-0.5 ${copied ? 'bg-emerald-100 text-emerald-700' : 'hover:bg-blue-50 hover:text-blue-600'}`}
    >
      {value}
    </button>
  )
}

const FilterProductLine = ({ photo, title, nmId, seller, barcode, size }: { photo: string | null; title: string; nmId: string; seller: string; barcode: string; size?: string }) => (
  <>
    <PhotoThumb url={photo} previewZIndex={80} />
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium text-slate-800">{title || 'Без названия'}</span>
      <span className="block truncate text-xs text-slate-400">
        {nmId ? <FilterCopyValue value={nmId} label="Скопировать артикул WB" /> : null}
        {nmId && seller ? ' · ' : null}
        {seller ? <FilterCopyValue value={seller} label="Скопировать артикул продавца" /> : (!nmId ? 'без артикула продавца' : null)}
        {nmId && !seller ? ' · без артикула продавца' : null}
      </span>
      {(barcode || size) && (
        <span className="block truncate text-xs text-slate-500">
          {barcode ? <FilterCopyValue value={barcode} label="Скопировать баркод" /> : null}
          {size && <span className="ml-1 text-sm font-bold text-slate-800">{size}</span>}
        </span>
      )}
    </span>
  </>
)

const passesFilter = (row: FinanceSheetRow, filters: ValueFilters, currency: string, catalog: Record<string, FinanceCatalogItem>) => {
  const rules = Object.entries(filters).filter(([, values]) => values.length > 0)
  if (!rules.length) return true
  return rules.every(([columnId, values]) => {
    if (columnId === 'subject' || columnId === 'brand') {
      const product = catalog[row.nm_id ?? '']
      const value = columnId === 'subject' ? product?.subject : product?.brand
      return Boolean(value) && values.includes(value as string)
    }
    return cellMatches(row, columnId, values, currency)
  })
}

export const FinanceReportPage = ({ accountId, stores }: FinanceReportPageProps) => {
  const list = stores ?? []
  const location = useLocation()
  const navigate = useNavigate()
  const financeRoute = parseFinancePath(location.pathname)
  const tab = financeRoute.tab
  const setTab = (next: FinanceTab) => {
    const href = financeHref({ tab: next, view: financeRoute.view })
    if (location.pathname !== href) navigate(href)
  }
  const [section, setSection] = useState<FinanceSection>('weekly')
  const [storeId, setStoreId] = useState('')
  const [reportId, setReportId] = useState('')
  const [dateFrom, setDateFrom] = useState('2026-12-07')
  const [dateTo, setDateTo] = useState('2026-12-13')
  const [checks, setChecks] = useState<FinanceDocumentCheck[]>([])
  const [pickedId, setPickedId] = useState('')
  const [openedCheck, setOpenedCheck] = useState<FinanceDocumentCheck | null>(null)
  const checkedCache = useRef<Record<string, FinanceDocumentCheck>>({})
  const [costScope, setCostScope] = useState<'all' | 'report' | null>(null)
  const reportView = financeRoute.view
  const setReportView = (view: ReportView) => {
    const href = financeHref({ tab: 'report', view })
    if (location.pathname !== href) navigate(href)
  }
  const [hiddenColumns, setHiddenColumns] = useState<HiddenColumns>(readColumns)
  const [columnMenu, setColumnMenu] = useState(false)
  const [filters, setFilters] = useState<SavedFilters>(readFilters)
  const [filterMenu, setFilterMenu] = useState(false)
  const [filterColumn, setFilterColumn] = useState('')
  const [subjectQuery, setSubjectQuery] = useState('')
  const [brandQuery, setBrandQuery] = useState('')
  const [subjectOptions, setSubjectOptions] = useState<string[]>([])
  const [brandOptions, setBrandOptions] = useState<string[]>([])
  const [filterQuery, setFilterQuery] = useState('')
  const [filterDraft, setFilterDraft] = useState<ValueFilters>({})
  const [sheetFull, setSheetFull] = useState(false)
  const sheetRef = useRef<HTMLDivElement>(null)
  const [sheetRows, setSheetRows] = useState<FinanceSheetRow[]>([])
  const [sheetLoading, setSheetLoading] = useState(false)
  const [sheetError, setSheetError] = useState('')
  const [detailPage, setDetailPage] = useState(1)
  const [detailTotal, setDetailTotal] = useState(0)
  const [deductionLines, setDeductionLines] = useState<{ reportId: string; lines: { label: string; cents: string }[] } | null>(null)
  const [adByNm, setAdByNm] = useState<Record<string, string> | null>(null)
  const [summaryByNm, setSummaryByNm] = useState<Record<string, string> | null>(null)
  const [summaryMeta, setSummaryMeta] = useState<{ documentCents: string; chargedCents: string; unsplitCents: string } | null>(null)
  const [photoByNm, setPhotoByNm] = useState<Record<string, string>>({})
  const [catalogByNm, setCatalogByNm] = useState<Record<string, FinanceCatalogItem>>({})
  const [reportArticleRows, setReportArticleRows] = useState<FinanceSheetRow[]>([])
  const [reportBarcodeRows, setReportBarcodeRows] = useState<FinanceSheetRow[]>([])
  const [reportRowsId, setReportRowsId] = useState('')
  const [adNote, setAdNote] = useState('')
  const [savedAdIds, setSavedAdIds] = useState<string[]>([])
  const [adBusyId, setAdBusyId] = useState('')
  const [storageWeights, setStorageWeights] = useState<FinanceStorageWeight[] | null>(null)
  const [storageDays, setStorageDays] = useState<FinanceStorageDay[] | null>(null)
  const [coveredStorageDates, setCoveredStorageDates] = useState<string[]>([])
  const [storageBusyId, setStorageBusyId] = useState('')
  const [profitCost, setProfitCost] = useState<{ reportId: string; cost: string; missing: string } | null>(null)
  const [message, setMessage] = useState('')
  const [copiedReportId, setCopiedReportId] = useState('')
  const copiedReportTimer = useRef<number | null>(null)
  const [busy, setBusy] = useState(false)
  const detailScope = `${storeId}:${pickedId}`
  const [detailScopeSeen, setDetailScopeSeen] = useState(detailScope)
  const sheetCache = useRef<Record<string, { rows: FinanceSheetRow[]; total: number }>>({})
  const sheetEpoch = useRef<Record<string, number>>({})
  const [profitTick, setProfitTick] = useState(0)
  if (detailScope !== detailScopeSeen) {
    setDetailScopeSeen(detailScope)
    setDetailPage(1)
  }
  const sheetCacheKey = reportView === 'summary' || !storeId || !pickedId
    ? ''
    : `${storeId}:${pickedId}:${reportView}:${reportView === 'detail' ? detailPage : 1}`
  const sheetKeyRef = useRef(sheetCacheKey)
  sheetKeyRef.current = sheetCacheKey
  const [paintedSheet, setPaintedSheet] = useState('')
  if (sheetCacheKey && sheetCacheKey !== paintedSheet) {
    const cached = sheetCache.current[sheetCacheKey]
    setPaintedSheet(sheetCacheKey)
    setSheetError('')
    if (cached) {
      setSheetRows(cached.rows)
      setDetailTotal(cached.total)
      setSheetLoading(false)
    } else {
      setSheetRows([])
      setSheetLoading(true)
    }
  }

  useEffect(() => {
    localStorage.setItem(PLACE_KEY, JSON.stringify({ tab, section, view: reportView }))
  }, [tab, section, reportView])

  useEffect(() => {
    const sync = () => setSheetFull(document.fullscreenElement === sheetRef.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const toggleSheetFull = () => {
    const element = sheetRef.current
    if (!element) return
    if (document.fullscreenElement === element) void document.exitFullscreen()
    else void element.requestFullscreen()
  }

  useEffect(() => {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(hiddenColumns))
  }, [hiddenColumns])

  useEffect(() => {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(filters))
  }, [filters])

  const toggleColumn = (kind: FinanceSheetKind, id: string) => {
    setHiddenColumns((current) => {
      const list = current[kind]
      return { ...current, [kind]: list.includes(id) ? list.filter((item) => item !== id) : [...list, id] }
    })
  }

  const summaryPicked = filters.summary.row ?? []
  const showSummary = (id: string) => summaryPicked.length === 0 || summaryPicked.includes(id)

  useEffect(() => {
    setStoreId((current) => {
      if (current && list.some((store) => store.id === current)) return current
      const matched = list.filter((store) => /аскар/i.test(`${store.supplier ?? ''} ${store.name}`) && (store.has_api_key || store.api_key === '__configured__'))
      const withKey = list.filter((store) => store.has_api_key || store.api_key === '__configured__')
      return (matched[0] ?? withKey[0] ?? list[0])?.id ?? ''
    })
  }, [accountId, list])

  useEffect(() => {
    if (!storeId || (reportId && !/^\d+$/.test(reportId))) return
    let cancelled = false
    financeReportList(storeId, reportId, dateFrom, dateTo)
      .then((items) => { if (!cancelled) setChecks(items) })
      .catch(() => { if (!cancelled) setChecks([]) })
    return () => { cancelled = true }
  }, [storeId, reportId, dateFrom, dateTo])

  useEffect(() => {
    if (!accountId || !storeId || !pickedId || !dateFrom || !dateTo) return
    const key = `${storeId}:${pickedId}`
    const cached = checkedCache.current[key]
    if (cached?.header && cached.detail && cached.diff) {
      setOpenedCheck(cached)
      return
    }
    let cancelled = false
    financeReportStatus(accountId, storeId, pickedId, dateFrom, dateTo)
      .then((result) => {
        if (cancelled) return
        const found = (result.checks ?? (result.check ? [result.check] : [])).filter((item) => item.found && item.header && item.detail && item.diff)
        const one = found.find((item) => item.report_id === pickedId) ?? found[0]
        if (!one?.report_id) return
        checkedCache.current[key] = one
        setOpenedCheck(one)
      })
      .catch(() => { if (!cancelled) setOpenedCheck((current) => current?.report_id === pickedId ? null : current) })
    return () => { cancelled = true }
  }, [accountId, storeId, pickedId, dateFrom, dateTo])

  useEffect(() => {
    setPickedId((current) => {
      if (current && checks.some((item) => item.report_id === current)) return current
      return checks[0]?.report_id ?? ''
    })
  }, [checks])

  useEffect(() => {
    if (!storeId || !pickedId || !supabase) {
      setProfitCost(null)
      return
    }
    let cancelled = false
    const client = supabase as unknown as {
      rpc: (name: string, args: Record<string, string>) => Promise<{ data: { cost_cents?: string; missing_qty?: string } | null; error: { message: string } | null }>
    }
    void client.rpc('wb_finance_report_profit', { p_store_id: storeId, p_report_id: pickedId }).then(({ data, error }) => {
      if (cancelled || error || !data) return
      setProfitCost({ reportId: pickedId, cost: String(data.cost_cents ?? '0'), missing: String(data.missing_qty ?? '0') })
    })
    return () => { cancelled = true }
  }, [storeId, pickedId, profitTick])

  useEffect(() => {
    if (!storeId) {
      setPhotoByNm({})
      setCatalogByNm({})
      return
    }
    let cancelled = false
    financeProductPhotos(storeId)
      .then(({ photos, catalog }) => { if (!cancelled) { setPhotoByNm(photos); setCatalogByNm(catalog) } })
      .catch(() => { if (!cancelled) { setPhotoByNm({}); setCatalogByNm({}) } })
    return () => { cancelled = true }
  }, [storeId])

  useEffect(() => {
    if (!storeId) {
      setSubjectOptions([])
      setBrandOptions([])
      return
    }
    let cancelled = false
    fetchStoreBrandSubject(storeId)
      .then(({ brands, subjects }) => { if (!cancelled) { setBrandOptions(brands); setSubjectOptions(subjects) } })
      .catch(() => { if (!cancelled) { setBrandOptions([]); setSubjectOptions([]) } })
    return () => { cancelled = true }
  }, [storeId])

  useEffect(() => {
    if (!sheetCacheKey || reportView === 'summary' || !storeId || !pickedId) return
    if (sheetCache.current[sheetCacheKey]) return
    const epoch = sheetEpoch.current[sheetCacheKey] ?? 0
    let cancelled = false
    setSheetLoading(true)
    const request = reportView === 'detail'
      ? financeReportDetail(storeId, pickedId, (detailPage - 1) * DETAIL_PAGE_SIZE).then((page) => {
        if (cancelled || (sheetEpoch.current[sheetCacheKey] ?? 0) !== epoch) return
        sheetCache.current[sheetCacheKey] = { rows: page.rows, total: page.total }
        setSheetRows(page.rows)
        setDetailTotal(page.total)
      })
      : financeReportSheet(storeId, pickedId, reportView).then((rows) => {
        if (cancelled || (sheetEpoch.current[sheetCacheKey] ?? 0) !== epoch) return
        sheetCache.current[sheetCacheKey] = { rows, total: 0 }
        setSheetRows(rows)
      })
    request
      .catch((error: unknown) => {
        if (!cancelled && (sheetEpoch.current[sheetCacheKey] ?? 0) === epoch) setSheetError(error instanceof Error ? error.message : 'Не удалось собрать вид отчёта')
      })
      .finally(() => {
        if (!cancelled && (sheetEpoch.current[sheetCacheKey] ?? 0) === epoch) setSheetLoading(false)
      })
    return () => { cancelled = true }
  }, [sheetCacheKey, reportView, storeId, pickedId, detailPage])

  useEffect(() => {
    if (!storeId || !pickedId) {
      setReportArticleRows([])
      setReportBarcodeRows([])
      setReportRowsId('')
      return
    }
    let cancelled = false
    const articleKey = `${storeId}:${pickedId}:article:1`
    const barcodeKey = `${storeId}:${pickedId}:barcode:1`
    const take = (kind: 'article' | 'barcode', key: string) => {
      const cached = sheetCache.current[key]
      if (cached) return Promise.resolve(cached.rows)
      return financeReportSheet(storeId, pickedId, kind).then((rows) => {
        if (!sheetCache.current[key]) sheetCache.current[key] = { rows, total: 0 }
        return rows
      })
    }
    Promise.all([take('article', articleKey), take('barcode', barcodeKey)])
      .then(([articles, barcodes]) => {
        if (cancelled) return
        setReportArticleRows(articles)
        setReportBarcodeRows(barcodes)
        setReportRowsId(pickedId)
      })
      .catch(() => {
        if (cancelled) return
        setReportArticleRows([])
        setReportBarcodeRows([])
        setReportRowsId('')
      })
    return () => { cancelled = true }
  }, [storeId, pickedId, sheetRows])

  useEffect(() => {
    if (reportView === 'detail' || !storeId || !pickedId) return
    let cancelled = false
    financeReportDeductions(storeId, pickedId)
      .then((lines) => { if (!cancelled) setDeductionLines({ reportId: pickedId, lines }) })
      .catch(() => { if (!cancelled) setDeductionLines({ reportId: pickedId, lines: [] }) })
    return () => { cancelled = true }
  }, [reportView, storeId, pickedId])

  useEffect(() => {
    if (!storeId) return
    let cancelled = false
    financeSavedAdReports(storeId)
      .then((ids) => { if (!cancelled) setSavedAdIds(ids) })
      .catch(() => { if (!cancelled) setSavedAdIds([]) })
    paidStorageDates(storeId)
      .then((dates) => { if (!cancelled) setCoveredStorageDates(dates) })
      .catch(() => { if (!cancelled) setCoveredStorageDates([]) })
    return () => { cancelled = true }
  }, [storeId])

  const pickedPeriod = checks.find((item) => item.report_id === pickedId)
  const pickedFrom = pickedPeriod?.period_from ?? ''
  const pickedTo = pickedPeriod?.period_to ?? ''

  useEffect(() => {
    if (!storeId || !pickedId || !pickedFrom || !pickedTo) return
    let cancelled = false
    setAdByNm(null)
    setSummaryByNm(null)
    setSummaryMeta(null)
    setStorageWeights(null)
    setStorageDays(null)
    setAdNote('')
    financeLoadReportAds(storeId, pickedId)
      .then((result) => {
        if (cancelled || !result) return
        const byNm: Record<string, string> = {}
        result.rows.forEach((row) => { byNm[row.nm_id] = row.sum_cents })
        setAdByNm(byNm)
        if (result.unsplitCents !== '0') setAdNote('Часть списаний за даты отчёта не разложилась по артикулам.')
      })
      .catch((error: unknown) => {
        if (!cancelled) setAdNote(error instanceof Error ? error.message : 'Сохранённый рекламный расход не прочитался.')
      })
    loadPaidStorage(storeId, pickedFrom, pickedTo)
      .then((result) => { if (!cancelled && result) setStorageWeights(result) })
      .catch((error: unknown) => {
        if (!cancelled) setAdNote(error instanceof Error ? error.message : 'Сохранённое хранение не прочиталось.')
      })
    financeStorageDays(storeId, pickedId)
      .then((days) => { if (!cancelled) setStorageDays(days) })
      .catch((error: unknown) => {
        if (!cancelled) setAdNote(error instanceof Error ? error.message : 'Дни хранения из детализации не прочитались.')
      })
    financeLoadReportSummaryAds(storeId, pickedId)
      .then((result) => {
        if (cancelled || !result) return
        const byNm: Record<string, string> = {}
        result.rows.forEach((row) => { byNm[row.nm_id] = row.sum_cents })
        setSummaryByNm(byNm)
        setSummaryMeta({ documentCents: result.documentCents, chargedCents: result.chargedCents, unsplitCents: result.unsplitCents })
      })
      .catch((error: unknown) => {
        if (!cancelled) setAdNote(error instanceof Error ? error.message : 'Сохранённая сводка рекламы не прочиталась.')
      })
    return () => { cancelled = true }
  }, [storeId, pickedId, pickedFrom, pickedTo])

  const saveReportStorage = async (check: FinanceDocumentCheck) => {
    if (!storeId || !check.report_id || !check.period_from || !check.period_to || storageBusyId) return
    setStorageBusyId(check.report_id)
    setMessage(`WB формирует отчёт хранения ${check.report_id} за ${check.period_from} — ${check.period_to}`)
    try {
      let taskId = ''
      let rows: FinanceStorageWeight[] | null = null
      for (let attempt = 0; attempt < 24; attempt += 1) {
        const result = await financeFetchPaidStorage(storeId, check.period_from, check.period_to, taskId)
        if (result.status === 'done') {
          rows = result.rows
          break
        }
        taskId = result.taskId
        setMessage(`WB формирует отчёт хранения ${check.report_id}. Ждём готовности.`)
        await sleep(5000)
      }
      if (!rows) throw new Error('WB ещё формирует отчёт хранения. Нажмите кнопку ещё раз через минуту.')
      await savePaidStorage(storeId, check.period_from, check.period_to, rows)
      const freshDates = await paidStorageDates(storeId)
      setCoveredStorageDates(freshDates)
      const picked = checks.find((item) => item.report_id === pickedId)
      if (picked?.period_from && picked.period_to && picked.period_from <= check.period_to && picked.period_to >= check.period_from) {
        setStorageWeights(await loadPaidStorage(storeId, picked.period_from, picked.period_to))
        if (picked.report_id) setStorageDays(await financeStorageDays(storeId, picked.report_id))
      }
      setMessage(`Хранение за ${check.period_from} — ${check.period_to} обновлено`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Хранение не сохранилось')
    } finally {
      setStorageBusyId('')
    }
  }

  const saveReportAds = async (check: FinanceDocumentCheck) => {
    if (!storeId || !check.report_id || !check.period_from || !check.period_to || adBusyId) return
    setAdBusyId(check.report_id)
    setMessage(`Берём рекламный расход ${check.report_id} за ${check.period_from} — ${check.period_to}`)
    let cabinetsSaved = false
    try {
      const result = await financeSaveReportAds(storeId, check.report_id, check.period_from, check.period_to)
      cabinetsSaved = true
      setSavedAdIds((current) => current.includes(check.report_id ?? '') ? current : [...current, check.report_id ?? ''])
      if (check.report_id === pickedId) {
        const byNm: Record<string, string> = {}
        result.rows.forEach((row) => { byNm[row.nm_id] = row.sum_cents })
        setAdByNm(byNm)
        setAdNote(result.unsplitCents !== '0' ? 'Часть списаний за даты отчёта не разложилась по артикулам.' : '')
      }
      setMessage(`Берём сводку рекламы ${check.report_id} по документам удержания`)
      const lines = await financeReportDeductions(storeId, check.report_id)
      const promo = lines.filter((line) => /продвижен/i.test(line.label))
      const nums = [...new Set(promo.flatMap((line) => {
        const match = line.label.match(/документ\s*№\s*(\d+)/i)
        return match ? [match[1]] : []
      }))]
      const documentCents = promo.reduce((sum, line) => (BigInt(sum) + BigInt(line.cents || '0')).toString(), '0')
      if (promo.length > 0 && nums.length === 0) {
        setMessage(`Кабинеты ${check.report_id} сохранены. В строке «WB Продвижение» нет номера документа, сводка не разобрана.`)
        return
      }
      const summary = nums.length
        ? await financeSummaryAdvertByArticle(storeId, check.period_from, check.period_to, nums)
        : { rows: [], unsplitCents: '0', chargedCents: '0', dateFrom: check.period_from, dateTo: check.period_to }
      await financeSaveReportSummaryAds(storeId, check.report_id, summary, documentCents)
      if (check.report_id === pickedId) {
        const byNm: Record<string, string> = {}
        summary.rows.forEach((row) => { byNm[row.nm_id] = row.sum_cents })
        setSummaryByNm(byNm)
        setSummaryMeta({ documentCents, chargedCents: summary.chargedCents, unsplitCents: summary.unsplitCents })
      }
      setMessage(nums.length
        ? `Реклама ${check.report_id} сохранена. Сводка по документам ${nums.join(', ')}.`
        : `Реклама ${check.report_id} сохранена. В удержаниях нет «WB Продвижение».`)
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Рекламный расход не сохранился'
      setMessage(cabinetsSaved ? `Кабинеты сохранены. Сводка не сохранилась: ${text}` : text)
    } finally {
      setAdBusyId('')
    }
  }

  const wait = async (seconds: number) => {
    for (let left = seconds; left > 0; left -= 1) {
      setMessage(`WB принимает один запрос в минуту. Следующий через ${left} с.`)
      await sleep(1000)
    }
  }

  const writeSheet = (key: string, rows: FinanceSheetRow[], total: number) => {
    sheetCache.current[key] = { rows, total }
    if (sheetKeyRef.current !== key) return
    setSheetRows(rows)
    setDetailTotal(total)
    setSheetLoading(false)
    setSheetError('')
  }

  const refreshCosts = (reportIds: string[]) => {
    if (!storeId) return
    const ids = new Set(reportIds)
    if (!ids.size) {
      Object.keys(sheetCache.current).forEach((key) => {
        if (!key.startsWith(`${storeId}:`)) return
        const id = key.slice(storeId.length + 1).split(':')[0]
        if (id) ids.add(id)
      })
      if (pickedId) ids.add(pickedId)
    }
    ids.forEach((id) => {
      (['article', 'barcode'] as const).forEach((kind) => {
        const key = `${storeId}:${id}:${kind}:1`
        const epoch = (sheetEpoch.current[key] ?? 0) + 1
        sheetEpoch.current[key] = epoch
        void financeReportSheet(storeId, id, kind).then((fresh) => {
          if (sheetEpoch.current[key] !== epoch) return
          const existing = sheetCache.current[key]
          const rows = existing ? existing.rows.map((row) => {
            const updated = fresh.find((item) => item.nm_id === row.nm_id && (item.barcode ?? '') === (row.barcode ?? '') && (item.tech_size ?? '') === (row.tech_size ?? ''))
            return updated ? { ...row, cost_cents: updated.cost_cents, cost_lines: updated.cost_lines, profit_cents: updated.profit_cents, profit_per_cents: updated.profit_per_cents } : row
          }) : fresh
          writeSheet(key, rows, 0)
        }).catch(() => { if (sheetKeyRef.current === key) setSheetLoading(false) })
      })
    })
    setProfitTick((value) => value + 1)
  }

  const refreshPulled = (reportIds: string[]) => {
    if (!storeId) return
    const keys = new Set<string>()
    reportIds.forEach((id) => {
      Object.keys(sheetCache.current).forEach((key) => {
        if (key.startsWith(`${storeId}:${id}:`)) keys.add(key)
      })
      if (sheetKeyRef.current.startsWith(`${storeId}:${id}:`)) keys.add(sheetKeyRef.current)
    })
    keys.forEach((key) => {
      const [id, kind, pageText] = key.slice(storeId.length + 1).split(':')
      const page = Number(pageText || '1')
      const epoch = (sheetEpoch.current[key] ?? 0) + 1
      sheetEpoch.current[key] = epoch
      const request = kind === 'detail'
        ? financeReportDetail(storeId, id, (page - 1) * DETAIL_PAGE_SIZE).then((pageResult) => ({ rows: pageResult.rows, total: pageResult.total }))
        : kind === 'article' || kind === 'barcode'
          ? financeReportSheet(storeId, id, kind).then((rows) => ({ rows, total: 0 }))
          : null
      if (!request) return
      void request.then((result) => {
        if (sheetEpoch.current[key] !== epoch) return
        writeSheet(key, result.rows, result.total)
      }).catch(() => { if (sheetKeyRef.current === key) setSheetLoading(false) })
    })
    setProfitTick((value) => value + 1)
  }

  const rememberCheck = (item: FinanceDocumentCheck) => {
    if (!storeId || !item.report_id || !item.header || !item.detail || !item.diff) return
    checkedCache.current[`${storeId}:${item.report_id}`] = item
    if (item.report_id === pickedId) setOpenedCheck(item)
  }

  const pull = async () => {
    if (!accountId || !storeId) return
    if (reportId && !/^\d+$/.test(reportId)) {
      setMessage('Номер отчёта — число. Пустое поле значит все отчёты за период.')
      return
    }
    setBusy(true)
    setMessage(reportId ? 'Забираю шапку отчёта.' : 'Забираю шапки отчётов за период.')
    const touched: string[] = []
    try {
      let header = await financeReportHeader(accountId, storeId, reportId, dateFrom, dateTo)
      if (header.retry) {
        await wait(header.wait_seconds ?? 65)
        header = await financeReportHeader(accountId, storeId, reportId, dateFrom, dateTo)
      }
      const foundOf = (result: { checks?: FinanceDocumentCheck[]; check?: FinanceDocumentCheck }) => {
        const found = (result.checks ?? (result.check ? [result.check] : [])).filter((item) => item.found)
        found.forEach((item) => {
          rememberCheck(item)
          if (item.report_id) touched.push(item.report_id)
        })
        return found
      }
      if (header.error || !foundOf(header).length) {
        setMessage(header.report_ids?.length ? `${header.error}. В списке: ${header.report_ids.join(', ')}` : (header.error ?? 'Шапка не получена'))
        return
      }
      setChecks(foundOf(header))
      let done = false
      while (!done) {
        setMessage('Забираю строки отчёта.')
        await wait(header.wait_seconds || 65)
        const ids = header.report_ids ?? []
        let page = await financeReportRows(accountId, storeId, reportId, dateFrom, dateTo, ids)
        if (page.retry) {
          await wait(page.wait_seconds ?? 65)
          page = await financeReportRows(accountId, storeId, reportId, dateFrom, dateTo, ids)
        }
        const pageChecks = foundOf(page)
        if (page.error || !pageChecks.length) {
          setMessage(page.error ?? 'Строки не получены')
          return
        }
        setChecks(pageChecks)
        done = page.done === true
        header = page
      }
      const ready = foundOf(header)
      const matchedAll = ready.length > 0 && ready.every((item) => item.rows_complete && item.diff?.bank === '0')
      setMessage(matchedAll ? 'Строки сходятся с шапкой до копейки.' : 'Забор закончен. Разница показана как есть.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Не удалось забрать отчёт')
    } finally {
      if (touched.length) refreshPulled([...new Set(touched)])
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full flex-1 flex-col">
      {busy && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40">
          <Card className="px-8 py-6">
            <div className="flex flex-col items-center gap-3">
              <div className="elestet-load-bar" role="status" aria-label="Забираем отчёт"><span /></div>
              {message && <span className="elestet-status max-w-xs text-center text-slate-700">{message}</span>}
            </div>
          </Card>
        </div>
      )}
      <div className="elestet-main-tabs">
        <ChromeTabs
          tabs={[
            { id: 'dashboard', label: 'Дашборд' },
            { id: 'report', label: 'Фин-отчёт' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col bg-white">
        {tab === 'dashboard' && <>
        <div className="elestet-main-header">
          <FbsStoreSelect
            value={storeId}
            stores={list}
            onChange={setStoreId}
            groupConnected
            connection="wb"
            labelOnBorder
          />
        </div>
        <FinanceDashboard />
        </>}
        {tab === 'report' && <>
        <div className="elestet-main-header">
          <FbsStoreSelect
            value={storeId}
            stores={list}
            onChange={setStoreId}
            disabled={busy}
            groupConnected
            connection="wb"
            labelOnBorder
          />
          <label className="relative w-44 shrink-0">
            <span className={`elestet-store-label${busy ? ' is-disabled' : ''}`}>Номер отчёта</span>
            <input className="elestet-store-button text-sm font-medium text-slate-800" value={reportId} placeholder="необязательно" onChange={(event) => setReportId(event.target.value.trim())} disabled={busy} />
          </label>
          <label className="relative shrink-0">
            <span className={`elestet-store-label${busy ? ' is-disabled' : ''}`}>Период с</span>
            <input className="elestet-store-button" type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} disabled={busy} />
          </label>
          <label className="relative shrink-0">
            <span className={`elestet-store-label${busy ? ' is-disabled' : ''}`}>Период по</span>
            <input className="elestet-store-button" type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} disabled={busy} />
          </label>
          {message && !busy && <span className="elestet-status text-slate-500">{message}</span>}
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="elestet-btn" onClick={() => setCostScope('all')} disabled={!storeId}>Себестоимость</button>
            <button type="button" className="elestet-btn elestet-btn-primary" onClick={() => void pull()} disabled={busy || !storeId || !accountId}>
              Забрать отчёт
            </button>
          </div>
        </div>
        <div className="elestet-section-tabs">
          <ChromeTabs
            tabs={[{ id: 'weekly', label: 'Еженедельный' }]}
            value={section}
            onChange={(next) => {
              setSection(next)
              const href = financeHref({ tab: 'report', view: reportView })
              if (location.pathname !== href && location.pathname !== '/finance-report/weekly') navigate(href)
            }}
          />
        </div>
        {section === 'weekly' && (
        <div className="elestet-inset flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className="w-[12%] shrink-0 overflow-y-auto border-r border-slate-200 py-2">
            {checks.map((check) => {
              const active = check.report_id === pickedId
              const saved = savedAdIds.includes(check.report_id ?? '')
              const storageSaved = paidStorageCovers(coveredStorageDates, check.period_from ?? '', check.period_to ?? '')
              const periodFrom = dotDate(check.period_from)
              const periodTo = dotDate(check.period_to)
              const reportCopied = copiedReportId === check.report_id && check.report_id !== ''
              return (
                <div key={check.report_id || check.period_from} className={`flex items-center gap-2 px-3 ${active ? 'bg-slate-100' : 'hover:bg-slate-50'}`}>
                  <button
                    type="button"
                    onClick={(event) => {
                      setPickedId(check.report_id ?? '')
                      const target = event.target
                      const id = check.report_id ?? ''
                      if (!(target instanceof Element) || !target.closest('[data-copy-report]') || !id) return
                      void navigator.clipboard.writeText(id).then(
                        () => {
                          if (copiedReportTimer.current != null) window.clearTimeout(copiedReportTimer.current)
                          setCopiedReportId(id)
                          copiedReportTimer.current = window.setTimeout(() => {
                            setCopiedReportId((current) => current === id ? '' : current)
                            copiedReportTimer.current = null
                          }, 1600)
                        },
                        () => showToast('Не удалось скопировать номер отчёта. Разрешите сайту доступ к буферу обмена и повторите попытку.', 'error'),
                      )
                    }}
                    className={`min-w-0 flex-1 py-2 text-left ${active ? 'font-medium text-slate-900' : 'text-slate-600'}`}
                  >
                    <div
                      data-copy-report
                      title={reportCopied ? 'Номер отчёта скопирован' : 'Скопировать номер отчёта'}
                      className={`group inline-flex max-w-full cursor-copy items-center gap-1 rounded px-1 py-0.5 text-[13px] font-bold leading-4 transition-colors ${reportCopied ? 'bg-emerald-100 text-emerald-700' : 'text-[#3b82f6] hover:bg-blue-50 hover:text-[#1e40af]'}`}
                    >
                      <span className="truncate">{check.report_id}</span>
                      {reportCopied ? (
                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="m5 12 4 4L19 6" /></svg>
                      ) : (
                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <rect x="8" y="8" width="11" height="11" rx="2" />
                          <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
                        </svg>
                      )}
                    </div>
                    {(periodFrom || periodTo) && (
                      <div className="text-[13px] font-bold leading-4 text-slate-900">
                        {periodFrom && <div className="whitespace-nowrap">{periodFrom}</div>}
                        {periodTo && <div className="whitespace-nowrap">{periodTo}</div>}
                      </div>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`elestet-btn elestet-btn-compact shrink-0 ${saved ? 'is-spent-ready' : 'is-spent'}`}
                    aria-label="Рекламный расход"
                    title="Сохранить рекламный расход за период отчёта"
                    disabled={!check.report_id || !check.period_from || !check.period_to || adBusyId !== ''}
                    onClick={() => void saveReportAds(check)}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 10v4l8 3V7L6 10z" /><path d="M14 9.5a2.4 2.4 0 0 1 0 5" /></svg>
                  </button>
                  <button
                    type="button"
                    className={`elestet-btn elestet-btn-compact shrink-0 ${storageSaved ? 'is-spent-ready' : 'is-spent'}`}
                    aria-label="Хранение"
                    title="Забрать хранение за даты отчёта"
                    disabled={!check.report_id || !check.period_from || !check.period_to || storageBusyId !== ''}
                    onClick={() => void saveReportStorage(check)}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9 12 4l9 5-9 5-9-5z" /><path d="M3 9v6l9 5 9-5V9" /></svg>
                  </button>
                </div>
              )
            })}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-4 pb-3">
          {checks.filter((check) => check.report_id === pickedId).map((item) => {
            const ready = openedCheck && openedCheck.report_id === item.report_id && openedCheck.header && openedCheck.detail && openedCheck.diff ? openedCheck : null
            const check: FinanceDocumentCheck = ready ?? item
            const currency = check.currency || ''
            const diffClear = LINES.every((line) => check.diff?.[line.key] === '0')
            const matched = Boolean(check.rows_complete && check.diff?.bank === '0')
            const settled = Boolean(check.rows_complete && diffClear)
            const reportType = check.report_type === '1' ? 'Основной' : check.report_type === '2' ? 'По выкупам' : check.report_type
            if (!check.header || !check.detail || !check.diff) return null
            return (
              <div ref={sheetRef} key={check.report_id || check.period_from} className={`flex min-h-0 flex-1 flex-col bg-white pt-4${sheetFull ? ' px-4 pb-3' : ''}`}>
                <div className="flex shrink-0 flex-wrap items-center gap-3">
                  <div className="text-sm text-slate-600">
                    № {check.report_id} · {check.seller || 'Продавец WB'} · {reportType} · {check.period_from} — {check.period_to}
                  </div>
                  <div className={`text-sm font-medium ${matched ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {check.rows_complete
                      ? (matched ? 'Строки сходятся с шапкой до копейки' : `Расхождение итога: ${money(check.diff.bank, currency)}`)
                      : `Строки ещё не все: ${check.row_count ?? 0}`}
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-3">
                    <button type="button" className={`elestet-btn elestet-btn-compact${sheetFull ? ' is-on' : ''}`} aria-label={sheetFull ? 'Свернуть таблицу' : 'Таблица на весь экран'} aria-pressed={sheetFull} onClick={toggleSheetFull}>
                      {sheetFull
                        ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
                        : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}
                    </button>
                    <div className="relative z-40">
                      <button type="button" className={`elestet-btn elestet-btn-compact${columnMenu ? ' is-on' : ''}`} aria-label="Колонки" aria-expanded={columnMenu} onClick={() => { setFilterMenu(false); setColumnMenu((open) => !open) }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.6.9 1 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
                      </button>
                      {columnMenu && (
                        <>
                          <button type="button" className="fixed inset-0 z-10 cursor-default" aria-label="Закрыть" onClick={() => setColumnMenu(false)} />
                          <div className="absolute left-0 z-20 mt-1 max-h-80 w-64 overflow-auto rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                            {reportView === 'summary' && <div className="px-2 py-1 text-sm text-slate-500">У сводной строки, отдельных колонок нет.</div>}
                            {REPORT_COLUMN_GROUPS.filter((group) => group.id === reportView).map((group) => (
                              <div key={group.id}>
                                {group.columns.map((column) => (
                                  <label key={column.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm text-slate-700 hover:bg-slate-50">
                                    <input type="checkbox" checked={!hiddenColumns[group.id].includes(column.id)} onChange={() => toggleColumn(group.id, column.id)} />
                                    {column.label}
                                  </label>
                                ))}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                    <button type="button" className={`elestet-btn elestet-btn-compact${filterMenu || Object.values(filters[reportView]).some((values) => values.length > 0) ? ' is-on' : ''}`} aria-label="Фильтр" aria-expanded={filterMenu} onClick={() => { setColumnMenu(false); if (filterMenu) { setFilterMenu(false); return } setFilterQuery(''); setFilterDraft(Object.fromEntries(Object.entries(filters[reportView]).map(([key, values]) => [key, [...values]]))); setFilterMenu(true) }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 5h16l-6 7v6l-4 2v-8L4 5z" /></svg>
                    </button>
                    <div className="flex flex-wrap items-center gap-2">
                      {REPORT_VIEWS.map((view) => (
                        <button
                          key={view.id}
                          type="button"
                          onClick={() => setReportView(view.id)}
                          className={reportView === view.id ? 'elestet-btn elestet-btn-primary' : 'elestet-btn is-quiet'}
                        >
                          {view.label}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="elestet-btn" onClick={() => setCostScope('report')}>Себестоимость</button>
                  </div>
                </div>
                {(() => {
                  const filterColumns = reportView === 'summary'
                    ? [{ id: 'row', label: 'Строка' }]
                    : (REPORT_COLUMN_GROUPS.find((group) => group.id === reportView)?.columns ?? [])
                  const activeFilterColumn = filterColumns.some((column) => column.id === filterColumn) ? filterColumn : (filterColumns[0]?.id ?? '')
                  const deductionItems = deductionLines && deductionLines.reportId === check.report_id ? deductionLines.lines : []
                  const summaryItems = [
                    ...SUMMARY_FILTERS,
                    ...deductionItems.map((item) => ({ id: `deduction:${item.label}`, label: item.label })),
                  ]
                  const columnValues = (columnId: string) => {
                    if (reportView === 'summary') return summaryItems
                    const values = new Set<string>()
                    sheetRows.forEach((row) => {
                      if (columnId === 'article') articleTexts(row).forEach((text) => values.add(text))
                      else values.add(reportCellText(row, columnId, currency))
                    })
                    return [...values].sort((left, right) => left.localeCompare(right, 'ru')).map((value) => ({ id: value, label: value }))
                  }
                  const needle = filterQuery.trim().toLowerCase()
                  const sellerOf = (row: FinanceSheetRow) => row.article && row.article !== row.nm_id && row.article !== row.title ? row.article : ''
                  const productPicks: { key: string; nmId: string; seller: string; title: string; barcode: string; size: string; search: string; columnId: string; filterId: string }[] = []
                  const reportRowsReady = reportRowsId === pickedId
                  const reportRows = !reportRowsReady || reportView === 'summary'
                    ? []
                    : reportView === 'article' ? reportArticleRows : reportBarcodeRows
                  const filterRows = reportView === 'article' || reportView === 'barcode'
                    ? financeSheetWithStorage(reportRows, reportView, storageWeights, check.detail?.storage ?? check.header?.storage ?? null, storageDays)
                    : reportRows
                  if (reportView !== 'summary') {
                    const seen = new Set<string>()
                    if (reportView === 'article') {
                      const firstByNm = new Map<string, FinanceSheetRow>()
                      filterRows.forEach((row) => {
                        const nm = row.nm_id ?? ''
                        if (nm && !firstByNm.has(nm)) firstByNm.set(nm, row)
                      })
                      firstByNm.forEach((row, nm) => {
                        const info = catalogByNm[nm]
                        const seller = sellerOf(row) || info?.vendor || ''
                        const title = row.title || info?.name || ''
                        const search = (info?.barcodes ?? []).join(' ')
                        productPicks.push({ key: nm, nmId: nm, seller, title, barcode: '', size: '', search, columnId: 'article', filterId: nm })
                      })
                    } else {
                      filterRows.forEach((row) => {
                        const nm = row.nm_id ?? ''
                        const info = catalogByNm[nm]
                        const seller = sellerOf(row) || info?.vendor || ''
                        const title = row.title || info?.name || ''
                        const barcode = row.barcode ?? ''
                        const size = !row.storage_only ? (row.tech_size ?? '') : ''
                        const columnId = barcode ? 'barcode' : 'article'
                        const filterId = columnId === 'barcode' ? barcode : (nm || seller || title)
                        if (!filterId) return
                        const key = `${columnId}:${filterId}`
                        if (seen.has(key)) return
                        seen.add(key)
                        productPicks.push({ key, nmId: nm, seller, title, barcode, size, search: size, columnId, filterId })
                      })
                    }
                  }
                  const productMatch = (item: (typeof productPicks)[number]) => !needle || [item.title, item.nmId, item.seller, item.barcode, item.size, item.search].some((part) => part.toLowerCase().includes(needle))
                  const showProducts = reportView !== 'summary' && (Boolean(needle) || activeFilterColumn === 'article' || activeFilterColumn === 'barcode')
                  const pickedSubjects = filterDraft.subject ?? []
                  const pickedBrands = filterDraft.brand ?? []
                  const matchesFacet = (nmId: string) => {
                    const product = catalogByNm[nmId]
                    if (pickedSubjects.length && !pickedSubjects.includes(product?.subject ?? '')) return false
                    if (pickedBrands.length && !pickedBrands.includes(product?.brand ?? '')) return false
                    return true
                  }
                  const visibleProducts = (showProducts ? productPicks.filter((item) => productMatch(item) && matchesFacet(item.nmId)) : [])
                    .sort((left, right) => left.title.localeCompare(right.title, 'ru') || left.barcode.localeCompare(right.barcode, 'ru'))
                  const plainColumns = reportView === 'summary'
                    ? filterColumns
                    : filterColumns.filter((column) => {
                      if (showProducts && !needle) return false
                      if (needle) return column.id !== 'article' && column.id !== 'barcode'
                      return column.id === activeFilterColumn
                    })
                  const plainAvailable = reportView === 'article' || reportView === 'barcode' ? [] : plainColumns.flatMap((column) => columnValues(column.id)
                    .filter((item) => item.label.toLowerCase().includes(needle))
                    .map((item) => ({ ...item, columnId: column.id, columnLabel: column.label })))
                  const toggleDraft = (columnId: string, id: string) => setFilterDraft((current) => {
                    const list = current[columnId] ?? []
                    return { ...current, [columnId]: list.includes(id) ? list.filter((item) => item !== id) : [...list, id] }
                  })
                  return (
                    <Modal
                      open={filterMenu}
                      tall
                      fill
                      title="Фильтр"
                      onClose={() => setFilterMenu(false)}
                      footer={(
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => { setFilterDraft({}); setFilterQuery(''); setSubjectQuery(''); setBrandQuery('') }} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Очистить</button>
                          <button type="button" onClick={() => { setFilters((current) => ({ ...current, [reportView]: filterDraft })); setFilterMenu(false) }} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">Применить</button>
                        </div>
                      )}
                    >
                      <div className="flex min-h-0 flex-1">
                        <div className="flex min-h-0 w-[30%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
                          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                            <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Предмет</label>
                            <input value={subjectQuery} onChange={(event) => setSubjectQuery(event.target.value)} placeholder="Поиск" className="mt-1 w-full shrink-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400" />
                            <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                              {subjectOptions.filter((name) => name.toLowerCase().includes(subjectQuery.trim().toLowerCase())).length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                              {subjectOptions.filter((name) => name.toLowerCase().includes(subjectQuery.trim().toLowerCase())).map((name) => (
                                <button key={name} type="button" onClick={() => toggleDraft('subject', name)} className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 ${(filterDraft.subject ?? []).includes(name) ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}>
                                  {name}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                        <div className="flex min-h-0 w-[30%] min-w-0 flex-col overflow-hidden border-r border-slate-200 p-4">
                          <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Бренд</label>
                          <input value={brandQuery} onChange={(event) => setBrandQuery(event.target.value)} placeholder="Поиск" className="mt-1 w-full shrink-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400" />
                          <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                            {brandOptions.filter((name) => name.toLowerCase().includes(brandQuery.trim().toLowerCase())).length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                            {brandOptions.filter((name) => name.toLowerCase().includes(brandQuery.trim().toLowerCase())).map((name) => (
                              <button key={name} type="button" onClick={() => toggleDraft('brand', name)} className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 ${(filterDraft.brand ?? []).includes(name) ? 'bg-emerald-50 hover:bg-emerald-100' : 'bg-rose-50 hover:bg-rose-100'}`}>
                                {name}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex min-h-0 w-[40%] min-w-0 flex-col overflow-hidden p-4">
                          <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">Результат: {visibleProducts.length + plainAvailable.length}</label>
                          <input value={filterQuery} onChange={(event) => setFilterQuery(event.target.value)} placeholder={reportView === 'summary' ? 'Любые символы' : 'Название, артикул или баркод'} className="mt-1 w-full shrink-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400" />
                          <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                            {visibleProducts.length === 0 && plainAvailable.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                            {visibleProducts.map((item) => (
                              <div key={item.key} className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0">
                                <FilterProductLine photo={photoByNm[item.nmId] ?? null} title={item.title} nmId={item.nmId} seller={item.seller} barcode={item.barcode} size={item.size} />
                              </div>
                            ))}
                            {plainAvailable.map((item) => (
                              <div key={`${item.columnId}:${item.id}`} className="flex w-full flex-col border-b border-slate-100 px-3 py-2 text-left last:border-0">
                                <span className="min-w-0 truncate text-sm font-medium text-slate-800">{item.label}</span>
                                {needle && <span className="truncate text-xs text-slate-400">{item.columnLabel}</span>}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </Modal>
                  )
                })()}
                {reportView !== 'summary' && (
                  <FinanceReportSheets kind={reportView} rows={sheetRows} visible={(row) => passesFilter(row, filters[reportView], currency, catalogByNm)} currency={currency} loading={sheetLoading} error={sheetError} hidden={hiddenColumns[reportView]} photos={photoByNm} adByNm={adByNm} summaryByNm={summaryByNm} summaryMeta={summaryMeta} storageWeights={storageWeights} storageDays={storageDays} storageDocumentCents={check.detail?.storage ?? check.header?.storage ?? null} adNote={adNote} detailPage={detailPage} detailTotal={detailTotal} onDetailPage={setDetailPage} />
                )}
                {reportView === 'summary' && <div className="min-h-0 flex-1 overflow-auto">
                <div className="mt-3 grid grid-cols-2 items-start gap-x-10">
                  {[LINES.slice(0, 2), LINES.slice(2, 10)].map((side) => (
                    <table key={side[0].key} className="w-full text-left text-sm">
                      <thead className="text-slate-500">
                        <tr>
                          <th className="py-2 font-medium">Строка</th>
                          {!settled && <th className="py-2 font-medium">Шапка WB</th>}
                          <th className="py-2 text-right font-medium">Результат</th>
                          {!settled && <th className="py-2 text-right font-medium">Разница</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {side[0].key === 'retail' && showSummary('before_spp') && (
                          <tr className="text-slate-700">
                            <td className="py-1.5 pr-3">Продажа без вычета СПП</td>
                            {!settled && <td />}
                            <td className="py-1.5 text-right">{money(check.retail_before_spp, currency)}</td>
                            {!settled && <td />}
                          </tr>
                        )}
                        {side[0].key === 'retail' && showSummary('returns') && (
                          <tr className="text-slate-700">
                            <td className="py-1.5 pr-3">Возвраты</td>
                            {!settled && <td />}
                            <td className="py-1.5 text-right">{money(check.return_before_spp, currency)}</td>
                            {!settled && <td />}
                          </tr>
                        )}
                        {side[0].key === 'retail' && showSummary('revenue') && (
                          <tr className="text-slate-700">
                            <td className="py-1.5 pr-3">Выручка без вычета СПП</td>
                            {!settled && <td />}
                            <td className="py-1.5 text-right">{money(check.retail_before_spp != null && check.return_before_spp != null ? minusCents(check.retail_before_spp, check.return_before_spp) : null, currency)}</td>
                            {!settled && <td />}
                          </tr>
                        )}
                        {side[0].key === 'retail' && showSummary('spp') && (
                          <tr className="text-slate-700">
                            <td className="py-1.5 pr-3">СПП</td>
                            {!settled && <td />}
                            <td className="py-1.5 text-right">{shareText(check.retail_before_spp != null && check.return_before_spp != null && check.detail?.retail != null ? minusCents(minusCents(check.retail_before_spp, check.return_before_spp), check.detail.retail) : null, check.retail_before_spp != null && check.return_before_spp != null ? minusCents(check.retail_before_spp, check.return_before_spp) : null, currency)}</td>
                            {!settled && <td />}
                          </tr>
                        )}
                        {side.map((line) => (
                          <Fragment key={line.key}>
                            {showSummary(line.key) && <tr className="text-slate-700">
                              <td className="py-1.5 pr-3">{line.label}</td>
                              {!settled && <td className="py-1.5 text-right">{money(check.header?.[line.key], currency)}</td>}
                              <td className="py-1.5 text-right">{line.key === 'retail' && pieces(check.sale_qty) ? `${money(check.detail?.[line.key], currency)} / ${pieces(check.sale_qty)}` : money(check.detail?.[line.key], currency)}</td>
                              {!settled &&                               <td className="py-1.5 text-right">{money(check.diff?.[line.key], currency)}</td>}
                            </tr>}
                            {line.key === 'retail' && showSummary('commission') && (
                              <tr className="text-slate-700">
                                <td className="py-1.5 pr-3">Комиссия</td>
                                {!settled && <td />}
                                <td className="py-1.5 text-right">{commissionText(check.retail_before_spp != null && check.return_before_spp != null ? minusCents(check.retail_before_spp, check.return_before_spp) : null, check.detail?.for_pay, check.acquiring_cents, currency)}</td>
                                {!settled && <td />}
                              </tr>
                            )}
                            {line.key === 'retail' && showSummary('acquiring') && (
                              <tr className="text-slate-700">
                                <td className="py-1.5 pr-3">Эквайринг</td>
                                {!settled && <td />}
                                <td className="py-1.5 text-right">{shareText(check.acquiring_cents, check.retail_before_spp != null && check.return_before_spp != null ? minusCents(check.retail_before_spp, check.return_before_spp) : null, currency)}</td>
                                {!settled && <td />}
                              </tr>
                            )}
                            {line.key === 'deduction' && deductionLines && deductionLines.reportId === check.report_id && deductionLines.lines.filter((item) => showSummary(`deduction:${item.label}`)).map((item) => (
                              <tr key={item.label} className="text-slate-500">
                                <td className="py-1 pl-6 pr-3">{item.label}</td>
                                {!settled && <td />}
                                <td className="py-1 text-right">{money(item.cents, currency)}</td>
                                {!settled && <td />}
                              </tr>
                            ))}
                          </Fragment>
                        ))}
                      </tbody>
                    </table>
                  ))}
                </div>
                <div className="mt-2 border-t border-slate-200 pt-1 text-sm">
                  {showSummary('bank') && <div className="flex items-baseline justify-between py-1.5 font-medium text-slate-900">
                    <span>Итого к оплате</span>
                    <span className="flex gap-8">
                      {!settled && <span>{money(check.header?.bank, currency)}</span>}
                      <span>{money(check.detail?.bank, currency)}</span>
                      {!settled && <span>{money(check.diff?.bank, currency)}</span>}
                    </span>
                  </div>}
                  {showSummary('cost') && matched && profitCost && profitCost.reportId === check.report_id && (
                    <div className="flex items-baseline justify-between py-1.5 font-medium text-slate-900">
                      <span>Общая себестоимость</span>
                      <span>{money(profitCost.cost, currency)}</span>
                    </div>
                  )}
                  {showSummary('profit') && matched && profitCost && profitCost.reportId === check.report_id && (
                    <div className="flex items-baseline justify-between py-1.5 font-semibold text-slate-900">
                      <span>Чистая прибыль</span>
                      <span>{money(minusCents(check.header.bank, profitCost.cost), currency)}</span>
                    </div>
                  )}
                </div>
                </div>}
              </div>
            )
          })}
          </div>
        </div>
        )}
        </>}
      </div>
      <FinanceCostModal open={costScope !== null} scope={costScope ?? 'report'} storeId={storeId} reportId={costScope === 'report' ? pickedId : ''} onClose={() => setCostScope(null)} onSaved={() => refreshCosts(costScope === 'report' && pickedId ? [pickedId] : [])} />
    </div>
  )
}
