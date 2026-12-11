import {
  BOX_EXPORT_OPTIONAL_COLUMNS,
  getStoredBoxExportColumns,
  type OptionalBoxExportColumnKey,
} from './fulfillmentBoxExportConfig'

export const BARCODE_EXPORT_STORAGE_KEY = 'fulfillment_barcode_export_optional_columns'

const SELLER_ARTICLE_HEADER = 'Артикул продавца'
const RUSSIAN_ALPHABET = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'
const ENGLISH_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

const optionalHeaderSet = new Set<string>(BOX_EXPORT_OPTIONAL_COLUMNS.map((column) => column.label))

export const getStoredBarcodeExportColumns = (): OptionalBoxExportColumnKey[] => {
  try {
    const raw = localStorage.getItem(BARCODE_EXPORT_STORAGE_KEY)
    if (raw == null) return getStoredBoxExportColumns()
    const saved = JSON.parse(raw) as unknown
    if (!Array.isArray(saved)) return getStoredBoxExportColumns()
    const allowed = new Set<OptionalBoxExportColumnKey>(BOX_EXPORT_OPTIONAL_COLUMNS.map((column) => column.key))
    return saved.filter((key): key is OptionalBoxExportColumnKey => typeof key === 'string' && allowed.has(key as OptionalBoxExportColumnKey))
  } catch {
    return getStoredBoxExportColumns()
  }
}

const foldChar = (char: string) => char.toLocaleUpperCase('ru-RU')

const isCyrillicLetter = (char: string) => {
  const code = char.codePointAt(0) ?? 0
  return (code >= 0x0400 && code <= 0x04FF) || (code >= 0x0500 && code <= 0x052F)
}

const isLatinLetter = (char: string) => {
  const code = char.codePointAt(0) ?? 0
  return (code >= 0x0041 && code <= 0x005A) || (code >= 0x00C0 && code <= 0x024F)
}

const charRank = (char: string) => {
  const folded = foldChar(char)
  const russianIndex = RUSSIAN_ALPHABET.indexOf(folded)
  if (russianIndex >= 0) return russianIndex
  if (isCyrillicLetter(folded)) return 100 + ((folded.codePointAt(0) ?? 0) - 0x0400)
  const englishIndex = ENGLISH_ALPHABET.indexOf(folded)
  if (englishIndex >= 0) return 1000 + englishIndex
  if (isLatinLetter(folded)) return 1100 + (folded.codePointAt(0) ?? 0)
  return 2000 + (folded.codePointAt(0) ?? 0)
}

const scriptGroup = (article: string) => {
  if (!article) return 3
  const first = foldChar(article[0])
  if (RUSSIAN_ALPHABET.includes(first) || isCyrillicLetter(first)) return 0
  if (ENGLISH_ALPHABET.includes(first) || isLatinLetter(first)) return 1
  return 2
}

export const compareSellerArticles = (left: string, right: string) => {
  const a = left.trim()
  const b = right.trim()
  const groupDiff = scriptGroup(a) - scriptGroup(b)
  if (groupDiff !== 0) return groupDiff
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const aChar = a[index]
    const bChar = b[index]
    if (aChar === undefined) return -1
    if (bChar === undefined) return 1
    const rankDiff = charRank(aChar) - charRank(bChar)
    if (rankDiff !== 0) return rankDiff
  }
  return 0
}

export const buildBarcodeExportRows = (
  boxRows: (string | number)[][],
  sellerByBarcode?: ReadonlyMap<string, string>,
): (string | number)[][] => {
  const headers = (boxRows[0] ?? []).map((header) => String(header))
  const barcodeIndex = headers.indexOf('Баркод товара')
  const quantityIndex = headers.indexOf('Кол-во товаров')
  if (barcodeIndex < 0 || quantityIndex < 0) {
    throw new Error('В выгрузке отсутствуют баркод или количество')
  }

  const optionalHeaders = BOX_EXPORT_OPTIONAL_COLUMNS
    .map((column) => column.label)
    .filter((header) => optionalHeaderSet.has(header) && headers.includes(header))
  const optionalIndexes = optionalHeaders.map((header) => headers.indexOf(header))
  const sellerIndex = headers.indexOf(SELLER_ARTICLE_HEADER)

  type Aggregate = {
    barcode: string
    quantity: number
    seller: string
    fields: (string | number)[]
  }
  const aggregated = new Map<string, Aggregate>()

  boxRows.slice(1).forEach((row) => {
    const barcode = String(row[barcodeIndex] ?? '').trim()
    if (!barcode) return
    const columnSeller = sellerIndex >= 0 ? String(row[sellerIndex] ?? '').trim() : ''
    const seller = columnSeller || sellerByBarcode?.get(barcode)?.trim() || ''
    const fields = optionalIndexes.map((index) => row[index] ?? '')
    const existing = aggregated.get(barcode)
    if (!existing) {
      aggregated.set(barcode, {
        barcode,
        quantity: Number(row[quantityIndex] ?? 0),
        seller,
        fields,
      })
      return
    }
    existing.quantity += Number(row[quantityIndex] ?? 0)
    if (!existing.seller && seller) existing.seller = seller
    existing.fields = existing.fields.map((value, index) => (
      value !== '' && value != null ? value : fields[index] ?? ''
    ))
  })

  const sorted = [...aggregated.values()].sort((left, right) => {
    const byArticle = compareSellerArticles(left.seller, right.seller)
    if (byArticle !== 0) return byArticle
    if (left.barcode < right.barcode) return -1
    if (left.barcode > right.barcode) return 1
    return 0
  })

  return [
    ['Баркод', 'Количество', ...optionalHeaders],
    ...sorted.map((row) => [row.barcode, row.quantity, ...row.fields]),
  ]
}
