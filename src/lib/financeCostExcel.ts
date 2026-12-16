import { applyExcelWorksheetStandards } from './excelStandards'

export type FinanceCostExcelRow = { sourceRow: number; nmId: string; cost: number }

const HEADERS = ['Артикул WB', 'Себестоимость'] as const
const MAX_BYTES = 20 * 1024 * 1024

const normalizeHeader = (value: unknown) => String(value ?? '').trim().toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ')

const parseCostCell = (value: string) => {
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.')
  if (!normalized || !/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  return Math.round(Number(normalized) * 100) / 100
}

export async function downloadFinanceCostTemplate() {
  const XLSX = await import('xlsx')
  const rows = [HEADERS.slice(), ...Array.from({ length: 30 }, () => ['', ''])]
  const worksheet = XLSX.utils.aoa_to_sheet(rows)
  applyExcelWorksheetStandards(XLSX.utils, worksheet, { textColumnHeaders: ['Артикул WB'], minWidth: 18 })
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Себестоимость')
  XLSX.writeFile(workbook, 'Себестоимость.xlsx')
}

export async function parseFinanceCostExcel(file: File): Promise<{ rows: FinanceCostExcelRow[]; errors: string[] }> {
  if (!/\.xlsx?$/i.test(file.name)) return { rows: [], errors: ['Поддерживаются только файлы Excel .xlsx и .xls.'] }
  if (file.size > MAX_BYTES) return { rows: [], errors: ['Excel-файл больше 20 МБ.'] }
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
  if (workbook.SheetNames.length !== 1) {
    return { rows: [], errors: [`В файле должен быть ровно один лист. Найдено: ${workbook.SheetNames.length}.`] }
  }
  const worksheet = workbook.Sheets[workbook.SheetNames[0]]
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, raw: false, defval: '', blankrows: false })
  const headerMatches: Array<{ rowIndex: number; articleIndex: number; costIndex: number }> = []
  matrix.forEach((source, rowIndex) => {
    const headers = source.map(normalizeHeader)
    const articleIndex = headers.findIndex((header) => header === 'артикул wb')
    const costIndex = headers.findIndex((header) => header === 'себестоимость')
    const articleCount = headers.filter((header) => header === 'артикул wb').length
    const costCount = headers.filter((header) => header === 'себестоимость').length
    if (articleCount > 1 || costCount > 1) headerMatches.push({ rowIndex: -1, articleIndex, costIndex })
    else if (articleIndex >= 0 && costIndex >= 0 && articleIndex !== costIndex) headerMatches.push({ rowIndex, articleIndex, costIndex })
  })
  if (headerMatches.some((match) => match.rowIndex < 0)) return { rows: [], errors: ['Заголовок «Артикул WB» или «Себестоимость» повторяется.'] }
  if (headerMatches.length === 0) return { rows: [], errors: ['Не найдены колонки «Артикул WB» и «Себестоимость».'] }
  if (headerMatches.length > 1) return { rows: [], errors: ['Найдено несколько строк заголовков. Оставьте одну.'] }
  const [{ rowIndex, articleIndex, costIndex }] = headerMatches
  const rows: FinanceCostExcelRow[] = []
  const errors: string[] = []
  const seen = new Set<string>()
  matrix.slice(rowIndex + 1).forEach((source, offset) => {
    const sourceRow = rowIndex + offset + 2
    const articleCell = worksheet[XLSX.utils.encode_cell({ r: sourceRow - 1, c: articleIndex })]
    const costCell = worksheet[XLSX.utils.encode_cell({ r: sourceRow - 1, c: costIndex })]
    if (articleCell?.f || costCell?.f || articleCell?.t === 'e' || costCell?.t === 'e') {
      errors.push(`Строка ${sourceRow}: уберите формулу.`)
      return
    }
    const nmId = String(source[articleIndex] ?? '').trim().replace(/\.0$/, '')
    const costText = String(source[costIndex] ?? '').trim()
    if (!nmId && !costText) return
    if (!nmId || !costText) {
      errors.push(`Строка ${sourceRow}: заполните артикул WB и себестоимость.`)
      return
    }
    if (!/^\d+$/.test(nmId)) {
      errors.push(`Строка ${sourceRow}: артикул WB должен быть числом.`)
      return
    }
    const cost = parseCostCell(costText)
    if (cost == null) {
      errors.push(`Строка ${sourceRow}: себестоимость должна быть числом 0 или больше, не больше двух знаков после запятой.`)
      return
    }
    if (seen.has(nmId)) {
      errors.push(`Артикул WB ${nmId} указан дважды.`)
      return
    }
    seen.add(nmId)
    rows.push({ sourceRow, nmId, cost })
  })
  if (rows.length === 0 && errors.length === 0) errors.push('В файле нет ни одной цены.')
  return { rows, errors }
}
