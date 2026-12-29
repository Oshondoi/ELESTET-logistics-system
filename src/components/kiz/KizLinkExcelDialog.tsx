import { useRef, useState } from 'react'
import { Modal } from '../ui/Modal'
import { kizSizeRows, saveKizBarcodeLink, type KizBarcodeLink, type KizGtinCard, type KizWbProduct } from '../../services/kizLinkService'
import { downloadKizLinkTemplate, parseKizLinkExcel, planKizLinkWrites, sharedGtinBarcodes, type KizLinkExcelRow } from '../../lib/kizLinkExcel'

function zeroNote(row: KizLinkExcelRow) {
  const added = row.gtin.length - (row.sourceGtin ?? row.gtin).length
  return `В файле GTIN ${row.sourceGtin}. В начало ${added === 1 ? 'добавлен ноль' : `добавлены нули (${added})`}, потому что GTIN хранится в 14 цифрах.`
}

export function KizLinkExcelDialog({
  storeId,
  products,
  gtins,
  links,
  onClose,
  onApplied,
}: {
  storeId: string
  products: KizWbProduct[]
  gtins: KizGtinCard[]
  links: KizBarcodeLink[]
  onClose: () => void
  onApplied: () => Promise<void>
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<KizLinkExcelRow[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [parseErrors, setParseErrors] = useState<string[]>([])
  const [skipErrors, setSkipErrors] = useState(false)
  const [busy, setBusy] = useState<'template' | 'read' | 'save' | null>(null)

  const knownBarcodes = new Set(products.flatMap((product) => kizSizeRows(product).map((row) => row.barcode)).filter((barcode) => barcode && barcode !== '—'))
  const knownGtins = new Set(gtins.map((card) => card.gtin))
  const currentLinks = links.map((link) => ({ barcode: link.wb_barcode, gtin: link.gtin }))
  const rowErrors = [...parseErrors]
  const barcodeRows = new Map<string, number>()
  const validRows: KizLinkExcelRow[] = []
  for (const row of rows) {
    const found: string[] = []
    if (!knownBarcodes.has(row.barcode)) found.push(`Строка ${row.sourceRow}: в базе этого магазина не найден товар с баркодом ${row.barcode}.`)
    if (!knownGtins.has(row.gtin)) found.push(`Строка ${row.sourceRow}: в базе этого магазина не найден товар Teksher с GTIN ${row.gtin}.${row.sourceGtin ? ` ${zeroNote(row)}` : ''}`)
    if (found.length === 0) {
      const barcodeRow = barcodeRows.get(row.barcode)
      if (barcodeRow) found.push(`Строка ${row.sourceRow}: баркод ${row.barcode} уже указан в строке ${barcodeRow}.`)
    }
    if (found.length > 0) {
      rowErrors.push(...found)
      continue
    }
    barcodeRows.set(row.barcode, row.sourceRow)
    validRows.push(row)
  }
  const plan = planKizLinkWrites(validRows, currentLinks)
  const changedGtins = new Set(plan.order.map((row) => row.gtin))
  const sharedNotes = [...sharedGtinBarcodes(validRows, currentLinks)]
    .filter(([gtin]) => changedGtins.has(gtin))
    .map(([gtin, barcodes]) => {
      const inFile = barcodes.flatMap((barcode) => barcodeRows.has(barcode) ? [barcodeRows.get(barcode) as number] : []).sort((a, b) => a - b)
      const inBase = barcodes.filter((barcode) => !barcodeRows.has(barcode))
      const parts = [
        inFile.length > 1 ? `повторяется в строках ${inFile.join(', ')}` : `указан в строке ${inFile[0]}`,
        inBase.length > 0 ? `уже связан с баркодом ${inBase.join(', ')}` : '',
      ].filter(Boolean)
      return `GTIN ${gtin} ${parts.join(' и ')}.`
    })
  const rowNumber = (message: string) => Number(/^Строка (\d+):/.exec(message)?.[1] ?? 0)
  rowErrors.sort((a, b) => rowNumber(a) - rowNumber(b))
  const errorRowCount = new Set(rowErrors.map(rowNumber)).size
  const needsDecision = rowErrors.length > 0 && !skipErrors
  const blocked = errors.length > 0 || needsDecision || plan.errors.length > 0 || validRows.length === 0

  async function download() {
    setBusy('template')
    setErrors([])
    try { await downloadKizLinkTemplate() }
    catch { setErrors(['Не удалось скачать шаблон Excel.']) }
    finally { setBusy(null) }
  }

  async function read(file: File) {
    setBusy('read')
    setRows([])
    setErrors([])
    setParseErrors([])
    setSkipErrors(false)
    setFileName(file.name)
    try {
      const parsed = await parseKizLinkExcel(file)
      setRows(parsed.rows)
      if (parsed.errors.some((error) => error.startsWith('Строка '))) setParseErrors(parsed.errors)
      else setErrors(parsed.errors)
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
      for (const row of plan.order) await saveKizBarcodeLink(storeId, row.barcode, row.gtin)
      await onApplied()
      onClose()
    } catch (failure: unknown) {
      setErrors([failure instanceof Error ? failure.message : 'Не удалось записать связки.'])
    } finally {
      setBusy(null)
    }
  }

  const messages = [...errors, ...(needsDecision ? rowErrors : []), ...plan.errors]
  const paddedRows = validRows.filter((row) => row.sourceGtin)

  return (
    <Modal
      open
      onClose={onClose}
      title="Действия с Excel"
      footer={(
        needsDecision ? (
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Отменить</button>
            <button type="button" disabled={validRows.length === 0 || Boolean(busy)} onClick={() => setSkipErrors(true)} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
              Пропустить строки с ошибками
            </button>
          </div>
        ) : (
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Закрыть</button>
          <button type="button" disabled={blocked || Boolean(busy)} onClick={() => void apply()} className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy === 'save' ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </div>
        )
      )}
    >
      <div className="space-y-4">
        <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void read(file) }} />
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" disabled={Boolean(busy)} onClick={() => void download()} className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-left hover:border-emerald-400 disabled:opacity-50">
            <span className="block text-sm font-black text-emerald-800">Скачать шаблон</span>
            <span className="mt-1 block text-xs leading-relaxed text-emerald-700">Две колонки: сначала «Баркод», затем «GTIN».</span>
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()} className="rounded-2xl border border-slate-200 bg-white p-5 text-left hover:border-slate-400 disabled:opacity-50">
            <span className="block text-sm font-black text-slate-800">Загрузить Excel</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500">Один лист, до 20 МБ. Баркод и GTIN — текстом или числом.</span>
          </button>
        </div>
        {fileName && <p className="truncate text-sm font-medium text-slate-700">{fileName}</p>}
        {messages.length > 0 && (
          <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <p className="font-bold">{needsDecision ? `Строк с ошибками: ${errorRowCount}. Строк без ошибок: ${validRows.length}.` : 'Excel не применён'}</p>
            <ul className="mt-1 max-h-64 list-disc space-y-1 overflow-y-auto pl-5">{messages.map((message) => <li key={message}>{message}</li>)}</ul>
            {needsDecision && (
              <p className="mt-2 text-xs">
                {validRows.length > 0 ? 'Можно пропустить строки с ошибками и связать остальные или отменить загрузку.' : 'Строк без ошибок нет. Исправьте файл и загрузите его снова.'}
              </p>
            )}
          </div>
        )}
        {validRows.length > 0 && messages.length === 0 && paddedRows.length > 0 && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <p className="font-bold">GTIN дополнен нулями</p>
            <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-5">
              {paddedRows.map((row) => <li key={row.sourceRow}>Строка {row.sourceRow}: {zeroNote(row)} Итог: {row.gtin}.</li>)}
            </ul>
          </div>
        )}
        {validRows.length > 0 && messages.length === 0 && sharedNotes.length > 0 && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <p className="font-bold">GTIN повторяется</p>
            <p className="mt-1 text-xs">Эти строки будут связаны. Один GTIN можно привязать к нескольким баркодам.</p>
            <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-5">
              {sharedNotes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          </div>
        )}
        {validRows.length > 0 && messages.length === 0 && (
          <div className="overflow-hidden rounded-2xl border border-slate-200">
            <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">Будет связано: {plan.order.length}. Уже такие же: {validRows.length - plan.order.length}.{skipErrors && errorRowCount > 0 ? ` Пропущено строк с ошибками: ${errorRowCount}.` : ''}</p>
            <div className="max-h-64 overflow-y-auto">
              {validRows.map((row) => (
                <div key={`${row.sourceRow}-${row.barcode}`} className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2 text-sm last:border-0">
                  <span className="font-mono text-xs text-slate-500">{row.barcode}</span>
                  <span className="font-mono text-xs text-emerald-700">{row.gtin}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
