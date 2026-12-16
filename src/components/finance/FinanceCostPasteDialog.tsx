import { useState } from 'react'
import type { ClipboardEvent } from 'react'
import { Modal } from '../ui/Modal'
import { parseFinanceCostPairs, saveFinanceCostRows, type FinanceCostExcelRow } from '../../lib/financeCostExcel'
import { FinanceCostSkipDialog } from './FinanceCostSkipDialog'
import type { KizWbProduct } from '../../services/kizLinkService'

type DraftRow = { nmId: string; cost: string }

const blank = (): DraftRow => ({ nmId: '', cost: '' })
const START_ROWS = 12

const normalizeHeader = (value: string) => value.trim().toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ')

export function FinanceCostPasteDialog({
  scope,
  storeId,
  reportId,
  products,
  onClose,
  onApplied,
}: {
  scope: 'all' | 'report'
  storeId: string
  reportId: string
  products: KizWbProduct[]
  onClose: () => void
  onApplied: (rows: FinanceCostExcelRow[]) => void
}) {
  const [rows, setRows] = useState<DraftRow[]>(() => Array.from({ length: START_ROWS }, blank))
  const [errors, setErrors] = useState<string[]>([])
  const [errorRows, setErrorRows] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [skip, setSkip] = useState<{ known: FinanceCostExcelRow[]; missing: number } | null>(null)

  const byNm = new Map(products.map((product) => [String(product.nm_id), product]))

  function write(index: number, field: keyof DraftRow, value: string) {
    setRows((current) => {
      const next = current.map((row) => ({ ...row }))
      next[index] = { ...next[index], [field]: value }
      if (index === next.length - 1 && (next[index].nmId.trim() || next[index].cost.trim())) next.push(blank())
      return next
    })
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>, rowIndex: number, column: 0 | 1) {
    const text = event.clipboardData.getData('text/plain')
    if (!/[\t\n\r]/.test(text)) return
    event.preventDefault()
    const matrix = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '').split('\n').map((line) => line.split('\t').map((cell) => cell.trim()))
    if (matrix.some((cells) => cells.slice(2).some((cell) => cell))) {
      setErrors(['Нужны две колонки: «Артикул WB» и «Себестоимость».'])
      setErrorRows([])
      return
    }
    let block = matrix
    const header = block[0] ?? []
    if (normalizeHeader(header[0] ?? '') === 'артикул wb' && normalizeHeader(header[1] ?? '') === 'себестоимость') block = block.slice(1)
    if (block.every((cells) => cells.every((cell) => !cell))) return
    const twoColumns = block.some((cells) => cells.length > 1)
    setErrors([])
    setErrorRows([])
    setRows((current) => {
      const next = current.map((row) => ({ ...row }))
      block.forEach((cells, offset) => {
        const index = rowIndex + offset
        while (next.length <= index) next.push(blank())
        if (twoColumns || column === 0) {
          next[index].nmId = (cells[0] ?? '').replace(/\.0$/, '')
          if (cells.length > 1) next[index].cost = (cells[1] ?? '').replace(/\./g, ',')
        } else {
          next[index].cost = (cells[0] ?? '').replace(/\./g, ',')
        }
      })
      if (next[next.length - 1].nmId.trim() || next[next.length - 1].cost.trim()) next.push(blank())
      return next
    })
  }

  function onCopy(event: ClipboardEvent<HTMLInputElement>) {
    const input = event.currentTarget
    if (input.selectionStart !== input.selectionEnd) return
    const filled = rows.filter((row) => row.nmId.trim() || row.cost.trim())
    event.preventDefault()
    const lines = ['Артикул WB\tСебестоимость', ...filled.map((row) => `${row.nmId}\t${row.cost}`)]
    event.clipboardData.setData('text/plain', lines.join('\n'))
  }

  function askSave() {
    if (busy) return
    const parsed = parseFinanceCostPairs(rows.map((row, index) => ({ sourceRow: index + 1, nmId: row.nmId, costText: row.cost })))
    const unknown = parsed.rows.filter((row) => !byNm.has(row.nmId))
    const known = parsed.rows.filter((row) => byNm.has(row.nmId))
    if (parsed.errors.length || (known.length === 0 && unknown.length === 0)) {
      setSkip(null)
      setErrors(parsed.errors.length ? parsed.errors : ['Нет ни одной цены.'])
      setErrorRows(parsed.errorRows)
      return
    }
    setErrors([])
    setErrorRows(unknown.map((row) => row.sourceRow))
    if (unknown.length > 0) {
      setSkip({ known, missing: unknown.length })
      return
    }
    void commit(known)
  }

  async function commit(next: FinanceCostExcelRow[]) {
    if (!next.length || busy) return
    setBusy(true)
    setErrors([])
    try {
      await saveFinanceCostRows({ scope, storeId, reportId, products, rows: next })
      onApplied(next)
      onClose()
    } catch (failure: unknown) {
      setSkip(null)
      setErrors([failure instanceof Error ? failure.message : 'Не удалось записать себестоимость'])
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
    <Modal
      open
      onClose={onClose}
      title="Массовый ввод"
      description={scope === 'report' ? 'Цены запишутся только в этот отчёт.' : 'Цены запишутся для всех отчётов.'}
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
          <button type="button" disabled={busy} onClick={askSave} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </div>
      )}
    >
      <div className="space-y-3">
        <p className="text-sm text-slate-500">Две колонки, как в шаблоне. Ctrl+V вставляет скопированный блок, Ctrl+C копирует заполненные строки. Пустые строки не записываются.</p>
        {errors.length > 0 && (
          <div className="max-h-36 overflow-y-auto rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <p className="font-bold">Список не записан</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">{errors.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}</ul>
          </div>
        )}
        <div className="overflow-hidden rounded-2xl border border-slate-200">
          <div className="grid grid-cols-[3rem_1fr_11rem] border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <div className="border-r border-slate-200 px-2 py-2 text-right">№</div>
            <div className="border-r border-slate-200 px-3 py-2">Артикул WB</div>
            <div className="px-3 py-2 text-right">Себестоимость</div>
          </div>
          <div className="max-h-[46vh] overflow-y-auto">
            {rows.map((row, index) => {
              const bad = errorRows.includes(index + 1)
              return (
              <div key={index} className={`grid grid-cols-[3rem_1fr_11rem] border-b border-slate-200 last:border-b-0 ${bad ? 'bg-red-50' : ''}`}>
                <div className={`border-r border-slate-200 px-2 py-2 text-right text-xs ${bad ? 'font-semibold text-red-600' : 'text-slate-400'}`}>{index + 1}</div>
                <input
                  value={row.nmId}
                  onChange={(event) => write(index, 'nmId', event.target.value)}
                  onPaste={(event) => onPaste(event, index, 0)}
                  onCopy={onCopy}
                  inputMode="numeric"
                  aria-label={`Артикул WB, строка ${index + 1}`}
                  className={`min-w-0 border-r border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:bg-emerald-50 ${bad ? 'bg-red-50' : ''}`}
                />
                <input
                  value={row.cost}
                  onChange={(event) => write(index, 'cost', event.target.value)}
                  onPaste={(event) => onPaste(event, index, 1)}
                  onCopy={onCopy}
                  inputMode="decimal"
                  aria-label={`Себестоимость, строка ${index + 1}`}
                  className={`min-w-0 px-3 py-2 text-right text-sm outline-none focus:bg-emerald-50 ${bad ? 'bg-red-50' : ''}`}
                />
              </div>
              )
            })}
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setRows((current) => [...current, ...Array.from({ length: 8 }, blank)])} className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">Добавить строки</button>
          <button type="button" onClick={() => { setRows(Array.from({ length: START_ROWS }, blank)); setErrors([]); setErrorRows([]); setSkip(null) }} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-50">Очистить</button>
        </div>
      </div>
    </Modal>
    {skip && (
      <FinanceCostSkipDialog
        count={skip.missing}
        canSave={skip.known.length > 0}
        busy={busy}
        onCancel={() => setSkip(null)}
        onConfirm={() => void commit(skip.known)}
      />
    )}
    </>
  )
}
