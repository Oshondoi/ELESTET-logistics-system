import { useEffect, useState } from 'react'
import { FbsStoreSelect } from '../components/fbs/FbsStoreSelect'
import { Card } from '../components/ui/Card'
import { ChromeTabs } from '../components/ui/ChromeTabs'
import {
  financeReportHeader,
  financeReportRows,
  financeReportStatus,
  type FinanceDocumentCheck,
  type FinanceMoneyLine,
} from '../services/financeReportService'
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

const money = (cents: string | null | undefined, currency: string) => {
  if (cents == null || cents === '') return '—'
  const negative = cents.startsWith('-')
  const digits = cents.replace('-', '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${negative ? '−' : ''}${whole},${digits.slice(-2)} ${currency}`.trim()
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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

type FinanceTab = 'dashboard' | 'weekly'

export const FinanceReportPage = ({ accountId, stores }: FinanceReportPageProps) => {
  const list = stores ?? []
  const [tab, setTab] = useState<FinanceTab>('weekly')
  const [storeId, setStoreId] = useState('')
  const [reportId, setReportId] = useState('')
  const [dateFrom, setDateFrom] = useState('2026-12-07')
  const [dateTo, setDateTo] = useState('2026-12-13')
  const [checks, setChecks] = useState<FinanceDocumentCheck[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setStoreId((current) => {
      if (current && list.some((store) => store.id === current)) return current
      const matched = list.filter((store) => /аскар/i.test(`${store.supplier ?? ''} ${store.name}`) && (store.has_api_key || store.api_key === '__configured__'))
      const withKey = list.filter((store) => store.has_api_key || store.api_key === '__configured__')
      return (matched[0] ?? withKey[0] ?? list[0])?.id ?? ''
    })
  }, [accountId, list])

  useEffect(() => {
    if (!accountId || !storeId || (reportId && !/^\d+$/.test(reportId))) return
    let cancelled = false
    financeReportStatus(accountId, storeId, reportId, dateFrom, dateTo)
      .then((result) => {
        if (cancelled) return
        const found = (result.checks ?? (result.check ? [result.check] : [])).filter((item) => item.found)
        setChecks(found)
      })
      .catch(() => { if (!cancelled) setChecks([]) })
    return () => { cancelled = true }
  }, [accountId, storeId, reportId, dateFrom, dateTo])

  const wait = async (seconds: number) => {
    for (let left = seconds; left > 0; left -= 1) {
      setMessage(`WB принимает один запрос в минуту. Следующий через ${left} с.`)
      await sleep(1000)
    }
  }

  const pull = async () => {
    if (!accountId || !storeId) return
    if (reportId && !/^\d+$/.test(reportId)) {
      setMessage('Номер отчёта — число. Пустое поле значит все отчёты за период.')
      return
    }
    setBusy(true)
    setMessage(reportId ? 'Забираю шапку отчёта.' : 'Забираю шапки отчётов за период.')
    try {
      let header = await financeReportHeader(accountId, storeId, reportId, dateFrom, dateTo)
      if (header.retry) {
        await wait(header.wait_seconds ?? 65)
        header = await financeReportHeader(accountId, storeId, reportId, dateFrom, dateTo)
      }
      const foundOf = (result: { checks?: FinanceDocumentCheck[]; check?: FinanceDocumentCheck }) =>
        (result.checks ?? (result.check ? [result.check] : [])).filter((item) => item.found)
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
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <div className="elestet-main-tabs">
        <ChromeTabs
          tabs={[
            { id: 'dashboard', label: 'Дашборд' },
            { id: 'weekly', label: 'Еженедельный' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col bg-slate-50">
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
        {tab === 'weekly' && <>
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
          {message && <span className="elestet-status text-slate-500">{message}</span>}
          <div className="ml-auto">
            <button type="button" className="elestet-btn elestet-btn-primary" onClick={() => void pull()} disabled={busy || !storeId || !accountId}>
              Забрать отчёт
            </button>
          </div>
        </div>

        <div className="elestet-inset flex min-w-0 flex-1 flex-col px-4 pb-6">
          {checks.map((check) => {
            const currency = check.currency || ''
            const matched = check.rows_complete && check.diff?.bank === '0'
            const reportType = check.report_type === '1' ? 'Основной' : check.report_type === '2' ? 'По выкупам' : check.report_type
            if (!check.header || !check.detail || !check.diff) return null
            return (
              <div key={check.report_id || check.period_from} className="mt-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="text-sm text-slate-600">
                    № {check.report_id} · {check.seller || 'Продавец WB'} · {reportType} · {check.period_from} — {check.period_to}
                  </div>
                  <div className={`text-sm font-medium ${matched ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {check.rows_complete
                      ? (matched ? 'Строки сходятся с шапкой до копейки' : `Расхождение итога: ${money(check.diff.bank, currency)}`)
                      : `Строки ещё не все: ${check.row_count ?? 0}`}
                  </div>
                </div>
                <table className="mt-3 w-full text-left text-sm">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="py-2 font-medium">Строка</th>
                      <th className="py-2 font-medium">Шапка WB</th>
                      <th className="py-2 font-medium">Сумма строк</th>
                      <th className="py-2 font-medium">Разница</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LINES.map((line) => (
                      <tr key={line.key} className={line.key === 'bank' ? 'border-t border-slate-200 font-medium text-slate-900' : 'text-slate-700'}>
                        <td className="py-1.5">{line.label}</td>
                        <td>{money(check.header?.[line.key], currency)}</td>
                        <td>{money(check.detail?.[line.key], currency)}</td>
                        <td>{money(check.diff?.[line.key], currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-3 text-sm text-slate-500">
                  Формула шапки даёт {money(check.header_formula, currency)}. Итог WB: {money(check.header.bank, currency)}.
                  {check.cashback_discount != null && ` Компенсация скидки лояльности ${money(check.cashback_discount, currency)} уже внутри продажи.`}
                  {check.payment_schedule ? ` Срок перечисления: ${check.payment_schedule}.` : ''}
                  {' '}Агентский НДС в строках сохранён и повторно не вычитается.
                </p>
              </div>
            )
          })}
        </div>
        </>}
      </div>
    </div>
  )
}
