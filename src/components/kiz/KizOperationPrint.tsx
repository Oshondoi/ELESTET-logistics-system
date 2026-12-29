import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buildKizPages, downloadKizCsv } from '../../lib/kizLabel'
import { openPdfTab, pagesToPdf, renderSheet, renderSystemCombined, type LabelTemplate } from '../../lib/labelSheet'
import { fetchLabelGoods, resolvePrintCodes, type PrintCode } from '../../services/kizCacheService'
import { fetchLabelTemplates, goodsForPrint, linkedBarcodes } from '../../services/labelTemplateService'

type PrintKind = 'csv' | 'kiz' | 'combined'

const ACTIONS: Array<{ kind: PrintKind; label: string }> = [
  { kind: 'csv', label: 'CSV' },
  { kind: 'kiz', label: 'Печать КИЗ' },
  { kind: 'combined', label: 'Печать КИЗ + ШК' },
]

export function KizOperationPrint({
  accountId,
  storeId,
  operationId,
  gtin,
  product,
  expectedCount = 0,
  enabled = true,
  onCombinedPrint,
  onError,
  onDone,
}: {
  accountId: string
  storeId: string
  operationId: string
  gtin?: string
  product: Record<string, unknown> | null
  expectedCount?: number
  enabled?: boolean
  onCombinedPrint?: (storeId: string, gtin: string, codes: PrintCode[], kizTemplate?: LabelTemplate) => Promise<void>
  onError: (message: string) => void
  onDone: (message: string) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null)
  const [choice, setChoice] = useState<{ kind: 'kiz' | 'combined'; codes: PrintCode[]; options: LabelTemplate[]; ready: boolean; sharedGtin?: boolean } | null>(null)
  const choiceTicket = useRef(0)

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 220
    const height = ACTIONS.length * 32 + 8
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const openUp = rect.bottom + height > window.innerHeight && rect.top > height
    setMenu({ top: openUp ? rect.top - height - 4 : rect.bottom + 4, left })
  }

  useEffect(() => {
    if (!menu) return
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setMenu(null)
    }
    const close = () => setMenu(null)
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  const printSheets = async (kind: 'kiz' | 'combined', codes: PrintCode[], template: LabelTemplate | null, preview: Window | null) => {
    if (kind === 'kiz' && !template) {
      const linked = await fetchLabelGoods(storeId, gtin ?? codes[0]?.gtin ?? '')
      const { pages, limited } = buildKizPages(codes, product, linked)
      openPdfTab(pagesToPdf('58x40', pages), preview)
      onDone(limited ? 'В новой вкладке первые 1000 кодов. Полный список — в CSV.' : 'Лист открыт в новой вкладке.')
      return
    }
    const codeGtin = gtin || codes[0]?.gtin || ''
    const loaded = await goodsForPrint(storeId, codeGtin, product)
    if (kind === 'combined' && !loaded.linked) {
      throw new Error('Сначала свяжите штрихкод товара с этим GTIN. Кнопка «Связать» на вкладке КИЗы.')
    }
    const canvases: HTMLCanvasElement[] = []
    let skipped = 0
    let firstError = ''
    codes.forEach((code) => {
      try {
        const page = { goods: loaded.goods, code, number: canvases.length + 1 }
        const blocks = template && kind === 'combined'
          ? template.blocks.filter((block) => block.type !== 'sellerArticle')
          : template?.blocks
        const canvas = template
          ? renderSheet({ size: template.size, blocks: blocks ?? [] }, page).canvas
          : renderSystemCombined(page)
        canvases.push(canvas)
      } catch (reason) {
        skipped += 1
        if (!firstError) firstError = reason instanceof Error ? reason.message : 'Код нельзя напечатать.'
      }
    })
    if (canvases.length === 0) throw new Error(firstError || 'Нет кодов, которые можно напечатать.')
    openPdfTab(pagesToPdf(template?.size ?? '58x40', canvases), preview)
    onDone(skipped
      ? `Лист открыт в новой вкладке. Не напечатано ${skipped}: ${firstError}`
      : 'Лист открыт в новой вкладке.')
  }

  const startCombined = async () => {
    setBusy(true)
    try {
      const codes = await resolvePrintCodes(storeId, operationId, expectedCount)
      if (codes.length === 0) {
        onError('В этой операции нет кодов для печати.')
        return
      }
      const codeGtin = gtin || codes[0]?.gtin || ''
      if (!onCombinedPrint) {
        onError('Печать КИЗ + ШК открывается со вкладки «Стикеры».')
        return
      }
      await onCombinedPrint(storeId, codeGtin, codes)
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : 'Не удалось подготовить печать.')
    } finally {
      setBusy(false)
    }
  }

  const run = (kind: PrintKind) => {
    if (busy) return
    setMenu(null)
    if (kind === 'csv') {
      void exportCsv()
      return
    }
    if (kind === 'combined') {
      void startCombined()
      return
    }
    const ticket = choiceTicket.current + 1
    choiceTicket.current = ticket
    setChoice({ kind, codes: [], options: [], ready: false })
    void loadChoice(kind, ticket)
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      const codes = await resolvePrintCodes(storeId, operationId, expectedCount)
      if (codes.length === 0) {
        onError('В этой операции нет кодов для печати.')
        return
      }
      downloadKizCsv(codes, operationId)
      onDone(`CSV: ${codes.length} кодов. Не открывайте файл в Excel.`)
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : 'Не удалось подготовить печать.')
    } finally {
      setBusy(false)
    }
  }

  const loadChoice = async (kind: 'kiz' | 'combined', ticket: number) => {
    setBusy(true)
    try {
      const [codes, templates] = await Promise.all([
        resolvePrintCodes(storeId, operationId, expectedCount),
        accountId ? fetchLabelTemplates(accountId) : Promise.resolve([] as LabelTemplate[]),
      ])
      if (choiceTicket.current !== ticket) return
      if (codes.length === 0) {
        setChoice(null)
        onError('В этой операции нет кодов для печати.')
        return
      }
      const options = templates.filter((item) => item.mode === kind)
      const sharedGtin = kind === 'kiz' && Boolean(onCombinedPrint) && options.length > 0
        && (await linkedBarcodes(storeId, gtin || codes[0]?.gtin || '').catch(() => [] as string[])).length > 1
      if (choiceTicket.current !== ticket) return
      setChoice({ kind, codes, options, ready: true, sharedGtin })
    } catch (reason) {
      if (choiceTicket.current !== ticket) return
      setChoice(null)
      onError(reason instanceof Error ? reason.message : 'Не удалось подготовить печать.')
    } finally {
      if (choiceTicket.current === ticket) setBusy(false)
    }
  }

  const choose = async (template: LabelTemplate | null) => {
    if (!choice?.ready) return
    const current = choice
    if (template && current.kind === 'kiz' && current.sharedGtin && onCombinedPrint) {
      setChoice(null)
      setBusy(true)
      try {
        await onCombinedPrint(storeId, gtin || current.codes[0]?.gtin || '', current.codes, template)
      } catch (reason) {
        onError(reason instanceof Error ? reason.message : 'Не удалось подготовить печать.')
      } finally {
        setBusy(false)
      }
      return
    }
    const preview = window.open('', '_blank')
    setChoice(null)
    setBusy(true)
    try {
      await printSheets(current.kind, current.codes, template, preview)
    } catch (reason) {
      preview?.close()
      onError(reason instanceof Error ? reason.message : 'Не удалось подготовить печать.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={busy || !enabled}
        onClick={() => menu ? setMenu(null) : openMenu()}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:cursor-not-allowed disabled:text-slate-200 disabled:hover:bg-transparent"
        title={enabled ? 'Печать' : 'Сначала заберите CSV'}
        aria-label="Печать"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
          <rect x="6" y="14" width="12" height="8" />
          <path d="M18 12h.01" />
        </svg>
      </button>
      {menu && createPortal(
        <div
          ref={menuRef}
          style={{ top: menu.top, left: menu.left }}
          className="fixed z-[80] w-[220px] rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
        >
          {ACTIONS.map((action) => (
            <button
              key={action.kind}
              type="button"
              onClick={() => void run(action.kind)}
              className="block w-full rounded-lg px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50"
            >
              {action.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
      {choice && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl">
            <p className="text-sm font-semibold text-slate-900">Шаблоны для печати</p>
            <div className="mt-3 flex flex-col gap-1">
              <button type="button" disabled={!choice.ready} onClick={() => void choose(null)} className="rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-40">Системный</button>
              {choice.options.map((template) => (
                <button key={template.id} type="button" disabled={!choice.ready} onClick={() => void choose(template)} className="rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-40">{template.name}</button>
              ))}
              {!choice.ready && <p className="px-3 py-2 text-xs text-slate-400">Загрузка шаблонов…</p>}
            </div>
            <button type="button" onClick={() => { choiceTicket.current += 1; setChoice(null); setBusy(false) }} className="mt-3 text-sm text-slate-500">Отмена</button>
          </div>
        </div>
      )}
    </>
  )
}
