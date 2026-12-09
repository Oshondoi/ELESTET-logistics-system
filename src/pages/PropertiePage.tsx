import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { RealtySidebar, type RealtySection } from '../components/realty/RealtySidebar'
import { ObjectBase } from '../components/realty/ObjectBase'
import { Topbar } from '../components/layout/Topbar'

const COLLAPSED_KEY = 'realty-sidebar-collapsed'

const sectionFromPath = (pathname: string): RealtySection => {
  if (pathname.startsWith('/propertie/base')) return 'base'
  if (pathname.startsWith('/propertie/buyers')) return 'buyers'
  return 'home'
}

const pathFromSection = (section: RealtySection) => {
  if (section === 'base') return '/propertie/base'
  if (section === 'buyers') return '/propertie/buyers'
  return '/propertie'
}

const titles: Record<RealtySection, string> = {
  home: 'Главная',
  base: 'База объектов',
  buyers: 'Покупатели',
}

interface PropertiePageProps {
  userName: string
  userEmail: string
  activeAccountId?: string
  unreadCount?: number
  showOwnerTools?: boolean
  showPromptTools?: boolean
  onProfileClick: () => void
  onSignOut: () => void
  onHomeClick: () => void
  onAdminClick: () => void
  onGlossaryClick: () => void
  onDiaryClick?: () => void
  onFinanceReportClick?: () => void
  onPromotionClick?: () => void
  onTzPromptsClick?: () => void
  onPropertieClick?: () => void
}

export const PropertiePage = ({
  userName,
  userEmail,
  activeAccountId,
  unreadCount,
  showOwnerTools,
  showPromptTools,
  onProfileClick,
  onSignOut,
  onHomeClick,
  onAdminClick,
  onGlossaryClick,
  onDiaryClick,
  onFinanceReportClick,
  onPromotionClick,
  onTzPromptsClick,
  onPropertieClick,
}: PropertiePageProps) => {
  const navigate = useNavigate()
  const location = useLocation()
  const section = sectionFromPath(location.pathname)
  const [collapsed, setCollapsed] = useState(() => window.localStorage.getItem(COLLAPSED_KEY) === 'true')
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    window.localStorage.setItem(COLLAPSED_KEY, String(collapsed))
  }, [collapsed])

  useEffect(() => {
    setMobileOpen(false)
  }, [section])

  const select = (next: RealtySection) => {
    const path = pathFromSection(next)
    if (location.pathname !== path) navigate(path)
  }

  return (
    <div className="flex h-full min-h-0 bg-white">
      <div className={`relative z-20 hidden h-full shrink-0 [contain:layout] transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] will-change-[width] motion-reduce:transition-none lg:block ${collapsed ? 'w-[68px]' : 'w-[200px]'}`}>
        <RealtySidebar
          active={section}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((current) => !current)}
          onSelect={select}
        />
      </div>
      {mobileOpen && (
        <div className="fixed inset-0 z-[9000] flex lg:hidden">
          <button
            type="button"
            aria-label="Закрыть меню"
            className="absolute inset-0 bg-slate-950/45"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative h-full w-[min(88vw,340px)] shadow-2xl">
            <RealtySidebar mobile active={section} onSelect={select} onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          title={titles[section]}
          onMenuClick={() => setMobileOpen(true)}
          userName={userName}
          userEmail={userEmail}
          isAdmin={showOwnerTools}
          activeAccountId={activeAccountId}
          unreadCount={unreadCount}
          onAdminClick={onAdminClick}
          onGlossaryClick={onGlossaryClick}
          onDiaryClick={onDiaryClick}
          onFinanceReportClick={onFinanceReportClick}
          onPromotionClick={onPromotionClick}
          onTzPromptsClick={showPromptTools ? onTzPromptsClick : undefined}
          onHomeClick={onHomeClick}
          onPropertieClick={onPropertieClick}
          onProfileClick={onProfileClick}
          onSignOut={onSignOut}
        />
        <div className="min-h-0 flex-1">
          {section === 'base' && <ObjectBase />}
        </div>
      </div>
    </div>
  )
}
