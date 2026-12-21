export type StickersMain = 'stickers' | 'kiz' | 'guide'
export type StickersInnerTab = 'stickers' | 'bundles' | 'import' | 'constructor'
export type KizTab = 'main' | 'products' | 'codes' | 'operations' | 'transgran'

export interface StickersRoute {
  main: StickersMain
  stickersTab: StickersInnerTab
  kizTab: KizTab
  documentId: string | null
}

const DOCUMENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOCUMENT_SHORT = /^DT-(\d+)$/i

export function transgranShortKey(shortId: number): string {
  return `DT-${shortId}`
}

export function parseTransgranDocumentKey(value: string): { uuid: string } | { shortId: number } | null {
  if (DOCUMENT_UUID.test(value)) return { uuid: value }
  const short = DOCUMENT_SHORT.exec(value)
  if (!short) return null
  const shortId = Number(short[1])
  return Number.isSafeInteger(shortId) && shortId > 0 ? { shortId } : null
}

const EMPTY_ROUTE: StickersRoute = {
  main: 'stickers',
  stickersTab: 'stickers',
  kizTab: 'main',
  documentId: null,
}

export function isStickersPath(pathname: string): boolean {
  return pathname === '/stickers' || pathname.startsWith('/stickers/')
}

const STICKERS_PATH_KEY = 'elestet-stickers-path'

export function rememberStickersPath(pathname: string) {
  if (!isStickersPath(pathname)) return
  try { localStorage.setItem(STICKERS_PATH_KEY, pathname) } catch { /* the browser can block storage */ }
}

export function rememberedStickersPath(): string {
  try {
    const saved = localStorage.getItem(STICKERS_PATH_KEY)
    if (saved && isStickersPath(saved)) return saved
  } catch { /* the browser can block storage */ }
  return '/stickers'
}

export function parseStickersPath(pathname: string): StickersRoute {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean)
  if (parts[0] !== 'stickers') return EMPTY_ROUTE
  const section = parts[1]
  if (!section) return EMPTY_ROUTE
  if (section === 'guide') return { ...EMPTY_ROUTE, main: 'guide' }
  if (section === 'import' || section === 'bundles' || section === 'constructor') {
    return { ...EMPTY_ROUTE, stickersTab: section }
  }
  if (section !== 'kiz') return EMPTY_ROUTE
  const tab = parts[2]
  const kizTab: KizTab = tab === 'products' || tab === 'codes' || tab === 'operations' || tab === 'transgran' ? tab : 'main'
  const documentKey = kizTab === 'transgran' && parts[3] ? parseTransgranDocumentKey(parts[3]) : null
  const documentId = documentKey ? ('shortId' in documentKey ? transgranShortKey(documentKey.shortId) : documentKey.uuid) : null
  return { main: 'kiz', stickersTab: 'stickers', kizTab, documentId }
}

export function stickersHref(route: { main: StickersMain; stickersTab?: StickersInnerTab; kizTab?: KizTab; documentId?: string | null }): string {
  if (route.main === 'guide') return '/stickers/guide'
  if (route.main === 'stickers') {
    const tab = route.stickersTab ?? 'stickers'
    return tab === 'stickers' ? '/stickers' : `/stickers/${tab}`
  }
  const tab = route.kizTab ?? 'main'
  if (tab === 'main') return '/stickers/kiz'
  if (tab === 'transgran' && route.documentId) return `/stickers/kiz/transgran/${route.documentId}`
  return `/stickers/kiz/${tab}`
}
