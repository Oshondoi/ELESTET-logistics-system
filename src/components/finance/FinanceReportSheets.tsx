import { useRef, useState } from 'react'
import { PhotoThumb } from '../ui/PhotoThumb'
import type { FinanceSheetKind, FinanceSheetRow } from '../../services/financeReportService'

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

const GROUP_HEAD: { label: string; key: keyof FinanceSheetRow; kind: 'qty' | 'money' | 'pct' }[] = [
  { label: 'Продано, шт', key: 'sold_qty', kind: 'qty' },
  { label: 'Возвраты, шт', key: 'return_qty', kind: 'qty' },
  { label: 'Возврат, сумма', key: 'return_amount_cents', kind: 'money' },
  { label: 'Чистые продажи, шт', key: 'net_qty', kind: 'qty' },
  { label: 'Выручка', key: 'retail_cents', kind: 'money' },
  { label: 'К перечислению от WB', key: 'for_pay_cents', kind: 'money' },
  { label: 'Логистика', key: 'logistics_cents', kind: 'money' },
  { label: 'Осталось после логистики', key: 'after_logistics_cents', kind: 'money' },
  { label: 'Штраф', key: 'penalty_cents', kind: 'money' },
  { label: 'Себестоимость', key: 'cost_cents', kind: 'money' },
  { label: 'Прибыль до рекламы', key: 'profit_cents', kind: 'money' },
  { label: 'Рекламный расход', key: 'ad_cents', kind: 'money' },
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
  const ordered = [...rows].sort((left, right) => compareRows(left, right, sort.key, sort.numeric, sort.dir))
  const choose = (key: keyof FinanceSheetRow, numeric: boolean) => {
    setSort((current) => current.key === key && current.numeric === numeric
      ? { key, numeric, dir: current.dir === 'desc' ? 'asc' : 'desc' }
      : { key, numeric, dir: 'desc' })
  }
  const mark = (key: keyof FinanceSheetRow) => sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''
  const textColumns = TEXT_HEAD.filter((column) => (column.show === 'always' || withSize) && !hide.has(column.key))
  const firstText = textColumns[0]?.key
  const pin = (key: string, head = false) => key === firstText
    ? `sticky left-0 ${head ? 'top-0 z-30' : 'z-10'} bg-white`
    : ''
  const grid = (first: boolean, head = false) => `border-b border-r border-slate-200 px-3 ${first ? 'border-l' : ''} ${head ? 'border-t' : ''}`
  const net = add(rows, 'net_qty')
  const sold = add(rows, 'sold_qty')
  const deliveries = add(rows, 'delivery_qty')
  const buyout = BigInt(deliveries) === 0n ? null : ((BigInt(sold) * 100n) / BigInt(deliveries)).toString()
  const show = (row: FinanceSheetRow, column: (typeof GROUP_HEAD)[number]) => {
    if (column.kind === 'qty') return qty(row[column.key] as string | null)
    if (column.kind === 'pct') return pct(row.buyout_pct)
    return money(row[column.key] as string | null, currency)
  }
  const showTotal = (column: (typeof GROUP_HEAD)[number]) => {
    if (column.kind === 'pct') return pct(buyout)
    if (column.kind === 'qty') return qty(add(rows, column.key))
    if (column.key === 'profit_per_cents') return money(perUnit(addKnown(rows, 'net_profit_cents'), net), currency)
    if (column.key === 'logistics_per_cents') return money(perUnit(add(rows, 'logistics_cents'), net), currency)
    if (column.key === 'cost_cents' || column.key === 'profit_cents' || column.key === 'ad_cents' || column.key === 'net_profit_cents') {
      return money(addKnown(rows, column.key), currency)
    }
    return money(add(rows, column.key), currency)
  }
  return (
    <div className="mt-3 min-h-0 flex-1 overflow-auto">
      <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-left text-sm">
        <thead className="sticky top-0 z-20 bg-white text-slate-500">
          <tr>
            {TEXT_HEAD.filter((column) => (column.show === 'always' || withSize) && !hide.has(column.key)).length === 0 && <th className={`bg-white py-2 ${grid(true, true)}`} />}
            {textColumns.map((column, index) => (
              <th key={column.label} className={`bg-white py-2 font-medium ${grid(index === 0, true)} ${pin(column.key, true)}`}>
                <button type="button" className="font-medium" onClick={() => choose(column.key, false)}>{column.label}{mark(column.key)}</button>
              </th>
            ))}
            {GROUP_HEAD.filter((column) => !hide.has(column.key)).map((column, index) => (
              <th key={column.label} className={`sticky top-0 z-20 bg-white py-2 text-right font-medium ${grid(textColumns.length === 0 && index === 0, true)}`}>
                <button type="button" className="font-medium" onClick={() => choose(column.key, true)}>{column.label}{mark(column.key)}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.map((row) => (
            <tr key={`${row.nm_id}-${row.barcode ?? ''}-${row.tech_size ?? ''}`} className="text-slate-700">
              {!hide.has('article') && (
                <td className={`py-1.5 ${grid(true)} ${pin('article')}`}>
                  <div className="flex items-center gap-2">
                    <PhotoThumb url={photos[row.nm_id ?? ''] ?? null} className="h-10 w-8 shrink-0 rounded-md" />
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
              {withSize && !hide.has('tech_size') && <td className={`py-1.5 ${grid(!hide.has('article') ? false : true)} ${pin('tech_size')}`}>{row.tech_size || '—'}</td>}
              {withSize && !hide.has('barcode') && <td className={`py-1.5 ${grid(hide.has('article') && hide.has('tech_size'))} ${pin('barcode')}`}>{row.barcode || '—'}</td>}
              {GROUP_HEAD.filter((column) => !hide.has(column.key)).map((column, index) => (
                <td key={column.key} className={`py-1.5 text-right whitespace-nowrap ${grid(textColumns.length === 0 && index === 0)}`}>{show(row, column)}</td>
              ))}
            </tr>
          ))}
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
              return cells.map((id, index) => <td key={id} className={`bg-white py-1.5 ${grid(index === 0)} ${index === 0 && firstText ? pin(firstText) : ''}`}>{index === 0 ? 'Итого' : ''}</td>)
            })()}
            {GROUP_HEAD.filter((column) => !hide.has(column.key)).map((column, index) => (
              <td key={column.key} className={`bg-white py-1.5 text-right whitespace-nowrap ${grid(textColumns.length === 0 && index === 0)}`}>{showTotal(column)}</td>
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
      ...GROUP_HEAD.map((column) => ({ id: column.key, label: column.label })),
    ],
  },
  {
    id: 'barcode',
    label: 'По баркодам',
    columns: [
      ...TEXT_HEAD.map((column) => ({ id: column.key, label: column.label })),
      ...GROUP_HEAD.map((column) => ({ id: column.key, label: column.label })),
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

const applyAds = (rows: FinanceSheetRow[], kind: FinanceSheetKind, adByNm: Record<string, string> | null) => {
  if (kind === 'detail') return rows
  if (adByNm == null) return rows.map((row) => ({ ...row, profit_per_cents: null }))
  if (kind === 'article') {
    return rows.map((row) => {
      const ad = adByNm[row.nm_id ?? ''] ?? '0'
      const net = row.profit_cents == null || row.profit_cents === '' ? null : (BigInt(row.profit_cents) - BigInt(ad)).toString()
      return { ...row, ad_cents: ad, net_profit_cents: net, profit_per_cents: pieceProfit(net, row.net_qty) }
    })
  }
  const groups = new Map<string, FinanceSheetRow[]>()
  rows.forEach((row) => {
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
      const net = row.profit_cents == null || row.profit_cents === '' ? null : (BigInt(row.profit_cents) - ad).toString()
      prepared.push({ ...row, ad_cents: ad.toString(), net_profit_cents: net, profit_per_cents: pieceProfit(net, row.net_qty) })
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
  detailPage = 1,
  detailTotal = 0,
  onDetailPage,
}: {
  kind: FinanceSheetKind
  rows: FinanceSheetRow[]
  currency: string
  loading: boolean
  error: string
  hidden: string[]
  photos: Record<string, string>
  adByNm: Record<string, string> | null
  adNote: string
  detailPage?: number
  detailTotal?: number
  onDetailPage?: (page: number) => void
}) => {
  if (kind === 'detail') {
    const pageSize = 100
    const pages = Math.max(1, Math.ceil(detailTotal / pageSize))
    if (loading && !rows.length) return <p className="mt-3 text-sm text-slate-500">Считаем строки отчёта…</p>
    if (error && !rows.length) return <p className="mt-3 text-sm text-red-600">{error}</p>
    if (!loading && !rows.length) return <p className="mt-3 text-sm text-slate-500">В этом отчёте нет строк.</p>
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DetailTable rows={rows} currency={currency} hidden={hidden} />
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
  if (!rows.length) return <p className="mt-3 text-sm text-slate-500">В этом отчёте нет строк.</p>
  const prepared = applyAds(rows, kind, adByNm)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <GroupTable rows={prepared} currency={currency} withSize={kind === 'barcode'} hidden={hidden} photos={photos} />
    </div>
  )
}
