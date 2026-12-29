import { useState } from 'react'
import { Modal } from '../ui/Modal'
import { clearAllKizBarcodeLinks, verifyCurrentUserPassword } from '../../services/kizLinkService'

const cancelClass = 'rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50'
const dangerClass = 'rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50'

export function KizLinkClearAllDialog({
  storeId,
  count,
  onClose,
  onCleared,
  onPartial,
}: {
  storeId: string
  count: number
  onClose: () => void
  onCleared: (cleared: number) => Promise<void>
  onPartial: () => Promise<void>
}) {
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  const closePassword = () => {
    if (busy) return
    setPasswordOpen(false)
    setPassword('')
    setError(null)
    setProgress(null)
  }

  async function confirm() {
    if (busy || !password) return
    setBusy(true)
    setError(null)
    setProgress(null)
    try {
      await verifyCurrentUserPassword(password)
      let cleared: number
      try {
        cleared = await clearAllKizBarcodeLinks(storeId, (done, total) => setProgress({ done, total }))
      } catch (failure) {
        await onPartial().catch(() => undefined)
        throw failure
      }
      await onCleared(cleared)
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : 'Не удалось очистить связки.')
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        open
        priority
        className="max-w-md!"
        title="Очистить все связки?"
        onClose={() => { if (!passwordOpen) onClose() }}
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={cancelClass}>Нет</button>
            <button type="button" onClick={() => setPasswordOpen(true)} className={dangerClass}>Да</button>
          </div>
        )}
      >
        <p className="text-sm text-slate-700">Будут сняты все связки баркодов с GTIN в этом магазине: {count}.</p>
      </Modal>
      {passwordOpen && (
        <Modal
          open
          priority
          className="max-w-md!"
          title="Подтвердите паролем"
          onClose={closePassword}
          footer={(
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={closePassword} className={cancelClass}>Отмена</button>
              <button type="button" disabled={busy || !password} onClick={() => void confirm()} className={dangerClass}>
                {busy ? (progress ? `Очищаем ${progress.done} из ${progress.total}…` : 'Проверяем…') : 'Очистить'}
              </button>
            </div>
          )}
        >
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void confirm() }}>
            {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <label className="block text-sm font-medium text-slate-700">
              Пароль вашего аккаунта
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-rose-400"
              />
            </label>
          </form>
        </Modal>
      )}
    </>
  )
}
