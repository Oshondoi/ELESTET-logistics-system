import { applyExcelWorksheetStandards } from './excelStandards'

export type KizLinkWrite = { barcode: string; gtin: string }

export type KizLinkExcelRow = KizLinkWrite & { sourceRow: number; sourceGtin?: string }

const HEADERS = ['Баркод', 'GTIN'] as const
const MAX_BYTES = 20 * 1024 * 1024

const normalizeHeader = (value: unknown) => String(value ?? '').trim().toLocaleLowerCase('ru-RU')

export function planKizLinkWrites(desired: KizLinkWrite[], current: KizLinkWrite[]) {
  const errors: string[] = []
  const seenBarcode = new Set<string>()
  const seenGtin = new Set<string>()
  desired.forEach((row) => {
    if (seenBarcode.has(row.barcode)) errors.push(`Баркод ${row.barcode} указан дважды.`)
    seenBarcode.add(row.barcode)
    if (seenGtin.has(row.gtin)) errors.push(`GTIN ${row.gtin} указан для двух баркодов.`)
    seenGtin.add(row.gtin)
  })
  if (errors.length > 0) return { order: [] as KizLinkWrite[], errors }

  const active = new Map(current.map((row) => [row.barcode, row.gtin]))
  const holder = new Map<string, string>()
  active.forEach((gtin, barcode) => holder.set(gtin, barcode))
  const left = desired.filter((row) => active.get(row.barcode) !== row.gtin)
  const order: KizLinkWrite[] = []
  while (left.length > 0) {
    const readyIndex = left.findIndex((row) => {
      const owner = holder.get(row.gtin)
      return !owner || owner === row.barcode
    })
    if (readyIndex < 0) {
      left.forEach((row) => errors.push(`GTIN ${row.gtin} уже связан с баркодом ${holder.get(row.gtin)}. Сначала снимите ту связку.`))
      return { order: [], errors }
    }
    const [row] = left.splice(readyIndex, 1)
    const previous = active.get(row.barcode)
    if (previous) holder.delete(previous)
    active.set(row.barcode, row.gtin)
    holder.set(row.gtin, row.barcode)
    order.push(row)
  }
  return { order, errors }
}

export async function downloadKizLinkTemplate() {
  const XLSX = await import('xlsx')
  const rows = [HEADERS.slice(), ...Array.from({ length: 30 }, () => ['', ''])]
  const worksheet = XLSX.utils.aoa_to_sheet(rows)
  for (let row = 1; row <= 30; row += 1) {
    for (const column of [0, 1]) {
      const address = XLSX.utils.encode_cell({ r: row, c: column })
      worksheet[address] = { t: 's', v: '', z: '@' }
    }
  }
  applyExcelWorksheetStandards(XLSX.utils, worksheet, { textColumnHeaders: [...HEADERS], minWidth: 18 })
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Связка')
  XLSX.writeFile(workbook, 'Связка_баркод_GTIN.xlsx')
}

const SCIENTIFIC_PATTERN = /^[+-]?\d+(?:[.,]\d+)?\s*[eEеЕ]\s*[+-]?\d+$/

const FORMAT_HINT = 'Поставьте ячейке формат «Текстовый» или «Числовой» без дробной части и введите код заново.'

type ExcelCell = { t?: string; v?: unknown; w?: string; f?: string }

function readCellValue(cell: ExcelCell | undefined, shown: unknown, label: string, isDate: boolean): { value: string; error?: string } {
  const text = String(shown ?? '').trim()
  const fail = (reason: string) => ({ value: '', error: `${label} ${reason}` })
  if (cell?.f) return fail('записан формулой. Вставьте вместо неё само значение.')
  if (cell?.t === 'e') return fail(`содержит ошибку Excel${cell.w ? ` «${cell.w}»` : ''}.`)
  if (cell?.t === 'b') return fail('записан как «ИСТИНА/ЛОЖЬ». Нужен сам код.')
  if (SCIENTIFIC_PATTERN.test(text)) {
    return fail(`записан как «${text.replace('.', ',')}». Нужен полный код цифрами. ${FORMAT_HINT}`)
  }
  if (cell?.t !== 'n') return { value: text }
  const value = cell.v
  if (isDate) return fail(`записан как дата. ${FORMAT_HINT}`)
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail('не удалось прочитать как число.')
  if (value < 0) return fail(`«${text}» — отрицательное число. Нужен сам код.`)
  if (!Number.isInteger(value)) return fail(`«${text}» — дробное число. Нужен целый код без запятой.`)
  if (value >= 1e15) return fail('длиннее 15 цифр и записан числом. Excel искажает такие числа. Запишите код текстом.')
  if (/^\d+$/.test(text) && Number(text) === value) return { value: text }
  if (text && !/^[\d\s,.]+$/.test(text)) return fail(`показан в Excel как «${text}». Нужен полный код цифрами.`)
  return { value: String(value) }
}

export async function parseKizLinkExcel(file: File): Promise<{ rows: KizLinkExcelRow[]; errors: string[] }> {
  if (!/\.xlsx?$/i.test(file.name)) return { rows: [], errors: ['Поддерживаются только файлы Excel .xlsx и .xls.'] }
  if (file.size > MAX_BYTES) return { rows: [], errors: ['Excel-файл больше 20 МБ.'] }
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false, cellNF: true })
  if (workbook.SheetNames.length !== 1) {
    return { rows: [], errors: [`В файле должен быть ровно один лист. Найдено: ${workbook.SheetNames.length}.`] }
  }
  const sheetName = workbook.SheetNames[0]
  const worksheet = workbook.Sheets[sheetName]
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, raw: false, defval: '', blankrows: true })
  const headerMatches: Array<{ rowIndex: number; barcodeIndex: number; gtinIndex: number }> = []
  matrix.forEach((source, rowIndex) => {
    const headers = source.map(normalizeHeader)
    const barcodeIndex = headers.findIndex((header) => header === 'баркод')
    const gtinIndex = headers.findIndex((header) => header === 'gtin' || header === 'жтин')
    const barcodeCount = headers.filter((header) => header === 'баркод').length
    const gtinCount = headers.filter((header) => header === 'gtin' || header === 'жтин').length
    if (barcodeCount > 1 || gtinCount > 1) headerMatches.push({ rowIndex: -rowIndex - 1, barcodeIndex, gtinIndex })
    else if (barcodeIndex >= 0 && gtinIndex >= 0 && barcodeIndex !== gtinIndex) headerMatches.push({ rowIndex, barcodeIndex, gtinIndex })
  })
  if (headerMatches.some((match) => match.rowIndex < 0)) return { rows: [], errors: ['Заголовок «Баркод» или «GTIN» повторяется.'] }
  if (headerMatches.length === 0) return { rows: [], errors: ['Не найдены колонки «Баркод» и «GTIN». Первая — баркод, вторая — GTIN.'] }
  if (headerMatches.length > 1) return { rows: [], errors: ['Найдено несколько строк заголовков. Оставьте одну.'] }
  const [{ rowIndex, barcodeIndex, gtinIndex }] = headerMatches
  const rows: KizLinkExcelRow[] = []
  const errors: string[] = []
  matrix.slice(rowIndex + 1).forEach((source, offset) => {
    const sourceRow = rowIndex + offset + 2
    const barcodeCell = worksheet[XLSX.utils.encode_cell({ r: sourceRow - 1, c: barcodeIndex })]
    const gtinCell = worksheet[XLSX.utils.encode_cell({ r: sourceRow - 1, c: gtinIndex })]
    const isDate = (cell: { t?: string; z?: string | number } | undefined) => {
      if (cell?.t !== 'n' || typeof cell.z !== 'string') return false
      const format = cell.z.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
      return !/general/i.test(format) && /[dmyhs]/i.test(format)
    }
    const barcodeRead = readCellValue(barcodeCell, source[barcodeIndex], 'Баркод', isDate(barcodeCell))
    const gtinRead = readCellValue(gtinCell, source[gtinIndex], 'GTIN', isDate(gtinCell))
    if (barcodeRead.error || gtinRead.error) {
      for (const error of [barcodeRead.error, gtinRead.error]) if (error) errors.push(`Строка ${sourceRow}: ${error}`)
      return
    }
    const barcode = barcodeRead.value
    const gtinText = gtinRead.value
    if (!barcode && !gtinText) return
    if (!barcode) {
      errors.push(`Строка ${sourceRow}: не заполнен баркод.`)
      return
    }
    if (!gtinText) {
      errors.push(`Строка ${sourceRow}: не заполнен GTIN.`)
      return
    }
    if (!/^\d+$/.test(gtinText)) {
      errors.push(`Строка ${sourceRow}: GTIN «${gtinText}» должен состоять только из цифр.`)
      return
    }
    if (gtinText.length < 8 || gtinText.length > 14) {
      errors.push(`Строка ${sourceRow}: длина GTIN «${gtinText}» — ${gtinText.length}. Нужно от 8 до 14 цифр.`)
      return
    }
    const gtin = gtinText.padStart(14, '0')
    rows.push(gtin === gtinText ? { sourceRow, barcode, gtin } : { sourceRow, barcode, gtin, sourceGtin: gtinText })
  })
  if (rows.length === 0 && errors.length === 0) errors.push('В файле нет ни одной связки.')
  return { rows, errors }
}
