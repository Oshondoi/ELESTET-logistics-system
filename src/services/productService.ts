import { supabase } from '../lib/supabase'
import type { Product, StoreSyncLog, SyncResult } from '../types'

interface ProductCostPatch {
  id: string
  cost_price: number | null
}

const PRODUCT_LIST_COLUMNS = [
  'id', 'account_id', 'store_id', 'nm_id', 'cost_price', 'vendor_code', 'name',
  'brand', 'category', 'category_parent', 'color', 'composition', 'country',
  'barcodes', 'photos', 'sizes', 'synced_at', 'created_at',
].join(',')
const PRODUCT_DIMENSION_COLUMNS = 'length_cm,width_cm,height_cm,volume_liters'

/** Получить товары магазина. Полный ответ WB не тащим: из-за него список на сайте не успевает открыться. */
export const fetchProducts = async (storeId: string, options?: { raw?: boolean }): Promise<Product[]> => {
  if (!supabase) throw new Error('Supabase client is not configured')
  // Generated types lag behind cost_price and category_parent.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any
  const baseColumns = options?.raw ? `${PRODUCT_LIST_COLUMNS},raw_data` : PRODUCT_LIST_COLUMNS
  let columns = `${baseColumns},${PRODUCT_DIMENSION_COLUMNS}`
  const pageSize = 1000
  const rows: Product[] = []
  for (let from = 0; ; from += pageSize) {
    let { data, error } = await db
      .from('products')
      .select(columns)
      .eq('store_id', storeId)
      .order('nm_id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error && columns !== baseColumns && /length_cm|width_cm|height_cm|volume_liters/.test(error.message ?? '')) {
      columns = baseColumns
      const retry = await db
        .from('products')
        .select(columns)
        .eq('store_id', storeId)
        .order('nm_id', { ascending: true })
        .range(from, from + pageSize - 1)
      data = retry.data
      error = retry.error
    }
    if (error) throw error
    const batch = (data ?? []) as Product[]
    batch.forEach((product) => {
      if (!Array.isArray(product.barcodes)) product.barcodes = []
    })
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  rows.sort((left, right) => (left.name ?? '').localeCompare(right.name ?? '', 'ru'))
  return rows
}

/** Обновить себестоимость для списка товаров */
export const updateProductsCost = async (patches: ProductCostPatch[]): Promise<void> => {
  if (!supabase) throw new Error('Supabase client is not configured')
  if (patches.length === 0) return

  // Supabase generated types may lag behind latest SQL patches (cost_price).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any

  for (const patch of patches) {
    const { error } = await db
      .from('products')
      .update({ cost_price: patch.cost_price })
      .eq('id', patch.id)

    if (error) throw error
  }
}

/** Получить последний лог синхронизации для магазина */
export const fetchLastSync = async (storeId: string): Promise<StoreSyncLog | null> => {
  if (!supabase) throw new Error('Supabase client is not configured')

  const { data, error } = await supabase
    .from('store_sync_log')
    .select('*')
    .eq('store_id', storeId)
    .order('synced_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) throw error
  return data as StoreSyncLog | null
}

/** Запустить синхронизацию товаров через Edge Function */
export const triggerSync = async (storeId: string): Promise<SyncResult> => {
  if (!supabase) throw new Error('Supabase client is not configured')

  const { data, error } = await supabase.functions.invoke<SyncResult & { error?: string }>(
    'sync-store-products',
    { body: { store_id: storeId } },
  )

  if (error) {
    const msg = error.message ?? ''
    if (msg.includes('non-2xx') || msg.includes('Failed to send') || msg.includes('NetworkError')) {
      throw new Error('Сервис временно недоступен. Попробуйте ещё раз через несколько секунд.')
    }
    throw error
  }
  if (!data) throw new Error('Пустой ответ от функции синхронизации')
  // Функция всегда возвращает 200; ошибка кладётся в data.error
  if (data.error) throw new Error(data.error)
  return data as SyncResult
}

/** Готовые списки бренда и предмета магазина. Состав товаров для этого не читается. */
export const fetchStoreBrandSubject = async (storeId: string): Promise<{ brands: string[]; subjects: string[] }> => {
  const empty = { brands: [] as string[], subjects: [] as string[] }
  if (!supabase) return empty
  const db = supabase as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (column: string, value: string) => Promise<{ data: Array<{ name: string }> | null; error: { message: string } | null }>
      }
    }
  }
  const [brands, subjects] = await Promise.all([
    db.from('product_brands').select('name').eq('store_id', storeId),
    db.from('product_subjects').select('name').eq('store_id', storeId),
  ])
  if (brands.error || subjects.error) return empty
  const sort = (rows: Array<{ name: string }> | null) => (rows ?? []).map((row) => row.name).filter(Boolean).sort((left, right) => left.localeCompare(right, 'ru'))
  return { brands: sort(brands.data), subjects: sort(subjects.data) }
}
