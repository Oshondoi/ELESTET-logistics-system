import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { showToast } from '../ui/Toast'
import { fbsRpc, rpcError } from './FbsFastPrint'

export type MarkingWork = {
  id: string
  status: string
  started_at: string
  last_activity_at: string
  released: boolean
  afk: boolean
  user_id: string
  user_name: string
  device_id: string
  device_name: string
  pair_count: number
  pending_count: number
}

export function useFbsMarkingWorks(storeId: string, enabled: boolean) {
  const [works, setWorks] = useState<MarkingWork[]>([])
  const reload = useCallback(async () => {
    try {
      setWorks(await fbsRpc<MarkingWork[]>('get_fbs_marking_works', { p_store_id: storeId }) ?? [])
    } catch (error) {
      console.warn('Не удалось загрузить работы сканирования:', error)
    }
  }, [storeId])

  useEffect(() => {
    if (!enabled || !supabase) return
    void reload()
    const client = supabase
    let timer = 0
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void reload(), 600)
    }
    const channel = client.channel(`fbs-works-${storeId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fbs_marking_pairs', filter: `store_id=eq.${storeId}` }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fbs_marking_sessions', filter: `store_id=eq.${storeId}` }, schedule)
      .subscribe()
    const interval = window.setInterval(() => void reload(), 30_000)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(interval)
      void client.removeChannel(channel)
    }
  }, [enabled, reload, storeId])

  return { works, reload }
}

export function FbsMarkingWorksPanel({ works, currentId, canRelease, disabled, onTake, onRelease, onDiscard }: {
  works: MarkingWork[]
  currentId: string | null
  canRelease: boolean
  disabled: boolean
  onTake: (work: MarkingWork) => void
  onRelease: (work: MarkingWork) => void
  onDiscard: (work: MarkingWork) => void
}) {
  const others = works.filter((work) => work.id !== currentId && (work.released || work.afk || canRelease))
  if (others.length === 0) return null
  return (
    <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
      <div className="text-sm font-semibold text-amber-900">Работы на других устройствах</div>
      <div className="mt-2 space-y-2">
        {others.map((work) => {
          const available = (work.released || work.afk) && work.status !== 'submitting'
          return (
            <div key={work.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white px-3 py-2 text-xs text-slate-600">
              <span>
                <b className="text-slate-800">{work.released ? 'Свободна' : work.afk ? 'Нет изменений 2+ мин' : 'В работе'}</b>
                {' · '}{work.released ? 'последний исполнитель: ' : ''}{work.user_name} · {work.device_name} · пар: {work.pair_count}
              </span>
              <div className="flex shrink-0 items-center gap-3">
                {available && <button type="button" disabled={disabled} onClick={() => onTake(work)} className="font-semibold text-violet-700 hover:underline disabled:opacity-40">Забрать работу</button>}
                {canRelease && !work.released && work.status !== 'submitting' && work.pair_count > 0 && (
                  <button type="button" disabled={disabled} onClick={() => onRelease(work)} className="font-semibold text-amber-700 hover:underline disabled:opacity-40">Освободить</button>
                )}
                {available && <button type="button" disabled={disabled} onClick={() => onDiscard(work)} className="font-semibold text-red-600 hover:underline disabled:opacity-40">Удалить</button>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

type ArchiveWork = { id: string; started_at: string; last_at: string; status: string; events: number; executors: string[] }
type ArchiveEvent = { id: number; event_type: string; occurred_at: string; order_id: string | null; actor_name: string; device_name: string | null; data: Record<string, any> }

export function dayInput(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dayRange(from: string, to: string) {
  const start = new Date(`${from}T00:00:00`)
  const end = new Date(`${to}T00:00:00`)
  end.setDate(end.getDate() + 1)
  return { p_from: start.toISOString(), p_to: end.toISOString() }
}

export function archiveTime(value: string, timezone?: string | null) {
  const date = new Date(value)
  const zone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
  try {
    return `${date.toLocaleString('ru-RU', { timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })} (${zone})`
  } catch {
    return date.toLocaleString('ru-RU')
  }
}

export function ArchiveChange({ before, after }: { before?: unknown; after?: unknown }) {
  const hasBefore = before !== undefined && before !== null && before !== ''
  const hasAfter = after !== undefined && after !== null && after !== ''
  if (!hasBefore && !hasAfter) return null
  return (
    <span className="break-all">
      {hasBefore && <s className="text-slate-400">{String(before)}</s>}
      {hasBefore && hasAfter && ' '}
      {hasAfter && <span className="font-semibold text-slate-800">{String(after)}</span>}
    </span>
  )
}

const STATUS: Record<string, string> = { active: 'В работе', partial: 'Частично отправлена', submitting: 'Отправляется', completed: 'Завершена', cancelled: 'Закрыта' }
const PAIR_STATUS: Record<string, string> = { draft: 'Ожидает', sending: 'Отправляется', sent: 'Отправлено', error: 'Ошибка', cancelled: 'Отменено' }

function describe(event: ArchiveEvent): { title: string; before?: unknown; after?: unknown; note?: string } {
  const d = event.data ?? {}
  const pair = d.pair ?? {}
  switch (event.event_type) {
    case 'session_started': return { title: 'Работа начата' }
    case 'session_submission_started': return { title: 'Начата отправка в WB' }
    case 'session_completed': return { title: 'Работа завершена' }
    case 'session_partial': return { title: 'Работа отправлена частично' }
    case 'session_cancelled': return { title: 'Работа закрыта' }
    case 'session_status_changed': return { title: 'Статус работы', before: STATUS[d.old_status] ?? d.old_status, after: STATUS[d.new_status] ?? d.new_status }
    case 'session_submission_failed': return { title: 'Ошибка отправки', note: d.error }
    case 'session_finished_without_resend': return { title: 'Работа завершена без повторной отправки' }
    case 'session_recovered': return { title: 'Пары перенесены из другой работы', before: d.source_device_name, after: d.target_device_name }
    case 'session_discarded': return { title: 'Удалена прерванная работа', note: `${d.source_user_name ?? ''} · ${d.source_device_name ?? ''}` }
    case 'pair_created': return {
      title: pair.fast_print ? 'Быстрая печать: пара сохранена' : 'Пара сохранена',
      after: pair.sgtin,
      note: pair.fast_print
        ? (pair.stock_warehouse_name ? `Склад «${pair.stock_warehouse_name}»: было ${pair.stock_before}, стало ${pair.stock_after}` : 'Без учёта склада')
          + (pair.local_only ? ' · хранится только в ELESTET' : '')
        : undefined,
    }
    case 'pair_deleted': return { title: 'Пара удалена', before: pair.sgtin }
    case 'pair_sent_to_wb': return { title: pair.local_only ? 'Пара сохранена в ELESTET' : 'КИЗ отправлен в WB', before: PAIR_STATUS[d.old_status], after: pair.local_only ? 'В ELESTET' : PAIR_STATUS.sent }
    case 'pair_send_failed': return { title: 'Ошибка отправки КИЗ', before: PAIR_STATUS[d.old_status], after: PAIR_STATUS.error, note: d.error }
    case 'pair_status_changed': return { title: 'Статус пары', before: PAIR_STATUS[d.old_status] ?? d.old_status, after: PAIR_STATUS[d.new_status] ?? d.new_status }
    case 'pair_recovered': return { title: 'Пара перенесена в эту работу', before: d.source_device_name, after: d.target_device_name }
    case 'kiz_replaced': return { title: 'КИЗ заменён', before: d.old_sgtin, after: d.new_sgtin, note: d.pending_wb ? 'Замена уйдёт в WB при общей отправке' : undefined }
    case 'sticker_printed': return { title: Number(d.print_count) > 1 ? `Стикер напечатан повторно (${d.print_count})` : 'Стикер напечатан' }
    case 'stock_returned': return { title: `Возврат на склад «${d.warehouse_name}»`, before: d.stock_before, after: d.stock_after }
    case 'kiz_released_on_cancel': return { title: 'Заказ отменён, КИЗ освобождён', before: d.sgtin }
    case 'pair_cancelled_by_user': return { title: d.wb_cleared ? 'Пара отменена, КИЗ удалён в WB' : 'Пара отменена', before: d.sgtin }
    case 'work_released': return { title: 'Работа освобождена', before: `${d.old_user_name} · ${d.old_device_name}`, after: 'Свободна' }
    case 'work_taken': return { title: 'Работа передана', before: `${d.old_user_name} · ${d.old_device_name ?? ''}`, after: `${d.new_user_name} · ${d.new_device_name}` }
    case 'device_named': case 'device_renamed': return { title: 'Имя устройства', before: d.old_name, after: d.new_name }
    case 'device_name_cleared': return { title: 'Имя устройства сброшено', before: d.old_name }
    case 'scanner_selected': case 'scanner_changed': case 'scanner_cleared': return { title: 'Сканер', before: d.old_model, after: d.new_model }
    case 'scanner_test_status_changed': return { title: 'Проверка сканера', before: d.old_status, after: d.new_status }
    default: return { title: event.event_type }
  }
}

export function FbsMarkingArchive({ storeId, onClose }: { storeId: string; onClose: () => void }) {
  const [from, setFrom] = useState(dayInput)
  const [to, setTo] = useState(dayInput)
  const [works, setWorks] = useState<ArchiveWork[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [events, setEvents] = useState<ArchiveEvent[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!from || !to) return
    let cancelled = false
    setLoading(true)
    setOpen(null)
    void fbsRpc<ArchiveWork[]>('get_fbs_marking_archive', { p_store_id: storeId, ...dayRange(from, to) })
      .then((rows) => { if (!cancelled) setWorks(rows ?? []) })
      .catch((error) => { if (!cancelled) showToast(rpcError(error), 'error') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [from, storeId, to])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setEvents([])
    void fbsRpc<ArchiveEvent[]>('get_fbs_marking_archive_work', { p_session_id: open })
      .then((rows) => { if (!cancelled) setEvents(rows ?? []) })
      .catch((error) => { if (!cancelled) showToast(rpcError(error), 'error') })
    return () => { cancelled = true }
  }, [open])

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/55 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="Архив работ" onClick={onClose}>
      <div className="flex h-[88dvh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h3 className="text-lg font-bold text-slate-900">Архив работ</h3>
          <div className="flex items-center gap-2 text-sm">
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="rounded-lg border border-slate-200 px-2 py-1" />
            <span className="text-slate-400">—</span>
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="rounded-lg border border-slate-200 px-2 py-1" />
            <button type="button" onClick={onClose} className="ml-2 flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-xl text-slate-500 hover:bg-slate-200">×</button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? <div className="py-10 text-center text-sm text-slate-400">Загрузка…</div>
            : works.length === 0 ? <div className="py-10 text-center text-sm text-slate-400">За выбранные даты работ нет</div>
              : (
                <div className="space-y-2">
                  {works.map((work) => (
                    <div key={work.id} className="overflow-hidden rounded-2xl border border-slate-200">
                      <button type="button" onClick={() => setOpen(open === work.id ? null : work.id)} className="flex w-full flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 text-left hover:bg-slate-100">
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-slate-800">{new Date(work.started_at).toLocaleString('ru-RU')} · {STATUS[work.status] ?? work.status}</span>
                          <span className="block text-xs text-slate-500">Исполнители: {work.executors.join(', ') || '—'}</span>
                        </span>
                        <span className="text-xs text-slate-400">действий: {work.events}</span>
                      </button>
                      {open === work.id && (
                        <div className="divide-y divide-slate-100">
                          {events.map((event) => {
                            const view = describe(event)
                            return (
                              <div key={event.id} className="px-4 py-2.5 text-xs text-slate-600">
                                <div className="text-sm font-semibold text-slate-800">{view.title}{event.order_id ? ` · заказ №${event.order_id}` : ''}</div>
                                <div className="mt-0.5 font-mono"><ArchiveChange before={view.before} after={view.after} /></div>
                                {view.note && <div className="mt-0.5">{view.note}</div>}
                                <div className="mt-1 text-slate-400">{event.actor_name} · {event.device_name || 'Устройство'} · {archiveTime(event.occurred_at, event.data?.timezone)}</div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
        </div>
      </div>
    </div>
  )
}
