import { useState, useEffect, useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { parseRolesPath, rolesHref } from '../lib/appRoute'
import { supabase } from '../lib/supabase'
import { getLogoUrl } from '../lib/companyLogo'
import { RoleFormModal } from '../components/roles/RoleFormModal'
import { Modal } from '../components/ui/Modal'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { DeleteConfirmModal } from '../components/ui/DeleteConfirmModal'
import {
  fetchMyPartners,
  sendPartnerRequest,
  respondToPartnerRequest,
  removePartner,
  fetchFbsOutsourceAccess,
  saveFbsOutsourceAccess,
} from '../services/outsourceService'
import { DEFAULT_PERMISSIONS } from '../types'
import { ensureRoleInviteLink } from '../services/roleInviteService'
import type { Account, FbsOutsourceAccess, Role, RoleFormValues, OutsourcePartner, RolePermissions, Store } from '../types'

// ─── Иконка щита ─────────────────────────────────────────────

const ShieldIcon = () => (
  <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
)

// ─── Бейдж доступов ───────────────────────────────────────────

const permLabels: Record<string, string> = {
  wms_view: 'Склад (просмотр)',
  wms_manage: 'Склад (управление)',
  wms_history: 'История склада',
  wms_inventory: 'Инвентаризация склада',
  wms_general_stock_manage: 'Общий остаток склада',
  shipments_view: 'Логистика (просмотр)',
  shipments_manage: 'Логистика (управление)',
  shipments_delete_any: 'Удаление поставок (любой статус)',
  shipments_delete_trip: 'Удаление рейсов',
  shipments_manage_payments: 'Управление оплатой',
  stores_view: 'Магазины (просмотр)',
  stores_manage: 'Магазины (управление)',
  brand_manage: 'Свой бренд (настройки)',
  brand_mail_manage: 'Свой бренд (почта)',
  stores_delete: 'Удаление магазинов',
  stores_sync: 'Синхронизация с WB',
  directories_view: 'Справочники (просмотр)',
  directories_manage: 'Справочники (управление)',
  directories_delete: 'Удаление справочников',
  directories_tariff_manage: 'Редактирование тарифов работ',
  stickers_view: 'Стикеры (просмотр)',
  stickers_manage: 'Стикеры (управление)',
  kiz_links_manage: 'Связка баркода и GTIN',
  stickers_delete: 'Удаление стикеров',
  stickers_import: 'Импорт из WB',
  teksher_disconnect: 'Отключение Teksher',
  reviews_view: 'Отзывы (просмотр)',
  reviews_manage: 'Отзывы (ответы)',
  reviews_ai: 'ИИ-ответы',
  reviews_automation: 'Автоматизация отзывов',
  fbs_view: 'FBS (просмотр)',
  fbs_sync: 'FBS (обновление)',
  fbs_full_sync: 'FBS (полная сверка)',
  fbs_assembly: 'FBS (сборка и КИЗ)',
  fbs_dispatch: 'FBS (передача)',
  fbs_stocks_manage: 'FBS (остатки WB)',
  fbs_work_release: 'FBS (освобождение работы)',
  roles_manage: 'Управление ролями',
  members_manage: 'Управление участниками',
}

// ─── Строка роли ─────────────────────────────────────────────

interface RoleRowProps {
  role: Role
  onEdit: (role: Role) => void
  onDelete: (role: Role) => void
  canManage?: boolean
}

const RoleRow = ({ role, onEdit, onDelete, canManage = true }: RoleRowProps) => {
  const enabledPerms = Object.entries(role.permissions)
    .filter(([, v]) => v)
    .map(([k]) => permLabels[k] ?? k)

  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-4 py-3.5 last:border-0">
      <div className="flex min-w-0 items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-500">
          <ShieldIcon />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">{role.name}</p>
          {role.assigned_users.length > 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-500">
              <svg viewBox="0 0 24 24" className="h-3 w-3 flex-shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
              </svg>
              <span className="mr-0.5 text-slate-400">{role.assigned_users.length}:</span>
              {role.assigned_users.map((user) => (
                <span key={user.user_id} className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-600">
                  {user.full_name || (user.short_id ? `U${user.short_id}` : 'Сотрудник')}
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-0.5 text-xs text-slate-400">Сотрудники не назначены</p>
          )}
          {enabledPerms.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {enabledPerms.map((label) => (
                <span
                  key={label}
                  className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500"
                >
                  {label}
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-0.5 text-xs text-slate-400">Нет доступов</p>
          )}
        </div>
      </div>

      <div className="flex h-7 flex-shrink-0 items-center gap-1">
        {canManage && (
        <>
        <button
          type="button"
          onClick={() => {
            void ensureRoleInviteLink(role.id)
              .then(({ token }) => {
                const url = `${window.location.origin}/role-join/${token}`
                void navigator.clipboard.writeText(url)
                window.alert('Ссылка для сотрудников скопирована.')
              })
              .catch((reason) => {
                window.alert(reason instanceof Error ? reason.message : 'Не удалось получить ссылку')
              })
          }}
          className="flex h-7 w-7 items-center justify-center rounded-xl text-slate-300 transition hover:bg-violet-50 hover:text-violet-600"
          title="Скопировать ссылку для сотрудников"
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M10 13a5 5 0 0 1 7.07 0l1.41 1.41a5 5 0 0 1-7.07 7.07l-1.77-1.77" />
            <path d="M14 11a5 5 0 0 0-7.07 0L5.52 12.4a5 5 0 1 0 7.07 7.07l1.77-1.77" />
          </svg>
        </button>
        {/* Редактировать */}
        <button
          type="button"
          onClick={() => onEdit(role)}
          className="flex h-7 w-7 items-center justify-center rounded-xl text-slate-300 transition hover:bg-blue-50 hover:text-blue-500"
          title="Редактировать"
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
        </button>
        {/* Удалить */}
        <button
          type="button"
          onClick={() => onDelete(role)}
          className="flex h-7 w-7 items-center justify-center rounded-xl text-slate-300 transition hover:bg-rose-50 hover:text-rose-500"
          title="Удалить"
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
        </button>
        </>
        )}
      </div>
    </div>
  )
}

// ─── Страница ─────────────────────────────────────────────────

interface RolesPageProps {
  roles: Role[]
  accounts: Account[]
  stores: Store[]
  activeAccountId: string
  activeAccountShortId?: number | null
  isLoading: boolean
  onAdd: (values: RoleFormValues) => Promise<Role>
  onUpdate: (roleId: string, values: Partial<RoleFormValues>) => Promise<Role>
  onDelete: (roleId: string) => Promise<void>
  onClone: (role: Role, targetAccountId: string) => Promise<void>
  canManage?: boolean
  isOwnerOrAdmin?: boolean
}

export const RolesPage = ({
  roles,
  accounts,
  stores,
  activeAccountId,
  activeAccountShortId,
  isLoading,
  onAdd,
  onUpdate,
  onDelete,
  onClone,
  canManage = true,
  isOwnerOrAdmin = false,
}: RolesPageProps) => {
  const location = useLocation()
  const navigate = useNavigate()
  const rolesRoute = parseRolesPath(location.pathname)
  const mainTab = rolesRoute.main
  const outsourceTab = rolesRoute.outsource === 'customers' ? 'services' : rolesRoute.outsource
  const invitesSubTab = rolesRoute.invites

  const handleSetMainTab = (tab: 'employees' | 'outsource') => {
    const href = rolesHref({ main: tab, outsource: rolesRoute.outsource, invites: rolesRoute.invites })
    if (location.pathname !== href) navigate(href)
  }
  const handleSetOutsourceTab = (tab: 'partners' | 'services' | 'invites') => {
    const href = rolesHref({
      main: 'outsource',
      outsource: tab === 'services' ? 'customers' : tab,
      invites: 'incoming',
    })
    if (location.pathname !== href) navigate(href)
  }
  const handleSetInvitesSubTab = (tab: 'incoming' | 'outgoing') => {
    const href = rolesHref({ main: 'outsource', outsource: 'invites', invites: tab })
    if (location.pathname !== href) navigate(href)
  }

  // Стейт роли / удаления
  const [modalOpen, setModalOpen] = useState(false)
  const [editingRole, setEditingRole] = useState<Role | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Role | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [roleSearch, setRoleSearch] = useState('')

  // Аутсорс: партнёры
  const [partners, setPartners] = useState<OutsourcePartner[]>([])
  const [partnersLoading, setPartnersLoading] = useState(false)
  const [partnersError, setPartnersError] = useState<string | null>(null)


  // Аутсорс: отправить приглашение
  const [inviteInput, setInviteInput] = useState('')
  const [isSendingInvite, setIsSendingInvite] = useState(false)
  const [inviteMsg, setInviteMsg] = useState<{ text: string; ok: boolean } | null>(null)

  // Аутсорс: ответ на приглашение (по id → состояние)
  const [respondingId, setRespondingId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [fbsAccessTarget, setFbsAccessTarget] = useState<OutsourcePartner | null>(null)
  const [fbsAccess, setFbsAccess] = useState<FbsOutsourceAccess | null>(null)
  const [fbsStock, setFbsStock] = useState<{ warehouse_id: string | null; warehouses: Array<{ id: string; name: string }> } | null>(null)
  useEffect(() => {
    setFbsStock(null)
    if (!fbsAccessTarget || !supabase) return
    let cancelled = false
    void (supabase as any).rpc('get_fbs_outsource_stock', { p_connection_id: fbsAccessTarget.connection_id })
      .then(({ data }: { data: typeof fbsStock }) => { if (!cancelled && data) setFbsStock(data) })
    return () => { cancelled = true }
  }, [fbsAccessTarget])
  const [fbsAccessLoading, setFbsAccessLoading] = useState(false)
  const [fbsAccessSaving, setFbsAccessSaving] = useState(false)
  const [fbsAccessError, setFbsAccessError] = useState<string | null>(null)

  const loadPartners = useCallback(async () => {
    if (!activeAccountId) return
    setPartnersLoading(true)
    setPartnersError(null)
    try {
      const data = await fetchMyPartners(activeAccountId)
      setPartners(data)
    } catch (e) {
      setPartnersError(e instanceof Error ? e.message : 'Ошибка загрузки')
    } finally {
      setPartnersLoading(false)
    }
  }, [activeAccountId])

  useEffect(() => {
    if (mainTab === 'outsource') {
      void loadPartners()
    }
  }, [mainTab, outsourceTab, loadPartners])

  const handleSendInvite = async () => {
    // Принимаем любой формат: С-45, C45, с 45, С - 14, c-14 и т.д. — берём только цифры
    const digits = inviteInput.replace(/\D/g, '')
    const shortId = parseInt(digits, 10)
    if (!digits || isNaN(shortId) || shortId <= 0) {
      setInviteMsg({ text: 'Введите корректный ID компании (например C1234)', ok: false })
      return
    }
    setIsSendingInvite(true)
    setInviteMsg(null)
    try {
      const result = await sendPartnerRequest(activeAccountId, shortId)
      if (result?.error) {
        setInviteMsg({ text: result.error, ok: false })
      } else {
        setInviteMsg({ text: 'Приглашение отправлено', ok: true })
        setInviteInput('')
        await loadPartners()
      }
    } catch (e) {
      setInviteMsg({ text: e instanceof Error ? e.message : 'Ошибка', ok: false })
    } finally {
      setIsSendingInvite(false)
    }
  }

  const handleRespond = async (connectionId: string, accept: boolean) => {
    setRespondingId(connectionId)
    try {
      const result = await respondToPartnerRequest(connectionId, accept)
      if (result?.error) {
        alert(result.error)
      } else {
        await loadPartners()
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setRespondingId(null)
    }
  }

  const handleRemovePartner = async (connectionId: string) => {
    if (!confirm('Удалить партнёра? Это действие нельзя отменить.')) return
    setRemovingId(connectionId)
    try {
      await removePartner(connectionId)
      await loadPartners()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setRemovingId(null)
    }
  }

  const openFbsAccess = async (partner: OutsourcePartner) => {
    setFbsAccessTarget(partner)
    setFbsAccess(null)
    setFbsAccessError(null)
    setFbsAccessLoading(true)
    try {
      setFbsAccess(await fetchFbsOutsourceAccess(partner.connection_id))
    } catch (e) {
      setFbsAccessError(e instanceof Error ? e.message : 'Не удалось загрузить доступ FBS')
    } finally {
      setFbsAccessLoading(false)
    }
  }

  const updateFbsAccessPermission = (key: keyof RolePermissions, value: boolean) => {
    setFbsAccess((current) => {
      if (!current) return current
      const permissions = { ...DEFAULT_PERMISSIONS, ...current.permissions, [key]: value }
      const actionKeys: Array<keyof RolePermissions> = [
        'fbs_sync', 'fbs_full_sync', 'fbs_assembly', 'fbs_dispatch', 'fbs_stocks_manage',
      ]
      if (value && actionKeys.includes(key)) permissions.fbs_view = true
      if (key === 'fbs_view' && !value) actionKeys.forEach((actionKey) => { permissions[actionKey] = false })
      return { ...current, permissions }
    })
  }

  const handleSaveFbsAccess = async () => {
    if (!fbsAccessTarget || !fbsAccess) return
    setFbsAccessSaving(true)
    setFbsAccessError(null)
    try {
      const saved = await saveFbsOutsourceAccess(
        fbsAccessTarget.connection_id,
        fbsAccess.store_ids,
        fbsAccess.permissions,
        fbsAccess.enabled,
      )
      if (fbsStock && supabase) {
        const { error: stockError } = await (supabase as any).rpc('save_fbs_outsource_stock', {
          p_connection_id: fbsAccessTarget.connection_id, p_warehouse_id: fbsStock.warehouse_id,
        })
        if (stockError) throw new Error(stockError.message)
      }
      setFbsAccess(saved)
      setFbsAccessTarget(null)
    } catch (e) {
      setFbsAccessError(e instanceof Error ? e.message : 'Не удалось сохранить доступ FBS')
    } finally {
      setFbsAccessSaving(false)
    }
  }

  const handleOpenCreate = () => {
    setEditingRole(null)
    setModalOpen(true)
  }

  const handleOpenEdit = (role: Role) => {
    setEditingRole(role)
    setModalOpen(true)
  }

  const handleSubmit = async (values: RoleFormValues) => {
    if (editingRole) {
      await onUpdate(editingRole.id, values)
    } else {
      await onAdd(values)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setIsDeleting(true)
    setDeleteError(null)
    try {
      await onDelete(deleteTarget.id)
      setDeleteTarget(null)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Ошибка удаления')
    } finally {
      setIsDeleting(false)
    }
  }

  const filteredRoles = roleSearch.trim()
    ? roles.filter((r) => r.name.toLowerCase().includes(roleSearch.toLowerCase()))
    : roles

  return (
    <>
      {/* Главная навигация */}
      <div className="mb-4 flex gap-1 rounded-2xl bg-slate-100 p-1 w-fit">
        {([
          { key: 'employees', label: 'Сотрудники' },
          { key: 'outsource', label: 'Аутсорс' },
        ] as const).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => handleSetMainTab(tab.key)}
            className={`rounded-xl px-4 py-1.5 text-sm font-medium transition ${
              mainTab === tab.key
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── Вкладка: Сотрудники ── */}
      {mainTab === 'employees' && (
        <div className="space-y-4">
          <Card className="rounded-3xl p-2.5">
            <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
              <input
                type="text"
                value={roleSearch}
                onChange={(e) => setRoleSearch(e.target.value)}
                placeholder={
                  isLoading
                    ? 'Загрузка...'
                    : roles.length === 0
                    ? 'Ролей ещё нет'
                    : `Поиск среди ${roles.length} ${roles.length === 1 ? 'роли' : roles.length < 5 ? 'ролей' : 'ролей'}...`
                }
                autoComplete="off"
                className="h-10 min-w-[260px] rounded-2xl bg-slate-100 px-4 text-sm text-slate-600 placeholder:text-slate-400 focus:outline-none focus:bg-slate-50 focus:ring-2 focus:ring-blue-100"
              />
              <div className="flex items-center gap-2.5">
                {canManage && (
                  <Button className="h-10 rounded-2xl px-5" onClick={handleOpenCreate}>
                    + Создать роль
                  </Button>
                )}
              </div>
            </div>
          </Card>

          <Card className="overflow-hidden rounded-3xl">
            {isLoading ? (
              <div className="px-4 py-8 text-center text-sm text-slate-400">Загрузка...</div>
            ) : filteredRoles.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-300">
                  <ShieldIcon />
                </div>
                <div>
                  <p className="text-sm font-medium text-slate-700">
                    {roleSearch ? `Нет ролей по запросу «${roleSearch}»` : 'Нет ролей'}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {roleSearch ? 'Попробуйте изменить запрос' : 'Создайте роль и настройте доступы для участников компании'}
                  </p>
                </div>
                {canManage && !roleSearch && (
                  <Button className="mt-1 h-10 rounded-2xl px-5" onClick={handleOpenCreate}>
                    + Создать роль
                  </Button>
                )}
              </div>
            ) : (
              filteredRoles.map((role) => (
                <RoleRow
                  key={role.id}
                  role={role}
                  onEdit={handleOpenEdit}
                  onDelete={setDeleteTarget}
                  canManage={canManage}
                />
              ))
            )}
          </Card>
        </div>
      )}

      {/* ── Вкладка: Аутсорс ── */}
      {mainTab === 'outsource' && (
        <div className="space-y-4">
          {/* Подвкладки */}
          <div className="flex gap-1 rounded-2xl bg-slate-100 p-1 w-fit">
            {([
              { key: 'partners', label: 'Исполнители' },
              { key: 'services', label: 'Заказчики' },
              { key: 'invites', label: 'Приглашения' },
            ] as const).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleSetOutsourceTab(tab.key)}
                className={`rounded-xl px-4 py-1.5 text-sm font-medium transition ${
                  outsourceTab === tab.key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* ── Подвкладка: Аутсорс (партнёры + форма приглашения) ── */}
          {outsourceTab === 'partners' && (
            <div className="space-y-4">
              {/* Мой ID */}
              {activeAccountShortId != null && (() => {
                const myAccount = accounts.find(a => a.id === activeAccountId)
                const myLogo = myAccount ? getLogoUrl(myAccount) : null
                const myInitial = (myAccount?.name?.charAt(0) ?? '?').toUpperCase()
                return (
                  <Card className="rounded-3xl p-4">
                    <div className="flex items-center gap-3">
                      <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-violet-100">
                        {myLogo ? (
                          <img src={myLogo} alt="logo" className="h-full w-full object-cover" />
                        ) : (
                          <span className="text-xl font-bold text-violet-600">{myInitial}</span>
                        )}
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">Ваш ID компании (для приглашений)</p>
                        <p className="font-mono text-lg font-bold text-slate-800">C{activeAccountShortId}</p>
                      </div>
                    </div>
                  </Card>
                )
              })()}

              {/* Форма: отправить приглашение */}
              <Card className="rounded-3xl p-4">
                <p className="mb-3 text-sm font-semibold text-slate-700">Пригласить компанию</p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={inviteInput}
                    onChange={(e) => { setInviteInput(e.target.value); setInviteMsg(null) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') void handleSendInvite() }}
                    placeholder="ID компании (например C1234)"
                    className="h-10 flex-1 rounded-2xl bg-slate-100 px-4 text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    disabled={isSendingInvite}
                  />
                  <Button
                    className="h-10 rounded-2xl px-5"
                    onClick={() => void handleSendInvite()}
                    disabled={isSendingInvite || !inviteInput.trim()}
                  >
                    {isSendingInvite ? 'Отправка...' : 'Пригласить'}
                  </Button>
                </div>
                {inviteMsg && (
                  <p className={`mt-2 text-xs ${inviteMsg.ok ? 'text-emerald-600' : 'text-rose-500'}`}>
                    {inviteMsg.text}
                  </p>
                )}
              </Card>

              {/* Принятые партнёры */}
              {partnersLoading ? (
                <div className="py-6 text-center text-sm text-slate-400">Загрузка...</div>
              ) : partnersError ? (
                <div className="py-4 text-center text-sm text-rose-500">{partnersError}</div>
              ) : partners.filter((p) => p.status === 'accepted' && p.is_requester).length > 0 ? (
                <Card className="overflow-hidden rounded-3xl">
                  {partners
                    .filter((p) => p.status === 'accepted' && p.is_requester)
                    .map((p) => (
                      <div
                        key={p.connection_id}
                        className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3.5 last:border-0"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {/* Аватар-логотип */}
                          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-violet-100 text-sm font-bold text-violet-600 uppercase">
                            {p.partner_name?.charAt(0) ?? '?'}
                          </div>
                          <span className="font-mono text-xs text-slate-400 flex-shrink-0">C{p.partner_short_id}</span>
                          <span className="text-sm font-semibold text-slate-900 truncate">{p.partner_name}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {isOwnerOrAdmin && (
                            <button
                              type="button"
                              onClick={() => void openFbsAccess(p)}
                              className="rounded-xl bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 transition hover:bg-violet-100"
                            >
                              Доступ FBS
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={removingId === p.connection_id}
                            onClick={() => void handleRemovePartner(p.connection_id)}
                            className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                          >
                            {removingId === p.connection_id ? 'Удаление...' : 'Удалить'}
                          </button>
                        </div>
                      </div>
                    ))}
                </Card>
              ) : (
                <Card className="rounded-3xl">
                  <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-300">
                      <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                      </svg>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-slate-700">Партнёров пока нет</p>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Пригласите компанию-партнёра по её ID
                      </p>
                    </div>
                  </div>
                </Card>
              )}
            </div>
          )}

          {/* ── Подвкладка: Мои услуги ── */}
          {outsourceTab === 'services' && (() => {
            const myClients = partners.filter((p) => p.status === 'accepted' && !p.is_requester)
            return (
              <div>
                {partnersLoading ? (
                  <div className="py-6 text-center text-sm text-slate-400">Загрузка...</div>
                ) : myClients.length === 0 ? (
                  <Card className="rounded-3xl">
                    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-300">
                        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                          <circle cx="9" cy="7" r="4" />
                          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                        </svg>
                      </div>
                      <div>
                        <p className="text-sm font-medium text-slate-700">Нет компаний-клиентов</p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          Здесь будут компании, которые пригласили вас как исполнителя
                        </p>
                      </div>
                    </div>
                  </Card>
                ) : (
                  <Card className="overflow-hidden rounded-3xl">
                    {myClients.map((p) => (
                      <div
                        key={p.connection_id}
                        className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3.5 last:border-0"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-violet-100 text-sm font-bold text-violet-600 uppercase">
                            {p.partner_name?.charAt(0) ?? '?'}
                          </div>
                          <span className="font-mono text-xs text-slate-400 flex-shrink-0">C{p.partner_short_id}</span>
                          <span className="text-sm font-semibold text-slate-900 truncate">{p.partner_name}</span>
                        </div>
                      </div>
                    ))}
                  </Card>
                )}
              </div>
            )
          })()}

          {/* ── Подвкладка: Приглашения ── */}
          {outsourceTab === 'invites' && (
            <div className="space-y-4">
              {/* Суб-табы */}
              <div className="flex gap-1 rounded-2xl bg-slate-100 p-1 w-fit">
                {([
                  { key: 'incoming', label: 'Приглашён' },
                  { key: 'outgoing', label: 'Пригласили' },
                ] as const).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => handleSetInvitesSubTab(tab.key)}
                    className={`rounded-xl px-4 py-1.5 text-sm font-medium transition ${
                      invitesSubTab === tab.key
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {partnersLoading ? (
                <div className="py-6 text-center text-sm text-slate-400">Загрузка...</div>
              ) : partnersError ? (
                <div className="py-4 text-center text-sm text-rose-500">{partnersError}</div>
              ) : invitesSubTab === 'incoming' ? (
                /* Входящие (Приглашён) */
                partners.filter((p) => !p.is_requester && p.status === 'pending').length > 0 ? (
                  <Card className="overflow-hidden rounded-3xl">
                    {partners
                      .filter((p) => !p.is_requester && p.status === 'pending')
                      .map((p) => (
                        <div
                          key={p.connection_id}
                          className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3.5 last:border-0"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-violet-100 text-sm font-bold text-violet-600 uppercase">
                              {p.partner_name?.charAt(0) ?? '?'}
                            </div>
                            <span className="font-mono text-xs text-slate-400 flex-shrink-0">C{p.partner_short_id}</span>
                            <span className="text-sm font-semibold text-slate-900 truncate">{p.partner_name}</span>
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={respondingId === p.connection_id}
                              onClick={() => void handleRespond(p.connection_id, true)}
                              className="rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-600 transition hover:bg-emerald-100 disabled:opacity-50"
                            >
                              Принять
                            </button>
                            <button
                              type="button"
                              disabled={respondingId === p.connection_id}
                              onClick={() => void handleRespond(p.connection_id, false)}
                              className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                            >
                              Отклонить
                            </button>
                          </div>
                        </div>
                      ))}
                  </Card>
                ) : (
                  <Card className="rounded-3xl px-4 py-4 text-sm text-slate-400">
                    Нет входящих приглашений
                  </Card>
                )
              ) : (
                /* Исходящие (Пригласили) */
                partners.filter((p) => p.is_requester && p.status !== 'accepted').length > 0 ? (
                  <Card className="overflow-hidden rounded-3xl">
                    {partners
                      .filter((p) => p.is_requester && p.status !== 'accepted')
                      .map((p) => (
                        <div
                          key={p.connection_id}
                          className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3.5 last:border-0"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-violet-100 text-sm font-bold text-violet-600 uppercase">
                              {p.partner_name?.charAt(0) ?? '?'}
                            </div>
                            <span className="font-mono text-xs text-slate-400 flex-shrink-0">C{p.partner_short_id}</span>
                            <span className="text-sm font-semibold text-slate-900 truncate">{p.partner_name}</span>
                          </div>
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                              p.status === 'pending'
                                ? 'bg-amber-50 text-amber-600'
                                : 'bg-rose-50 text-rose-600'
                            }`}
                          >
                            {p.status === 'pending' ? 'Ожидает ответа' : 'Отклонено'}
                          </span>
                        </div>
                      ))}
                  </Card>
                ) : (
                  <Card className="rounded-3xl px-4 py-4 text-sm text-slate-400">
                    Нет отправленных приглашений
                  </Card>
                )
              )}
            </div>
          )}
        </div>
      )}

      <RoleFormModal
        open={modalOpen}
        initialValues={editingRole ?? undefined}
        accounts={accounts}
        stores={stores}
        currentAccountId={activeAccountId}
        onClose={() => { setModalOpen(false); setEditingRole(null) }}
        onSubmit={handleSubmit}
        onClone={onClone}
      />

      <Modal
        open={Boolean(fbsAccessTarget)}
        title="Доступ исполнителя к FBS"
        description={fbsAccessTarget ? `Компания «${fbsAccessTarget.partner_name}»` : undefined}
        onClose={() => { if (!fbsAccessSaving) setFbsAccessTarget(null) }}
        footer={fbsAccess ? (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setFbsAccessTarget(null)} disabled={fbsAccessSaving}>Отмена</Button>
            <Button onClick={() => void handleSaveFbsAccess()} disabled={fbsAccessSaving}>
              {fbsAccessSaving ? 'Сохранение...' : 'Сохранить'}
            </Button>
          </div>
        ) : undefined}
      >
        {fbsAccessLoading ? (
          <div className="py-8 text-center text-sm text-slate-400">Загрузка...</div>
        ) : fbsAccessError ? (
          <div className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-600">{fbsAccessError}</div>
        ) : fbsAccess ? (
          <div className="space-y-5">
            <label className="flex items-center justify-between gap-4 rounded-2xl border border-violet-100 bg-violet-50/60 px-4 py-3">
              <span>
                <span className="block text-sm font-semibold text-slate-800">Разрешить работу с FBS</span>
                <span className="block text-xs text-slate-500">Доступ действует только для выбранных магазинов и действий</span>
              </span>
              <input
                type="checkbox"
                checked={fbsAccess.enabled}
                onChange={(event) => setFbsAccess((current) => current ? { ...current, enabled: event.target.checked } : current)}
                className="h-5 w-5 accent-violet-600"
              />
            </label>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Магазины</p>
              <div className="grid max-h-44 gap-1 overflow-y-auto rounded-2xl border border-slate-200 p-2">
                {fbsAccess.stores.length === 0 ? (
                  <span className="px-2 py-2 text-sm text-slate-400">Нет магазинов с API-ключом WB</span>
                ) : fbsAccess.stores.map((store) => (
                  <label key={store.id} className="flex items-center gap-2 rounded-xl px-2 py-2 text-sm hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={fbsAccess.store_ids.includes(store.id)}
                      onChange={(event) => setFbsAccess((current) => current ? {
                        ...current,
                        store_ids: event.target.checked
                          ? [...new Set([...current.store_ids, store.id])]
                          : current.store_ids.filter((id) => id !== store.id),
                      } : current)}
                      className="accent-violet-600"
                    />
                    <span>{store.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Действия</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  ['fbs_view', 'Просмотр FBS'],
                  ['fbs_sync', 'Быстрое обновление'],
                  ['fbs_full_sync', 'Полная сверка с WB'],
                  ['fbs_assembly', 'Сборка, КИЗ и печать'],
                  ['fbs_dispatch', 'Передача в доставку'],
                  ['fbs_stocks_manage', 'Изменение остатков WB'],
                ] as Array<[keyof RolePermissions, string]>).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 rounded-xl border border-slate-100 px-3 py-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={fbsAccess.permissions[key] === true}
                      onChange={(event) => updateFbsAccessPermission(key, event.target.checked)}
                      className="accent-violet-600"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
            {fbsStock && (
              <label className="block">
                <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-slate-400">Склад ELESTET для списания в «Быстрой печати»</span>
                <select
                  value={fbsStock.warehouse_id ?? ''}
                  onChange={(event) => setFbsStock((current) => current ? { ...current, warehouse_id: event.target.value || null } : current)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
                >
                  <option value="">Без учёта склада</option>
                  {fbsStock.warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
                </select>
              </label>
            )}
            {fbsAccess.enabled && fbsAccess.store_ids.length === 0 && (
              <p className="text-xs font-medium text-amber-600">Выберите хотя бы один магазин — без этого доступа не будет.</p>
            )}
          </div>
        ) : null}
      </Modal>

      <DeleteConfirmModal
        open={Boolean(deleteTarget)}
        title="Удалить роль"
        description={`Роль «${deleteTarget?.name ?? ''}» будет удалена без возможности восстановления.`}
        isSubmitting={isDeleting}
        error={deleteError}
        onClose={() => { if (!isDeleting) { setDeleteTarget(null); setDeleteError(null) } }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  )
}
