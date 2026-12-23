import { useEffect, useId, useRef, useState } from 'react'
import { fetchExecutorAccount, fetchRecentExecutorAccounts, searchExecutorAccounts } from '../../services/requestService'
import type { ExecutorAccountSearchResult } from '../../types'

export function RequestExecutorSelect({ value, onChange, accountId, selfAccount = null, disabled = false, excludeAccountId, form = false }: {
  value: ExecutorAccountSearchResult | null
  onChange: (value: ExecutorAccountSearchResult) => void
  accountId?: string
  selfAccount?: ExecutorAccountSearchResult | null
  disabled?: boolean
  excludeAccountId?: string | null
  form?: boolean
}) {
  const id = useId(), root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false), [query, setQuery] = useState('')
  const [recent, setRecent] = useState<ExecutorAccountSearchResult[]>([])
  const [results, setResults] = useState<ExecutorAccountSearchResult[]>([])
  const [self, setSelf] = useState<ExecutorAccountSearchResult | null>(selfAccount)
  const [loading, setLoading] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    setSelf(selfAccount)
    if (accountId) void fetchExecutorAccount(accountId).then(row => { if (!cancelled && row) setSelf(row) }).catch(() => { if (!cancelled && !selfAccount) setSelf(null) })
    return () => { cancelled = true }
  }, [accountId, selfAccount?.id, selfAccount?.short_id, selfAccount?.name])
  useEffect(() => {
    let cancelled = false
    setRecent([])
    if (accountId) void fetchRecentExecutorAccounts(accountId).then(rows => { if (!cancelled) setRecent(rows) }).catch(() => { if (!cancelled) setError('Не удалось загрузить список. Используйте поиск.') })
    return () => { cancelled = true }
  }, [accountId, open])
  useEffect(() => {
    let cancelled = false
    setResults([])
    setError('')
    setLoading(Boolean(open && query.trim()))
    if (!open || !query.trim()) return
    const timer = window.setTimeout(() => {
      void searchExecutorAccounts(query.trim()).then(rows => { if (!cancelled) setResults(rows) })
        .catch(() => { if (!cancelled) setError('Не удалось выполнить поиск. Повторите попытку.') })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [open, query])
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) { setOpen(false); if (form) setQuery('') } }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open, form])
  const choose = (row: ExecutorAccountSearchResult) => { onChange(row); setOpen(false); setQuery('') }
  const label = (row: ExecutorAccountSearchResult) => `C-${row.short_id} · ${row.name}${row.id === accountId ? ' (Моя)' : ''}`
  const option = (row: ExecutorAccountSearchResult) => row.id === excludeAccountId ? null : <button type="button" key={row.id} onMouseDown={event => event.preventDefault()} onClick={() => choose(row)} className={form ? 'flex w-full items-center border-b border-slate-100 px-3 py-2 text-left text-sm font-normal normal-case tracking-normal text-slate-800 last:border-0 hover:bg-slate-50' : 'block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-blue-50 focus:bg-blue-50'}>{label(row)}</button>
  const selfVisible = self && self.id !== excludeAccountId ? self : null
  const recentVisible = recent.filter(row => row.id !== excludeAccountId && row.id !== selfVisible?.id)
  const listRows = [...(selfVisible ? [selfVisible] : []), ...recentVisible]
  const searchRows = results.filter(row => row.id !== excludeAccountId && !listRows.some(item => item.id === row.id))
  const showFormList = open && (listRows.length > 0 || loading || Boolean(error) || Boolean(query.trim()))
  const fieldClass = 'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none placeholder:font-normal placeholder:normal-case placeholder:tracking-normal placeholder:text-slate-400 focus:border-emerald-400 disabled:bg-slate-50'
  return <div ref={root} className={form ? 'flex h-full min-h-0 flex-col' : 'relative text-sm'} onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); if (form) setQuery(''); event.stopPropagation() } }}>
    <label id={id} className={form ? 'block text-xs font-semibold uppercase tracking-wide text-slate-500' : 'block text-xs font-medium text-slate-500'}>Получатель</label>
    {form ? (
      <input
        aria-labelledby={id}
        disabled={disabled}
        value={open ? query : (value ? label(value) : '')}
        placeholder="Выберите получателя"
        inputMode="numeric"
        onFocus={() => setOpen(true)}
        onChange={event => { setOpen(true); setQuery(event.target.value.replace(/\D/g, '')) }}
        className={fieldClass}
      />
    ) : (
      <button type="button" aria-labelledby={id} aria-expanded={open} disabled={disabled} onClick={() => setOpen(current => !current)} className="mt-1 flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100 disabled:opacity-50">
        <span className={value ? undefined : 'text-slate-400'}>{value ? label(value) : 'Выберите получателя'}</span>
        <svg viewBox="0 0 20 20" aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400"><path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    )}
    {(form ? showFormList : open) && <div className={form ? 'mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white' : 'absolute z-20 mt-1 w-full rounded-xl border bg-white p-2 shadow-xl'}>
      <div className={form ? undefined : 'max-h-44 overflow-y-auto'}>
        {!form && <p className="px-3 py-1 text-xs text-slate-500">Работали вместе</p>}
        {listRows.length ? listRows.map(option) : !form ? <p className="px-3 py-2 text-xs font-normal normal-case tracking-normal text-slate-400">Пока нет подтверждённых заявок</p> : null}
      </div>
      {!form && <div className="my-2 flex items-center gap-2 px-3"><span aria-hidden="true" className="font-semibold">C-</span><input autoFocus aria-label="ID исполнителя" inputMode="numeric" pattern="[0-9]*" maxLength={10} placeholder="ID" value={query} onChange={event => setQuery(event.target.value.replace(/\D/g, ''))} className="h-16 w-16 rounded-lg border px-1 text-center font-semibold" /></div>}
      {(loading || error || searchRows.length > 0 || (query.trim() && !results.length)) && <div className={form ? 'border-t border-slate-100' : 'max-h-44 overflow-y-auto'}>
        {loading ? <p className="px-3 py-2 text-sm text-slate-400">Поиск…</p> : error ? <p role="alert" className="px-3 py-2 text-sm text-rose-600">{error}</p> : searchRows.length ? searchRows.map(option) : <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
      </div>}
    </div>}
  </div>
}
