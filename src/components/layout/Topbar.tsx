import { useEffect, useRef, useState } from 'react'
import { NotificationsPanel } from '../ui/NotificationsPanel'
import { supabase } from '../../lib/supabase'

interface TopbarProps {
  title: string
  pageTabs?: Array<{
    label: string
    active: boolean
    onClick: () => void
  }>
  userName: string
  userEmail: string
  isAdmin?: boolean
  activeAccountId?: string
  unreadCount?: number
  onNotificationClick?: () => void
  onAdminClick?: () => void
  onTestsClick?: () => void
  onGlossaryClick?: () => void
  onDiaryClick?: () => void
  onTzPromptsClick?: () => void
  onFinanceReportClick?: () => void
  onPromotionClick?: () => void
  onHomeClick?: () => void
  onProfileClick: () => void
  onPropertieClick?: () => void
  onSignOut: () => void
  onMenuClick?: () => void
}

export const Topbar = ({ title, pageTabs, userName, userEmail, isAdmin, activeAccountId, unreadCount, onNotificationClick: _onNotificationClick, onAdminClick, onTestsClick, onGlossaryClick, onDiaryClick, onTzPromptsClick, onFinanceReportClick, onPromotionClick, onHomeClick, onProfileClick, onPropertieClick, onSignOut, onMenuClick }: TopbarProps) => {
  const initial = userName ? userName.charAt(0).toUpperCase() : (userEmail ? userEmail.charAt(0).toUpperCase() : '?')
  const displayName = userName || userEmail || 'Профиль'
  const [open, setOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [localUnread, setLocalUnread] = useState(unreadCount ?? 0)
  const ref = useRef<HTMLDivElement>(null)
  const notifRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setLocalUnread(unreadCount ?? 0) }, [unreadCount])

  // Realtime: новые уведомления → инкремент бейджа
  useEffect(() => {
    if (!activeAccountId || !supabase) return
    const channel = supabase
      .channel(`notif_bell_${activeAccountId}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .on('postgres_changes' as any, {
        event: 'INSERT',
        schema: 'public',
        table: 'batch_notifications',
        filter: `account_id=eq.${activeAccountId}`,
      }, () => {
        setLocalUnread((v) => v + 1)
      })
      .subscribe()
    return () => { void supabase?.removeChannel(channel) }
  }, [activeAccountId])

  useEffect(() => {
    if (!notifOpen) return
    const handler = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [notifOpen])

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  return (
    <div className="flex h-12 items-center justify-between border-b border-slate-200 bg-white px-4 lg:px-4">
      <div className="flex items-center gap-3">
        {onMenuClick && (
          <button type="button" onClick={onMenuClick} aria-label="Открыть меню" className="flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 lg:hidden">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
        )}
        {pageTabs?.length ? (
          <div className="flex h-12 items-stretch gap-5">
            {pageTabs.map((tab) => (
              <button key={tab.label} type="button" onClick={tab.onClick}
                className={`relative cursor-pointer text-lg font-semibold tracking-tight transition-colors ${tab.active ? 'text-slate-900' : 'text-slate-400 hover:text-slate-700'}`}>
                {tab.label}
                {tab.active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-violet-500" />}
              </button>
            ))}
          </div>
        ) : (
          <div className="max-w-[52vw] truncate text-base font-semibold tracking-tight text-slate-900 sm:text-xl">{title}</div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <div className="hidden items-center gap-2 lg:flex">
        {onHomeClick && (
          <button
            type="button"
            onClick={onHomeClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 10.5 12 4l9 6.5" />
              <path d="M5.5 9.5V20h13V9.5" />
              <path d="M9.5 20v-5h5V20" />
            </svg>
            Домой
          </button>
        )}
        {onTestsClick && (
          <button type="button" onClick={onTestsClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M9 3h6M10 3v7l-6 9a1.5 1.5 0 0 0 1.3 2h13.4a1.5 1.5 0 0 0 1.3-2l-6-9V3M7 15h10" />
            </svg>
            Тесты
          </button>
        )}
        {onFinanceReportClick && (
          <button
            type="button"
            onClick={onFinanceReportClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 20h16" />
              <path d="M7 16V9" />
              <path d="M12 16V5" />
              <path d="M17 16v-3" />
            </svg>
            Фин-отчет
          </button>
        )}
        {onDiaryClick && (
          <button
            type="button"
            onClick={onDiaryClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              <path d="M8 7h8M8 11h8M8 15h5" />
            </svg>
            Дневник
          </button>
        )}
        {onTzPromptsClick && (
          <button
            type="button"
            onClick={onTzPromptsClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="M9 9h6M9 12h6M9 15h4" />
              <path d="M7 9h.01M7 12h.01M7 15h.01" />
            </svg>
            Промпты ТЗ
          </button>
        )}
        {onPromotionClick && (
          <button
            type="button"
            onClick={onPromotionClick}
            className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 11l19-9-9 19-2-8-8-2z" />
            </svg>
            Продвижение
          </button>
        )}
        {isAdmin && (
          <>
            <button
              type="button"
              onClick={onGlossaryClick}
              className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
                <line x1="9" y1="10" x2="15" y2="10" />
                <line x1="9" y1="14" x2="13" y2="14" />
              </svg>
              Словарь
            </button>
            <button
              type="button"
              onClick={onAdminClick}
              className="flex h-7 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 2a5 5 0 0 1 5 5c0 1.7-.8 3.2-2.1 4.2L17 22H7l2.1-10.8A5 5 0 0 1 7 7a5 5 0 0 1 5-5Z" />
                <circle cx="12" cy="7" r="2" />
              </svg>
              Админ
            </button>
          </>
        )}
        </div>
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            aria-label="Уведомления"
            onClick={() => setNotifOpen((v) => !v)}
            className="relative flex h-7 w-7 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"
          >
            <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 5a4 4 0 0 0-4 4v2.5c0 .8-.3 1.6-.9 2.2L6 15h12l-1.1-1.3a3 3 0 0 1-.9-2.2V9a4 4 0 0 0-4-4Z" />
              <path d="M10 18a2 2 0 0 0 4 0" />
            </svg>
            {localUnread > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-violet-500 px-0.5 text-[9px] font-bold text-white leading-none">
                {localUnread > 99 ? '99+' : localUnread}
              </span>
            )}
          </button>
          {activeAccountId && (
            <NotificationsPanel
              open={notifOpen}
              accountId={activeAccountId}
              onClose={() => setNotifOpen(false)}
              onUnreadChange={(count) => setLocalUnread(count)}
            />
          )}
        </div>

        {/* Профиль-дропдаун */}
        <div className="relative" ref={ref}>
          <button
            type="button"
            aria-label="Профиль"
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-2 rounded-2xl bg-white px-1 py-1 hover:bg-slate-50"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-100 text-[11px] font-semibold text-blue-700">
              {initial}
            </span>
            <span className="hidden text-left sm:block">
              <span className="block text-sm font-medium leading-none text-slate-900">{displayName}</span>
              <span className="block max-w-[140px] truncate text-xs text-slate-500">{userEmail}</span>
            </span>
          </button>

          {open ? (
            <div className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-2xl border border-slate-200 bg-white py-1.5 shadow-lg">
              {/* Шапка */}
              <div className="border-b border-slate-100 px-4 pb-2.5 pt-2">
                <p className="text-sm font-semibold text-slate-900 truncate">{displayName}</p>
                <p className="mt-0.5 text-xs text-slate-400 truncate">{userEmail}</p>
              </div>

              {/* Пункты */}
              <div className="py-1">
                {onPropertieClick && (
                  <button
                    type="button"
                    onClick={() => { setOpen(false); onPropertieClick() }}
                    className="flex w-full items-center gap-2.5 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M4 7h16M4 12h10M4 17h16" />
                    </svg>
                    База объектов
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setOpen(false); onProfileClick() }}
                  className="flex w-full items-center gap-2.5 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <circle cx="12" cy="8" r="4" />
                    <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
                  </svg>
                  Настройки профиля
                </button>
              </div>

              <div className="border-t border-slate-100 py-1">
                <button
                  type="button"
                  onClick={() => { setOpen(false); onSignOut() }}
                  className="flex w-full items-center gap-2.5 px-4 py-2 text-sm text-rose-500 hover:bg-rose-50"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  Выйти из аккаунта
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
