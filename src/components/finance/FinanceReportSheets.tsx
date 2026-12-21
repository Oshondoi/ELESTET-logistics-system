import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PhotoThumb } from '../ui/PhotoThumb'
import { InfoMark } from '../ui/InfoMark'
import type { FinanceSheetKind, FinanceSheetRow, FinanceStorageDay, FinanceStorageWeight } from '../../services/financeReportService'

const money = (cents: string | null | undefined, currency: string) => {
  if (cents == null || cents === '') return '—'
  const negative = cents.startsWith('-')
  const digits = cents.replace('-', '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${negative ? '−' : ''}${whole},${digits.slice(-2)} ${currency}`.trim()
}

const qty = (value: string | null | undefined) => {
  if (value == null || value === '') return '—'
  const negative = value.startsWith('-')
  const digits = value.replace('-', '')
  return `${negative ? '−' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
}

const add = (rows: FinanceSheetRow[], key: keyof FinanceSheetRow) =>
  rows.reduce((total, row) => total + BigInt(String(row[key] ?? '0')), 0n).toString()

const addKnown = (rows: FinanceSheetRow[], key: keyof FinanceSheetRow) => {
  const known = rows.filter((row) => row[key] != null && row[key] !== '')
  if (!known.length) return null
  return known.reduce((total, row) => total + BigInt(String(row[key])), 0n).toString()
}

const perUnit = (amount: string | null, net: string) => {
  if (amount == null || net === '0') return null
  return (BigInt(amount) / BigInt(net)).toString()
}

const pct = (value: string | null | undefined) => value == null || value === '' ? '—' : `${value}%`

const ratePercent = (base: string, other: string) => {
  const whole = BigInt(base)
  if (whole === 0n) return null
  const diff = whole - BigInt(other)
  const absBase = whole < 0n ? -whole : whole
  const absDiff = diff < 0n ? -diff : diff
  const hundredths = (absDiff * 10000n + absBase / 2n) / absBase
  const digits = (hundredths / 100n).toString()
  const frac = (hundredths % 100n).toString().padStart(2, '0')
  return `${diff < 0n ? '−' : ''}${digits},${frac}%`
}

const LOGISTICS_PERCENT_NOTE = 'В этом отчёте нет выкупа.\nПроцент - Не применимо'

const logisticsPercent = (amount: string | null | undefined, base: string | null | undefined, pieces: string | null | undefined) => {
  try {
    if (BigInt(pieces || '0') <= 0n || BigInt(base || '0') <= 0n) return 'Не применимо'
  } catch {
    return 'Не применимо'
  }
  return shareOf(amount, base).percent
}

const costOrZero = (row: FinanceSheetRow) => row.cost_cents == null || row.cost_cents === '' ? '0' : row.cost_cents

const layerRank = (layer?: string | null) => layer === 'supply' ? 0 : layer === 'report' ? 1 : 2

const costLineList = (row: FinanceSheetRow) => {
  const value = row.cost_lines as unknown
  if (Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

const unitCostChoice = (row: FinanceSheetRow) => {
  const merged = new Map<string, { cents: string; qty: bigint; layer: number }>()
  for (const line of costLineList(row)) {
    const cents = String(line.cents ?? '').trim()
    if (!cents) continue
    let qty = 0n
    try { qty = BigInt(String(line.qty ?? '0').split('.')[0] || '0') } catch { qty = 0n }
    const rank = layerRank(line.layer)
    const current = merged.get(cents)
    if (!current) merged.set(cents, { cents, qty, layer: rank })
    else {
      current.qty += qty
      if (rank < current.layer) current.layer = rank
    }
  }
  const lines = [...merged.values()].filter((line) => line.qty !== 0n).sort((left, right) => (
    BigInt(left.cents) < BigInt(right.cents) ? -1 : BigInt(left.cents) > BigInt(right.cents) ? 1 : 0
  ))
  if (!lines.length) return { cents: '0', several: false, lines: [] as { qty: string; cents: string }[] }
  const winner = [...lines].sort((left, right) => {
    if (left.qty !== right.qty) return left.qty > right.qty ? -1 : 1
    if (left.layer !== right.layer) return left.layer - right.layer
    return BigInt(left.cents) < BigInt(right.cents) ? -1 : 1
  })[0]
  return {
    cents: winner.cents,
    several: lines.length > 1,
    lines: lines.map((line) => ({ qty: line.qty.toString(), cents: line.cents })),
  }
}

const profitBeforeAds = (row: FinanceSheetRow) => {
  const after = rowCents(row.after_logistics_cents)
  const acceptance = rowCents(row.acceptance_cents)
  const storage = row.storage_cents == null || row.storage_cents === '' ? 0n : rowCents(row.storage_cents)
  const penalty = rowCents(row.penalty_cents)
  const cost = rowCents(costOrZero(row))
  return (after - acceptance - storage - penalty - cost).toString()
}

const profitBeforeExpenses = (row: FinanceSheetRow) => {
  if (row.cost_cents == null || row.cost_cents === '') return null
  return (rowCents(row.after_logistics_cents) - rowCents(row.cost_cents)).toString()
}

const shareOf = (amount: string | null | undefined, base: string | null | undefined) => {
  let baseValue = 0n
  let amountValue = 0n
  try {
    baseValue = BigInt(base || '0')
    amountValue = BigInt(amount || '0')
  } catch {
    return { percent: '0,00%', rate: '0' }
  }
  if (baseValue === 0n) return { percent: '0,00%', rate: '0' }
  const negative = (amountValue < 0n) !== (baseValue < 0n) && amountValue !== 0n
  const absAmount = amountValue < 0n ? -amountValue : amountValue
  const absBase = baseValue < 0n ? -baseValue : baseValue
  const hundredths = (absAmount * 10000n + absBase / 2n) / absBase
  const digits = (hundredths / 100n).toString()
  const frac = (hundredths % 100n).toString().padStart(2, '0')
  return { percent: `${negative ? '−' : ''}${digits},${frac}%`, rate: `${negative ? '-' : ''}${hundredths.toString()}` }
}

const shareParts = (amount: string | null | undefined, base: string | null | undefined, pieces?: string | null) => {
  if (pieces != null) {
    try {
      if (BigInt(pieces) <= 0n) return { percent: '0,00%', rate: '0' }
    } catch {
      return { percent: '—', rate: null as string | null }
    }
  }
  if (amount == null || amount === '' || base == null || base === '') return { percent: '—', rate: null as string | null }
  let baseValue = 0n
  let amountValue = 0n
  try {
    baseValue = BigInt(base)
    amountValue = BigInt(amount)
  } catch {
    return { percent: '—', rate: null as string | null }
  }
  if (baseValue === 0n) return { percent: '—', rate: null as string | null }
  const percent = ratePercent(base, (baseValue - amountValue).toString())
  if (percent == null) return { percent: '—', rate: null as string | null }
  const negative = percent.startsWith('−')
  const hundredths = percent.replace('−', '').replace(',', '').replace('%', '')
  return { percent, rate: `${negative ? '-' : ''}${hundredths}` }
}

const GROUP_HEAD: { label: string; key: keyof FinanceSheetRow; amountKey?: keyof FinanceSheetRow; rateKey?: keyof FinanceSheetRow; kind: 'qty' | 'money' | 'pct' | 'pair' | 'share' | 'legs' | 'cost' }[] = [
  { label: 'Выкуп', key: 'sold_qty', amountKey: 'sold_amount_cents', kind: 'pair' },
  { label: 'Возврат', key: 'return_qty', amountKey: 'return_amount_cents', kind: 'pair' },
  { label: 'Итого продаж', key: 'net_qty', amountKey: 'retail_cents', kind: 'pair' },
  { label: 'Комиссия', key: 'commission_cents', rateKey: 'commission_rate', kind: 'share' },
  { label: 'Эквайринг', key: 'acquiring_cents', rateKey: 'acquiring_rate', kind: 'share' },
  { label: 'К перечислению от WB', key: 'for_pay_cents', kind: 'money' },
  { label: 'Логистика', key: 'logistics_to_cents', amountKey: 'logistics_from_cents', kind: 'legs' },
  { label: 'Сумма логистики', key: 'logistics_sum_qty', amountKey: 'logistics_sum_cents', kind: 'pair' },
  { label: 'Осталось после логистики', key: 'after_logistics_cents', kind: 'money' },
  { label: 'Услуга по\nобработке товара', key: 'acceptance_cents', kind: 'money' },
  { label: 'Хранение', key: 'storage_cents', kind: 'money' },
  { label: 'Штраф', key: 'penalty_cents', kind: 'money' },
  { label: 'Себестоимость', key: 'cost_cents', amountKey: 'unit_cost_cents', kind: 'cost' },
  { label: 'Прибыль до\nрекламы', key: 'profit_cents', kind: 'money' },
  { label: 'Рекламный расход со сводки', key: 'ad_summary_cents', kind: 'money' },
  { label: 'Рекламный расход с рекламных кабинетов', key: 'ad_cents', kind: 'money' },
  { label: 'Чистая прибыль', key: 'net_profit_cents', kind: 'money' },
  { label: 'Прибыль на 1 шт', key: 'profit_per_cents', kind: 'money' },
  { label: 'Логистика на 1 шт', key: 'logistics_per_cents', kind: 'money' },
  { label: 'Выкуп, %', key: 'buyout_pct', kind: 'pct' },
]

const TEXT_HEAD: { label: string; key: keyof FinanceSheetRow; show: 'always' | 'size' }[] = [
  { label: 'Артикул', key: 'article', show: 'always' },
  { label: 'Размер', key: 'tech_size', show: 'size' },
  { label: 'Баркод', key: 'barcode', show: 'size' },
]

const compareRows = (left: FinanceSheetRow, right: FinanceSheetRow, key: keyof FinanceSheetRow, numeric: boolean, dir: 'asc' | 'desc') => {
  const a = left[key]
  const b = right[key]
  const empty = (value: unknown) => value == null || value === ''
  if (empty(a) && empty(b)) return 0
  if (empty(a)) return 1
  if (empty(b)) return -1
  const sign = numeric
    ? (BigInt(String(a)) < BigInt(String(b)) ? -1 : BigInt(String(a)) > BigInt(String(b)) ? 1 : 0)
    : String(a).localeCompare(String(b), 'ru')
  return dir === 'asc' ? sign : -sign
}

const hiddenSet = (hidden: string[]) => new Set(hidden)

function CopyChip({ value, copied, tone, label, onCopy }: { value: string; copied: boolean; tone: string; label: string; onCopy: () => void }) {
  return (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onCopy() }}
      title={label}
      aria-label={`${label} ${value}`}
      className={`group inline-flex cursor-copy items-center gap-1 rounded px-1 py-0.5 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-200 ${copied ? 'bg-emerald-100 text-emerald-700' : `${tone} hover:bg-blue-50 hover:text-blue-600`}`}
    >
      <span>{value}</span>
      {copied ? (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="m5 12 4 4L19 6" /></svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="8" y="8" width="11" height="11" rx="2" />
          <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
        </svg>
      )}
    </button>
  )
}

const GroupTable = ({ rows, currency, withSize, hidden, photos }: { rows: FinanceSheetRow[]; currency: string; withSize: boolean; hidden: string[]; photos: Record<string, string> }) => {
  const [sort, setSort] = useState<{ key: keyof FinanceSheetRow; numeric: boolean; dir: 'asc' | 'desc' }>({ key: 'sold_qty', numeric: true, dir: 'desc' })
  const [adSource, setAdSource] = useState<'cabinet' | 'summary'>('cabinet')
  const [copied, setCopied] = useState<string | null>(null)
  const copiedTimer = useRef<number | null>(null)
  const copyValue = (key: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
      setCopied(key)
      copiedTimer.current = window.setTimeout(() => {
        setCopied((current) => current === key ? null : current)
        copiedTimer.current = null
      }, 1600)
    })
  }
  const hide = hiddenSet(hidden)
  const lines = rows.map((row) => {
    const retail = row.retail_cents ?? '0'
    const forPay = BigInt(row.for_pay_cents ?? '0')
    const acquiring = BigInt(row.acquiring_cents ?? '0')
    const compensation = BigInt(row.compensation_cents || '0')
    const commission = (BigInt(retail) - (forPay - compensation) - acquiring).toString()
    const logisticsFrom = BigInt(row.logistics_from_cents ?? '0')
    const logisticsTo = BigInt(row.logistics_to_cents ?? '0')
    const logisticsFromQty = BigInt(row.logistics_from_qty ?? '0')
    const logisticsToQty = BigInt(row.logistics_to_qty ?? '0')
    return {
      ...row,
      acquiring_cents: acquiring.toString(),
      acquiring_rate: shareParts(acquiring.toString(), retail, row.net_qty).rate,
      commission_cents: commission,
      commission_rate: shareParts(commission, retail, row.net_qty).rate,
      logistics_sum_cents: (logisticsFrom + logisticsTo).toString(),
      logistics_sum_qty: (logisticsFromQty + logisticsToQty).toString(),
      logistics_sum_rate: logisticsPercent((logisticsFrom + logisticsTo).toString(), row.sold_amount_cents, row.sold_qty) === 'Не применимо'
        ? null
        : shareOf((logisticsFrom + logisticsTo).toString(), row.sold_amount_cents).rate,
      cost_cents: costOrZero(row),
      unit_cost_cents: unitCostChoice(row).cents,
      profit_cents: profitBeforeAds(row),
      ...(() => {
        const kept = profitBeforeExpenses(row)
        const ad = adSource === 'summary' ? row.ad_summary_cents : row.ad_cents
        const net = kept == null || ad == null || ad === '' ? null : (BigInt(kept) - BigInt(ad)).toString()
        return { net_profit_cents: net, profit_per_cents: pieceProfit(net, row.net_qty) }
      })(),
    }
  })
  const missingCost = rows.filter((row) => row.cost_cents == null || row.cost_cents === '')
  const ordered = [...lines].sort((left, right) => compareRows(left, right, sort.key, sort.numeric, sort.dir))
  const choose = (key: keyof FinanceSheetRow, numeric: boolean) => {
    setSort((current) => current.key === key && current.numeric === numeric
      ? { key, numeric, dir: current.dir === 'desc' ? 'asc' : 'desc' }
      : { key, numeric, dir: 'desc' })
  }
  const mark = (key: keyof FinanceSheetRow) => sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''
  const visibleGroup = GROUP_HEAD.filter((column) => !hide.has(column.key))
  const adMerged = visibleGroup.some((column) => column.key === 'ad_cents') && visibleGroup.some((column) => column.key === 'ad_summary_cents')
  const groupColumns = adMerged ? visibleGroup.filter((column) => column.key !== 'ad_cents') : visibleGroup
  const textColumns = TEXT_HEAD.filter((column) => (column.show === 'always' || withSize) && !hide.has(column.key))
  const firstText = textColumns[0]?.key
  const pin = (key: string, head = false) => key === firstText
    ? `sticky left-0 ${head ? 'top-0 z-30' : 'z-10'} bg-white`
    : ''
  const grid = (first: boolean, head = false) => `border-b border-r border-slate-200 ${head ? 'border-t p-0' : 'px-3'} ${first ? 'border-l' : ''}`
  const pairGrid = (first: boolean) => `border-b border-r border-slate-200 px-2 ${first ? 'border-l' : ''}`
  const net = add(lines, 'net_qty')
  const buyoutLines = lines.filter((row) => logisticsPercent(row.logistics_sum_cents, row.sold_amount_cents, row.sold_qty) !== 'Не применимо')
  const sold = add(lines, 'sold_qty')
  const deliveries = add(lines, 'delivery_qty')
  const buyout = BigInt(deliveries) === 0n ? null : ((BigInt(sold) * 100n) / BigInt(deliveries)).toString()
  const tableRef = useRef<HTMLTableElement>(null)
  const [splitWidths, setSplitWidths] = useState<Record<string, { l: number; r: number }>>({})
  const [costSpan, setCostSpan] = useState(0)
  const measureKey = `${currency}\n${lines.map((row) => [row.nm_id, row.barcode, row.tech_size, row.sold_amount_cents, row.sold_qty, row.return_amount_cents, row.return_qty, row.retail_cents, row.net_qty, row.for_pay_cents, row.acquiring_cents, row.logistics_from_cents, row.logistics_to_cents, row.logistics_from_qty, row.logistics_to_qty, row.ad_summary_cents, row.ad_cents, row.cost_cents, row.unit_cost_cents].join('\t')).join('\n')}`
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    const read = () => {
      const next: Record<string, { l: number; r: number }> = {}
      table.querySelectorAll<HTMLElement>('[data-split]').forEach((el) => {
        const zone = el.closest('tfoot') ? 'foot' : 'row'
        const id = `${zone}:${el.dataset.split}`
        const side = el.dataset.side === 'r' ? 'r' : 'l'
        const box = next[id] ?? { l: 0, r: 0 }
        box[side] = Math.max(box[side], el.scrollWidth + el.offsetWidth - el.clientWidth)
        next[id] = box
      })
      setSplitWidths((prev) => {
        const keys = Object.keys(next)
        if (keys.length === Object.keys(prev).length && keys.every((key) => prev[key]?.l === next[key].l && prev[key]?.r === next[key].r)) return prev
        return next
      })
      let span = 0
      table.querySelectorAll<HTMLElement>('[data-split-box="cost_cents"]').forEach((el) => {
        span = Math.max(span, el.offsetWidth)
      })
      setCostSpan((prev) => prev === span ? prev : span)
    }
    read()
    let cancelled = false
    void document.fonts?.ready.then(() => { if (!cancelled) read() })
    return () => { cancelled = true }
  }, [measureKey])
  const splitBox = (left: string, right: string, id: string, widths?: { l: number; r: number }) => (
    <span data-split-box={id === 'cost_cents' ? 'cost_cents' : undefined} className="mx-auto flex w-max shrink-0 items-stretch rounded border border-slate-200 align-middle tabular-nums">
      <span data-split={id} data-side="l" className="box-border shrink-0 whitespace-nowrap px-1.5 py-0.5 text-center" style={widths && widths.l > 0 ? { width: widths.l } : undefined}>{left}</span>
      <span data-split={id} data-side="r" className="box-border shrink-0 whitespace-nowrap border-l border-slate-200 px-1.5 py-0.5 text-center" style={widths && widths.r > 0 ? { width: widths.r } : undefined}>{right}</span>
    </span>
  )
  const adSort = (key: 'ad_summary_cents' | 'ad_cents', label: string) => {
    const on = sort.key === key
    return (
      <button type="button" aria-label={label} title={label} onClick={() => choose(key, true)} className="inline-flex h-6 w-8 shrink-0 items-center justify-center gap-0.5 rounded border border-slate-200 text-[11px] leading-none text-slate-500">
        {on ? (sort.dir === 'desc' ? '↓' : '↑') : <><span>↑</span><span>↓</span></>}
      </button>
    )
  }
  const sortFace = (label: string, key: keyof FinanceSheetRow) => (
    <span className="inline-flex items-center">
      <span className="whitespace-normal">{label}</span>
      <span className="inline-block w-4 shrink-0 text-center">{sort.key === key ? (sort.dir === 'desc' ? '↓' : '↑') : ''}</span>
    </span>
  )
  const pairBox = (amount: string | null, count: string | null, id: string, widths?: { l: number; r: number }) => splitBox(money(amount, currency), `${qty(count)} шт`, id, widths)
  const logisticsSumBox = (amount: string | null, count: string | null, logistics: string | null, buyout: string | null, pieces: string | null, id: string, widths?: { l: number; r: number }) => (
    <span className="mx-auto flex w-max shrink-0 flex-col items-stretch gap-1">
      {pairBox(amount, count, id, widths)}
      <span className="rounded border border-slate-200 px-1.5 py-0.5 text-center tabular-nums">{logisticsPercent(logistics, buyout, pieces)}</span>
    </span>
  )
  const shareBox = (amount: string | null, base: string | null, pieces: string | null, id: string, widths?: { l: number; r: number }) => splitBox(money(amount, currency), shareParts(amount, base, pieces).percent, id, widths)
  const legsBox = (from: string | null, to: string | null, fromQty: string | null, toQty: string | null, id: string, widths?: { l: number; r: number }) => (
    <span className="mx-auto flex w-max shrink-0 flex-col items-stretch gap-1">
      {splitBox(money(from, currency), money(to, currency), id, widths)}
      {splitBox(`${qty(fromQty)} шт`, `${qty(toQty)} шт`, id, widths)}
    </span>
  )
  const show = (row: FinanceSheetRow, column: (typeof GROUP_HEAD)[number]) => {
    if (column.kind === 'qty') return qty(row[column.key] as string | null)
    if (column.kind === 'pct') return pct(row.buyout_pct)
    if (column.key === 'acceptance_cents') return money(row.acceptance_cents == null || row.acceptance_cents === '' ? '0' : row.acceptance_cents, currency)
    return money(row[column.key] as string | null, currency)
  }
  const showTotal = (column: (typeof GROUP_HEAD)[number]) => {
    if (column.key === 'acceptance_cents') return money(add(lines, 'acceptance_cents'), currency)
    if (column.key === 'storage_cents') return money(addKnown(lines, column.key), currency)
    if (column.kind === 'pct') return pct(buyout)
    if (column.kind === 'qty') return qty(add(lines, column.key))
    if (column.key === 'profit_per_cents') return money(perUnit(addKnown(lines, 'net_profit_cents'), net), currency)
    if (column.key === 'logistics_per_cents') return money(perUnit(add(lines, 'logistics_cents'), net), currency)
    if (column.key === 'cost_cents' || column.key === 'profit_cents' || column.key === 'ad_cents' || column.key === 'ad_summary_cents' || column.key === 'net_profit_cents') {
      return money(addKnown(lines, column.key), currency)
    }
    return money(add(lines, column.key), currency)
  }
  return (
    <div className="mt-3 min-h-0 flex-1 overflow-auto">
      <table ref={tableRef} className="w-max min-w-full border-separate border-spacing-0 text-left text-sm">
        <thead className="sticky top-0 z-20 bg-white text-slate-500">
          <tr>
            {TEXT_HEAD.filter((column) => (column.show === 'always' || withSize) && !hide.has(column.key)).length === 0 && <th className={`bg-white py-2 ${grid(true, true)}`} />}
            {textColumns.map((column, index) => (
              <th key={column.label} className={`bg-white font-medium ${grid(index === 0, true)} ${pin(column.key, true)}`}>
                <button type="button" className="block w-full px-3 py-2 text-center font-medium" onClick={() => choose(column.key, false)}>{column.label}{mark(column.key)}</button>
              </th>
            ))}
            {groupColumns.map((column, index) => (
              <th key={column.label} className={`sticky top-0 z-20 w-px bg-white text-center font-medium ${grid(textColumns.length === 0 && index === 0, true)}`}>
                {column.kind === 'cost' && column.amountKey ? (
                  <div className="flex w-full min-w-0 flex-col items-center gap-1 px-3 py-2">
                    <span className="w-full whitespace-normal text-center">{column.label}</span>
                    <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200">
                      <button type="button" className="min-w-0 whitespace-normal px-1.5 py-0.5 font-medium" onClick={() => choose('cost_cents', true)}>{sortFace('Сумма', 'cost_cents')}</button>
                      <button type="button" className="min-w-0 whitespace-normal border-l border-slate-200 px-1.5 py-0.5 font-medium" onClick={() => choose('unit_cost_cents', true)}>{sortFace('Единица', 'unit_cost_cents')}</button>
                    </span>
                  </div>
                ) : column.kind === 'pair' && column.amountKey ? (
                  <div className="relative flex w-full min-w-0 flex-col items-center gap-1 px-3 py-2">
                    <span className="flex w-full items-center justify-center whitespace-normal text-center">
                      {column.key === 'net_qty' || column.key === 'logistics_sum_qty' ? (
                        <span className="inline-flex items-center gap-1">
                          <span>{column.label}</span>
                          <InfoMark active>
                            {column.key === 'net_qty' ? <>Формула:<br />Выкуп - Возврат = Итого продаж</> : <>Формула:<br />Сумма логистики / Выкуп = %</>}
                          </InfoMark>
                        </span>
                      ) : column.label}
                    </span>
                    <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200">
                      <button type="button" className="min-w-0 whitespace-normal px-1.5 py-0.5 font-medium" onClick={() => choose(column.amountKey!, true)}>{sortFace('Сумма', column.amountKey!)}</button>
                      <button type="button" className="min-w-0 whitespace-normal border-l border-slate-200 px-1.5 py-0.5 font-medium" onClick={() => choose(column.key, true)}>{sortFace('шт', column.key)}</button>
                    </span>
                    {column.key === 'logistics_sum_qty' && (
                      <button type="button" className="rounded border border-slate-200 px-1.5 py-0.5 font-medium" onClick={() => choose('logistics_sum_rate', true)}>{sortFace('%', 'logistics_sum_rate')}</button>
                    )}
                  </div>
                ) : column.kind === 'legs' && column.amountKey ? (
                  <div className="flex w-full min-w-0 flex-col items-center gap-1 px-3 py-2">
                    <span className="w-full whitespace-normal text-center">{column.label}</span>
                    <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200">
                      <button type="button" className="min-w-0 whitespace-normal px-1.5 py-0.5 font-medium" onClick={() => choose(column.amountKey!, true)}>{sortFace('От клиента', column.amountKey!)}</button>
                      <button type="button" className="min-w-0 whitespace-normal border-l border-slate-200 px-1.5 py-0.5 font-medium" onClick={() => choose(column.key, true)}>{sortFace('До клиента', column.key)}</button>
                    </span>
                  </div>
                ) : column.kind === 'share' && column.rateKey ? (
                  <div className="flex w-full min-w-0 flex-col items-center gap-1 px-3 py-2">
                    <span className="w-full whitespace-normal text-center">{column.label}</span>
                    <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200">
                      <button type="button" className="min-w-0 whitespace-normal px-1.5 py-0.5 font-medium" onClick={() => choose(column.key, true)}>{sortFace('Сумма', column.key)}</button>
                      <button type="button" className="min-w-0 whitespace-normal border-l border-slate-200 px-1.5 py-0.5 font-medium" onClick={() => choose(column.rateKey!, true)}>{sortFace('%', column.rateKey!)}</button>
                    </span>
                  </div>
                ) : column.key === 'ad_summary_cents' && adMerged ? (
                  <div className="flex w-full min-w-0 flex-col items-center gap-1 px-3 py-2">
                    <span className="w-full whitespace-normal text-center">Рекламный расход</span>
                    <span className="inline-flex max-w-full items-center gap-1">
                      {adSort('ad_summary_cents', 'Сортировать сводку')}
                      <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200">
                        <button type="button" className={`min-w-0 whitespace-normal px-1.5 py-0.5 font-medium ${adSource === 'summary' ? 'bg-slate-100' : ''}`} onClick={() => setAdSource('summary')}>Сводка</button>
                        <button type="button" className={`min-w-0 whitespace-normal border-l border-slate-200 px-1.5 py-0.5 font-medium ${adSource === 'cabinet' ? 'bg-slate-100' : ''}`} onClick={() => setAdSource('cabinet')}>Кабинеты</button>
                      </span>
                      {adSort('ad_cents', 'Сортировать кабинеты')}
                    </span>
                  </div>
                ) : column.key === 'profit_cents' ? (
                  <div className="flex w-full min-w-0 flex-col items-center px-3 py-2">
                    <button type="button" className="font-medium" onClick={() => choose(column.key, true)}>Прибыль до</button>
                    <span className="inline-flex items-center gap-1">
                      <button type="button" className="font-medium" onClick={() => choose(column.key, true)}>рекламы{mark(column.key)}</button>
                      {missingCost.length > 0 && <MissingCostInfo rows={missingCost} barcode={withSize} />}
                    </span>
                  </div>
                ) : (
                  <button type="button" className="block w-full min-w-0 whitespace-pre-line px-3 py-2 text-center font-medium" onClick={() => choose(column.key, true)}>{column.label}{mark(column.key)}</button>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.map((row) => {
            const compensation = compensationText(row, currency)
            return (
            <tr key={`${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}`} className="text-slate-700">
              {!hide.has('article') && (
                <td className={`py-1.5 ${grid(true)} ${pin('article')}`}>
                  <div className="flex items-center gap-2">
                    <PhotoThumb url={photos[row.nm_id ?? ''] ?? null} className="h-[60px] w-[45px] shrink-0 rounded-md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        {row.nm_id && (
                          <CopyChip
                            value={row.nm_id}
                            copied={copied === `${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}:wb`}
                            tone="text-slate-400"
                            label="Скопировать артикул WB"
                            onCopy={() => copyValue(`${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}:wb`, row.nm_id ?? '')}
                          />
                        )}
                        {row.article && row.article !== row.nm_id && row.article !== row.title && (
                          <CopyChip
                            value={row.article}
                            copied={copied === `${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}:seller`}
                            tone="text-slate-500"
                            label="Скопировать артикул продавца"
                            onCopy={() => copyValue(`${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}:seller`, row.article ?? '')}
                          />
                        )}
                      </div>
                      {row.title && row.title !== row.article && <div className="max-w-[180px] truncate text-xs text-slate-400">{row.title}</div>}
                    </div>
                  </div>
                </td>
              )}
              {withSize && !hide.has('tech_size') && <td className={`py-1.5 text-center ${grid(!hide.has('article') ? false : true)} ${pin('tech_size')}`}><div className="flex justify-center">{rowGap(row) === 'storage' ? <GapNote gap="storage" /> : (row.tech_size || '—')}</div></td>}
              {withSize && !hide.has('barcode') && <td className={`py-1.5 text-center ${grid(hide.has('article') && hide.has('tech_size'))} ${pin('barcode')}`}><div className="flex justify-center">{row.barcode || (rowGap(row) === 'storage' ? <GapNote gap="storage" /> : '—')}</div></td>}
              {groupColumns.map((column, index) => {
                const split = Boolean((column.kind === 'pair' || column.kind === 'legs' || column.kind === 'cost') && column.amountKey) || column.kind === 'share' || (column.key === 'ad_summary_cents' && adMerged)
                const cellClass = `py-1.5 text-center whitespace-nowrap ${split ? pairGrid(textColumns.length === 0 && index === 0) : grid(textColumns.length === 0 && index === 0)}`
                const gap = rowGap(row)
                if (gap && !gapKeepsValue(gap, column.key) && !(column.key === 'acceptance_cents' && rowMoney(row.acceptance_cents) !== 0n)) {
                  return <td key={column.key} className={cellClass}><div className="flex justify-center"><GapNote gap={gap} /></div></td>
                }
                const info = compensation && (column.key === 'net_qty' || column.key === 'commission_cents') ? <CompensationInfo row={row} currency={currency} /> : null
                const notes = netSaleNotes(row)
                const note = column.key === 'commission_cents' ? notes.commission : column.key === 'acquiring_cents' ? notes.acquiring : column.key === 'for_pay_cents' ? notes.forPay : ''
                const netInfo = note ? <SheetInfo text={note} /> : null
                if (column.kind === 'cost' && column.amountKey) {
                  const choice = unitCostChoice(row)
                  return <td key={column.key} className={cellClass}><div className="flex items-center justify-center gap-1">{splitBox(money(row.cost_cents, currency), money(choice.cents, currency), column.key, splitWidths[`row:${column.key}`])}{choice.several ? <UnitCostInfo lines={choice.lines} /> : null}</div></td>
                }
                if (column.kind === 'pair' && column.amountKey) {
                  const pair = column.key === 'logistics_sum_qty'
                    ? logisticsSumBox(row[column.amountKey] as string | null, row[column.key] as string | null, row.logistics_sum_cents ?? null, row.sold_amount_cents ?? null, row.sold_qty ?? null, column.key, splitWidths[`row:${column.key}`])
                    : pairBox(row[column.amountKey] as string | null, row[column.key] as string | null, column.key, splitWidths[`row:${column.key}`])
                  const logisticsInfo = column.key === 'logistics_sum_qty' && logisticsPercent(row.logistics_sum_cents ?? null, row.sold_amount_cents ?? null, row.sold_qty ?? null) === 'Не применимо'
                    ? <SheetInfo text={LOGISTICS_PERCENT_NOTE} />
                    : null
                  return <td key={column.key} className={cellClass}><div className="flex items-center justify-center gap-1">{pair}{info}{logisticsInfo}</div></td>
                }
                if (column.kind === 'legs' && column.amountKey) {
                  return <td key={column.key} className={cellClass}><div className="flex justify-center">{legsBox(row[column.amountKey] as string | null, row[column.key] as string | null, row.logistics_from_qty ?? null, row.logistics_to_qty ?? null, column.key, splitWidths[`row:${column.key}`])}</div></td>
                }
                if (column.kind === 'share') {
                  return <td key={column.key} className={cellClass}><div className="flex items-center justify-center gap-1">{shareBox(row[column.key] as string | null, row.retail_cents ?? null, row.net_qty ?? null, column.key, splitWidths[`row:${column.key}`])}{info}{netInfo}</div></td>
                }
                if (column.key === 'ad_summary_cents' && adMerged) {
                  return <td key={column.key} className={cellClass}><div className="flex justify-center">{splitBox(money(row.ad_summary_cents, currency), money(row.ad_cents, currency), 'ad_summary_cents', splitWidths['row:ad_summary_cents'])}</div></td>
                }
                const penaltyInfo = column.key === 'penalty_cents' && rowMoney(row.penalty_cents) !== 0n ? <PenaltyInfo row={row} currency={currency} /> : null
                return <td key={column.key} className={cellClass}><div className="flex items-center justify-center gap-1">{show(row, column)}{netInfo}{penaltyInfo}</div></td>
              })}
            </tr>
            )
          })}
        </tbody>
        <tfoot className="sticky bottom-0 z-20 bg-white font-medium text-slate-900">
          <tr>
            {(() => {
              const lead = [
                !hide.has('article') ? 'article' : '',
                withSize && !hide.has('tech_size') ? 'size' : '',
                withSize && !hide.has('barcode') ? 'barcode' : '',
              ].filter(Boolean)
              const cells = lead.length ? lead : ['total']
              return cells.map((id, index) => (
                <td key={id} className={`bg-white py-1.5 border-t ${id === 'article' ? '' : 'text-center'} ${grid(index === 0)} ${index === 0 && firstText ? pin(firstText) : ''}`}>
                  {id === 'article' ? (index === 0 ? 'Итого' : '') : <div className="flex justify-center">{index === 0 ? 'Итого' : ''}</div>}
                </td>
              ))
            })()}
            {groupColumns.map((column, index) => (
              column.kind === 'cost' ? (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${pairGrid(textColumns.length === 0 && index === 0)}`}><div className="flex justify-center"><span className="box-border inline-flex w-max shrink-0 items-center justify-center rounded border border-slate-200 px-1.5 py-0.5 text-center tabular-nums" style={costSpan > 0 ? { minWidth: costSpan } : undefined}>{money(add(lines, 'cost_cents'), currency)}</span></div></td>
              ) : column.kind === 'pair' && column.amountKey ? (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${pairGrid(textColumns.length === 0 && index === 0)}`}><div className="flex items-center justify-center gap-1">{column.key === 'logistics_sum_qty' ? logisticsSumBox(add(lines, column.amountKey), add(lines, column.key), add(buyoutLines, 'logistics_sum_cents'), add(buyoutLines, 'sold_amount_cents'), add(buyoutLines, 'sold_qty'), column.key, splitWidths[`foot:${column.key}`]) : pairBox(add(lines, column.amountKey), add(lines, column.key), column.key, splitWidths[`foot:${column.key}`])}{column.key === 'logistics_sum_qty' && logisticsPercent(add(buyoutLines, 'logistics_sum_cents'), add(buyoutLines, 'sold_amount_cents'), add(buyoutLines, 'sold_qty')) === 'Не применимо' ? <SheetInfo text={LOGISTICS_PERCENT_NOTE} /> : null}</div></td>
              ) : column.kind === 'legs' && column.amountKey ? (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${pairGrid(textColumns.length === 0 && index === 0)}`}><div className="flex justify-center">{legsBox(add(lines, column.amountKey), add(lines, column.key), add(lines, 'logistics_from_qty'), add(lines, 'logistics_to_qty'), column.key, splitWidths[`foot:${column.key}`])}</div></td>
              ) : column.kind === 'share' ? (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${pairGrid(textColumns.length === 0 && index === 0)}`}><div className="flex justify-center">{shareBox(add(lines, column.key), add(lines, 'retail_cents'), net, column.key, splitWidths[`foot:${column.key}`])}</div></td>
              ) : column.key === 'ad_summary_cents' && adMerged ? (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${pairGrid(textColumns.length === 0 && index === 0)}`}><div className="flex justify-center">{splitBox(money(addKnown(lines, 'ad_summary_cents'), currency), money(addKnown(lines, 'ad_cents'), currency), 'ad_summary_cents', splitWidths['foot:ad_summary_cents'])}</div></td>
              ) : (
                <td key={column.key} className={`bg-white py-1.5 text-center whitespace-nowrap border-t ${grid(textColumns.length === 0 && index === 0)}`}><div className="flex justify-center">{showTotal(column)}</div></td>
              )
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

const rawText = (value: unknown) => value == null || value === '' ? '—' : String(value)
const rawDate = (value: unknown) => value == null || value === '' ? '—' : String(value).slice(0, 10)
const rawQty = (value: unknown) => value == null || value === '' ? '0' : String(value)
const rawBool = (value: unknown) => value === true || value === 'true' ? 'Да' : value === false || value === 'false' ? 'Нет' : '—'
const rawSupply = (value: unknown) => value == null || value === '' || value === 0 || value === '0' ? '—' : String(value)
const rawMoney = (value: unknown, currency: string) => {
  if (value == null || value === '') return money('0', currency)
  const normalized = String(value).replace(/\s/g, '').replace(',', '.')
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return String(value)
  const negative = normalized.startsWith('-')
  const [whole, fraction = ''] = normalized.replace('-', '').split('.')
  const cents = (fraction + '00').slice(0, 2)
  return money(`${negative ? '-' : ''}${whole}${cents}`, currency)
}

const DETAIL_COLUMNS: { id: string; label: string; kind: 'text' | 'money' | 'date' | 'qty' | 'bool' | 'supply' }[] = [
  { id: 'rrdId', label: '№ строки', kind: 'text' },
  { id: 'giId', label: 'Номер поставки', kind: 'supply' },
  { id: 'subjectName', label: 'Предмет', kind: 'text' },
  { id: 'nmId', label: 'Артикул WB', kind: 'text' },
  { id: 'brandName', label: 'Бренд', kind: 'text' },
  { id: 'vendorCode', label: 'Артикул продавца', kind: 'text' },
  { id: 'title', label: 'Название', kind: 'text' },
  { id: 'techSize', label: 'Размер', kind: 'text' },
  { id: 'sku', label: 'Баркод', kind: 'text' },
  { id: 'docTypeName', label: 'Тип документа', kind: 'text' },
  { id: 'quantity', label: 'Кол-во', kind: 'qty' },
  { id: 'retailPrice', label: 'Цена розничная', kind: 'money' },
  { id: 'retailAmount', label: 'Реализовал WB', kind: 'money' },
  { id: 'salePercent', label: 'Скидка, %', kind: 'qty' },
  { id: 'commissionPercent', label: 'кВВ, %', kind: 'qty' },
  { id: 'officeName', label: 'Склад', kind: 'text' },
  { id: 'sellerOperName', label: 'Обоснование', kind: 'text' },
  { id: 'orderDt', label: 'Дата заказа', kind: 'date' },
  { id: 'saleDt', label: 'Дата продажи', kind: 'date' },
  { id: 'rrDate', label: 'Дата операции', kind: 'date' },
  { id: 'shkId', label: 'Штрихкод', kind: 'text' },
  { id: 'retailPriceWithDisc', label: 'Цена со скидкой', kind: 'money' },
  { id: 'deliveryAmount', label: 'Кол-во доставок', kind: 'qty' },
  { id: 'returnAmount', label: 'Кол-во возврата', kind: 'qty' },
  { id: 'deliveryService', label: 'Доставка', kind: 'money' },
  { id: 'giBoxTypeName', label: 'Тип коробов', kind: 'text' },
  { id: 'productDiscountForReport', label: 'Итоговая скидка, %', kind: 'qty' },
  { id: 'sellerPromo', label: 'Промокод, %', kind: 'qty' },
  { id: 'spp', label: 'Скидки платформы, %', kind: 'qty' },
  { id: 'kvwBase', label: 'кВВ без НДС, базовый %', kind: 'qty' },
  { id: 'kvw', label: 'кВВ без НДС, %', kind: 'qty' },
  { id: 'supRatingUp', label: 'Снижение кВВ за рейтинг, %', kind: 'qty' },
  { id: 'isKgvpV2', label: 'Снижение кВВ за акцию, %', kind: 'qty' },
  { id: 'ppvzSalesCommission', label: 'Вознаграждение с продаж', kind: 'money' },
  { id: 'forPay', label: 'К перечислению', kind: 'money' },
  { id: 'ppvzReward', label: 'Возмещение ПВЗ', kind: 'money' },
  { id: 'acquiringFee', label: 'Эквайринг', kind: 'money' },
  { id: 'acquiringPercent', label: 'Эквайринг, %', kind: 'qty' },
  { id: 'paymentProcessing', label: 'Тип платежа', kind: 'text' },
  { id: 'acquiringBank', label: 'Банк-эквайер', kind: 'text' },
  { id: 'vw', label: 'Вознаграждение WB', kind: 'money' },
  { id: 'vwNds', label: 'НДС с вознаграждения WB', kind: 'money' },
  { id: 'ppvzOfficeName', label: 'Офис доставки', kind: 'text' },
  { id: 'ppvzOfficeId', label: 'ID офиса доставки', kind: 'text' },
  { id: 'ppvzSupplierName', label: 'Партнёр', kind: 'text' },
  { id: 'ppvzSupplierInn', label: 'ИНН партнёра', kind: 'text' },
  { id: 'declarationNumber', label: 'Таможенная декларация', kind: 'text' },
  { id: 'bonusTypeName', label: 'Вид логистики или штрафа', kind: 'text' },
  { id: 'stickerId', label: 'Стикер', kind: 'text' },
  { id: 'country', label: 'Страна', kind: 'text' },
  { id: 'srvDbs', label: 'Платная доставка', kind: 'bool' },
  { id: 'penalty', label: 'Штрафы', kind: 'money' },
  { id: 'additionalPayment', label: 'Корректировка ВВ', kind: 'money' },
  { id: 'rebillLogisticCost', label: 'Возмещение перевозки', kind: 'money' },
  { id: 'rebillLogisticOrg', label: 'Организатор перевозки', kind: 'text' },
  { id: 'paidStorage', label: 'Хранение', kind: 'money' },
  { id: 'deduction', label: 'Удержания', kind: 'money' },
  { id: 'paidAcceptance', label: 'Приёмка', kind: 'money' },
  { id: 'orderId', label: 'ID сборочного задания', kind: 'text' },
  { id: 'kiz', label: 'Код маркировки', kind: 'text' },
  { id: 'isB2b', label: 'B2B', kind: 'bool' },
  { id: 'trbxId', label: 'ID короба', kind: 'text' },
  { id: 'installmentCofinancingAmount', label: 'Софинансирование', kind: 'money' },
  { id: 'wibesDiscountPercent', label: 'Скидка Wibes, %', kind: 'qty' },
  { id: 'cashbackAmount', label: 'Баллы лояльности', kind: 'money' },
  { id: 'cashbackDiscount', label: 'Компенсация лояльности', kind: 'money' },
  { id: 'cashbackCommissionChange', label: 'Плата за лояльность', kind: 'money' },
  { id: 'paymentSchedule', label: 'Срок перечисления', kind: 'text' },
  { id: 'deliveryMethod', label: 'Способ продажи', kind: 'text' },
  { id: 'sellerPromoId', label: 'ID акции продавца', kind: 'text' },
  { id: 'sellerPromoDiscount', label: 'Скидка акции, %', kind: 'qty' },
  { id: 'loyaltyId', label: 'ID скидки лояльности', kind: 'text' },
  { id: 'loyaltyDiscount', label: 'Скидка лояльности, %', kind: 'qty' },
  { id: 'uuidPromocode', label: 'ID промокода', kind: 'text' },
  { id: 'salePricePromocodeDiscountPrc', label: 'Скидка промокода, %', kind: 'qty' },
  { id: 'articleSubstitution', label: 'Подменный артикул', kind: 'text' },
  { id: 'salePriceAffiliatedDiscountPrc', label: 'Скидка подменного артикула, %', kind: 'qty' },
  { id: 'agencyVat', label: 'Агентский НДС, %', kind: 'qty' },
  { id: 'salePriceWholesaleDiscountPrc', label: 'Оптовая скидка, %', kind: 'qty' },
  { id: 'b2bCustomerTin', label: 'ИНН B2B-покупателя', kind: 'text' },
  { id: 'paidWithSocialCertificate', label: 'Социальный сертификат', kind: 'bool' },
  { id: 'warehouseLogisticsCoeff', label: 'Коэффициент доставки', kind: 'qty' },
  { id: 'buyerTaxRegistrationReasonCode', label: 'КПП B2B-покупателя', kind: 'text' },
  { id: 'utdUcdNumber', label: 'Номер УПД или УКД', kind: 'text' },
  { id: 'utdUcdDate', label: 'Дата УПД или УКД', kind: 'date' },
  { id: 'orderUid', label: 'ID корзины', kind: 'text' },
  { id: 'srid', label: 'ID заказа', kind: 'text' },
  { id: 'dlvPrc', label: 'Коэффициент склада', kind: 'qty' },
  { id: 'fixTariffDateFrom', label: 'Фиксация тарифа с', kind: 'date' },
  { id: 'fixTariffDateTo', label: 'Фиксация тарифа по', kind: 'date' },
]

export const reportCellText = (row: FinanceSheetRow, columnId: string, currency: string) => {
  if (columnId === 'article') return row.nm_id || row.article || '—'
  const gap = rowGap(row)
  if (columnId === 'tech_size') return gap === 'storage' ? gapLines(gap).join(' ') : (row.tech_size || '—')
  if (columnId === 'barcode') return row.barcode || (gap === 'storage' ? gapLines(gap).join(' ') : '—')
  const detail = DETAIL_COLUMNS.find((column) => column.id === columnId)
  if (detail) return detailCell(row, detail, currency)
  const group = GROUP_HEAD.find((column) => column.key === columnId)
  if (!group) return rawText((row as Record<string, unknown>)[columnId])
  if (gap && !gapKeepsValue(gap, group.key) && !(group.key === 'acceptance_cents' && rowMoney(row.acceptance_cents) !== 0n)) return gapLines(gap).join(' ')
  if (group.kind === 'pair' && group.amountKey) {
    const logisticsSum = row.logistics_sum_cents ?? (BigInt(row.logistics_from_cents ?? '0') + BigInt(row.logistics_to_cents ?? '0')).toString()
    const logisticsQty = row.logistics_sum_qty ?? (BigInt(row.logistics_from_qty ?? '0') + BigInt(row.logistics_to_qty ?? '0')).toString()
    const amount = group.key === 'logistics_sum_qty' ? logisticsSum : row[group.amountKey] as string | null
    const count = group.key === 'logistics_sum_qty' ? logisticsQty : row[group.key] as string | null
    const pair = `${money(amount, currency)} · ${qty(count)} шт`
    return group.key === 'logistics_sum_qty' ? `${pair} · ${logisticsPercent(logisticsSum, row.sold_amount_cents ?? null, row.sold_qty ?? null)}` : pair
  }
  if (group.kind === 'legs' && group.amountKey) return `${money(row[group.amountKey] as string | null, currency)} · ${money(row[group.key] as string | null, currency)}`
  if (group.kind === 'pct') return pct(row.buyout_pct)
  if (group.kind === 'qty') return qty(row[group.key] as string | null)
  if (group.key === 'acceptance_cents') return money(row.acceptance_cents == null || row.acceptance_cents === '' ? '0' : row.acceptance_cents, currency)
  if (group.key === 'cost_cents') return `${money(costOrZero(row), currency)} · ${money(unitCostChoice(row).cents, currency)}`
  if (group.key === 'profit_cents') return money(profitBeforeAds(row), currency)
  return money(row[group.key] as string | null, currency)
}

const detailCell = (row: FinanceSheetRow, column: (typeof DETAIL_COLUMNS)[number], currency: string) => {
  const value = (row as Record<string, unknown>)[column.id]
  if (column.kind === 'money') return rawMoney(value, currency)
  if (column.kind === 'date') return rawDate(value)
  if (column.kind === 'qty') return rawQty(value)
  if (column.kind === 'bool') return rawBool(value)
  if (column.kind === 'supply') return rawSupply(value)
  return rawText(value)
}

const DetailTable = ({ rows, currency, hidden }: { rows: FinanceSheetRow[]; currency: string; hidden: string[] }) => {
  const columns = DETAIL_COLUMNS.filter((column) => !hidden.includes(column.id))
  return (
    <div className="mt-3 min-h-0 flex-1 overflow-auto">
      <table className="w-full min-w-[1400px] border-separate border-spacing-0 text-left text-sm">
        <thead className="sticky top-0 z-20 bg-white text-slate-500">
          <tr>
            {columns.map((column, index) => (
              <th key={column.id} className={`sticky top-0 z-20 bg-white py-2 font-medium whitespace-nowrap border-t border-b border-r border-slate-200 px-3 ${index === 0 ? 'border-l' : ''}`}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.nm_id}-${row.barcode}-${row.sale_dt}-${index}`} className="text-slate-700">
              {columns.map((column, columnIndex) => (
                <td key={column.id} className={`border-b border-r border-slate-200 px-3 py-1.5 ${columnIndex === 0 ? 'border-l' : ''} ${column.id === 'title' ? 'max-w-[220px] truncate' : 'whitespace-nowrap'}`}>{detailCell(row, column, currency)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export const REPORT_COLUMN_GROUPS: { id: FinanceSheetKind; label: string; columns: { id: string; label: string }[] }[] = [
  {
    id: 'article',
    label: 'По артикулам',
    columns: [
      ...TEXT_HEAD.filter((column) => column.show === 'always').map((column) => ({ id: column.key, label: column.label })),
      ...GROUP_HEAD.map((column) => ({ id: column.key, label: column.label.replace('\n', ' ') })),
    ],
  },
  {
    id: 'barcode',
    label: 'По баркодам',
    columns: [
      ...TEXT_HEAD.map((column) => ({ id: column.key, label: column.label })),
      ...GROUP_HEAD.map((column) => ({ id: column.key, label: column.label.replace('\n', ' ') })),
    ],
  },
  {
    id: 'detail',
    label: 'Детальный',
    columns: DETAIL_COLUMNS.map((column) => ({ id: column.id, label: column.label })),
  },
]

const pieceProfit = (netProfit: string | null, netQty: string | null | undefined) => {
  if (netProfit == null || netQty == null || netQty === '' || netQty === '0') return null
  return (BigInt(netProfit) / BigInt(netQty)).toString()
}

const shareByNm = (rows: FinanceSheetRow[], kind: FinanceSheetKind, byNm: Record<string, string> | null) => {
  if (byNm == null) return rows.map(() => null as string | null)
  if (kind === 'article') return rows.map((row) => byNm[row.nm_id ?? ''] ?? '0')
  const groups = new Map<string, number[]>()
  rows.forEach((row, index) => {
    const id = row.nm_id ?? ''
    groups.set(id, [...(groups.get(id) ?? []), index])
  })
  const shares = rows.map(() => '0')
  groups.forEach((list, id) => {
    const total = BigInt(byNm[id] ?? '0')
    const weights = list.map((index) => BigInt(rows[index].net_qty ?? '0'))
    const weightSum = weights.reduce((sum, weight) => sum + weight, 0n)
    let used = 0n
    list.forEach((index, position) => {
      const ad = position === list.length - 1
        ? total - used
        : weightSum === 0n ? (position === 0 ? total : 0n) : total * weights[position] / weightSum
      used += ad
      shares[index] = ad.toString()
    })
  })
  return shares
}

type RowGap = 'storage' | 'logistics' | 'both' | 'penalty'

const rowMoney = (value?: string | null) => {
  try { return BigInt(value || '0') } catch { return 0n }
}

const rowGap = (row: FinanceSheetRow): RowGap | null => {
  const sale = rowMoney(row.sold_qty) !== 0n || rowMoney(row.sold_amount_cents) !== 0n
  const returned = rowMoney(row.return_qty) !== 0n || rowMoney(row.return_amount_cents) !== 0n
  const other = rowMoney(row.compensation_qty) !== 0n
    || rowMoney(row.compensation_cents) !== 0n
    || rowMoney(row.for_pay_cents) !== 0n
    || rowMoney(row.ad_cents) !== 0n
    || rowMoney(row.ad_summary_cents) !== 0n
    || rowMoney(row.cost_cents) !== 0n
  if (sale || returned || other) return null
  const logistics = rowMoney(row.logistics_cents) !== 0n
    || rowMoney(row.logistics_from_cents) !== 0n
    || rowMoney(row.logistics_to_cents) !== 0n
    || rowMoney(row.logistics_from_qty) !== 0n
    || rowMoney(row.logistics_to_qty) !== 0n
  const storage = row.storage_only === true || rowMoney(row.storage_cents) !== 0n
  const penalty = rowMoney(row.penalty_cents) !== 0n
  if (penalty && !logistics && !storage) return 'penalty'
  if (penalty) return null
  if (row.storage_only) return 'storage'
  if (storage && logistics) return 'both'
  if (logistics) return 'logistics'
  return null
}

const gapKeepsValue = (gap: RowGap, columnKey: string) => {
  if (gap === 'penalty') return columnKey === 'penalty_cents'
  if (columnKey === 'storage_cents') return gap !== 'logistics'
  if (columnKey === 'logistics_to_cents' || columnKey === 'logistics_sum_qty') return gap === 'logistics' || gap === 'both'
  return false
}

const gapLines = (gap: RowGap) => gap === 'both'
  ? ['Данные только за:', 'Логистику и хранение']
  : gap === 'logistics'
    ? ['Данные только за:', 'Логистику']
    : gap === 'penalty'
      ? ['Данные только за:', 'штраф']
      : ['Товара нет в отчёте', 'Данные только за хранение']

const GapNote = ({ gap }: { gap: RowGap }) => (
  <div className="mx-auto w-max text-center text-xs leading-4">
    {gapLines(gap).map((line) => <div key={line} className="whitespace-nowrap">{line}</div>)}
  </div>
)

const rowCents = (value?: string | null) => {
  try { return BigInt(value || '0') } catch { return 0n }
}

const netSaleNotes = (row: FinanceSheetRow) => {
  if (rowCents(row.net_qty) > 0n) return { commission: '', acquiring: '', forPay: '' }
  const acquiring = rowCents(row.acquiring_cents)
  const pay = rowCents(row.for_pay_cents)
  const commission = rowCents(row.commission_cents)
  return {
    commission: [
      'Кол-во «Итого продаж» ноль или меньше нуля.',
      'Процент — 0.',
      commission < 0n ? 'Комиссия с возвратов вернулась больше, чем с продаж.' : '',
      commission > 0n ? 'Комиссия с возвратов вернулась меньше, чем с продаж.' : '',
    ].filter(Boolean).join('\n'),
    acquiring: [
      'Кол-во «Итого продаж» ноль или меньше нуля.',
      'Процент — 0.',
      acquiring < 0n ? 'Плата за эквайринг с возвратов вернулась больше, чем с продаж.' : '',
      acquiring > 0n ? 'Плата за эквайринг с возвратов вернулась меньше, чем с продаж.' : '',
    ].filter(Boolean).join('\n'),
    forPay: pay > 0n
      ? [
          'С продаж WB начислил больше, чем забрал с возвратов.',
          'Эта разница и есть к перечислению.',
        ].join('\n')
      : pay < 0n
        ? 'С возвратов WB забрал больше, чем начислил с продаж.'
        : '',
  }
}

const compensationText = (row: FinanceSheetRow, currency: string) => {
  let pieces = 0n
  let cents = 0n
  try {
    pieces = BigInt(row.compensation_qty || '0')
    cents = BigInt(row.compensation_cents || '0')
  } catch {
    return ''
  }
  if (pieces === 0n && cents === 0n) return ''
  return [
    'Добровольная компенсация при возврате:',
    `${qty(pieces.toString())} шт, ${money(cents.toString(), currency)}`,
    '',
    'В кол-во «Итого продаж» они входят,',
    'в сумму продаж нет.',
    '',
    'Деньги входят в «К перечислению».',
  ].join('\n')
}

const placeCompensation = (icon: DOMRect, width: number, height: number) => {
  const margin = 8
  const gap = 8
  let left = icon.left
  let top = icon.bottom + gap
  if (left + width > window.innerWidth - margin) left = icon.right - width
  if (left < margin) left = margin
  if (left + width > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - margin - width)
  if (top + height > window.innerHeight - margin) top = icon.top - gap - height
  if (top < margin) top = margin
  if (top + height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin - height)
  return { left, top }
}

const SheetInfo = ({ text }: { text: string }) => {
  const anchor = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const icon = anchor.current?.getBoundingClientRect()
      const tip = pop.current
      if (!icon || !tip) return
      const next = placeCompensation(icon, tip.offsetWidth, tip.offsetHeight)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, text])
  return (
    <span
      ref={anchor}
      className="inline-flex shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      <span className="flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-slate-800 font-serif text-[11px] italic leading-none text-white">i</span>
      {open && createPortal(
        <div
          ref={pop}
          className="pointer-events-none fixed z-[20000] w-max max-h-[calc(100vh-16px)] overflow-hidden rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-lg"
          style={{ left: box?.left ?? 0, top: box?.top ?? 0, visibility: box ? 'visible' : 'hidden' }}
        >
          {text.split('\n').map((line, index) => <span key={index} className="block whitespace-nowrap">{line}</span>)}
        </div>,
        document.body,
      )}
    </span>
  )
}

const CompensationInfo = ({ row, currency }: { row: FinanceSheetRow; currency: string }) => {
  const text = compensationText(row, currency)
  const lines = Array.isArray(row.compensation_lines) ? row.compensation_lines : []
  const anchor = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const icon = anchor.current?.getBoundingClientRect()
      const tip = pop.current
      if (!icon || !tip) return
      const next = placeCompensation(icon, tip.offsetWidth, tip.offsetHeight)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, text, lines.length])
  return (
    <span
      ref={anchor}
      className="inline-flex shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      <span className="flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-slate-800 font-serif text-[11px] italic leading-none text-white">i</span>
      {open && createPortal(
        <div
          ref={pop}
          className="pointer-events-none fixed z-[20000] w-max max-h-[calc(100vh-16px)] overflow-hidden rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-lg"
          style={{ left: box?.left ?? 0, top: box?.top ?? 0, visibility: box ? 'visible' : 'hidden' }}
        >
          {text.split('\n').map((line, index) => <span key={index} className="block whitespace-nowrap">{line || '\u00a0'}</span>)}
          {lines.length > 0 && (
            <div className="mt-2">
              <div className="whitespace-nowrap">Сумма добровольной компенсации: {money(row.compensation_cents, currency)}</div>
              <table className="mt-1 w-full min-w-36 border-collapse">
                <thead>
                  <tr className="text-slate-500">
                    <th className="border-b border-slate-200 py-0.5 pr-2 text-left font-medium">Размер</th>
                    <th className="border-b border-slate-200 py-0.5 pr-2 text-right font-medium">Штук</th>
                    <th className="border-b border-slate-200 py-0.5 text-right font-medium">Сумма</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => (
                    <tr key={`${line.size ?? ''}-${line.cents ?? ''}-${index}`}>
                      <td className="py-0.5 pr-2 text-left">{line.size || '—'}</td>
                      <td className="py-0.5 pr-2 text-right tabular-nums">{qty(String(line.qty ?? '0'))}</td>
                      <td className="py-0.5 text-right tabular-nums">{money(String(line.cents ?? '0'), '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>,
        document.body,
      )}
    </span>
  )
}

const UnitCostInfo = ({ lines }: { lines: { qty: string; cents: string }[] }) => {
  const anchor = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const icon = anchor.current?.getBoundingClientRect()
      const tip = pop.current
      if (!icon || !tip) return
      const next = placeCompensation(icon, tip.offsetWidth, tip.offsetHeight)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, lines.length])
  return (
    <span
      ref={anchor}
      className="inline-flex shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      <span className="flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-slate-800 font-serif text-[11px] italic leading-none text-white">i</span>
      {open && createPortal(
        <div
          ref={pop}
          className="pointer-events-none fixed z-[20000] w-max max-h-[calc(100vh-16px)] overflow-auto rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-lg"
          style={{ left: box?.left ?? 0, top: box?.top ?? 0, visibility: box ? 'visible' : 'hidden' }}
        >
          <span className="block whitespace-nowrap">Есть несколько источников</span>
          <span className="block whitespace-nowrap">себестоимости товара</span>
          <span className="block h-5" aria-hidden="true" />
          <span className="block whitespace-nowrap">В ячейке — цена</span>
          <span className="block whitespace-nowrap">большего количества.</span>
          <span className="block h-5" aria-hidden="true" />
          <span className="block whitespace-nowrap">Если количество равно,</span>
          <span className="block whitespace-nowrap">сначала цена поставки,</span>
          <span className="block whitespace-nowrap">затем цена этого отчёта,</span>
          <span className="block whitespace-nowrap">затем цена для всех.</span>
          <span className="block h-5" aria-hidden="true" />
          <table className="w-full min-w-52 border-collapse">
            <thead>
              <tr className="text-slate-500">
                <th className="border-b border-slate-200 py-0.5 pr-4 text-right font-medium">Кол-во</th>
                <th className="border-b border-slate-200 py-0.5 text-right font-medium">себестоимость</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.cents}>
                  <td className="py-0.5 pr-4 text-right tabular-nums">{qty(line.qty)}</td>
                  <td className="py-0.5 text-right tabular-nums">{money(line.cents, '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        document.body,
      )}
    </span>
  )
}

const MissingCostInfo = ({ rows, barcode }: { rows: FinanceSheetRow[]; barcode: boolean }) => {
  const anchor = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const icon = anchor.current?.getBoundingClientRect()
      const tip = pop.current
      if (!icon || !tip) return
      const next = placeCompensation(icon, tip.offsetWidth, tip.offsetHeight)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, rows.length])
  return (
    <span
      ref={anchor}
      className="inline-flex shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      <span className="flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-slate-800 font-serif text-[11px] italic leading-none text-white">i</span>
      {open && createPortal(
        <div
          ref={pop}
          className="pointer-events-none fixed z-[20000] w-max max-h-[calc(100vh-16px)] overflow-auto rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-lg"
          style={{ left: box?.left ?? 0, top: box?.top ?? 0, visibility: box ? 'visible' : 'hidden' }}
        >
          <span className="block whitespace-nowrap">{barcode ? 'В некоторых баркодах' : 'В некоторых артикулах'}</span>
          <span className="block whitespace-nowrap">отсутствует себестоимость товаров</span>
          <span className="block h-5" aria-hidden="true" />
          <span className="block whitespace-nowrap">Прибыль будет не точной</span>
          <span className="block h-5" aria-hidden="true" />
          <table className="w-full min-w-36 border-collapse">
            <thead>
              <tr className="text-slate-500">
                <th className="border-b border-slate-200 py-0.5 text-left font-medium">{barcode ? 'Баркод' : 'Артикул'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.nm_id ?? ''}-${row.barcode ?? ''}-${index}`}>
                  <td className="py-0.5 text-left">{barcode ? (row.barcode || row.nm_id || '—') : (row.nm_id || row.article || '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        document.body,
      )}
    </span>
  )
}

const PenaltyInfo = ({ row, currency }: { row: FinanceSheetRow; currency: string }) => {
  const lines = Array.isArray(row.penalty_lines) ? row.penalty_lines : []
  const anchor = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const icon = anchor.current?.getBoundingClientRect()
      const tip = pop.current
      if (!icon || !tip) return
      const next = placeCompensation(icon, tip.offsetWidth, tip.offsetHeight)
      setBox((prev) => prev && prev.left === next.left && prev.top === next.top ? prev : next)
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, lines.length])
  return (
    <span
      ref={anchor}
      className="inline-flex shrink-0"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { setOpen(false); setBox(null) }}
    >
      <span className="flex h-4 w-4 cursor-help items-center justify-center rounded-full bg-slate-800 font-serif text-[11px] italic leading-none text-white">i</span>
      {open && createPortal(
        <div
          ref={pop}
          className="pointer-events-none fixed z-[20000] w-max max-h-[calc(100vh-16px)] overflow-hidden rounded border border-slate-200 bg-white px-2 py-1 text-left text-sm font-bold leading-5 text-slate-600 shadow-lg"
          style={{ left: box?.left ?? 0, top: box?.top ?? 0, visibility: box ? 'visible' : 'hidden' }}
        >
          <span className="block whitespace-nowrap">Штрафы по артикулам:</span>
          <span className="block whitespace-nowrap">Сумма штрафа: {money(row.penalty_cents, currency)}, Кол-во штрафа: {lines.length}</span>
          {lines.length > 0 && (
            <table className="mt-1 w-full min-w-36 border-collapse">
              <thead>
                <tr className="text-slate-500">
                  <th className="border-b border-slate-200 py-0.5 pr-2 text-left font-medium">Обоснование</th>
                  <th className="border-b border-slate-200 py-0.5 text-right font-medium">Размер штрафа</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => (
                  <tr key={`${line.reason ?? ''}-${line.cents ?? ''}-${index}`}>
                    <td className="py-0.5 pr-2 text-left">{line.reason || '—'}</td>
                    <td className="py-0.5 text-right tabular-nums">{money(String(line.cents ?? '0'), currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>,
        document.body,
      )}
    </span>
  )
}

const storageOnlyRow = (nm: string, barcode: string | null, cents: bigint): FinanceSheetRow => ({
  nm_id: nm,
  barcode,
  article: nm,
  storage_cents: cents.toString(),
  storage_only: true,
})

const addMissingStorage = (rows: FinanceSheetRow[], kind: FinanceSheetKind, byBarcode: Map<string, bigint>, byNm: Map<string, bigint>) => {
  if (kind === 'barcode') {
    const have = new Set(rows.map((row) => `${row.nm_id ?? ''}\t${row.barcode ?? ''}`))
    const extra: FinanceSheetRow[] = []
    byBarcode.forEach((cents, key) => {
      if (cents === 0n || have.has(key)) return
      const [nm, barcode] = key.split('\t')
      if (!nm) return
      extra.push(storageOnlyRow(nm, barcode || null, cents))
    })
    return extra.length ? [...rows, ...extra] : rows
  }
  const have = new Set(rows.map((row) => row.nm_id ?? ''))
  const extra: FinanceSheetRow[] = []
  byNm.forEach((cents, nm) => {
    if (cents === 0n || !nm || have.has(nm)) return
    extra.push(storageOnlyRow(nm, null, cents))
  })
  return extra.length ? [...rows, ...extra] : rows
}

const shareDay = (total: bigint, list: { nm: string; barcode: string; weight: bigint }[]) => {
  const weightSum = list.reduce((sum, row) => sum + row.weight, 0n)
  const byBarcode = new Map<string, bigint>()
  const byNm = new Map<string, bigint>()
  if (weightSum === 0n || list.length === 0) return { byBarcode, byNm }
  let used = 0n
  list.forEach((row, index) => {
    const share = index === list.length - 1 ? total - used : total * row.weight / weightSum
    used += share
    const key = `${row.nm}\t${row.barcode}`
    byBarcode.set(key, (byBarcode.get(key) ?? 0n) + share)
    byNm.set(row.nm, (byNm.get(row.nm) ?? 0n) + share)
  })
  return { byBarcode, byNm }
}

const applyStorage = (rows: FinanceSheetRow[], kind: FinanceSheetKind, weights: FinanceStorageWeight[] | null, documentCents: string | null, days: FinanceStorageDay[] | null) => {
  if (kind === 'detail' || weights == null) return rows
  const dated = weights.some((row) => row.date)
  if (dated) {
    if (days == null) return rows
    const byDay = new Map<string, Map<string, { nm: string; barcode: string; weight: bigint }>>()
    weights.forEach((row) => {
      if (!row.date) return
      const key = `${row.nm_id}\t${row.barcode}`
      const day = byDay.get(row.date) ?? new Map()
      const current = day.get(key)
      day.set(key, { nm: row.nm_id, barcode: row.barcode, weight: (current?.weight ?? 0n) + BigInt(row.weight || '0') })
      byDay.set(row.date, day)
    })
    const somByDate = new Map<string, bigint>()
    days.forEach((day) => {
      const date = day.date.slice(0, 10)
      somByDate.set(date, (somByDate.get(date) ?? 0n) + BigInt(day.cents || '0'))
    })
    const byBarcode = new Map<string, bigint>()
    const byNm = new Map<string, bigint>()
    somByDate.forEach((total, date) => {
      const list = [...(byDay.get(date)?.values() ?? [])]
        .filter((row) => row.weight !== 0n)
        .sort((left, right) => left.nm === right.nm ? left.barcode.localeCompare(right.barcode) : left.nm.localeCompare(right.nm))
      const placed = shareDay(total, list)
      placed.byBarcode.forEach((cents, key) => byBarcode.set(key, (byBarcode.get(key) ?? 0n) + cents))
      placed.byNm.forEach((cents, nm) => byNm.set(nm, (byNm.get(nm) ?? 0n) + cents))
    })
    const placed = rows.map((row) => {
      const nm = row.nm_id ?? ''
      const share = kind === 'barcode' ? byBarcode.get(`${nm}\t${row.barcode ?? ''}`) : byNm.get(nm)
      return { ...row, storage_cents: (share ?? 0n).toString() }
    })
    return addMissingStorage(placed, kind, byBarcode, byNm)
  }
  if (documentCents == null || documentCents === '') return rows
  const groups = new Map<string, { nm: string; barcode: string; weight: bigint }>()
  weights.forEach((row) => {
    const key = `${row.nm_id}\t${row.barcode}`
    const current = groups.get(key)
    groups.set(key, { nm: row.nm_id, barcode: row.barcode, weight: (current?.weight ?? 0n) + BigInt(row.weight || '0') })
  })
  const list = [...groups.values()].sort((left, right) => left.nm === right.nm ? left.barcode.localeCompare(right.barcode) : left.nm.localeCompare(right.nm))
  const weightSum = list.reduce((sum, row) => sum + row.weight, 0n)
  const total = BigInt(documentCents)
  const byBarcode = new Map<string, bigint>()
  const byNm = new Map<string, bigint>()
  let used = 0n
  list.forEach((row, index) => {
    const share = weightSum === 0n ? 0n : index === list.length - 1 ? total - used : total * row.weight / weightSum
    used += share
    byBarcode.set(`${row.nm}\t${row.barcode}`, share)
    byNm.set(row.nm, (byNm.get(row.nm) ?? 0n) + share)
  })
  const placed = rows.map((row) => {
    const nm = row.nm_id ?? ''
    const share = kind === 'barcode' ? byBarcode.get(`${nm}\t${row.barcode ?? ''}`) : byNm.get(nm)
    return { ...row, storage_cents: (share ?? 0n).toString() }
  })
  return addMissingStorage(placed, kind, byBarcode, byNm)
}

export const financeSheetWithStorage = (rows: FinanceSheetRow[], kind: FinanceSheetKind, weights: FinanceStorageWeight[] | null, documentCents: string | null, days: FinanceStorageDay[] | null) =>
  applyStorage(rows, kind, weights, documentCents, days)

const applyAds = (rows: FinanceSheetRow[], kind: FinanceSheetKind, adByNm: Record<string, string> | null, summaryByNm: Record<string, string> | null) => {
  if (kind === 'detail') return rows
  const summaryShares = shareByNm(rows, kind, summaryByNm)
  const withSummary = rows.map((row, index) => ({ ...row, ad_summary_cents: summaryShares[index], net_profit_cents: null, profit_per_cents: null }))
  if (adByNm == null) return withSummary
  if (kind === 'article') {
    return withSummary.map((row) => ({ ...row, ad_cents: adByNm[row.nm_id ?? ''] ?? '0' }))
  }
  const groups = new Map<string, FinanceSheetRow[]>()
  withSummary.forEach((row) => {
    const id = row.nm_id ?? ''
    groups.set(id, [...(groups.get(id) ?? []), row])
  })
  const prepared: FinanceSheetRow[] = []
  groups.forEach((list, id) => {
    const total = BigInt(adByNm[id] ?? '0')
    const weights = list.map((row) => BigInt(row.net_qty ?? '0'))
    const weightSum = weights.reduce((sum, weight) => sum + weight, 0n)
    let used = 0n
    list.forEach((row, index) => {
      const ad = index === list.length - 1
        ? total - used
        : weightSum === 0n ? (index === 0 ? total : 0n) : total * weights[index] / weightSum
      used += ad
      prepared.push({ ...row, ad_cents: ad.toString() })
    })
  })
  return prepared
}

export const FinanceReportSheets = ({
  kind,
  rows,
  currency,
  loading,
  error,
  hidden,
  photos,
  adByNm,
  summaryByNm,
  summaryMeta,
  storageWeights,
  storageDays,
  storageDocumentCents,
  detailPage = 1,
  detailTotal = 0,
  onDetailPage,
  visible,
}: {
  kind: FinanceSheetKind
  rows: FinanceSheetRow[]
  currency: string
  loading: boolean
  error: string
  hidden: string[]
  photos: Record<string, string>
  adByNm: Record<string, string> | null
  summaryByNm: Record<string, string> | null
  summaryMeta: { documentCents: string; chargedCents: string; unsplitCents: string } | null
  storageWeights: FinanceStorageWeight[] | null
  storageDays: FinanceStorageDay[] | null
  storageDocumentCents: string | null
  adNote: string
  detailPage?: number
  detailTotal?: number
  onDetailPage?: (page: number) => void
  visible?: (row: FinanceSheetRow) => boolean
}) => {
  if (kind === 'detail') {
    const pageSize = 100
    const pages = Math.max(1, Math.ceil(detailTotal / pageSize))
    const shown = visible ? rows.filter(visible) : rows
    if (loading && !rows.length) return <p className="mt-3 text-sm text-slate-500">Считаем строки отчёта…</p>
    if (error && !rows.length) return <p className="mt-3 text-sm text-red-600">{error}</p>
    if (!loading && !rows.length) return <p className="mt-3 text-sm text-slate-500">В этом отчёте нет строк.</p>
    if (!shown.length) return <p className="mt-3 text-sm text-slate-500">Ничего не найдено</p>
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DetailTable rows={shown} currency={currency} hidden={hidden} />
        <div className="mt-3 flex shrink-0 items-center gap-3 text-sm text-slate-600">
          <button type="button" className="elestet-btn elestet-btn-compact is-quiet" disabled={loading || detailPage <= 1} onClick={() => onDetailPage?.(detailPage - 1)}>Назад</button>
          <span>Страница {detailPage} из {pages} · {detailTotal.toLocaleString('ru-RU')} строк</span>
          <button type="button" className="elestet-btn elestet-btn-compact is-quiet" disabled={loading || detailPage >= pages} onClick={() => onDetailPage?.(detailPage + 1)}>Дальше</button>
        </div>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <p className="mt-3 shrink-0 pb-1 text-sm text-slate-500">Это детализация WB как она сохранена. Возврат там положительный, тип документа говорит, что это возврат. В сводной возврат вычитается.</p>
      </div>
    )
  }
  if (loading) return <p className="mt-3 text-sm text-slate-500">Считаем строки отчёта…</p>
  if (error) return <p className="mt-3 text-sm text-red-600">{error}</p>
  if (!rows.length && storageWeights == null) return <p className="mt-3 text-sm text-slate-500">В этом отчёте нет строк.</p>
  const prepared = applyStorage(applyAds(rows, kind, adByNm, summaryByNm), kind, storageWeights, storageDocumentCents, storageDays)
  if (!prepared.length) return <p className="mt-3 text-sm text-slate-500">В этом отчёте нет строк.</p>
  const shown = visible ? prepared.filter(visible) : prepared
  const summaryNote = (() => {
    if (!summaryMeta || summaryByNm == null) return ''
    const document = BigInt(summaryMeta.documentCents || '0')
    const charged = BigInt(summaryMeta.chargedCents || '0')
    const unsplit = BigInt(summaryMeta.unsplitCents || '0')
    const placed = prepared.reduce((sum, row) => sum + BigInt(row.ad_summary_cents ?? '0'), 0n)
    const aside = charged - unsplit - placed
    const parts: string[] = []
    if (document !== charged) parts.push(`удержание ${money(document.toString(), currency)}, история затрат ${money(charged.toString(), currency)}`)
    if (unsplit !== 0n) parts.push(`не разложилось ${money(unsplit.toString(), currency)}`)
    if (aside !== 0n) parts.push(`вне строк листа ${money(aside.toString(), currency)}`)
    return parts.length ? `Сводка: ${parts.join(', ')}.` : ''
  })()
  const storageNote = (() => {
    if (storageWeights == null || storageDocumentCents == null || storageDocumentCents === '') return ''
    if (storageWeights.some((row) => row.date) && storageDays == null) return ''
    const document = BigInt(storageDocumentCents)
    const placed = prepared.reduce((sum, row) => sum + BigInt(row.storage_cents ?? '0'), 0n)
    if (document === placed) return ''
    return `Хранение: на листе ${money(placed.toString(), currency)}, на сводке ${money(document.toString(), currency)}.`
  })()
  if (!shown.length) return <p className="mt-3 text-sm text-slate-500">Ничего не найдено</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <GroupTable rows={shown} currency={currency} withSize={kind === 'barcode'} hidden={hidden} photos={photos} />
      {summaryNote && <p className="mt-2 shrink-0 text-sm text-slate-500">{summaryNote}</p>}
      {storageNote && <p className="mt-2 shrink-0 text-sm text-slate-500">{storageNote}</p>}
    </div>
  )
}
