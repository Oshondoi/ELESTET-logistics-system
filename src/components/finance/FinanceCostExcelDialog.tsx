import { useRef, useState } from 'react'
import { Modal } from '../ui/Modal'
import { downloadFinanceCostTemplate, parseFinanceCostExcel, saveFinanceCostRows, type FinanceCostExcelRow } from '../../lib/financeCostExcel'
import type { KizWbProduct } from '../../services/kizLinkService'
import { FinanceCostSkipDialog } from './FinanceCostSkipDialog'

export function FinanceCostExcelDialog({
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
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<FinanceCostExcelRow[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState<'template' | 'read' | 'save' | null>(null)
  const [skip, setSkip] = useState<{ known: FinanceCostExcelRow[]; missing: number } | null>(null)

  const byNm = new Map(products.map((product) => [String(product.nm_id), product]))
  const blocked = errors.length > 0 || rows.length === 0

  async function download() {
    setBusy('template')
    setErrors([])
    try { await downloadFinanceCostTemplate() }
    catch { setErrors(['Не удалось скачать шаблон Excel.']) }
    finally { setBusy(null) }
  }

  async function read(file: File) {
    setBusy('read')
    setRows([])
    setErrors([])
    setFileName(file.name)
    try {
      const parsed = await parseFinanceCostExcel(file)
      setErrors(parsed.errors)
      if (parsed.errors.length === 0) {
        setRows(parsed.rows)
        const split = splitKnown(parsed.rows)
        if (split.missing > 0) setSkip(split)
      }
    } catch {
      setErrors(['Не удалось прочитать Excel-файл.'])
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function splitKnown(source: FinanceCostExcelRow[]) {
    const known = source.filter((row) => byNm.has(row.nmId))
    return { known, missing: source.length - known.length }
  }

  function askSave() {
    if (blocked || busy) return
    const split = splitKnown(rows)
    if (split.missing > 0) {
      setSkip(split)
      return
    }
    void commit(rows)
  }

  async function commit(next: FinanceCostExcelRow[]) {
    if (!next.length || busy) return
    setBusy('save')
    setErrors([])
    try {
      await saveFinanceCostRows({ scope, storeId, reportId, products, rows: next })
      onApplied(next)
      onClose()
    } catch (failure: unknown) {
      setSkip(null)
      setErrors([failure instanceof Error ? failure.message : 'Не удалось записать себестоимость'])
    } finally {
      setBusy(null)
    }
  }

  const messages = errors

  return (
    <>
    <Modal
      open
      onClose={onClose}
      title="Действия с Excel"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
          <button type="button" disabled={blocked || Boolean(busy)} onClick={askSave} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy === 'save' ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </div>
      )}
    >
      <div className="space-y-4">
        <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void read(file) }} />
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" disabled={Boolean(busy)} onClick={() => void download()} className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-left hover:border-emerald-400 disabled:opacity-50">
            <span className="block text-sm font-black text-emerald-800">Скачать шаблон</span>
            <span className="mt-1 block text-xs leading-relaxed text-emerald-700">Две колонки: «Артикул WB» и «Себестоимость».</span>
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()} className="rounded-2xl border border-slate-200 bg-white p-5 text-left hover:border-slate-400 disabled:opacity-50">
            <span className="block text-sm font-black text-slate-800">Загрузить Excel</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500">{scope === 'report' ? 'Цены запишутся только в этот отчёт.' : 'Цены запишутся для всех отчётов.'}</span>
          </button>
        </div>
        {fileName && <p className="truncate text-sm font-medium text-slate-700">{fileName}</p>}
        {messages.length > 0 && (
          <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <p className="font-bold">Excel не применён</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">{messages.map((message) => <li key={message}>{message}</li>)}</ul>
          </div>
        )}
        {rows.length > 0 && messages.length === 0 && (
          <div className="overflow-hidden rounded-2xl border border-slate-200">
            <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">Будет записано: {rows.filter((row) => byNm.has(row.nmId)).length}.</p>
            <div className="max-h-64 overflow-y-auto">
              {rows.map((row) => {
                const missing = !byNm.has(row.nmId)
                return (
                <div key={`${row.sourceRow}-${row.nmId}`} className={`flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2 text-sm last:border-0 ${missing ? 'bg-red-50' : ''}`}>
                  <span className={`font-mono text-xs ${missing ? 'text-red-600' : 'text-slate-500'}`}>{row.nmId}</span>
                  <span className={missing ? 'text-red-600' : 'text-emerald-700'}>{String(row.cost).replace('.', ',')}</span>
                </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
    {skip && (
      <FinanceCostSkipDialog
        count={skip.missing}
        canSave={skip.known.length > 0}
        busy={busy === 'save'}
        onCancel={() => setSkip(null)}
        onConfirm={() => void commit(skip.known)}
      />
    )}
    </>
  )
}
