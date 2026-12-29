import { supabase } from "../lib/supabase";
import type {
  ExecutorAccountSearchResult,
  ServiceRequest,
  ServiceRequestItemDraft,
  ServiceRequestStore,
  RequestSupplyDraft,
} from "../types";

const client = () => {
  if (!supabase) throw new Error("Supabase is not configured");
  return supabase as any;
};

const throwRpc = (error: { message?: string } | null) => {
  if (error) throw new Error(error.message || "Не удалось выполнить действие");
};

export const getRequestDraftDeviceId = (): string => {
  const key = "elestet-request-draft-device";
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(key, created);
  return created;
};

const missingRelation = (error: { message?: string } | null) =>
  /service_request_lines|service_request_changes|site_devices|schema cache|does not exist/i.test(error?.message ?? "");

const hydrateRequestLines = async (rows: ServiceRequest[]): Promise<ServiceRequest[]> => {
  const ids = rows.map((row) => row.id);
  if (!ids.length) return rows;
  const { data, error } = await client()
    .from("service_request_lines")
    .select("*")
    .in("request_id", ids)
    .order("position");
  if (error) {
    if (missingRelation(error)) return rows;
    throw error;
  }
  const byStore = new Map<string, ServiceRequestItemDraft[]>();
  const requestsWithLines = new Set<string>();
  (data ?? []).forEach((line: Record<string, unknown>) => {
    requestsWithLines.add(String(line.request_id));
    const key = `${line.request_id}|${line.store_id}`;
    const items = byStore.get(key) ?? [];
    items.push({
      barcode: String(line.barcode ?? ""),
      name: (line.name as string) ?? undefined,
      article: (line.article as string) ?? undefined,
      wb_article: (line.wb_article as string) ?? undefined,
      subject: (line.subject as string) ?? undefined,
      color: (line.color as string) ?? undefined,
      size: (line.size as string) ?? undefined,
      qty: Number(line.qty) || 0,
      notes: (line.notes as string) ?? undefined,
      spec: (line.spec as string) ?? undefined,
      priority: (line.priority as string) ?? undefined,
      cost: line.cost == null ? null : Number(line.cost),
      source: line.source === "new" || line.source === "catalog" ? line.source : undefined,
      photo: (line.photo as string) ?? undefined,
      photos: Array.isArray(line.photos) ? line.photos as Array<{ mime: string; file_data: string }> : undefined,
      order_status: (line.order_status as string) ?? undefined,
      discrepancy: (line.discrepancy as string) ?? undefined,
      defect: (line.defect as string) ?? undefined,
      workshop_order_number: (line.workshop_order_number as string) ?? undefined,
      position: Number(line.position) || 0,
    });
    byStore.set(key, items);
  });
  return rows.map((row) => ({
    ...row,
    stores: (row.stores ?? []).map((store) => ({
      ...store,
      payload: {
        ...store.payload,
        items: requestsWithLines.has(row.id)
          ? (byStore.get(`${row.id}|${store.applicant_store_id}`) ?? [])
          : (store.payload.items ?? []),
      },
    })),
  }));
};

export const fetchServiceRequests = async (
  accountId: string,
): Promise<ServiceRequest[]> => {
  const { data, error } = await client()
    .from("service_requests")
    .select("*, stores:service_request_stores(*)")
    .or(
      `applicant_account_id.eq.${accountId},executor_account_id.eq.${accountId}`,
    )
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return hydrateRequestLines((data ?? []).map((row: ServiceRequest) => ({
    ...row,
    stores: (row.stores ?? [])
      .filter((store) => !store.deleted_at)
      .sort((a, b) => a.position - b.position),
  })));
};

export const fetchArchivedServiceRequests = async (
  accountId: string,
): Promise<ServiceRequest[]> => {
  const { data, error } = await client()
    .from("service_requests")
    .select("*, stores:service_request_stores(*)")
    .or(
      `applicant_account_id.eq.${accountId},executor_account_id.eq.${accountId}`,
    )
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false });
  if (error) throw error;
  return hydrateRequestLines((data ?? []).map((row: ServiceRequest) => ({
    ...row,
    stores: (row.stores ?? [])
      .filter((store) => !store.deleted_at)
      .sort((a, b) => a.position - b.position),
  })));
};

export const createServiceRequestDraft = async (
  accountId: string,
  executorAccountId?: string | null,
  title = "",
): Promise<ServiceRequest> => {
  const { data, error } = await client().rpc("create_service_request_draft", {
    p_applicant_account_id: accountId,
    p_executor_account_id: executorAccountId ?? null,
    p_title: title,
  });
  throwRpc(error);
  return data as ServiceRequest;
};

export const setServiceRequestOrderNumber = async (requestId: string, orderNumber: string): Promise<void> => {
  const { error } = await client().rpc("set_service_request_order_number", {
    p_request_id: requestId,
    p_order_number: orderNumber,
  });
  throwRpc(error);
};

export const setServiceRequestServiceType = async (
  requestId: string,
  serviceType: "production" | "fulfillment" | "transport",
): Promise<void> => {
  const { error } = await client().rpc("set_service_request_service_type", {
    p_request_id: requestId,
    p_service_type: serviceType,
  });
  throwRpc(error);
};

export const serviceTypeLabel = (
  serviceType: ServiceRequest["service_type"],
): string => {
  if (serviceType === "production") return "Производство";
  if (serviceType === "fulfillment") return "Фулфилмент";
  if (serviceType === "transport") return "Перевозка";
  return "";
};

export const createServiceRequestFromForm = async (
  accountId: string,
  input: Omit<SaveRequestDraftInput, "stores">,
  inviteToken?: string | null,
): Promise<ServiceRequest> => {
  const { data, error } = await client().rpc("create_service_request_from_form", {
    p_applicant_account_id: accountId,
    p_executor_account_id: input.executorAccountId,
    p_title: input.title,
    p_applicant_name: input.applicantName,
    p_applicant_email: input.applicantEmail,
    p_comment: input.comment,
    p_invite_token: inviteToken ?? null,
  });
  throwRpc(error);
  return data as ServiceRequest;
};

export const removeServiceRequests = async (requestIds: string[]) => {
  const { data, error } = await client().rpc("remove_service_requests", {
    p_request_ids: requestIds,
  });
  throwRpc(error);
  return data as { archived: number };
};

export const restoreServiceRequests = async (requestIds: string[]) => {
  const { data, error } = await client().rpc("restore_service_requests", {
    p_request_ids: requestIds,
  });
  throwRpc(error);
  return data as { restored: number };
};

export const reassignRejectedServiceRequest = async (requestId: string, executorAccountId: string) => {
  const { error } = await client().rpc("reassign_rejected_service_request", {
    p_request_id: requestId, p_executor_account_id: executorAccountId,
  });
  throwRpc(error);
};

export const fetchRecentExecutorAccounts = async (
  applicantAccountId: string,
): Promise<ExecutorAccountSearchResult[]> => {
  const { data, error } = await client().rpc("list_recent_request_executors", {
    p_applicant_account_id: applicantAccountId,
  });
  throwRpc(error);
  return (data ?? []) as ExecutorAccountSearchResult[];
};

export interface PublicRequestInvite {
  invite_id: string;
  executor_account_id: string;
  executor_short_id: number;
  executor_name: string;
  applicant_account_id: string | null;
  applicant_short_id: number | null;
  applicant_name: string | null;
  expires_at: string;
  is_available: boolean;
  state: "active" | "reserved" | "bound" | "replaced" | "expired" | "deleted";
  unavailable_reason: string | null;
  reserved_email: string | null;
  reserved_name: string | null;
  email_confirmed: boolean | null;
  reserve_draft: Record<string, unknown> | null;
}

export const getPublicServiceRequestInvite = async (
  token: string,
): Promise<PublicRequestInvite> => {
  const { data, error } = await client().rpc("get_service_request_invite", {
    p_token: token,
  });
  throwRpc(error);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error("Ссылка не найдена");
  return row;
};

export const reserveServiceRequestInvite = async (
  token: string,
  fullName: string,
  email: string,
) => {
  const { data, error } = await client().rpc("reserve_service_request_invite", {
    p_token: token,
    p_full_name: fullName,
    p_email: email,
  });
  throwRpc(error);
  return data as {
    ok: boolean;
    code?: string;
    invite_id?: string;
    token?: string;
    expires_at?: string;
  };
};

export const replaceServiceRequestInviteReserve = async (token: string) => {
  const { data, error } = await client().rpc(
    "replace_service_request_invite_reserve",
    { p_token: token },
  );
  throwRpc(error);
  return data as { ok: true; expires_at: string };
};

export const accountHasActiveRequestInvite = async (accountId: string) => {
  const { data, error } = await client().rpc(
    "account_has_active_request_invite",
    { p_account_id: accountId },
  );
  throwRpc(error);
  return Boolean(data);
};

export const listRequestInviteBindableAccountIds = async (): Promise<
  string[]
> => {
  const { data, error } = await client().rpc(
    "list_request_invite_bindable_accounts",
  );
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: { account_id: string }) => row.account_id);
};

export const saveServiceRequestInviteReserve = async (
  token: string,
  draft: Record<string, unknown>,
) => {
  const { data, error } = await client().rpc(
    "save_service_request_invite_reserve",
    { p_token: token, p_draft: draft, p_device_id: getRequestDraftDeviceId() },
  );
  throwRpc(error);
  return data as { ok: boolean };
};

export interface MyRequestReserve {
  invite_id: string;
  executor_account_id: string;
  executor_short_id: number;
  executor_name: string;
  full_name: string;
  email: string;
  draft: Record<string, unknown>;
  expires_at: string;
  link_active: boolean;
}

export const listMyRequestReserves = async (): Promise<MyRequestReserve[]> => {
  const { data, error } = await client().rpc("list_my_request_reserves");
  throwRpc(error);
  return (data ?? []) as MyRequestReserve[];
};

export const openMyRequestReserve = async (inviteId: string): Promise<Record<string, unknown>> => {
  const { data, error } = await client().rpc("open_my_request_reserve", {
    p_invite_id: inviteId, p_device_id: getRequestDraftDeviceId(),
  });
  throwRpc(error);
  return (data ?? {}) as Record<string, unknown>;
};

export const heartbeatMyRequestReserve = async (inviteId: string): Promise<boolean> => {
  const { data, error } = await client().rpc("heartbeat_my_request_reserve", {
    p_invite_id: inviteId, p_device_id: getRequestDraftDeviceId(),
  });
  throwRpc(error);
  return Boolean(data);
};

export const saveMyRequestReserve = async (
  inviteId: string,
  draft: Record<string, unknown>,
) => {
  const { error } = await client().rpc("save_my_request_reserve", {
    p_invite_id: inviteId,
    p_draft: draft,
    p_device_id: getRequestDraftDeviceId(),
  });
  throwRpc(error);
};

export const submitMyRequestReserve = async (
  inviteId: string,
  values: {
    companyName: string;
    applicantName: string;
    applicantEmail: string;
    title: string;
    comment: string;
    executorAccountId: string;
    applicantAccountId?: string | null;
    stores: ReservedInviteStore[];
  },
) => {
  const { data, error } = await client().rpc("submit_my_request_reserve", {
    p_invite_id: inviteId,
    p_company_name: values.companyName,
    p_applicant_name: values.applicantName,
    p_applicant_email: values.applicantEmail,
    p_title: values.title,
    p_comment: values.comment,
    p_stores: values.stores,
    p_executor_account_id: values.executorAccountId,
    p_applicant_account_id: values.applicantAccountId ?? null,
    p_device_id: getRequestDraftDeviceId(),
  });
  throwRpc(error);
  return data as { ok: true; account_id: string; request_id: string };
};

export interface ReservedInviteStore {
  store_id?: string;
  name: string;
  marketplace: string;
  delivery_mode: "pickup" | "self_delivery";
  intake_mode: "bulk" | "catalog" | "barcodes" | "boxes";
  items: ServiceRequestItemDraft[];
  supplies?: RequestSupplyDraft[];
  position: number;
}

export const submitServiceRequestInviteReserve = async (
  token: string,
  values: {
    companyName: string;
    applicantName: string;
    applicantEmail: string;
    title: string;
    comment: string;
    executorAccountId: string;
    stores: ReservedInviteStore[];
  },
) => {
  const { data, error } = await client().rpc(
    "submit_service_request_invite_reserve",
    {
      p_token: token,
      p_company_name: values.companyName,
      p_applicant_name: values.applicantName,
      p_applicant_email: values.applicantEmail,
      p_title: values.title,
      p_comment: values.comment,
      p_stores: values.stores,
      p_executor_account_id: values.executorAccountId,
      p_device_id: getRequestDraftDeviceId(),
    },
  );
  if (error) throw new Error(error.message);
  return data as { ok: true; account_id: string; request_id: string };
};

export interface AdminInvitePreview {
  invite_id: string;
  state: string;
  expires_at?: string;
  ended_at?: string | null;
  end_reason?: string | null;
  email?: string | null;
  email_confirmed?: boolean | null;
  auth_created_at?: string | null;
  company_created_at?: string | null;
  executor: { id: string; short_id: number; name: string };
  applicant: { id: string; short_id: number; name: string } | null;
  reserve: {
    email: string;
    full_name: string;
    expires_at: string;
    draft: Record<string, unknown>;
  } | null;
  requests: Array<{
    id: string;
    short_id: number;
    status: string;
    title: string;
    current_version: number;
  }>;
}

export const getAdminInvitePreview = async (token: string) => {
  const { data, error } = await client().rpc(
    "admin_preview_service_request_invite",
    { p_token: token },
  );
  if (error) throw new Error(error.message);
  return data as AdminInvitePreview;
};

export const claimServiceRequestInvite = async (
  token: string,
  applicantAccountId?: string | null,
  replaceExisting = false,
): Promise<ExecutorAccountSearchResult> => {
  const { data, error } = await client().rpc("claim_service_request_invite", {
    p_token: token,
    p_applicant_account_id: applicantAccountId ?? null,
    p_replace_existing: replaceExisting,
  });
  throwRpc(error);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error("Ссылка не найдена");
  return row as ExecutorAccountSearchResult;
};

export interface SaveRequestDraftInput {
  title: string;
  executorAccountId: string | null;
  executor?: ExecutorAccountSearchResult | null;
  applicantName: string;
  applicantEmail: string;
  comment: string;
  stores: Array<{
    store_id: string;
    position: number;
    delivery_mode: "pickup" | "self_delivery";
    intake_mode: "bulk" | "catalog" | "barcodes" | "boxes";
    payload: Record<string, unknown>;
  }>;
}

export const saveServiceRequestDraft = async (
  requestId: string,
  input: SaveRequestDraftInput,
): Promise<ServiceRequest> => {
  const { data, error } = await client().rpc("save_service_request_draft", {
    p_request_id: requestId,
    p_title: input.title,
    p_executor_account_id: input.executorAccountId,
    p_applicant_name: input.applicantName,
    p_applicant_email: input.applicantEmail,
    p_comment: input.comment,
    p_stores: input.stores,
  });
  throwRpc(error);
  return data as ServiceRequest;
};

export const fetchServiceRequestCorrectionDraft = async (
  requestId: string,
): Promise<Partial<SaveRequestDraftInput>> => {
  const { data, error } = await client()
    .from("service_request_correction_drafts")
    .select("draft")
    .eq("request_id", requestId)
    .maybeSingle();
  if (error) throw error;
  return (data?.draft ?? {}) as Partial<SaveRequestDraftInput>;
};

export const fetchServiceRequestWorkDraft = async (
  requestId: string,
): Promise<Partial<SaveRequestDraftInput> | null> => {
  const { data, error } = await client()
    .from("service_request_work_drafts")
    .select("draft")
    .eq("request_id", requestId)
    .maybeSingle();
  throwRpc(error);
  return data ? ((data.draft ?? {}) as Partial<SaveRequestDraftInput>) : null;
};

export const openServiceRequestWorkDraft = async (
  requestId: string,
  deviceId: string,
): Promise<Partial<SaveRequestDraftInput>> => {
  const { data, error } = await client().rpc("open_service_request_work_draft", {
    p_request_id: requestId,
    p_device_id: deviceId,
  });
  throwRpc(error);
  return (data ?? {}) as Partial<SaveRequestDraftInput>;
};

export const heartbeatServiceRequestWorkDraft = async (
  requestId: string,
  deviceId: string,
): Promise<boolean> => {
  const { data, error } = await client().rpc("heartbeat_service_request_work_draft", {
    p_request_id: requestId,
    p_device_id: deviceId,
  });
  throwRpc(error);
  return Boolean(data);
};

export const saveServiceRequestWorkDraft = async (
  requestId: string,
  deviceId: string,
  draft: SaveRequestDraftInput,
) => {
  const { data, error } = await client().rpc("save_service_request_work_draft", {
    p_request_id: requestId,
    p_device_id: deviceId,
    p_draft: draft,
  });
  throwRpc(error);
  return data as { ok: boolean };
};

export type RequestNewProductDraftRow = {
  store_id: string;
  order_article: string;
  workshop_order_number?: string | null;
  subject: string;
  color: string;
  spec: string;
  sizes: Array<{ size: string; qty: number }>;
  photos: Array<{ sort_order: number; is_first: boolean; mime: string; file_data: string }>;
};

export const seedRequestNewProductDraft = async (requestId: string) => {
  const { error } = await client().rpc("seed_request_new_product_draft", { p_request_id: requestId });
  throwRpc(error);
};

export const replaceRequestNewProductDraft = async (requestId: string, deviceId: string, rows: RequestNewProductDraftRow[]) => {
  const { error } = await client().rpc("replace_request_new_product_draft", { p_request_id: requestId, p_device_id: deviceId, p_rows: rows });
  throwRpc(error);
};

export const isMissingRequestNewProductRpc = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /could not find the function|schema cache/i.test(message)
    || /service_request_new_product/i.test(message)
    || /commit_service_request_editor|replace_request_new_product_draft|seed_request_new_product_draft|discard_request_new_product_draft/i.test(message);
};

export const commitServiceRequestEditor = async (requestId: string, deviceId: string) => {
  const { error } = await client().rpc("commit_service_request_editor", { p_request_id: requestId, p_device_id: deviceId });
  throwRpc(error);
};

export const discardRequestNewProductDraft = async (requestId: string) => {
  const { error } = await client().rpc("discard_request_new_product_draft", { p_request_id: requestId });
  throwRpc(error);
};

export const fetchRequestNewProductDrafts = async (requestId: string) => {
  const { data, error } = await client()
    .from("service_request_new_product_drafts")
    .select("id,store_id,order_article,workshop_order_number,subject,color,spec,sizes:service_request_new_product_draft_sizes(size,qty),photos:service_request_new_product_draft_photos(sort_order,is_first,mime,file_data)")
    .eq("request_id", requestId);
  throwRpc(error);
  return data ?? [];
};

export const submitServiceRequest = async (requestId: string) => {
  const deviceId = getRequestDraftDeviceId();
  const prepared = await client().rpc("submit_request_from_lines", {
    p_request_id: requestId,
    p_device_id: deviceId,
  });
  if (!prepared.error) return prepared.data as { ok: boolean; version: number };
  if (!missingRelation(prepared.error) && !/submit_request_from_lines/i.test(prepared.error.message ?? "")) {
    throwRpc(prepared.error);
  }
  const { data, error } = await client().rpc("submit_service_request", {
    p_request_id: requestId,
    p_device_id: deviceId,
  });
  throwRpc(error);
  return data as { ok: boolean; version: number };
};

export type RequestChangeRow = {
  id: string;
  created_at: string;
  actor_name: string;
  actor_email: string;
  device_id: string;
  device_name: string;
  timezone_offset: string;
  timezone_name: string;
  action: "update" | "add" | "delete";
  field_name: string;
  old_value: string;
  new_value: string;
  wb_article: string;
  article: string;
  barcode: string;
  size: string;
  qty: string;
};

export const writeRequestLines = async (
  requestId: string,
  stores: SaveRequestDraftInput["stores"],
  device: { id: string; name: string; timezoneOffset: string; timezoneName: string },
) => {
  const { error } = await client().rpc("write_request_lines", {
    p_request_id: requestId,
    p_stores: stores,
    p_device_id: device.id,
    p_device_name: device.name,
    p_timezone_offset: device.timezoneOffset,
    p_timezone_name: device.timezoneName,
  });
  if (error && missingRelation(error)) return false;
  throwRpc(error);
  return true;
};

export const fetchRequestChanges = async (requestId: string): Promise<RequestChangeRow[]> => {
  const { data, error } = await client()
    .from("service_request_changes")
    .select("*")
    .eq("request_id", requestId)
    .order("created_at", { ascending: false });
  if (error) {
    if (missingRelation(error)) return [];
    throw error;
  }
  return collapseRequestChanges((data ?? []) as RequestChangeRow[]);
};

const collapseRequestChanges = (rows: RequestChangeRow[]) => {
  const seen = new Set<string>();
  const next: RequestChangeRow[] = [];
  rows.forEach((row) => {
    const productLevel = row.field_name !== "qty";
    const key = productLevel
      ? [row.created_at, row.action, row.field_name, row.wb_article, row.article, row.old_value, row.new_value, row.device_id].join("|")
      : row.id;
    if (seen.has(key)) return;
    seen.add(key);
    next.push(productLevel ? { ...row, barcode: "", size: "" } : row);
  });
  return next;
};

export const migrateRequestLines = async (requestId: string) => {
  const { error } = await client().rpc("migrate_request_lines", { p_request_id: requestId });
  if (error && missingRelation(error)) return false;
  throwRpc(error);
  return true;
};

export const acceptServiceRequest = async (
  requestId: string,
  planStart?: string | null,
  planEnd?: string | null,
) => {
  const { data, error } = await client().rpc("accept_service_request_with_plan", {
    p_request_id: requestId,
    p_plan_start: planStart || null,
    p_plan_end: planEnd || null,
  });
  throwRpc(error);
  return data as { ok: boolean };
};

export const rejectServiceRequest = async (
  requestId: string,
  comment: string,
) => {
  const { data, error } = await client().rpc("reject_service_request", {
    p_request_id: requestId,
    p_comment: comment,
  });
  throwRpc(error);
  return data as { ok: boolean };
};

export const copyServiceRequest = async (
  requestId: string,
): Promise<ServiceRequest> => {
  const { data, error } = await client().rpc("copy_service_request", {
    p_request_id: requestId,
  });
  throwRpc(error);
  return data as ServiceRequest;
};

export const fetchExecutorAccount = async (
  accountId: string,
): Promise<ExecutorAccountSearchResult | null> => {
  const { data, error } = await client()
    .from("accounts")
    .select("id,short_id,name")
    .eq("id", accountId)
    .maybeSingle();
  throwRpc(error);
  if (!data || data.short_id == null) return null;
  return data as ExecutorAccountSearchResult;
};

export const searchExecutorAccounts = async (
  query: string,
): Promise<ExecutorAccountSearchResult[]> => {
  if (!/^[0-9]+$/.test(query.trim())) return [];
  const { data, error } = await client().rpc("search_executor_accounts", {
    p_query: query.trim(),
  });
  throwRpc(error);
  return (data ?? []) as ExecutorAccountSearchResult[];
};

export const fetchRequestStoreRows = async (
  requestId: string,
): Promise<ServiceRequestStore[]> => {
  const { data, error } = await client()
    .from("service_request_stores")
    .select("*")
    .eq("request_id", requestId)
    .is("deleted_at", null)
    .order("position");
  if (error) throw error;
  return (data ?? []) as ServiceRequestStore[];
};

export const createServiceRequestInvite = async (
  executorAccountId: string,
): Promise<{ token: string; expires_at: string }> => {
  const { data, error } = await client().rpc("create_service_request_invite", {
    p_executor_account_id: executorAccountId,
  });
  throwRpc(error);
  return data as { token: string; expires_at: string };
};
