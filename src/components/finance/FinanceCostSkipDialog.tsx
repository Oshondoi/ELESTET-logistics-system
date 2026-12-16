import { Modal } from '../ui/Modal'

function missingGoods(count: number) {
  const mod10 = count % 10
  const mod100 = count % 100
  const few = mod10 >= 1 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
  return `${count} ${few ? 'товара' : 'товаров'} нет`
}

export function FinanceCostSkipDialog({
  count,
  canSave,
  busy,
  onCancel,
  onConfirm,
}: {
  count: number
  canSave: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Modal
      open
      priority
      onClose={onCancel}
      title="Товары не найдены"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Отмена</button>
          <button type="button" onClick={onConfirm} disabled={busy || !canSave} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">Подтвердить</button>
        </div>
      )}
    >
      <p className="text-sm text-slate-700">
        {missingGoods(count)}. {canSave ? 'Записать остальные без них?' : 'Записывать нечего.'}
      </p>
    </Modal>
  )
}
