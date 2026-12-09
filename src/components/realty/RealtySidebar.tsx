import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

export type RealtySection = 'home' | 'base' | 'buyers'

const items: Array<{ key: RealtySection; label: string; icon: ReactNode }> = [
  {
    key: 'home',
    label: 'Главная',
    icon: (
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M3 10.5 12 4l9 6.5" />
        <path d="M5.5 9.5V20h13V9.5" />
        <path d="M9.5 20v-5h5V20" />
      </svg>
    ),
  },
  {
    key: 'base',
    label: 'База объектов',
    icon: (
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </svg>
    ),
  },
  {
    key: 'buyers',
    label: 'Покупатели',
    icon: (
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2" />
        <circle cx="9.5" cy="7" r="3.5" />
        <path d="M20 8a3 3 0 1 1-2.8-3" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      </svg>
    ),
  },
]

interface RealtySidebarProps {
  active: RealtySection
  collapsed?: boolean
  mobile?: boolean
  onSelect: (section: RealtySection) => void
  onToggleCollapsed?: () => void
  onNavigate?: () => void
}

export const RealtySidebar = ({
  active,
  collapsed = false,
  mobile = false,
  onSelect,
  onToggleCollapsed,
  onNavigate,
}: RealtySidebarProps) => {
  const isCompact = collapsed && !mobile
  const labelTransitionClass = cn(
    'min-w-0 overflow-hidden whitespace-nowrap transition-[opacity,transform] ease-out motion-reduce:transition-none',
    isCompact
      ? 'pointer-events-none -translate-x-1 opacity-0 duration-100 delay-0'
      : 'translate-x-0 opacity-100 duration-150 delay-150',
  )
  const navigationRowHeightClass = mobile ? 'h-10' : 'h-[34px]'

  return (
    <aside className={cn(
      'relative flex h-full w-full flex-col border-r border-slate-200',
      mobile ? 'bg-white' : 'bg-white/95',
    )}>
      {!mobile && onToggleCollapsed && (
        <button
          type="button"
          onClick={onToggleCollapsed}
          title={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
          aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
          className="absolute -right-3 top-5 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 shadow-sm transition hover:text-slate-700"
        >
          <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 transition-transform ${collapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m15 18-6-6 6-6" /></svg>
        </button>
      )}
      <div className={cn('relative shrink-0 overflow-hidden border-b border-slate-200', mobile ? 'h-16' : 'h-[76px]')}>
        <div className="absolute inset-y-0 left-4 flex w-[168px] items-center">
          <span className={cn('text-lg font-semibold tracking-tight text-slate-900', labelTransitionClass)}>Дома</span>
          <span className={cn(
            'absolute left-0 text-lg font-semibold text-slate-900 transition-opacity ease-out motion-reduce:transition-none',
            isCompact ? 'opacity-100 delay-150 duration-150' : 'pointer-events-none opacity-0 delay-0 duration-75',
          )}>Д</span>
        </div>
      </div>
      <div className={cn('flex-1 overflow-x-hidden overflow-y-auto px-2', mobile ? 'py-3' : 'py-4')}>
        <nav className="flex flex-col gap-0.5">
          {items.map((item) => (
            <button
              type="button"
              key={item.key}
              className={cn(
                'grid w-full grid-cols-[34px_minmax(0,1fr)] items-center overflow-hidden rounded-xl px-1 text-left font-medium transition-colors',
                navigationRowHeightClass,
                active === item.key
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
              onClick={() => { onSelect(item.key); onNavigate?.() }}
              title={isCompact ? item.label : undefined}
            >
              <span className={cn(
                'flex h-5.5 w-5.5 items-center justify-center justify-self-center rounded-md',
                active === item.key ? 'bg-white/15' : 'bg-slate-100 text-slate-500',
              )}>
                {item.icon}
              </span>
              <span className={cn('text-[15px] font-medium tracking-normal', labelTransitionClass)}>{item.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </aside>
  )
}
