import { useLocation, useNavigate } from 'react-router-dom'
import { Card } from '../components/ui/Card'
import { ChromeTabs } from '../components/ui/ChromeTabs'
import { InfoMark } from '../components/ui/InfoMark'
import { homeHref, parseHomePath, type HomeSection } from '../lib/appRoute'
import type { Shipment, ShipmentWithStore, Store, TripWithLines } from '../types'

interface HomePageProps {
  shipments: ShipmentWithStore[]
  rawShipments: Shipment[]
  stores: Store[]
  trips: TripWithLines[]
  hasAccount?: boolean
  onCreateCompany?: () => void
}

const SECTIONS: { id: HomeSection; label: string }[] = [
  { id: 'main', label: 'Основной' },
  { id: 'production', label: 'Производство' },
  { id: 'fulfillment', label: 'Фулфилмент' },
  { id: 'transport', label: 'Перевозка' },
  { id: 'wb', label: 'WB данные' },
]

const StatCard = ({ label, value, hint }: { label: string; value: string; hint: string }) => (
  <Card className="min-h-[112px] rounded-2xl p-3 sm:min-h-0 sm:rounded-3xl sm:p-4">
    <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-slate-400 sm:text-[11px] sm:tracking-[0.16em]">{label}</div>
    <div className="mt-1 break-words text-2xl font-semibold text-slate-900 sm:mt-1.5">{value}</div>
    <div className="mt-1 text-[11px] leading-snug text-slate-500 sm:text-xs">{hint}</div>
  </Card>
)

const articleKey = (good: { nmID?: number; vendorCode?: string; barcode?: string }) => {
  if (good.nmID) return `nm:${good.nmID}`
  if (good.vendorCode) return `vendor:${good.vendorCode}`
  if (good.barcode) return `barcode:${good.barcode}`
  return ''
}

const transitSummary = (trips: TripWithLines[]) => {
  const stores = new Set<string>()
  const carriers = new Set<string>()
  const articles = new Set<string>()
  let supplies = 0
  let goods = 0
  trips.forEach((trip) => {
    trip.lines.forEach((line) => {
      if (line.deleted_at || line.status !== 'В пути') return
      supplies += 1
      goods += line.units_qty || 0
      stores.add(line.store?.name || 'Без магазина')
      carriers.add(trip.carrier || 'Без перевозчика')
      ;(line.wb_goods_snapshot ?? []).forEach((good) => {
        const article = articleKey(good)
        if (article) articles.add(article)
      })
    })
  })
  const names = (values: Set<string>) => [...values].sort((left, right) => left.localeCompare(right, 'ru'))
  return {
    store: names(stores).join(', ') || '—',
    carrier: carriers.size,
    carrierNames: names(carriers),
    supplies,
    goods,
    articles: articles.size,
  }
}

export const HomePage = ({ shipments, rawShipments, stores, trips, hasAccount = true, onCreateCompany }: HomePageProps) => {
  const location = useLocation()
  const navigate = useNavigate()
  const section = parseHomePath(location.pathname)
  const setSection = (next: HomeSection) => {
    const href = homeHref(next)
    if (location.pathname !== href) navigate(href)
  }
  const totalBoxes = shipments.reduce((sum, shipment) => sum + shipment.box_qty, 0)
  const transit = transitSummary(trips)
  const arrived = shipments.filter((shipment) => shipment.status === 'Прибыл').length

  const nextPreview = shipments.length > 0 && stores[0]
    ? `Следующий для ${stores[0].name}: TRK-${
        rawShipments
          .filter((shipment) => shipment.store_id === stores[0].id)
          .reduce((max, shipment) => Math.max(max, shipment.tracking_number), 0) + 1
      }`
    : stores[0] ? 'Поставок пока нет' : 'Сначала создайте магазин'

  if (!hasAccount) {
    return (
      <div className="flex flex-col items-center justify-center px-4 py-24 text-center">
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-50 text-3xl">🏢</div>
        <div className="text-lg font-semibold text-slate-800">Создайте компанию, чтобы начать работу</div>
        <div className="mt-2 max-w-sm text-sm text-slate-500">
          Без компании разделы системы недоступны. Создайте первую компанию — это займёт несколько секунд.
        </div>
        {onCreateCompany && (
          <button
            onClick={onCreateCompany}
            className="mt-6 rounded-xl bg-blue-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-blue-700 active:scale-95 transition-all"
          >
            Создать компанию
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="elestet-main-tabs">
        <ChromeTabs tabs={SECTIONS} value={section} onChange={setSection} />
      </div>
      <div className="elestet-inset min-h-0 flex-1 overflow-y-scroll bg-white py-4">
        {section === 'main' && (
          <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
            <StatCard label="Всего поставок" value={String(shipments.length)} hint={nextPreview} />
            <Card className="min-h-[112px] rounded-2xl p-3 sm:min-h-0 sm:rounded-3xl sm:p-4">
              <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-slate-400 sm:text-[11px] sm:tracking-[0.16em]">В пути</div>
              <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px] leading-snug sm:text-xs">
                <div className="text-slate-400">Магазин</div>
                <div className="inline-flex items-center gap-1 text-slate-700"><InfoMark />{transit.store}</div>
                <div className="text-slate-400">Перевозчик</div>
                <div className="inline-flex items-center gap-1 text-slate-700">
                  <InfoMark active>
                    {transit.carrierNames.length > 0
                      ? transit.carrierNames.map((name) => <span key={name} className="block">{name}</span>)
                      : '—'}
                  </InfoMark>
                  {transit.carrier}
                </div>
                <div className="text-slate-400">Кол-во поставок</div>
                <div className="inline-flex items-center gap-1 text-slate-700"><InfoMark />{transit.supplies}</div>
                <div className="text-slate-400">Общее кол-во товаров</div>
                <div className="inline-flex items-center gap-1 text-slate-700"><InfoMark />{transit.goods}</div>
                <div className="text-slate-400">Кол-во артикулов</div>
                <div className="inline-flex items-center gap-1 text-slate-700"><InfoMark />{transit.articles}</div>
              </div>
            </Card>
            <StatCard label="Коробов" value={String(totalBoxes)} hint={`Статус "Прибыл": ${arrived}`} />
            <StatCard label="Всего магазинов" value={String(stores.length)} hint="Подключено к компании" />
          </div>
        )}
      </div>
    </div>
  )
}
