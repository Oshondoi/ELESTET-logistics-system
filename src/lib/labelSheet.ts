import JsBarcode from 'jsbarcode'
import jsPDF from 'jspdf'
import { kizMarkImage } from './kizLabel'
import type { PrintCode } from '../services/kizCacheService'
import type { StickerTemplate } from '../types'

export type LabelSizeId = '58x40' | '120x75'
export type LabelMode = 'barcode' | 'kiz' | 'combined'
export type LabelBlockType =
  | 'barcode'
  | 'kiz'
  | 'name'
  | 'article'
  | 'sellerArticle'
  | 'size'
  | 'color'
  | 'brand'
  | 'composition'
  | 'supplier'
  | 'address'
  | 'date'
  | 'country'
  | 'icons'
  | 'number'

export type LabelBlock = {
  id: string
  type: LabelBlockType
  x: number
  y: number
  w: number
  h: number
}

export type LabelGuides = {
  top: number
  right: number
  bottom: number
  left: number
}

export type GuideSide = 'top' | 'right' | 'bottom' | 'left'

export type LabelTemplate = {
  id: string
  account_id: string
  name: string
  size: LabelSizeId
  mode: LabelMode
  blocks: LabelBlock[]
  guides: LabelGuides
  created_at: string
  updated_at: string
}

export type SheetIcons = {
  wash: boolean
  iron: boolean
  noBleach: boolean
  noTumble: boolean
  dryClean: boolean
  eac: boolean
}

export type SheetGoods = {
  barcode: string
  name: string
  article: string
  sellerArticle: string
  size: string
  color: string
  brand: string
  composition: string
  supplier: string
  address: string
  date: string
  country: string
  icons: SheetIcons
}

export type SheetPage = {
  goods: SheetGoods
  code?: PrintCode | null
  number?: number
  placeholder?: boolean
}

const PX_PER_MM = 12

export const LABEL_FIELDS: Array<{ type: LabelBlockType; title: string; example: string; w: number; h: number }> = [
  { type: 'barcode', title: 'Штрихкод', example: 'Штрихкод', w: 32, h: 12 },
  { type: 'kiz', title: 'КИЗ', example: 'КИЗ', w: 20, h: 26 },
  { type: 'name', title: 'Название', example: 'Название товара', w: 32, h: 4 },
  { type: 'article', title: 'Артикул WB', example: 'Артикул WB', w: 32, h: 3.4 },
  { type: 'sellerArticle', title: 'Артикул продавца', example: 'Артикул продавца', w: 32, h: 3.4 },
  { type: 'size', title: 'Размер', example: 'Размер', w: 16, h: 3.4 },
  { type: 'color', title: 'Цвет', example: 'Цвет', w: 16, h: 3.4 },
  { type: 'brand', title: 'Бренд', example: 'Бренд', w: 32, h: 3.4 },
  { type: 'composition', title: 'Состав', example: 'Состав', w: 32, h: 3.4 },
  { type: 'supplier', title: 'Поставщик', example: 'Поставщик', w: 32, h: 3.4 },
  { type: 'address', title: 'Адрес', example: 'Адрес поставщика', w: 32, h: 3.4 },
  { type: 'date', title: 'Дата производства', example: '01.01.2026', w: 32, h: 3.4 },
  { type: 'country', title: 'Страна', example: 'Страна', w: 32, h: 3.4 },
  { type: 'icons', title: 'Значки', example: 'Значки', w: 32, h: 5 },
  { type: 'number', title: 'Номер листа', example: '1', w: 6, h: 4 },
]

export function labelSizeMm(size: LabelSizeId): { w: number; h: number } {
  return size === '120x75' ? { w: 120, h: 75 } : { w: 58, h: 40 }
}

export function edgeGuides(): LabelGuides {
  return { top: 0, right: 0, bottom: 0, left: 0 }
}

export function innerBox(sheet: { w: number; h: number }, guides: LabelGuides) {
  const left = Math.max(0, Math.min(sheet.w, guides.left))
  const right = Math.max(0, Math.min(sheet.w - left, guides.right))
  const top = Math.max(0, Math.min(sheet.h, guides.top))
  const bottom = Math.max(0, Math.min(sheet.h - top, guides.bottom))
  return { x: left, y: top, w: Math.max(0, sheet.w - left - right), h: Math.max(0, sheet.h - top - bottom) }
}

export function clampGuideSide(guides: LabelGuides, side: GuideSide, sheet: { w: number; h: number }, blocks: LabelBlock[]): LabelGuides {
  const next = { ...guides }
  const widest = blocks.reduce((max, block) => Math.max(max, block.w), 0)
  const tallest = blocks.reduce((max, block) => Math.max(max, block.h), 0)
  if (side === 'top') next.top = Math.max(0, Math.min(next.top, sheet.h - next.bottom - tallest))
  if (side === 'bottom') next.bottom = Math.max(0, Math.min(next.bottom, sheet.h - next.top - tallest))
  if (side === 'left') next.left = Math.max(0, Math.min(next.left, sheet.w - next.right - widest))
  if (side === 'right') next.right = Math.max(0, Math.min(next.right, sheet.w - next.left - widest))
  return next
}

export function blocksPastGuides(blocks: LabelBlock[], sheet: { w: number; h: number }, guides: LabelGuides): LabelBlock[] {
  const box = innerBox(sheet, guides)
  return blocks.filter((block) => (
    block.x < box.x - 0.05
    || block.y < box.y - 0.05
    || block.x + block.w > box.x + box.w + 0.05
    || block.y + block.h > box.y + box.h + 0.05
  ))
}

export function shiftUnderGuides(blocks: LabelBlock[], sheet: { w: number; h: number }, guides: LabelGuides): LabelBlock[] {
  const box = innerBox(sheet, guides)
  return blocks.map((block) => {
    let x = Math.max(box.x, block.x)
    let y = Math.max(box.y, block.y)
    if (x + block.w > box.x + box.w) x = box.x + box.w - block.w
    if (y + block.h > box.y + box.h) y = box.y + box.h - block.h
    return { ...block, x, y }
  })
}

export function blocksForMode(mode: LabelMode): LabelBlockType[] {
  return LABEL_FIELDS
    .map((field) => field.type)
    .filter((type) => {
      if (mode === 'barcode') return type !== 'kiz' && type !== 'number'
      if (mode === 'kiz') return type !== 'barcode'
      return type !== 'sellerArticle'
    })
}

export function defaultBlocks(size: LabelSizeId, mode: LabelMode): LabelBlock[] {
  const sheet = labelSizeMm(size)
  const textW = mode === 'barcode' ? sheet.w - 4 : Math.max(24, sheet.w - 26)
  const blocks: LabelBlock[] = []
  let y = 2
  const push = (type: LabelBlockType, w: number, h: number, x = 2) => {
    if (y + h > sheet.h - 1) return
    blocks.push({ id: type, type, x, y, w: Math.min(w, sheet.w - x - 1), h })
    y += h + 0.6
  }
  if (mode !== 'kiz') push('barcode', textW, Math.min(12, sheet.h * 0.28))
  const textTypes = (['name', 'article', 'sellerArticle', 'size', 'color', 'brand', 'composition', 'supplier', 'address', 'date', 'country'] as LabelBlockType[])
    .filter((type) => mode !== 'combined' || type !== 'sellerArticle')
  for (const type of textTypes) {
    const field = LABEL_FIELDS.find((item) => item.type === type)!
    push(type, textW, field.h)
  }
  const icons = LABEL_FIELDS.find((item) => item.type === 'icons')!
  if (y + icons.h <= sheet.h) push('icons', textW, icons.h)
  if (mode !== 'barcode') {
    blocks.push({ id: 'kiz', type: 'kiz', x: sheet.w - 22, y: 2, w: 20, h: Math.min(28, sheet.h - 8) })
    blocks.push({ id: 'number', type: 'number', x: sheet.w - 8, y: sheet.h - 5, w: 6, h: 4 })
  }
  return blocks
}

const EXAMPLE: SheetGoods = {
  barcode: '',
  name: 'Название товара',
  article: 'Артикул WB',
  sellerArticle: 'Артикул продавца',
  size: 'Размер',
  color: 'Цвет',
  brand: 'Бренд',
  composition: 'Состав',
  supplier: 'Поставщик',
  address: 'Адрес поставщика',
  date: '01.01.2026',
  country: 'Страна',
  icons: { wash: true, iron: true, noBleach: true, noTumble: true, dryClean: true, eac: true },
}

export function examplePage(): SheetPage {
  return { goods: EXAMPLE, placeholder: true, number: 1 }
}

export function goodsFromSticker(sticker: StickerTemplate): SheetGoods {
  const date = sticker.production_date
  const formatted = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`
    : (date ?? '')
  return {
    barcode: sticker.barcode,
    name: sticker.name,
    article: sticker.show_wb_article === false ? '' : (sticker.article ?? ''),
    sellerArticle: sticker.show_seller_article === false ? '' : (sticker.seller_article ?? ''),
    size: sticker.size ?? '',
    color: sticker.color ?? '',
    brand: sticker.brand ?? '',
    composition: sticker.composition ?? '',
    supplier: sticker.supplier ?? '',
    address: sticker.supplier_address ?? '',
    date: formatted,
    country: sticker.country ?? '',
    icons: {
      wash: sticker.icon_wash,
      iron: sticker.icon_iron,
      noBleach: sticker.icon_no_bleach,
      noTumble: sticker.icon_no_tumble_dry,
      dryClean: Boolean(sticker.icon_dry_clean),
      eac: sticker.icon_eac,
    },
  }
}

const iconSources: Array<{ key: keyof SheetIcons; src: string }> = [
  { key: 'wash', src: '/icons/wash-30.svg' },
  { key: 'iron', src: '/icons/iron.svg' },
  { key: 'noBleach', src: '/icons/no-bleach.svg' },
  { key: 'noTumble', src: '/icons/no-tumble-dry.svg' },
  { key: 'dryClean', src: '/icons/dry-clean.svg' },
  { key: 'eac', src: '/eac.svg' },
]

const iconImages: Partial<Record<string, HTMLImageElement>> = {}
if (typeof document !== 'undefined') {
  for (const icon of iconSources) {
    const image = new Image()
    image.src = icon.src
    iconImages[icon.key] = image
  }
}

function fitLine(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text
  let next = text
  while (next.length > 1 && ctx.measureText(`${next}…`).width > width) next = next.slice(0, -1)
  return next.length > 1 ? `${next}…` : ''
}

function drawBarcodeGraphic(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  barcode: string,
  placeholder: boolean,
  options?: { textRatio?: number; barRatio?: number; fillWidth?: boolean },
) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  if (placeholder || !barcode) {
    const bars = 28
    const gap = w / bars
    for (let i = 0; i < bars; i += 1) {
      ctx.fillStyle = '#111'
      ctx.fillRect(x + i * gap, y, i % 3 === 0 ? gap * 0.7 : gap * 0.35, h * 0.72)
    }
    ctx.fillStyle = '#111'
    ctx.font = `${Math.max(8, Math.round(h * 0.18))}px Arial`
    ctx.textAlign = 'center'
    ctx.fillText('Штрихкод', x + w / 2, y + h * 0.92)
    ctx.restore()
    return
  }
  const textRatio = options?.textRatio ?? 0.16
  const barRatio = options?.barRatio ?? 0.7
  const fontSize = Math.max(10, Math.round(h * textRatio))
  const barHeight = Math.max(20, Math.round(h * barRatio))
  if (options?.fillWidth) {
    const gap = Math.max(2, Math.round(h * 0.04))
    const barBoxH = Math.max(20, Math.round(h - fontSize - gap))
    const paintBars = (moduleWidth: number) => {
      const canvas = document.createElement('canvas')
      JsBarcode(canvas, barcode, {
        format: 'EAN13',
        width: moduleWidth,
        height: barBoxH,
        displayValue: false,
        margin: 0,
        background: '#ffffff',
        lineColor: '#000000',
        flat: true,
      })
      return canvas
    }
    let bars: HTMLCanvasElement
    try {
      const probe = paintBars(1)
      const module = Math.max(1, Math.floor(w / probe.width))
      bars = module === 1 ? probe : paintBars(module)
    } catch {
      ctx.restore()
      return false
    }
    const dx = Math.round(x + (w - bars.width) / 2)
    const dy = Math.round(y)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(bars, dx, dy)
    ctx.fillStyle = '#111111'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const rawDigits = barcode.replace(/\D/g, '') || barcode
    const digits = rawDigits.split('').join(' ')
    let digitSize = fontSize
    ctx.font = `400 ${digitSize}px Arial`
    while (digitSize > 10 && ctx.measureText(digits).width > w) {
      digitSize -= 1
      ctx.font = `400 ${digitSize}px Arial`
    }
    ctx.fillText(digits, x + w / 2, y + barBoxH + gap + digitSize / 2)
    ctx.restore()
    return true
  }
  const paint = (moduleWidth: number) => {
    const canvas = document.createElement('canvas')
    JsBarcode(canvas, barcode, {
      format: 'EAN13',
      width: moduleWidth,
      height: barHeight,
      displayValue: true,
      fontSize,
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
      flat: true,
    })
    return canvas
  }
  let canvas: HTMLCanvasElement
  try {
    canvas = paint(2)
  } catch {
    ctx.restore()
    return false
  }
  const scale = Math.min(w / canvas.width, (h * 0.96) / canvas.height)
  const dw = canvas.width * scale
  const dh = canvas.height * scale
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(canvas, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
  ctx.restore()
  return true
}

function drawPlaceholderMatrix(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.strokeStyle = '#111'
  ctx.lineWidth = 1
  ctx.strokeRect(x, y, size, size)
  const cell = size / 8
  ctx.fillStyle = '#111'
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      if ((row + col) % 2 === 0) ctx.fillRect(x + col * cell, y + row * cell, cell, cell)
    }
  }
}

function drawKizBlock(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, page: SheetPage) {
  const textH = Math.min(h * 0.28, 28)
  const size = Math.min(w, h - textH)
  const left = x + (w - size) / 2
  if (page.placeholder || !page.code) {
    drawPlaceholderMatrix(ctx, left, y, size)
    ctx.fillStyle = '#111'
    ctx.textAlign = 'center'
    ctx.font = `700 ${Math.max(8, Math.round(textH * 0.38))}px Arial`
    ctx.fillText('00000000000000', x + w / 2, y + size + textH * 0.45)
    ctx.fillText('серия', x + w / 2, y + size + textH * 0.9)
    return
  }
  const mark = kizMarkImage(page.code.code)
  const scale = size / mark.image.width
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(mark.image, left, y, mark.image.width * scale, mark.image.height * scale)
  ctx.fillStyle = '#111'
  ctx.textAlign = 'center'
  ctx.font = `700 ${Math.max(8, Math.round(textH * 0.38))}px Arial`
  ctx.fillText(mark.gtin, x + w / 2, y + size + textH * 0.45)
  ctx.fillText(mark.serial, x + w / 2, y + size + textH * 0.9)
}

function fieldText(type: LabelBlockType, goods: SheetGoods, number?: number): string {
  const map: Partial<Record<LabelBlockType, string>> = {
    name: goods.name,
    article: goods.article,
    sellerArticle: goods.sellerArticle,
    size: goods.size,
    color: goods.color,
    brand: goods.brand,
    composition: goods.composition,
    supplier: goods.supplier,
    address: goods.address,
    date: goods.date,
    country: goods.country,
    number: number ? String(number) : '',
  }
  return map[type] ?? ''
}

export function renderSheet(template: Pick<LabelTemplate, 'size' | 'blocks'>, page: SheetPage): { canvas: HTMLCanvasElement; barcodeDrawn: boolean } {
  const sheet = labelSizeMm(template.size)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(sheet.w * PX_PER_MM)
  canvas.height = Math.round(sheet.h * PX_PER_MM)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Браузер не смог подготовить лист печати')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#111111'
  ctx.textBaseline = 'middle'
  let barcodeDrawn = page.placeholder || !template.blocks.some((block) => block.type === 'barcode')
  for (const block of template.blocks) {
    const x = block.x * PX_PER_MM
    const y = block.y * PX_PER_MM
    const w = block.w * PX_PER_MM
    const h = block.h * PX_PER_MM
    if (block.type === 'barcode') {
      barcodeDrawn = drawBarcodeGraphic(ctx, x, y, w, h, page.goods.barcode, Boolean(page.placeholder)) !== false && Boolean(page.goods.barcode || page.placeholder)
      continue
    }
    if (block.type === 'kiz') {
      drawKizBlock(ctx, x, y, w, h, page)
      continue
    }
    if (block.type === 'icons') {
      const active = iconSources.filter((icon) => page.goods.icons[icon.key])
      const size = Math.min(h, w / Math.max(1, active.length))
      active.forEach((icon, index) => {
        const image = iconImages[icon.key]
        if (image && image.complete && image.naturalWidth > 0) ctx.drawImage(image, x + index * size, y, size, size)
      })
      continue
    }
    const text = fieldText(block.type, page.goods, page.number)
    if (!text) continue
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.fillStyle = '#111'
    ctx.textAlign = block.type === 'number' ? 'right' : 'left'
    ctx.font = `700 ${Math.max(8, Math.round(h * 0.62))}px Arial`
    const shown = fitLine(ctx, text, w - 2)
    ctx.fillText(shown, block.type === 'number' ? x + w : x, y + h / 2)
    ctx.restore()
  }
  return { canvas, barcodeDrawn }
}

export function renderSystemCombined(page: SheetPage): HTMLCanvasElement {
  const sheet = labelSizeMm('58x40')
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(sheet.w * PX_PER_MM)
  canvas.height = Math.round(sheet.h * PX_PER_MM)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Браузер не смог подготовить лист печати')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#111111'
  ctx.textBaseline = 'top'
  const px = (mm: number) => mm * PX_PER_MM
  const margin = 1.3
  const barcodeX = 1.6
  const barcodeY = 1.15
  const barcodeW = 27
  const barcodeH = 10.8
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  drawBarcodeGraphic(
    ctx,
    px(barcodeX),
    px(barcodeY),
    px(barcodeW),
    px(barcodeH),
    page.goods.barcode,
    Boolean(page.placeholder),
    { textRatio: 2 / barcodeH, fillWidth: true },
  )
  ctx.restore()

  const careOrder: Array<keyof SheetIcons> = ['wash', 'noBleach', 'noTumble', 'iron', 'dryClean']
  const care = careOrder.filter((key) => page.goods.icons[key])
  const eac = page.goods.icons.eac
  const eacSize = eac ? 5.2 : 0
  const topBandY = 1.7
  const numberW = page.number ? 3.2 : 0
  const rowRight = sheet.w - margin - numberW
  let cursor = barcodeX + barcodeW + 0.5
  if (eac) {
    drawIcon(ctx, 'eac', px(cursor), px(topBandY), px(eacSize))
    cursor += eacSize + 0.4
  }
  const iconGap = 0.28
  const iconRoom = rowRight - cursor - iconGap * Math.max(0, care.length - 1)
  const iconSize = care.length > 0 ? Math.min(eac ? eacSize * 0.78 : 4.2, iconRoom / care.length) : 0
  const bandH = eac ? eacSize : iconSize
  const iconY = topBandY + Math.max(0, (bandH - iconSize) / 2)
  care.forEach((key, index) => {
    drawIcon(ctx, key, px(cursor + index * (iconSize + iconGap)), px(iconY), px(iconSize))
  })
  if (page.number) {
    const numberSize = Math.round(px(2.6))
    ctx.fillStyle = '#111111'
    ctx.font = `700 ${numberSize}px Arial`
    ctx.textAlign = 'right'
    ctx.fillText(String(page.number), canvas.width - px(margin), px(iconY + Math.max(0, (iconSize - numberSize / PX_PER_MM) / 2)))
    ctx.textAlign = 'left'
  }

  const matrixX = 36.6
  const bodyY = 12.7
  const leftW = matrixX - margin - 0.7
  const body = Math.round(px(1.5))
  const nameSize = Math.round(px(1.85))
  const country = page.goods.country.trim()
  const made = !country ? '' : /^сделано\b/i.test(country) ? country : `Сделано в ${country}`
  const textTop = px(barcodeY + barcodeH)
  const textBottom = canvas.height - px(0.8)
  const lineHeights: number[] = []
  if (page.goods.name.trim()) lineHeights.push(nameSize)
  const fields: Array<[string, string, number]> = [
    ['Артикул: ', page.goods.article, 1],
    ['Цвет: ', page.goods.color, 1],
    ['Размер: ', page.goods.size, 1],
    ['Бренд: ', page.goods.brand, 1],
    ['Состав: ', page.goods.composition, 2],
  ]
  if (made) lineHeights.push(body)
  fields.forEach(([label, value, maxLines]) => {
    const count = labeledLineCount(ctx, label, value, body, px(leftW), maxLines)
    for (let i = 0; i < count; i += 1) lineHeights.push(body)
  })
  const supplierLines = labeledLineCount(ctx, 'Поставщик: ', page.goods.supplier, body, px(leftW), 2)
  const addressLines = labeledLineCount(ctx, 'Адрес: ', page.goods.address, body, px(leftW), 2)
  for (let i = 0; i < supplierLines + addressLines; i += 1) lineHeights.push(body)
  const used = lineHeights.reduce((sum, height) => sum + height, 0)
  const gap = lineHeights.length > 0 ? Math.max(1, (textBottom - textTop - used) / (lineHeights.length + 1)) : 0
  let y = textTop + gap
  y = paintLine(ctx, page.goods.name, px(margin), y, nameSize, true, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Артикул: ', page.goods.article, px(margin), y, body, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Цвет: ', page.goods.color, px(margin), y, body, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Размер: ', page.goods.size, px(margin), y, body, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Бренд: ', page.goods.brand, px(margin), y, body, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Состав: ', page.goods.composition, px(margin), y, body, px(leftW), 2, gap)
  y = paintLine(ctx, made, px(margin), y, body, true, px(leftW), 1, gap)
  y = paintLabeled(ctx, 'Поставщик: ', page.goods.supplier, px(margin), y, body, px(leftW), 2, gap)
  paintLabeled(ctx, 'Адрес: ', page.goods.address, px(margin), y, body, px(leftW), 2, gap)

  const rightX = px(matrixX)
  const rightW = canvas.width - rightX - px(margin)
  let matrixY = px(page.goods.date ? bodyY : 9.1)
  if (page.goods.date) {
    ctx.fillStyle = '#111111'
    ctx.font = `400 ${body}px Arial`
    ctx.fillText('Дата производства:', rightX, px(9.05))
    ctx.font = `700 ${body}px Arial`
    ctx.fillText(page.goods.date, rightX, px(9.05) + body * 1.35)
  }
  if (page.code?.code) {
    const mark = kizMarkImage(page.code.code)
    const codeSize = Math.round(body * 0.95)
    const textH = codeSize * 2.35
    const size = Math.min(rightW, canvas.height - matrixY - textH - px(margin))
    const left = rightX + (rightW - size) / 2
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(mark.image, left, matrixY, size, size)
    ctx.fillStyle = '#111111'
    ctx.font = `700 ${codeSize}px Arial`
    ctx.textAlign = 'center'
    const center = left + size / 2
    ctx.fillText(mark.gtin ? `01${mark.gtin}` : '', center, matrixY + size + codeSize * 0.15)
    ctx.fillText(mark.serial, center, matrixY + size + codeSize * 1.25)
    ctx.textAlign = 'left'
  }
  return canvas
}

function drawIcon(ctx: CanvasRenderingContext2D, key: keyof SheetIcons, x: number, y: number, size: number) {
  const image = iconImages[key]
  if (image && image.complete && image.naturalWidth > 0) {
    ctx.drawImage(image, x, y, size, size)
    return
  }
  ctx.strokeStyle = '#111'
  ctx.lineWidth = 1
  ctx.strokeRect(x, y, size, size)
}

function paintLine(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, bold: boolean, maxW: number, maxLines: number, gap: number): number {
  const value = text.trim()
  if (!value) return y
  ctx.fillStyle = '#111111'
  ctx.font = `${bold ? 700 : 400} ${size}px Arial`
  ctx.textAlign = 'left'
  const lines = wrapLines(ctx, value, maxW).slice(0, maxLines)
  lines.forEach((line, index) => {
    const shown = index === maxLines - 1 && wrapLines(ctx, value, maxW).length > maxLines ? fitLine(ctx, line, maxW) : line
    ctx.fillText(shown, x, y)
    y += size + gap
  })
  return y
}

function labeledLineCount(ctx: CanvasRenderingContext2D, label: string, value: string, size: number, maxW: number, maxLines: number): number {
  const clean = value.trim()
  if (!clean) return 0
  ctx.font = `400 ${size}px Arial`
  const labelW = ctx.measureText(label).width
  ctx.font = `700 ${size}px Arial`
  if (maxLines === 1 || labelW + ctx.measureText(clean).width <= maxW) return 1
  const words = clean.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  const firstLimit = Math.max(8, maxW - labelW)
  words.forEach((word) => {
    const next = line ? `${line} ${word}` : word
    ctx.font = `700 ${size}px Arial`
    const limit = lines.length === 0 ? firstLimit : maxW
    if (ctx.measureText(next).width <= limit) line = next
    else {
      if (line) lines.push(line)
      line = word
    }
  })
  if (line) lines.push(line)
  return Math.max(1, Math.min(maxLines, lines.length))
}

function paintLabeled(ctx: CanvasRenderingContext2D, label: string, value: string, x: number, y: number, size: number, maxW: number, maxLines: number, gap: number): number {
  const clean = value.trim()
  if (!clean) return y
  ctx.fillStyle = '#111111'
  ctx.textAlign = 'left'
  ctx.font = `400 ${size}px Arial`
  const labelW = ctx.measureText(label).width
  ctx.font = `700 ${size}px Arial`
  const valueW = ctx.measureText(clean).width
  if (maxLines === 1 || labelW + valueW <= maxW) {
    ctx.font = `400 ${size}px Arial`
    ctx.fillText(label, x, y)
    ctx.font = `700 ${size}px Arial`
    ctx.fillText(fitLine(ctx, clean, Math.max(8, maxW - labelW)), x + labelW, y)
    return y + size + gap
  }
  const words = clean.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  const firstLimit = Math.max(8, maxW - labelW)
  words.forEach((word) => {
    const next = line ? `${line} ${word}` : word
    ctx.font = `700 ${size}px Arial`
    const limit = lines.length === 0 ? firstLimit : maxW
    if (ctx.measureText(next).width <= limit) line = next
    else {
      if (line) lines.push(line)
      line = word
    }
  })
  if (line) lines.push(line)
  const shown = lines.slice(0, maxLines)
  if (lines.length > maxLines && shown.length > 0) {
    ctx.font = `700 ${size}px Arial`
    shown[shown.length - 1] = fitLine(ctx, shown[shown.length - 1], maxW)
  }
  shown.forEach((part, index) => {
    if (index === 0) {
      ctx.font = `400 ${size}px Arial`
      ctx.fillText(label, x, y)
      ctx.font = `700 ${size}px Arial`
      ctx.fillText(part, x + labelW, y)
    } else {
      ctx.font = `700 ${size}px Arial`
      ctx.fillText(part, x, y)
    }
    y += size + gap
  })
  return y
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  words.forEach((word) => {
    const next = line ? `${line} ${word}` : word
    if (ctx.measureText(next).width <= maxW) line = next
    else {
      if (line) lines.push(line)
      line = word
    }
  })
  if (line) lines.push(line)
  return lines
}

export function openPdfTab(pdf: jsPDF, preview: Window | null = null): void {
  const url = pdf.output('bloburl') as unknown as string
  if (preview) {
    preview.location.href = url
    return
  }
  if (!window.open(url, '_blank')) throw new Error('Браузер заблокировал новую вкладку.')
}

export function pagesToPdf(size: LabelSizeId, canvases: HTMLCanvasElement[]): jsPDF {
  const sheet = labelSizeMm(size)
  const pdf = new jsPDF({ unit: 'mm', format: [sheet.w, sheet.h], orientation: 'landscape' })
  canvases.forEach((canvas, index) => {
    if (index > 0) pdf.addPage([sheet.w, sheet.h], 'landscape')
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, sheet.w, sheet.h)
  })
  return pdf
}
