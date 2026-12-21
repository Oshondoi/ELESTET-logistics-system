export type AppPageKey =
  | "home"
  | "fulfillment"
  | "shipments"
  | "calendar"
  | "wms"
  | "fbs"
  | "stores"
  | "directories"
  | "products"
  | "reviews"
  | "invoices"
  | "roles"
  | "stickers"
  | "admin"
  | "glossary"
  | "diary"
  | "finance_report"
  | "promotion"
  | "subscription"
  | "payment_result"
  | "tz_prompts"
  | "propertie";

export const PAGE_ROOTS: Record<AppPageKey, string> = {
  home: "/home",
  fulfillment: "/fulfillment",
  shipments: "/shipments",
  calendar: "/calendar",
  wms: "/wms",
  fbs: "/fbs",
  stores: "/stores",
  directories: "/directories",
  products: "/products",
  reviews: "/reviews",
  invoices: "/invoices",
  roles: "/roles",
  stickers: "/stickers",
  admin: "/admin",
  glossary: "/glossary",
  diary: "/diary",
  finance_report: "/finance-report",
  promotion: "/promotion",
  subscription: "/subscription",
  payment_result: "/payment/result",
  tz_prompts: "/tz-prompts",
  propertie: "/propertie",
};

const cleanPath = (pathname: string) => pathname.replace(/\/+$/, "") || "/";

const partsOf = (pathname: string) => cleanPath(pathname).split("/").filter(Boolean);

export function pageFromPath(pathname: string): AppPageKey | null {
  const path = cleanPath(pathname);
  if (path === "/" || path === "/home" || path.startsWith("/home/")) return "home";
  if (path === "/payment/result") return "payment_result";
  for (const [page, root] of Object.entries(PAGE_ROOTS) as [AppPageKey, string][]) {
    if (page === "home" || page === "payment_result") continue;
    if (path === root || path.startsWith(`${root}/`)) return page;
  }
  return null;
}

export function pathBelongsToPage(pathname: string, page: AppPageKey): boolean {
  return pageFromPath(pathname) === page;
}

const PAGE_PATHS_KEY = "elestet-page-paths";
const STICKERS_PATH_KEY = "elestet-stickers-path";

const readPagePaths = (): Partial<Record<AppPageKey, string>> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PAGE_PATHS_KEY) ?? "") as Partial<Record<AppPageKey, string>>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

export function rememberPagePath(pathname: string) {
  const page = pageFromPath(pathname);
  if (!page) return;
  try {
    const next = { ...readPagePaths(), [page]: pathname };
    localStorage.setItem(PAGE_PATHS_KEY, JSON.stringify(next));
    if (page === "stickers") localStorage.setItem(STICKERS_PATH_KEY, pathname);
  } catch {
    /* the browser can block storage */
  }
}

export function rememberedPagePath(page: AppPageKey): string {
  const saved = readPagePaths()[page];
  if (saved && pathBelongsToPage(saved, page)) return saved;
  if (page === "stickers") {
    try {
      const legacy = localStorage.getItem(STICKERS_PATH_KEY);
      if (legacy && pathBelongsToPage(legacy, "stickers")) return legacy;
    } catch {
      /* the browser can block storage */
    }
  }
  return PAGE_ROOTS[page];
}

export type HomeSection = "main" | "production" | "fulfillment" | "transport" | "wb";

export function parseHomePath(pathname: string): HomeSection {
  const section = partsOf(pathname)[1];
  if (section === "production" || section === "fulfillment" || section === "transport" || section === "wb") return section;
  return "main";
}

export function homeHref(section: HomeSection): string {
  return section === "main" ? "/home" : `/home/${section}`;
}

export type FbsTopSection = "orders" | "info" | "guide";
export type FbsPageSection = "orders" | "stocks" | "report";
export type FbsOrderTab = "pending" | "assembling" | "delivering" | "completed" | "cancelled" | "archive";

export interface FbsRoute {
  top: FbsTopSection;
  section: FbsPageSection;
  orderTab: FbsOrderTab;
}

const FBS_ORDER_TABS: FbsOrderTab[] = ["pending", "assembling", "delivering", "completed", "cancelled", "archive"];

export function parseFbsPath(pathname: string): FbsRoute {
  const section = partsOf(pathname)[1];
  if (section === "info") return { top: "info", section: "orders", orderTab: "pending" };
  if (section === "guide") return { top: "guide", section: "orders", orderTab: "pending" };
  if (section === "stocks") return { top: "orders", section: "stocks", orderTab: "pending" };
  if (section === "report") return { top: "orders", section: "report", orderTab: "pending" };
  const orderTab = FBS_ORDER_TABS.includes(section as FbsOrderTab) ? (section as FbsOrderTab) : "pending";
  return { top: "orders", section: "orders", orderTab };
}

export function fbsHref(route: Partial<FbsRoute> & { top?: FbsTopSection }): string {
  if (route.top === "info") return "/fbs/info";
  if (route.top === "guide") return "/fbs/guide";
  if (route.section === "stocks") return "/fbs/stocks";
  if (route.section === "report") return "/fbs/report";
  const tab = route.orderTab ?? "pending";
  return tab === "pending" ? "/fbs" : `/fbs/${tab}`;
}

export type FulfillmentWorkspace = "requests" | "batches" | "workshop";
export type FulfillmentStageKey = "reception" | "otk" | "packaging" | "marking" | "packing" | "logistics";
export type ReceptionTabKey = "declared" | "actual";

export interface FulfillmentRoute {
  workspace: FulfillmentWorkspace;
  accountShortId: number | null;
  batchShortId: number | null;
  stage: FulfillmentStageKey | null;
  receptionTab: ReceptionTabKey | null;
}

const FULFILLMENT_STAGES: FulfillmentStageKey[] = ["reception", "otk", "packaging", "marking", "packing", "logistics"];
const BATCH_PATH = /^C-(\d+)$/;
const BATCH_ID_PATH = /^P-(\d+)$/;

export function parseFulfillmentPath(pathname: string): FulfillmentRoute {
  const parts = partsOf(pathname);
  const empty: FulfillmentRoute = {
    workspace: "batches",
    accountShortId: null,
    batchShortId: null,
    stage: null,
    receptionTab: null,
  };
  if (parts[0] !== "fulfillment") return empty;
  const account = parts[1] ? BATCH_PATH.exec(parts[1]) : null;
  const batch = parts[2] ? BATCH_ID_PATH.exec(parts[2]) : null;
  if (account && batch) {
    const stage = FULFILLMENT_STAGES.includes(parts[3] as FulfillmentStageKey) ? (parts[3] as FulfillmentStageKey) : null;
    const receptionTab = stage === "reception" && (parts[4] === "declared" || parts[4] === "actual") ? parts[4] : stage === "reception" ? "declared" : null;
    return {
      workspace: "batches",
      accountShortId: Number(account[1]),
      batchShortId: Number(batch[1]),
      stage,
      receptionTab,
    };
  }
  const workspace = parts[1] === "requests" || parts[1] === "workshop" || parts[1] === "batches" ? parts[1] : "batches";
  return { ...empty, workspace };
}

export function fulfillmentHref(workspace: FulfillmentWorkspace): string {
  return `/fulfillment/${workspace}`;
}

export function fulfillmentBatchHref(
  accountShortId: number,
  batchShortId: number,
  stage?: FulfillmentStageKey | null,
  receptionTab?: ReceptionTabKey | null,
): string {
  const base = `/fulfillment/C-${accountShortId}/P-${batchShortId}`;
  if (!stage) return base;
  if (stage === "reception") return `${base}/reception/${receptionTab ?? "declared"}`;
  return `${base}/${stage}`;
}

export type ProductsTab = "import" | "defects";

export function parseProductsPath(pathname: string): ProductsTab {
  return partsOf(pathname)[1] === "defects" ? "defects" : "import";
}

export function productsHref(tab: ProductsTab): string {
  return tab === "defects" ? "/products/defects" : "/products";
}

export type DirectoriesTab = "dirs" | "work" | "consumables" | "currencies";

export function parseDirectoriesPath(pathname: string): DirectoriesTab {
  const tab = partsOf(pathname)[1];
  if (tab === "work" || tab === "consumables" || tab === "currencies") return tab;
  return "dirs";
}

export function directoriesHref(tab: DirectoriesTab): string {
  return tab === "dirs" ? "/directories" : `/directories/${tab}`;
}

export type ReviewsTab = "queue" | "answered" | "templates" | "test";

export function parseReviewsPath(pathname: string): ReviewsTab {
  const tab = partsOf(pathname)[1];
  if (tab === "answered" || tab === "templates" || tab === "test") return tab;
  return "queue";
}

export function reviewsHref(tab: ReviewsTab): string {
  return tab === "queue" ? "/reviews" : `/reviews/${tab}`;
}

export type InvoicesTab = "invoice" | "payroll" | "earned";

export interface InvoicesRoute {
  tab: InvoicesTab;
  accountShortId: number | null;
  invoiceShortId: number | null;
}

export function parseInvoicesPath(pathname: string): InvoicesRoute {
  const parts = partsOf(pathname);
  const account = parts[1] ? BATCH_PATH.exec(parts[1]) : null;
  const invoice = parts[2] && /^I-(\d+)$/.exec(parts[2]);
  if (account && invoice) {
    return { tab: "invoice", accountShortId: Number(account[1]), invoiceShortId: Number(invoice[1]) };
  }
  if (parts[1] === "payroll" || parts[1] === "earned") {
    return { tab: parts[1], accountShortId: null, invoiceShortId: null };
  }
  return { tab: "invoice", accountShortId: null, invoiceShortId: null };
}

export function invoicesHref(tab: InvoicesTab): string {
  return tab === "invoice" ? "/invoices" : `/invoices/${tab}`;
}

export function invoiceHref(accountShortId: number, invoiceShortId: number): string {
  return `/invoices/C-${accountShortId}/I-${invoiceShortId}`;
}

export type RolesMainTab = "employees" | "outsource";
export type RolesOutsourceTab = "partners" | "customers" | "invites";
export type RolesInvitesTab = "incoming" | "outgoing";

export interface RolesRoute {
  main: RolesMainTab;
  outsource: RolesOutsourceTab;
  invites: RolesInvitesTab;
}

export function parseRolesPath(pathname: string): RolesRoute {
  const parts = partsOf(pathname);
  if (parts[1] !== "outsource") return { main: "employees", outsource: "partners", invites: "incoming" };
  const outsource = parts[2] === "customers" || parts[2] === "invites" || parts[2] === "partners" ? parts[2] : "partners";
  const invites = outsource === "invites" && parts[3] === "outgoing" ? "outgoing" : "incoming";
  return { main: "outsource", outsource, invites };
}

export function rolesHref(route: Partial<RolesRoute>): string {
  if ((route.main ?? "employees") !== "outsource") return "/roles";
  const outsource = route.outsource ?? "partners";
  if (outsource !== "invites") return `/roles/outsource/${outsource}`;
  const invites = route.invites ?? "incoming";
  return invites === "incoming" ? "/roles/outsource/invites" : "/roles/outsource/invites/outgoing";
}

export type FinanceTab = "dashboard" | "report";
export type FinanceView = "summary" | "article" | "detail" | "barcode";

export interface FinanceRoute {
  tab: FinanceTab;
  view: FinanceView;
}

export function parseFinancePath(pathname: string): FinanceRoute {
  const parts = partsOf(pathname);
  if (parts[1] === "dashboard") return { tab: "dashboard", view: "summary" };
  const view = parts[2];
  if (view === "article" || view === "detail" || view === "barcode" || view === "summary") {
    return { tab: "report", view };
  }
  return { tab: "report", view: "summary" };
}

export function financeHref(route: FinanceRoute): string {
  if (route.tab === "dashboard") return "/finance-report/dashboard";
  if (route.view === "summary") return "/finance-report";
  return `/finance-report/weekly/${route.view}`;
}

export type PromotionClusterTab = "all" | "active" | "inactive" | "custom";

export interface PromotionRoute {
  campaignId: number | null;
  clusterTab: PromotionClusterTab;
}

export function parsePromotionPath(pathname: string): PromotionRoute {
  const parts = partsOf(pathname);
  const campaignId = parts[1] && /^\d+$/.test(parts[1]) ? Number(parts[1]) : null;
  const clusterTab = parts[2] === "active" || parts[2] === "inactive" || parts[2] === "custom" || parts[2] === "all" ? parts[2] : "all";
  return { campaignId, clusterTab };
}

export function promotionHref(campaignId?: number | null, clusterTab: PromotionClusterTab = "all"): string {
  if (!campaignId) return "/promotion";
  return clusterTab === "all" ? `/promotion/${campaignId}` : `/promotion/${campaignId}/${clusterTab}`;
}

export type AdminTabKey =
  | "users"
  | "subscriptions"
  | "access"
  | "team"
  | "plans"
  | "scanners"
  | "request_links"
  | "implementation"
  | "payment"
  | "calendar_billing"
  | "mail_queue"
  | "domains";

const ADMIN_SLUGS: Record<string, AdminTabKey> = {
  subscriptions: "subscriptions",
  access: "access",
  team: "team",
  plans: "plans",
  scanners: "scanners",
  "request-links": "request_links",
  implementation: "implementation",
  payment: "payment",
  "calendar-billing": "calendar_billing",
  "mail-queue": "mail_queue",
  domains: "domains",
};

const ADMIN_PATHS: Record<AdminTabKey, string> = {
  users: "/admin",
  subscriptions: "/admin/subscriptions",
  access: "/admin/access",
  team: "/admin/team",
  plans: "/admin/plans",
  scanners: "/admin/scanners",
  request_links: "/admin/request-links",
  implementation: "/admin/implementation",
  payment: "/admin/payment",
  calendar_billing: "/admin/calendar-billing",
  mail_queue: "/admin/mail-queue",
  domains: "/admin/domains",
};

export function parseAdminPath(pathname: string): AdminTabKey {
  return ADMIN_SLUGS[partsOf(pathname)[1] ?? ""] ?? "users";
}

export function adminHref(tab: AdminTabKey): string {
  return ADMIN_PATHS[tab];
}

export type TzTab = "tasks" | "prompts" | "discussions";

export function parseTzPath(pathname: string): TzTab {
  const tab = partsOf(pathname)[1];
  if (tab === "prompts" || tab === "discussions") return tab;
  return "tasks";
}

export function tzHref(tab: TzTab): string {
  return tab === "tasks" ? "/tz-prompts" : `/tz-prompts/${tab}`;
}
