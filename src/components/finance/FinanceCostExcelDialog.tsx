import { useRef, useState } from 'react'
import { Modal } from '../ui/Modal'
import { supabase } from '../../lib/supabase'
import { downloadFinanceCostTemplate, parseFinanceCostExcel, type FinanceCostExcelRow } from '../../lib/financeCostExcel'
import { updateProductsCost } from '../../services/productService'
import type { KizWbProduct } from '../../services/kizLinkService'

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

  const byNm = new Map(products.map((product) => [String(product.nm_id), product]))
  const unknown = rows.flatMap((row) => byNm.has(row.nmId) ? [] : [`Строка ${row.sourceRow}: артикул WB ${row.nmId} не найден в этом магазине.`])
  const blocked = errors.length > 0 || unknown.length > 0 || rows.length === 0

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
      if (parsed.errors.length === 0) setRows(parsed.rows)
    } catch {
      setErrors(['Не удалось прочитать Excel-файл.'])
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function apply() {
    if (blocked || busy) return
    setBusy('save')
    setErrors([])
    try {
      if (scope === 'report') {
        if (!reportId || !supabase) throw new Error('Отчёт не выбран')
        const payload = rows.flatMap((row) => {
          const product = byNm.get(row.nmId)
          if (!product) return []
          return [{ store_id: storeId, report_id: reportId, nm_id: product.nm_id, cost_price: row.cost }]
        })
        const { error } = await (supabase as unknown as {
          from: (table: string) => {
            upsert: (values: unknown[], options: { onConflict: string }) => Promise<{ error: { message: string } | null }>
          }
        }).from('wb_finance_report_costs').upsert(payload, { onConflict: 'store_id,report_id,nm_id' })
        if (error) throw new Error(error.message)
      } else {
        await updateProductsCost(rows.flatMap((row) => {
          const product = byNm.get(row.nmId)
          return product ? [{ id: product.id, cost_price: row.cost }] : []
        }))
      }
      onApplied(rows)
      onClose()
    } catch (failure: unknown) {
      setErrors([failure instanceof Error ? failure.message : 'Не удалось записать себестоимость'])
    } finally {
      setBusy(null)
    }
  }

  const messages = [...errors, ...unknown]

  return (
    <Modal
      open
      onClose={onClose}
      title="Действия с Excel"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
          <button type="button" disabled={blocked || Boolean(busy)} onClick={() => void apply()} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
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
            <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">Будет записано: {rows.length}.</p>
            <div className="max-h-64 overflow-y-auto">
              {rows.map((row) => (
                <div key={`${row.sourceRow}-${row.nmId}`} className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2 text-sm last:border-0">
                  <span className="font-mono text-xs text-slate-500">{row.nmId}</span>
                  <span className="text-emerald-700">{String(row.cost).replace('.', ',')}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
