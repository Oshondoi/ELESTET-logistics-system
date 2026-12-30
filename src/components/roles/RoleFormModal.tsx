import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Modal } from '../ui/Modal'
import type { Account, ResolvedUser, Role, RoleFormValues, RolePermissions, Store } from '../../types'
import { DEFAULT_PERMISSIONS } from '../../types'
import { resolveAccountUser } from '../../services/roleService'

// ─── Группы прав ─────────────────────────────────────────────

interface PermItem { key: keyof RolePermissions; label: string }

interface PermGroup {
  label: string
  items: PermItem[]
  subItems?: PermItem[]
}

const PERMISSION_GROUPS: PermGroup[] = [
  { label: 'Свой бренд', items: [{ key: 'brand_manage', label: 'Настройка бренда и логотипов' }, { key: 'brand_mail_manage', label: 'Почта бренда и резервная отправка' }] },
  {
    label: 'Склад',
    items: [
      { key: 'wms_view', label: 'Просмотр склада и адресов' },
      { key: 'wms_manage', label: 'Размещение и перемещение коробов' },
    ],
    subItems: [
      { key: 'wms_history', label: 'Просмотр истории склада' },
      { key: 'wms_inventory', label: 'Проведение инвентаризации' },
      { key: 'wms_general_stock_manage', label: 'Изменение общего остатка склада' },
    ],
  },
  {
    label: 'Фулфилмент',
    items: [
      { key: 'fulfillment_view', label: 'Просмотр фулфилмента' },
      { key: 'request_view', label: 'Просмотр заявок' },
      { key: 'request_create', label: 'Создание и редактирование заявок' },
      { key: 'request_manage', label: 'Разбор, принятие и отклонение заявок' },
      { key: 'request_history_view', label: 'Просмотр истории заявок' },
      { key: 'client_portal_access_manage', label: 'Создание клиентской ссылки' },
      { key: 'fulfillment_manage', label: 'Управление партиями и этапами' },
    ],
    subItems: [
      { key: 'fulfillment_otk_assign', label: 'Выбор исполнителя в ОТК' },
      { key: 'fulfillment_stage_jump', label: 'Навигация по этапам (просмотр истории)' },
      { key: 'fulfillment_packing_autoadd', label: 'Авто-добавление при сканировании (упаковка)' },
      { key: 'fulfillment_supply_delete_locked', label: 'Удаление поставок после завершения этапа' },
    ],
  },
  {
    label: 'FBS Заказы',
    items: [
      { key: 'fbs_view', label: 'Просмотр FBS' },
      { key: 'fbs_assembly', label: 'Сборка, КИЗ и печать' },
    ],
    subItems: [
      { key: 'fbs_sync', label: 'Быстрое обновление' },
      { key: 'fbs_full_sync', label: 'Полная сверка с WB' },
      { key: 'fbs_dispatch', label: 'Передача поставки в доставку' },
      { key: 'fbs_stocks_manage', label: 'Изменение остатков на складах WB' },
      { key: 'fbs_work_release', label: 'Освобождение чужой работы сканирования' },
    ],
  },
  {
    label: 'Логистика',
    items: [
      { key: 'shipments_view', label: 'Просмотр отправлений' },
      { key: 'shipments_manage', label: 'Управление отправлениями' },
    ],
    subItems: [
      { key: 'shipments_delete_any', label: 'Удаление поставок в любом статусе' },
      { key: 'shipments_delete_trip', label: 'Удаление рейсов целиком' },
      { key: 'shipments_manage_payments', label: 'Управление статусом оплаты' },
    ],
  },
  {
    label: 'Магазины',
    items: [
      { key: 'stores_view', label: 'Просмотр магазинов' },
      { key: 'stores_manage', label: 'Управление магазинами' },
    ],
    subItems: [
      { key: 'stores_sync', label: 'Синхронизация с WB API' },
      { key: 'stores_delete', label: 'Удаление / архивирование магазина' },
    ],
  },
  {
    label: 'Справочники',
    items: [
      { key: 'directories_view', label: 'Просмотр справочников' },
      { key: 'directories_manage', label: 'Управление справочниками' },
    ],
    subItems: [
      { key: 'directories_delete', label: 'Удаление перевозчиков и складов' },
      { key: 'directories_tariff_manage', label: 'Редактирование тарифов работ' },
    ],
  },
  {
    label: 'Стикеры',
    items: [
      { key: 'stickers_view', label: 'Просмотр стикеров' },
      { key: 'stickers_manage', label: 'Управление стикерами' },
      { key: 'kiz_links_manage', label: 'Связка баркода и GTIN' },
    ],
    subItems: [
      { key: 'stickers_delete', label: 'Удаление шаблонов и наборов' },
      { key: 'stickers_import', label: 'Импорт стикеров из WB' },
      { key: 'teksher_disconnect', label: 'Отключение кабинета Teksher' },
    ],
  },
  {
    label: 'Отзывы',
    items: [
      { key: 'reviews_view', label: 'Просмотр отзывов' },
      { key: 'reviews_manage', label: 'Ответы и шаблоны' },
    ],
    subItems: [
      { key: 'reviews_ai', label: 'Генерация ИИ-ответов' },
      { key: 'reviews_automation', label: 'Управление автоматизацией' },
    ],
  },
  {
    label: 'Администрирование',
    items: [
      { key: 'roles_manage', label: 'Управление ролями' },
      { key: 'members_manage', label: 'Управление участниками' },
    ],
  },
]

// ─── Toggle ───────────────────────────────────────────────────

const Toggle = ({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) => (
  <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5">
    <span className="text-sm text-slate-700">{label}</span>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none ${
        checked ? 'bg-blue-500' : 'bg-slate-200'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  </label>
)

// ─── Extended Perms Modal ─────────────────────────────────────

const ExtendedPermsModal = ({
  group,
  permissions,
  setPerm,
  onClose,
}: {
  group: PermGroup
  permissions: RolePermissions
  setPerm: (key: keyof RolePermissions, value: boolean) => void
  onClose: () => void
}) => (
  <Modal open onClose={onClose} title={`Расширенные права — ${group.label}`}>
    <div className="grid gap-0.5">
      {group.subItems!.map((item) => (
        <Toggle
          key={item.key}
          label={item.label}
          checked={permissions[item.key]}
          onChange={(v) => setPerm(item.key, v)}
        />
      ))}
    </div>
    <div className="mt-4 flex justify-end">
      <Button type="button" onClick={onClose}>Готово</Button>
    </div>
  </Modal>
)

// ─── PermGroupCard ─────────────────────────────────────────────

const PermGroupCard = ({
  group,
  permissions,
  setPerm,
  onOpenExtended,
}: {
  group: PermGroup
  permissions: RolePermissions
  setPerm: (key: keyof RolePermissions, value: boolean) => void
  onOpenExtended: (group: PermGroup) => void
}) => {
  const hasSubItems = Boolean(group.subItems?.length)
  const activeSubCount = group.subItems?.filter((s) => permissions[s.key]).length ?? 0

  return (
    <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-2">
      {/* Заголовок группы */}
      <div className="mb-0.5 text-xs font-semibold text-slate-400">{group.label}</div>

      {/* Основные переключатели */}
      {group.items.map((item) => (
        <Toggle
          key={item.key}
          label={item.label}
          checked={permissions[item.key]}
          onChange={(v) => setPerm(item.key, v)}
        />
      ))}

      {/* Кнопка «Расширенные права» — третья строка */}
      {hasSubItems && (
        <div className="mt-1 border-t border-slate-100 pt-1.5 pb-0.5">
          <button
            type="button"
            onClick={() => onOpenExtended(group)}
            className="flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium transition text-slate-400 hover:bg-slate-200 hover:text-slate-600"
          >
            <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M4.93 4.93a10 10 0 0 0 0 14.14" />
            </svg>
            Расширенные права
            <span className={`ml-0.5 rounded-full px-1.5 py-0 text-[10px] font-bold transition-colors ${
              activeSubCount > 0 ? 'bg-blue-500 text-white' : 'text-transparent'
            }`}>{activeSubCount > 0 ? activeSubCount : '0'}</span>
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Модал клонирования ───────────────────────────────────────

interface CloneModalProps {
  open: boolean
  role: Role
  accounts: Account[]
  currentAccountId: string
  onClose: () => void
  onClone: (targetAccountId: string) => Promise<void>
}

const CloneModal = ({ open, role, accounts, currentAccountId, onClose, onClone }: CloneModalProps) => {
  const [selectedId, setSelectedId] = useState<string>('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  const targets = accounts.filter((a) => a.id !== currentAccountId)

  useEffect(() => {
    if (open) {
      setSelectedId(targets[0]?.id ?? '')
      setError(null)
      setSuccess(false)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedId) return
    setIsSubmitting(true)
    setError(null)
    try {
      await onClone(selectedId)
      setSuccess(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Применить роль «${role.name}» к компании`}>
      {success ? (
        <div className="space-y-4">
          <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
            Роль успешно скопирована в выбранную компанию.
          </div>
          <div className="flex justify-end">
            <Button onClick={onClose}>Закрыть</Button>
          </div>
        </div>
      ) : targets.length === 0 ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-500">Других компаний нет. Сначала создайте ещё одну компанию.</p>
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>Закрыть</Button>
          </div>
        </div>
      ) : (
        <form className="grid gap-4" onSubmit={(e) => void handleSubmit(e)}>
          <p className="text-sm text-slate-500">
            Будет создана роль с таким же названием и набором доступов в выбранной компании.
          </p>
          <div className="grid gap-1.5">
            <label className="text-xs font-medium text-slate-500">Компания</label>
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-400"
            >
              {targets.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
          {error ? <p className="text-sm text-rose-500">{error}</p> : null}
          <div className="flex justify-end gap-3 pt-1">
            <Button type="button" variant="secondary" onClick={onClose} disabled={isSubmitting}>Отмена</Button>
            <Button type="submit" disabled={isSubmitting || !selectedId}>
              {isSubmitting ? 'Копирование...' : 'Применить'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

// ─── Основной модал ───────────────────────────────────────────

interface RoleFormModalProps {
  open: boolean
  initialValues?: Role
  accounts: Account[]
  stores: Store[]
  currentAccountId: string
  onClose: () => void
  onSubmit: (values: RoleFormValues) => Promise<void>
  onClone: (role: Role, targetAccountId: string) => Promise<void>
}

export const RoleFormModal = ({
  open,
  initialValues,
  accounts,
  stores,
  currentAccountId,
  onClose,
  onSubmit,
  onClone,
}: RoleFormModalProps) => {
  const isEdit = Boolean(initialValues)
  const [name, setName] = useState('')
  const [permissions, setPermissions] = useState<RolePermissions>({ ...DEFAULT_PERMISSIONS })
  const [fbsStoreIds, setFbsStoreIds] = useState<string[] | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [extendedGroup, setExtendedGroup] = useState<PermGroup | null>(null)

  // ─── Назначения пользователей ────────────────────────────────
  const [emailInput, setEmailInput] = useState('')
  const [userIdInput, setUserIdInput] = useState('')
  const [resolvedUser, setResolvedUser] = useState<ResolvedUser | null>(null)
  const [assignedUsers, setAssignedUsers] = useState<ResolvedUser[]>([])
  const [resolveError, setResolveError] = useState<string | null>(null)
  const [isResolving, setIsResolving] = useState(false)
  const userIdDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (open) {
      setName(initialValues?.name ?? '')
      setPermissions(initialValues ? { ...DEFAULT_PERMISSIONS, ...initialValues.permissions } : { ...DEFAULT_PERMISSIONS })
      setFbsStoreIds(initialValues?.fbs_store_ids ?? null)
      setError(null)
      setEmailInput('')
      setUserIdInput('')
      setResolvedUser(null)
      setAssignedUsers(initialValues?.assigned_users ?? [])
      setResolveError(null)
    }
  }, [open, initialValues])

  const doResolve = async (params: { email?: string; userId?: string; shortId?: number }) => {
    const key = params.email ?? params.userId ?? (params.shortId !== undefined ? String(params.shortId) : '')
    if (!key) return
    setIsResolving(true)
    setResolveError(null)
    setResolvedUser(null)
    try {
      const found = await resolveAccountUser(currentAccountId, params)
      if (found) {
        setResolvedUser(found)
        setEmailInput(found.email)
        setUserIdInput(found.short_id ? `U${found.short_id}` : found.user_id)
        if (assignedUsers.some((user) => user.user_id === found.user_id)) {
          setResolveError('Этот сотрудник уже добавлен к роли')
          setResolvedUser(null)
        }
      } else {
        setResolveError('Пользователь не найден в этой компании')
      }
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Ошибка поиска')
    } finally {
      setIsResolving(false)
    }
  }

  const handleEmailBlur = () => {
    const val = emailInput.trim()
    if (val && val !== resolvedUser?.email) {
      void doResolve({ email: val })
    }
  }

  const triggerUserIdResolve = (val: string) => {
    if (!val || val === (resolvedUser ? `U${resolvedUser.short_id ?? ''}` : '') || val === resolvedUser?.user_id) return
    const shortMatch = /^[Uu](\d+)$/.exec(val)
    if (shortMatch) {
      void doResolve({ shortId: parseInt(shortMatch[1]) })
    } else if (val.length === 36) {
      void doResolve({ userId: val })
    }
  }

  const handleUserIdChange = (value: string) => {
    setUserIdInput(value)
    setResolveError(null)
    if (userIdDebounceRef.current) clearTimeout(userIdDebounceRef.current)
    const trimmed = value.trim()
    if (!trimmed) return
    userIdDebounceRef.current = setTimeout(() => triggerUserIdResolve(trimmed), 600)
  }

  const handleUserIdBlur = () => {
    if (userIdDebounceRef.current) clearTimeout(userIdDebounceRef.current)
    triggerUserIdResolve(userIdInput.trim())
  }

  const clearCandidate = () => {
    setEmailInput('')
    setUserIdInput('')
    setResolvedUser(null)
    setResolveError(null)
  }

  const addResolvedUser = () => {
    if (!resolvedUser) return
    setAssignedUsers((current) => current.some((user) => user.user_id === resolvedUser.user_id)
      ? current
      : [...current, resolvedUser])
    clearCandidate()
  }

  const removeAssignedUser = (userId: string) => {
    setAssignedUsers((current) => current.filter((user) => user.user_id !== userId))
  }

  const setPerm = (key: keyof RolePermissions, value: boolean) => {
    setPermissions((prev) => {
      const next = { ...prev, [key]: value }
      const fbsKeys: Array<keyof RolePermissions> = [
        'fbs_sync', 'fbs_full_sync', 'fbs_assembly', 'fbs_dispatch', 'fbs_stocks_manage', 'fbs_work_release',
      ]
      if (value && fbsKeys.includes(key)) next.fbs_view = true
      if (key === 'fbs_view' && !value) fbsKeys.forEach((fbsKey) => { next[fbsKey] = false })
      return next
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) { setError('Введите название роли'); return }
    // Незавершённый поиск не должен случайно назначить несуществующего человека.
    const hasInput = Boolean(emailInput.trim() || userIdInput.trim())
    if (hasInput && !resolvedUser) {
      setError('Пользователь не найден или данные не совпадают. Проверьте email или ID.')
      return
    }
    const assignedUserIds = [...new Set([
      ...assignedUsers.map((user) => user.user_id),
      ...(resolvedUser ? [resolvedUser.user_id] : []),
    ])]
    setIsSubmitting(true)
    setError(null)
    try {
      await onSubmit({
        name: name.trim(),
        permissions,
        fbs_store_ids: fbsStoreIds,
        assigned_user_ids: assignedUserIds,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsSubmitting(false)
    }
  }

  const enabledCount = Object.values(permissions).filter(Boolean).length

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={isEdit ? 'Редактировать роль' : 'Новая роль'}
      >
        <form className="grid gap-5" onSubmit={(e) => void handleSubmit(e)}>
          <Input
            label="Название роли"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Например: Менеджер склада"
            required
          />

          <div className="grid gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Доступы</span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                enabledCount > 0 ? 'bg-blue-50 text-blue-600' : 'text-transparent'
              }`}>
                {enabledCount > 0 ? `${enabledCount} включено` : '0 включено'}
              </span>
            </div>

            {PERMISSION_GROUPS.map((group) => (
              <PermGroupCard
                key={group.label}
                group={group}
                permissions={permissions}
                setPerm={setPerm}
                onOpenExtended={setExtendedGroup}
              />
            ))}

            {permissions.fbs_view && (
              <div className="rounded-2xl border border-violet-100 bg-violet-50/60 px-4 py-3">
                <div className="text-xs font-semibold text-violet-700">Магазины FBS</div>
                <div className="mt-2 flex flex-wrap gap-4 text-sm text-slate-700">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={fbsStoreIds === null} onChange={() => setFbsStoreIds(null)} />
                    Все магазины компании
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={fbsStoreIds !== null} onChange={() => setFbsStoreIds([])} />
                    Только выбранные
                  </label>
                </div>
                {fbsStoreIds !== null && (
                  <div className="mt-3 grid max-h-36 gap-1 overflow-y-auto rounded-xl border border-violet-100 bg-white p-2">
                    {stores.length === 0 ? (
                      <span className="px-2 py-1 text-xs text-slate-400">В компании пока нет магазинов</span>
                    ) : stores.map((store) => (
                      <label key={store.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={fbsStoreIds.includes(store.id)}
                          onChange={(event) => setFbsStoreIds((current) => {
                            const selected = current ?? []
                            return event.target.checked
                              ? [...new Set([...selected, store.id])]
                              : selected.filter((id) => id !== store.id)
                          })}
                        />
                        <span>{store.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {error ? <p className="text-sm text-rose-500">{error}</p> : null}

          {/* ─── Назначения пользователей ──────────────────── */}
          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Сотрудники с этой ролью</span>
              <span className="text-xs text-slate-400">необязательно · можно несколько</span>
            </div>

            <div className="grid gap-3 rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
              {assignedUsers.length > 0 && (
                <div className="grid gap-2">
                  {assignedUsers.map((user) => (
                    <div key={user.user_id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-blue-50 text-xs font-bold text-blue-600">
                          {(user.full_name || user.email || 'U').slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900">
                            {user.full_name || user.email || 'Сотрудник'}
                          </p>
                          <p className="font-mono text-[10px] text-slate-400">
                            {user.short_id ? `U${user.short_id}` : user.user_id}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAssignedUser(user.user_id)}
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-xl text-slate-300 transition hover:bg-rose-50 hover:text-rose-500"
                        title="Убрать сотрудника из роли"
                      >
                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {resolvedUser ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-emerald-800">
                      {resolvedUser.full_name || resolvedUser.email}
                    </p>
                    <p className="truncate text-xs text-emerald-600">{resolvedUser.email}</p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={clearCandidate} className="rounded-lg px-2.5 py-1.5 text-xs text-slate-500 hover:bg-white">
                      Отмена
                    </button>
                    <button type="button" onClick={addResolvedUser} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                      Добавить
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid gap-2.5">
                  <div className="grid gap-1">
                    <label className="text-xs font-medium text-slate-500">Добавить по email</label>
                    <input
                      type="email"
                      value={emailInput}
                      onChange={(e) => { setEmailInput(e.target.value); setResolveError(null) }}
                      onBlur={handleEmailBlur}
                      placeholder="user@example.com"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-blue-400"
                    />
                  </div>
                  <div className="flex items-center gap-2 text-xs text-slate-300">
                    <div className="h-px flex-1 bg-slate-200" />
                    <span>или</span>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>
                  <div className="grid gap-1">
                    <label className="text-xs font-medium text-slate-500">Или по ID пользователя (U1, U2, ...)</label>
                    <input
                      type="text"
                      value={userIdInput}
                      onChange={(e) => handleUserIdChange(e.target.value)}
                      onBlur={handleUserIdBlur}
                      placeholder="U2"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-blue-400"
                    />
                  </div>
                  {isResolving && <p className="text-xs text-slate-400">Поиск...</p>}
                  {resolveError && !isResolving && (
                    <p className="text-xs text-rose-500">{resolveError}</p>
                  )}
                  <p className="text-xs text-slate-400">
                    Роль можно сохранить без сотрудников. Позже откройте её на редактирование и добавьте одного или нескольких человек.
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            {isEdit ? (
              <button
                type="button"
                onClick={() => setCloneOpen(true)}
                className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <rect x="9" y="9" width="13" height="13" rx="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                Применить к другой компании
              </button>
            ) : <span />}

            <div className="flex gap-3">
              <Button type="button" variant="secondary" onClick={onClose} disabled={isSubmitting}>Отмена</Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Сохранение...' : isEdit ? 'Сохранить' : 'Создать'}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      {initialValues && (
        <CloneModal
          open={cloneOpen}
          role={initialValues}
          accounts={accounts}
          currentAccountId={currentAccountId}
          onClose={() => setCloneOpen(false)}
          onClone={(targetId) => onClone(initialValues, targetId)}
        />
      )}

      {extendedGroup && (
        <ExtendedPermsModal
          group={extendedGroup}
          permissions={permissions}
          setPerm={setPerm}
          onClose={() => setExtendedGroup(null)}
        />
      )}
    </>
  )
}
