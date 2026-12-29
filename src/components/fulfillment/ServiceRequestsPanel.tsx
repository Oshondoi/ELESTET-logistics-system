import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ExecutorAccountSearchResult,
  ServiceRequest,
  ServiceRequestItemDraft,
  RequestSupplyDraft,
  Store,
} from "../../types";
import {
  acceptServiceRequest,
  claimServiceRequestInvite,
  copyServiceRequest,
  createServiceRequestDraft,
  createServiceRequestFromForm,
  saveServiceRequestDraft,
  setServiceRequestOrderNumber,
  setServiceRequestServiceType,
  serviceTypeLabel,
  createServiceRequestInvite,
  getRequestDraftDeviceId,
  heartbeatServiceRequestWorkDraft,
  fetchArchivedServiceRequests,
  fetchServiceRequests,
  fetchServiceRequestWorkDraft,
  fetchRequestChanges,
  migrateRequestLines,
  writeRequestLines,
  type RequestChangeRow,
  openServiceRequestWorkDraft,
  rejectServiceRequest,
  type SaveRequestDraftInput,
  removeServiceRequests,
  restoreServiceRequests,
  saveServiceRequestWorkDraft,
  submitServiceRequest,
  seedRequestNewProductDraft,
  replaceRequestNewProductDraft,
  commitServiceRequestEditor,
  discardRequestNewProductDraft,
  fetchRequestNewProductDrafts,
  isMissingRequestNewProductRpc,
  type RequestNewProductDraftRow,
} from "../../services/requestService";
import { fetchFulfillmentSettings, upsertFulfillmentSettings } from "../../services/fulfillmentService";
import { supabase } from "../../lib/supabase";
import { fetchSiteDeviceNames, getSiteDeviceId, readCachedSiteDeviceName, siteTimezone } from "../../lib/siteDevice";
import { showToast } from "../ui/Toast";
import { ChromeTabs } from "../ui/ChromeTabs";
import { RequestExecutorSelect } from "./RequestExecutorSelect";
import { RequestWindowVariants } from "./RequestWindowVariants";
import { reassignRejectedServiceRequest } from "../../services/requestService";

interface Props {
  accountId: string;
  accountShortId: number | null;
  accountName: string;
  stores: Store[];
  userEmail: string;
  userName: string;
  canCreate: boolean;
  canManage: boolean;
  canCreateLink: boolean;
  clientMode?: boolean;
  onStoreCreated?: (store: Store) => void;
  onBatchesChanged?: () => void;
  onMyDrafts?: () => void;
}

type StoreDraft = {
  storeId: string;
  deliveryMode: "pickup" | "self_delivery";
  intakeMode: "bulk" | "catalog" | "barcodes" | "boxes";
  itemsText: string;
  supplies: RequestSupplyDraft[];
};

const labels: Record<ServiceRequest["status"], string> = {
  draft: "Планирование",
  submitted: "Запрошено",
  accepted: "Согласован",
  rejected: "Отклонена",
  cancelled: "Отменена",
  issued: "Выдано",
};
const tones: Record<ServiceRequest["status"], string> = {
  draft: "bg-slate-100 text-slate-600",
  submitted: "bg-amber-50 text-amber-700",
  accepted: "bg-emerald-50 text-emerald-700",
  rejected: "bg-rose-50 text-rose-700",
  cancelled: "bg-slate-100 text-slate-500",
  issued: "bg-slate-100 text-slate-700",
};

const linesToItems = (value: string): ServiceRequestItemDraft[] => {
  try {
    const parsed = JSON.parse(value) as ServiceRequestItemDraft[];
    if (Array.isArray(parsed)) {
      return parsed.map((item, position) => ({
        ...item,
        barcode: item.barcode ?? "",
        qty: Math.max(0, Number(item.qty) || 0),
        position,
      })).filter((item) => item.barcode || item.name || item.article || item.wb_article || item.photo || item.source === "new" || item.subject);
    }
  } catch {
    // Старые черновики хранят строки через точку с запятой.
  }
  return value
    .split("\n")
    .map((line, position) => {
      const [barcode = "", name = "", qty = "0", article = ""] = line
        .split(";")
        .map((part) => part.trim());
      return {
        barcode,
        name,
        qty: Math.max(0, Number.parseInt(qty, 10) || 0),
        article,
        position,
      };
    })
    .filter((item) => item.barcode || item.name || item.article);
};

const itemsToLines = (items: ServiceRequestItemDraft[] | undefined) =>
  JSON.stringify(items ?? []);

const collectNewProducts = (drafts: StoreDraft[], requestId: string, orderNumber: string): RequestNewProductDraftRow[] => {
  const rows = new Map<string, RequestNewProductDraftRow>();
  drafts.forEach((draft) => {
    linesToItems(draft.itemsText).forEach((item) => {
      if (item.source !== "new" || !item.article || !draft.storeId) return;
      const key = `${draft.storeId}|${item.article}`;
      const current = rows.get(key) ?? {
        store_id: draft.storeId,
        order_article: item.article,
        workshop_order_number: orderNumber || item.workshop_order_number || null,
        subject: item.subject ?? "",
        color: item.color ?? "",
        spec: item.spec ?? "",
        sizes: [],
        photos: (item.photos ?? []).map((photo, index) => ({ sort_order: index, is_first: index === 0, mime: photo.mime, file_data: photo.file_data })),
      };
      current.sizes.push({ size: (item.size ?? "").toUpperCase(), qty: item.qty });
      rows.set(key, current);
    });
  });
  return [...rows.values()];
};

const localDayKey = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const shiftLocalDay = (days: number) => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return localDayKey(date);
};

export const ServiceRequestsPanel = ({
  accountId,
  accountShortId,
  accountName,
  stores,
  userEmail,
  userName,
  canCreate,
  canManage,
  canCreateLink,
  clientMode = false,
  onBatchesChanged,
  onMyDrafts,
}: Props) => {
  const [requests, setRequests] = useState<ServiceRequest[]>([]);
  const [archivedRequests, setArchivedRequests] = useState<ServiceRequest[]>([]);
  const [archiveLoaded, setArchiveLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<ServiceRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [naming, setNaming] = useState(false);
  const [orderNumber, setOrderNumber] = useState("");
  const [serviceType, setServiceType] = useState<"" | "production" | "fulfillment" | "transport">("");
  const [preferredServiceType, setPreferredServiceType] = useState<"" | "production" | "fulfillment" | "transport">("");
  const [serviceTypeMissing, setServiceTypeMissing] = useState(false);
  const [serviceTypeAsk, setServiceTypeAsk] = useState(false);
  const [orderNumberRequired, setOrderNumberRequired] = useState(false);
  const [requestSettingsOpen, setRequestSettingsOpen] = useState(false);
  const [reassigning, setReassigning] = useState<ServiceRequest | null>(null);
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(null);
  const [selectedRequestIds, setSelectedRequestIds] = useState<string[]>([]);
  const [requestFilter, setRequestFilter] = useState<"active" | "cancelled" | "archived">("active");
  const [archiveConfirm, setArchiveConfirm] = useState<string[] | null>(null);
  const [copyConfirmId, setCopyConfirmId] = useState<string | null>(null);
  const [windowMode, setWindowMode] = useState<"outgoing" | "incoming">("outgoing");
  const [acceptAsk, setAcceptAsk] = useState(false);
  const [planStart, setPlanStart] = useState("");
  const [planEnd, setPlanEnd] = useState("");
  const [rejectAsk, setRejectAsk] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [isArchiving, setIsArchiving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [directionFilter, setDirectionFilter] = useState<"all" | "incoming" | "outgoing">("all");
  const [requestSearch, setRequestSearch] = useState("");
  const [title, setTitle] = useState("");
  const [name, setName] = useState(userName);
  const [email, setEmail] = useState(userEmail);
  const [comment, setComment] = useState("");
  const [executor, setExecutor] = useState<ExecutorAccountSearchResult | null>(
    null,
  );
  const [storeDrafts, setStoreDrafts] = useState<StoreDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [inviteUrl, setInviteUrl] = useState("");
  const [inviteCopied, setInviteCopied] = useState(false);
  const [closeAsk, setCloseAsk] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveRows, setArchiveRows] = useState<RequestChangeRow[]>([]);
  const [archiveRange, setArchiveRange] = useState<"today" | "yesterday" | "week" | "period">("today");
  const [archiveFrom, setArchiveFrom] = useState("");
  const [archiveTo, setArchiveTo] = useState("");
  const [latestDeviceNames, setLatestDeviceNames] = useState<Record<string, string>>({});
  const linesReadyRef = useRef(false);
  const [deviceId] = useState(getRequestDraftDeviceId);
  const lastActivityRef = useRef(Date.now());
  const editorHydratingRef = useRef(false);
  const editorDirtyRef = useRef(false);
  const workSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const editingRef = useRef<ServiceRequest | null>(null);
  const windowModeRef = useRef(windowMode);
  const storeDraftsRef = useRef(storeDrafts);
  const titleRef = useRef(title);
  const commentRef = useRef(comment);
  const savingRef = useRef(saving);
  editingRef.current = editing;
  windowModeRef.current = windowMode;
  storeDraftsRef.current = storeDrafts;
  titleRef.current = title;
  commentRef.current = comment;
  savingRef.current = saving;

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setRequests(await fetchServiceRequests(accountId));
      if (archiveLoaded || requestFilter === "archived") {
        setArchivedRequests(await fetchArchivedServiceRequests(accountId));
        setArchiveLoaded(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить заявки");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    setArchiveLoaded(false);
    setArchivedRequests([]);
    void load();
  }, [accountId]);

  const refreshRequestsQuietly = async () => {
    try {
      const rows = await fetchServiceRequests(accountId);
      setRequests(rows);
      if (archiveLoaded || requestFilter === "archived") {
        setArchivedRequests(await fetchArchivedServiceRequests(accountId));
        setArchiveLoaded(true);
      }
      return rows;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void refreshRequestsQuietly(); }, 200);
    };
    const channel = client
      .channel(`service-requests-rt-${accountId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_requests" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_request_stores" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_request_lines" }, schedule)
      .subscribe();
    return () => {
      window.clearTimeout(timer);
      void client.removeChannel(channel);
    };
  }, [accountId, archiveLoaded, requestFilter]);

  const openArchive = async () => {
    setRequestFilter("archived");
    setSelectedRequestIds([]);
    if (archiveLoaded) return;
    setError("");
    try {
      setArchivedRequests(await fetchArchivedServiceRequests(accountId));
      setArchiveLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить архив");
    }
  };


  const showRequestWindow = (
    request: ServiceRequest,
    work?: Partial<SaveRequestDraftInput>,
  ) => {
    setCreating(false);
    setTitle(work?.title ?? request.title);
    setName(work?.applicantName ?? request.applicant_name ?? userName);
    setEmail(work?.applicantEmail ?? request.applicant_email ?? userEmail);
    setComment(work?.comment ?? request.comment ?? "");
    const executorId = work?.executorAccountId ?? request.executor_account_id;
    setExecutor(work?.executor ?? (executorId ? {
      id: executorId,
      short_id: request.executor_company_short_id ?? 0,
      name: request.executor_company_name ?? "",
    } : null));
    setInviteUrl("");
    setStoreDrafts(work?.stores?.length ? work.stores.map((row) => ({
      storeId: row.store_id,
      deliveryMode: row.delivery_mode,
      intakeMode: row.intake_mode,
      itemsText: itemsToLines((row.payload.items ?? []) as ServiceRequestItemDraft[]),
      supplies: (row.payload.supplies ?? []) as RequestSupplyDraft[],
    })) : (request.stores ?? []).map((row) => ({
      storeId: row.applicant_store_id,
      deliveryMode: row.delivery_mode,
      intakeMode: row.intake_mode,
      itemsText: itemsToLines(row.payload.items),
      supplies: row.payload.supplies ?? [],
    })));
    lastActivityRef.current = Date.now();
    setEditing(request);
  };

  const openEditor = async (request: ServiceRequest, mode: "outgoing" | "incoming" = "outgoing") => {
    setError("");
    setWindowMode(mode);
    editorHydratingRef.current = true;
    try {
      const linesReady = await migrateRequestLines(request.id);
      linesReadyRef.current = linesReady;
      if (mode === "incoming" || !["draft", "submitted", "accepted"].includes(request.status) || request.applicant_account_id !== accountId) {
        const freshRows = await fetchServiceRequests(accountId);
        const fresh = freshRows.find((item) => item.id === request.id) ?? request;
        editorDirtyRef.current = false;
        showRequestWindow(fresh);
        return;
      }
      if (linesReady) {
        const freshRows = await fetchServiceRequests(accountId);
        const fresh = freshRows.find((item) => item.id === request.id) ?? request;
        try { await openServiceRequestWorkDraft(request.id, deviceId); }
        catch { /* Отправка создаст аренду из текущих строк. */ }
        editorDirtyRef.current = false;
        showRequestWindow(fresh);
        return;
      }
      const work = await openServiceRequestWorkDraft(request.id, deviceId);
      let drafts: Awaited<ReturnType<typeof fetchRequestNewProductDrafts>> = [];
      try {
        await seedRequestNewProductDraft(request.id);
        drafts = await fetchRequestNewProductDrafts(request.id);
      } catch (draftError) {
        if (!isMissingRequestNewProductRpc(draftError)) throw draftError;
      }
      const savedStores = (request.stores ?? []).map((row) => ({
        store_id: row.applicant_store_id,
        position: row.position,
        delivery_mode: row.delivery_mode,
        intake_mode: row.intake_mode,
        payload: row.payload,
      }));
      const stores = [...(work.stores?.length ? work.stores : savedStores)];
      drafts.forEach((product: { store_id: string; order_article: string; workshop_order_number?: string | null; subject: string; color: string; spec: string; sizes?: Array<{ size: string; qty: number }>; photos?: Array<{ sort_order: number; mime: string; file_data: string }> }) => {
        const photos = [...(product.photos ?? [])].sort((left, right) => left.sort_order - right.sort_order);
        const first = photos[0];
        const photo = first ? `data:${first.mime};base64,${first.file_data}` : "";
        const items = (product.sizes ?? []).map((size) => ({
          barcode: "",
          name: product.subject,
          article: product.order_article,
          subject: product.subject,
          color: product.color,
          size: size.size,
          qty: size.qty,
          spec: product.spec,
          source: "new" as const,
          request_id: request.id,
          workshop_order_number: product.workshop_order_number ?? undefined,
          photo,
          photos: photos.map((item) => ({ mime: item.mime, file_data: item.file_data })),
        }));
        const index = stores.findIndex((store) => store.store_id === product.store_id);
        if (index < 0) {
          stores.push({ store_id: product.store_id, position: stores.length, delivery_mode: "pickup", intake_mode: "catalog", payload: { items } });
          return;
        }
        const currentItems = Array.isArray(stores[index].payload?.items) ? stores[index].payload.items as ServiceRequestItemDraft[] : [];
        stores[index] = { ...stores[index], payload: { ...stores[index].payload, items: [...currentItems.filter((item) => item.source !== "new" || item.article !== product.order_article), ...items] } };
      });
      editorDirtyRef.current = false;
      showRequestWindow(request, { ...work, stores });
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Не удалось открыть черновик");
    } finally {
      window.setTimeout(() => { editorHydratingRef.current = false; }, 0);
    }
  };

  useEffect(() => {
    if (!supabase || !editing?.id) return;
    const client = supabase;
    const requestId = editing.id;
    let timer = 0;
    const pull = async () => {
      if (editingRef.current?.id !== requestId || savingRef.current) return;
      const rows = await refreshRequestsQuietly();
      const fresh = rows?.find((item) => item.id === requestId);
      if (!fresh || editingRef.current?.id !== requestId) return;
      const outgoing = windowModeRef.current !== "incoming"
        && fresh.applicant_account_id === accountId
        && ["draft", "submitted", "accepted"].includes(fresh.status);
      editorHydratingRef.current = true;
      try {
        if (outgoing && linesReadyRef.current) {
          showRequestWindow(fresh);
          editorDirtyRef.current = false;
          return;
        }
        if (outgoing) {
          const work = await fetchServiceRequestWorkDraft(requestId);
          if (work) {
            const remoteStores = (work.stores ?? []).map((row) => ({
              storeId: row.store_id,
              deliveryMode: row.delivery_mode,
              intakeMode: row.intake_mode,
              itemsText: itemsToLines((row.payload.items ?? []) as ServiceRequestItemDraft[]),
              supplies: (row.payload.supplies ?? []) as RequestSupplyDraft[],
            }));
            const same = (work.title ?? titleRef.current) === titleRef.current
              && (work.comment ?? commentRef.current) === commentRef.current
              && JSON.stringify(remoteStores) === JSON.stringify(storeDraftsRef.current);
            if (same) {
              setEditing(fresh);
              return;
            }
            showRequestWindow(fresh, work);
            editorDirtyRef.current = false;
            return;
          }
        }
        showRequestWindow(fresh);
        editorDirtyRef.current = false;
      } finally {
        window.setTimeout(() => { editorHydratingRef.current = false; }, 0);
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void pull(); }, 200);
    };
    const channel = client
      .channel(`service-request-open-rt-${requestId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_request_work_drafts", filter: `request_id=eq.${requestId}` }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_request_lines", filter: `request_id=eq.${requestId}` }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_request_stores", filter: `request_id=eq.${requestId}` }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "service_requests", filter: `id=eq.${requestId}` }, schedule)
      .subscribe();
    return () => {
      window.clearTimeout(timer);
      void client.removeChannel(channel);
    };
  }, [editing?.id, accountId]);

  const requestTitleForToday = () => {
    const today = new Date().toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
    return `Заявка ${today}`;
  };

  const openNew = (defaultExecutor?: ExecutorAccountSearchResult, inviteToken?: string) => {
    setEditing(null);
    setCreating(false);
    setNaming(true);
    setTitle(requestTitleForToday());
    setOrderNumber("");
    setServiceType(preferredServiceType);
    setServiceTypeMissing(false);
    setServiceTypeAsk(false);
    setName(userName);
    setEmail(userEmail);
    setComment("");
    setExecutor(defaultExecutor ?? null);
    setPendingInviteToken(inviteToken ?? null);
    setStoreDrafts([]);
    setError("");
  };

  const closeOnlyRef = useRef(false);

  const createRequest = async (openAfter: boolean) => {
    setSaving(true);
    setError("");
    try {
      const nextTitle = title.trim() || requestTitleForToday();
      setTitle(nextTitle);
      const created = await createServiceRequestDraft(accountId, executor?.id ?? null, nextTitle);
      await setServiceRequestOrderNumber(created.id, orderNumberRequired ? orderNumber : "");
      if (serviceType) await setServiceRequestServiceType(created.id, serviceType);
      const saved = await saveServiceRequestDraft(created.id, {
        title: nextTitle,
        executorAccountId: executor?.id ?? null,
        applicantName: name,
        applicantEmail: email,
        comment: "",
        stores: [],
      });
      setNaming(false);
      setPendingInviteToken(null);
      await load();
      if (openAfter) await openEditor({ ...saved, stores: [], service_type: serviceType || saved.service_type });
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Не удалось создать заявку");
    } finally {
      setSaving(false);
    }
  };

  const beginCreate = (closeOnly: boolean) => {
    if (!title.trim()) {
      showToast("Введите название");
      return;
    }
    if (!serviceType) {
      setServiceTypeMissing(true);
      setServiceTypeAsk(true);
      return;
    }
    if (orderNumberRequired && !orderNumber.trim()) {
      showToast("Укажите номер заказа");
      return;
    }
    if (!executor) {
      showToast("Выберите получателя");
      return;
    }
    closeOnlyRef.current = closeOnly;
    void createRequest(!closeOnly);
  };

  const closeEditor = async (persist = true) => {
    if (persist && editorDirtyRef.current && windowMode !== "incoming" && editing && ["draft", "submitted", "accepted"].includes(editing.status) && editing.applicant_account_id === accountId) {
      const zone = siteTimezone();
      try {
        const written = await writeRequestLines(editing.id, payload().stores, {
          id: getSiteDeviceId(),
          name: readCachedSiteDeviceName(),
          timezoneOffset: zone.offset,
          timezoneName: zone.name,
        });
        linesReadyRef.current = written || linesReadyRef.current;
        if (written) editorDirtyRef.current = false;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Не удалось сохранить заявку");
        return;
      }
    }
    if (persist && !linesReadyRef.current && windowMode !== "incoming" && editorDirtyRef.current && editing && ["draft", "submitted", "accepted"].includes(editing.status) && editing.applicant_account_id === accountId) {
      setCloseAsk(true);
      return;
    }
    setCloseAsk(false);
    setCreating(false);
    setNaming(false);
    setEditing(null);
    setPendingInviteToken(null);
  };

  const discardEditor = async () => {
    if (editing) {
      try { await discardRequestNewProductDraft(editing.id); }
      catch (e) {
        if (!isMissingRequestNewProductRpc(e)) {
          setError(e instanceof Error ? e.message : "Не удалось закрыть без сохранения");
          return;
        }
      }
    }
    setCloseAsk(false);
    setCreating(false);
    setNaming(false);
    setEditing(null);
    setPendingInviteToken(null);
  };

  useEffect(() => {
    let active = true;
    void fetchFulfillmentSettings(accountId)
      .then((row) => {
        if (!active) return;
        setOrderNumberRequired(Boolean(row?.request_order_number_required));
        const nextType = row?.request_service_type;
        setPreferredServiceType(nextType === "production" || nextType === "fulfillment" || nextType === "transport" ? nextType : "");
      })
      .catch(() => { if (active) setError("Не удалось загрузить настройки заявок"); });
    return () => { active = false; };
  }, [accountId]);

  const saveOrderNumberRequired = async (value: boolean) => {
    setSaving(true);
    setError("");
    try {
      const saved = await upsertFulfillmentSettings(accountId, { request_order_number_required: value });
      setOrderNumberRequired(Boolean(saved.request_order_number_required));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить настройку");
    } finally {
      setSaving(false);
    }
  };

  const savePreferredServiceType = async (value: "" | "production" | "fulfillment" | "transport") => {
    setSaving(true);
    setError("");
    try {
      const saved = await upsertFulfillmentSettings(accountId, { request_service_type: value || null });
      const nextType = saved.request_service_type;
      setPreferredServiceType(nextType === "production" || nextType === "fulfillment" || nextType === "transport" ? nextType : "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить настройку");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const token = localStorage.getItem("elestet-pending-request-invite");
    if (!token || !accountId) return;
    const requestedAccountId = localStorage.getItem(
      "elestet-pending-request-account",
    );
    if (requestedAccountId && requestedAccountId !== accountId) return;
    const replaceExisting =
      localStorage.getItem("elestet-pending-request-replace") === "1";
    void (async () => {
      try {
        const invitedExecutor = await claimServiceRequestInvite(
          token,
          accountId,
          replaceExisting,
        );
        localStorage.removeItem("elestet-pending-request-invite");
        localStorage.removeItem("elestet-pending-request-account");
        localStorage.removeItem("elestet-pending-request-replace");
        openNew(invitedExecutor, token);
      } catch (inviteError) {
        setError(
          inviteError instanceof Error
            ? inviteError.message
            : "Не удалось открыть приглашение",
        );
      }
    })();
    // Invite is consumed once for the active company.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  const createDraft = () => openNew();

  const resolvedExecutorId = executor?.id ?? editing?.executor_account_id ?? "";
  const payload = () => ({
    title,
    executorAccountId: resolvedExecutorId,
    executor,
    applicantName: name,
    applicantEmail: email,
    comment,
    stores: storeDrafts.map((store, position) => ({
      store_id: store.storeId,
      position,
      delivery_mode: store.deliveryMode,
      intake_mode: store.intakeMode,
      payload: { items: linesToItems(store.itemsText), supplies: store.supplies },
    })),
  });

  const persistWorkDraft = async (requestId: string, value: ReturnType<typeof payload>) => {
    const pending = workSaveQueue.current.then(() => saveServiceRequestWorkDraft(requestId, deviceId, value)).then(() => undefined);
    workSaveQueue.current = pending.catch(() => undefined);
    await pending;
  };

  const isTransferredDraftGone = (error: unknown) =>
    (error instanceof Error ? error.message : String(error ?? "")).includes("Черновик заявки недоступен");

  const restoreOpenRequestDraft = async (requestId: string) => {
    await openServiceRequestWorkDraft(requestId, deviceId);
    try { await seedRequestNewProductDraft(requestId); }
    catch (seedError) { if (!isMissingRequestNewProductRpc(seedError)) throw seedError; }
  };

  useEffect(() => {
    if (!editing || windowMode === "incoming" || !["draft", "submitted", "accepted"].includes(editing.status) || editing.applicant_account_id !== accountId || saving || editorHydratingRef.current || !editorDirtyRef.current) return;
    const timer = window.setTimeout(() => {
      const zone = siteTimezone();
      void writeRequestLines(editing.id, payload().stores, {
        id: getSiteDeviceId(),
        name: readCachedSiteDeviceName(),
        timezoneOffset: zone.offset,
        timezoneName: zone.name,
      }).then(async (written) => {
        linesReadyRef.current = written;
        if (written) {
          editorDirtyRef.current = false;
          return;
        }
        await persistWorkDraft(editing.id, payload());
        await replaceRequestNewProductDraft(editing.id, deviceId, collectNewProducts(storeDrafts, editing.id, editing.order_number ?? ""));
      }).catch(async (e) => {
        if (isTransferredDraftGone(e)) {
          try {
            await restoreOpenRequestDraft(editing.id);
            await persistWorkDraft(editing.id, payload());
            return;
          } catch (restoreError) {
            setError(restoreError instanceof Error ? restoreError.message : "Не удалось автоматически сохранить заявку");
            return;
          }
        }
        if (!isMissingRequestNewProductRpc(e)) setError(e instanceof Error ? e.message : "Не удалось автоматически сохранить заявку");
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [editing?.id, editing?.status, deviceId, title, name, email, comment, executor, storeDrafts, saving]);

  useEffect(() => {
    if (!editing || windowMode === "incoming" || !["draft", "submitted", "accepted"].includes(editing.status) || editing.applicant_account_id !== accountId) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current < 120_000) {
        void heartbeatServiceRequestWorkDraft(editing.id, deviceId)
          .then(async (active) => { if (!active) await restoreOpenRequestDraft(editing.id); })
          .catch((e) => {
            if (!isTransferredDraftGone(e)) setError("Не удалось проверить заявку");
          });
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [editing?.id, editing?.status, deviceId]);

  const save = async (submit: boolean, closeAfter = false) => {
    if (!editing && !creating) return;
    if (!resolvedExecutorId) {
      setError("Выберите получателя");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const editingId = editing?.id;
      if (creating) {
        await createServiceRequestFromForm(accountId, payload(), pendingInviteToken);
      } else if (editing) {
        const writeCurrent = async () => {
          await persistWorkDraft(editing.id, payload());
          try {
            await replaceRequestNewProductDraft(editing.id, deviceId, collectNewProducts(storeDrafts, editing.id, editing.order_number ?? ""));
            await commitServiceRequestEditor(editing.id, deviceId);
          } catch (saveError) {
            if (!isMissingRequestNewProductRpc(saveError)) throw saveError;
          }
        };
        const zone = siteTimezone();
        const written = await writeRequestLines(editing.id, payload().stores, {
          id: getSiteDeviceId(),
          name: readCachedSiteDeviceName(),
          timezoneOffset: zone.offset,
          timezoneName: zone.name,
        });
        linesReadyRef.current = written;
        if (written) {
          editorDirtyRef.current = false;
        } else {
          try {
            await writeCurrent();
          } catch (writeError) {
            if (!isTransferredDraftGone(writeError)) throw writeError;
            await restoreOpenRequestDraft(editing.id);
            await writeCurrent();
          }
        }
        if (submit) {
          await submitServiceRequest(editing.id);
          try { await discardRequestNewProductDraft(editing.id); }
          catch (discardError) { if (!isMissingRequestNewProductRpc(discardError)) throw discardError; }
          if (!closeAfter) await restoreOpenRequestDraft(editing.id);
        }
        editorDirtyRef.current = false;
      }
      if (closeAfter) await closeEditor(false);
      else if (editingId) {
        const fresh = (await fetchServiceRequests(accountId)).find((item) => item.id === editingId);
        if (fresh) setEditing(fresh);
      }
      await load();
      if (submit) onBatchesChanged?.();
    } catch (e) {
      if (isTransferredDraftGone(e)) {
        if (!(editing && ["submitted", "accepted"].includes(editing.status))) setError("Не удалось сохранить заявку");
      } else {
        setError(e instanceof Error ? e.message : "Не удалось сохранить заявку");
      }
    } finally {
      setSaving(false);
    }
  };

  const archiveRequests = async () => {
    const ids = archiveConfirm ?? [];
    if (!ids.length) return;
    setIsArchiving(true);
    setError("");
    try {
      await removeServiceRequests(ids);
      setSelectedRequestIds([]);
      setArchiveConfirm(null);
      await load();
      onBatchesChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось переместить заявки в архив");
    } finally {
      setIsArchiving(false);
    }
  };

  const restoreRequest = async (request: ServiceRequest) => {
    setRestoringId(request.id);
    setError("");
    try {
      await restoreServiceRequests([request.id]);
      setArchivedRequests((current) => current.filter((row) => row.id !== request.id));
      await load();
      onBatchesChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось восстановить заявку");
    } finally {
      setRestoringId(null);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    setSaving(true);
    setError("");
    try {
      await fn();
      await load();
      onBatchesChanged?.();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Не удалось выполнить действие",
      );
    } finally {
      setSaving(false);
    }
  };

  const copyInviteUrl = async () => {
    if (!inviteUrl) return;
    try {
      if (navigator.clipboard?.writeText)
        await navigator.clipboard.writeText(inviteUrl);
      else {
        const textarea = document.createElement("textarea");
        textarea.value = inviteUrl;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        try {
          if (!document.execCommand("copy")) throw new Error("Copy failed");
        } finally {
          textarea.remove();
        }
      }
      setInviteCopied(true);
    } catch {
      setError("Не удалось скопировать ссылку");
      setInviteCopied(false);
    }
  };

  const closeInvite = () => {
    setInviteUrl("");
    setInviteCopied(false);
  };

  const isArchiveTab = requestFilter === "archived";
  const filteredRequests = useMemo(() => (isArchiveTab ? archivedRequests : requests).filter((request) =>
    (isArchiveTab || (requestFilter === "cancelled" ? request.status === "cancelled" : request.status !== "cancelled")) &&
    (directionFilter === "all" || (directionFilter === "incoming"
      ? request.executor_account_id === accountId
      : request.applicant_account_id === accountId))
  ), [requests, archivedRequests, requestFilter, directionFilter, accountId, isArchiveTab]);
  const visibleRequests = useMemo(() => {
    const q = requestSearch.trim().toLowerCase();
    if (!q) return filteredRequests;
    return filteredRequests.filter((request) => {
      const dateStr = new Date(request.created_at).toLocaleDateString("ru-RU");
      const storeText = (request.stores ?? []).map((row) => {
        const store = stores.find((item) => item.id === row.applicant_store_id);
        return `${store?.short_id != null ? `a-${store.short_id}` : ""} ${store?.name ?? ""}`;
      }).join(" ");
      const haystack = [
        `r-${request.short_id}`,
        request.title,
        request.applicant_company_short_id != null ? `c-${request.applicant_company_short_id}` : "",
        request.applicant_company_name ?? "",
        request.executor_company_short_id != null ? `c-${request.executor_company_short_id}` : "",
        request.executor_company_name ?? "",
        request.applicant_name ?? "",
        request.order_number ?? "",
        labels[request.status],
        dateStr,
        storeText,
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }, [filteredRequests, requestSearch, stores]);
  const expandRequestRows = (list: ServiceRequest[]) => {
    const rows: { request: ServiceRequest; kind: "outgoing" | "incoming" }[] = [];
    for (const request of list) {
      const outgoing = request.applicant_account_id === accountId;
      const incoming = request.executor_account_id === accountId;
      if ((directionFilter === "all" || directionFilter === "outgoing") && outgoing) {
        rows.push({ request, kind: "outgoing" });
      }
      if ((directionFilter === "all" || directionFilter === "incoming") && incoming) {
        rows.push({ request, kind: "incoming" });
      }
    }
    return rows;
  };
  const filteredRows = useMemo(
    () => expandRequestRows(filteredRequests),
    [filteredRequests, directionFilter, accountId],
  );
  const visibleRows = useMemo(
    () => expandRequestRows(visibleRequests),
    [visibleRequests, directionFilter, accountId],
  );
  const visibleArchiveRows = useMemo(() => {
    const today = localDayKey(new Date());
    const yesterday = shiftLocalDay(-1);
    const weekStart = shiftLocalDay(-6);
    return archiveRows.filter((row) => {
      const day = localDayKey(new Date(row.created_at));
      if (archiveRange === "today") return day === today;
      if (archiveRange === "yesterday") return day === yesterday;
      if (archiveRange === "week") return day >= weekStart && day <= today;
      const from = archiveFrom || today;
      const to = archiveTo || today;
      return day >= (from <= to ? from : to) && day <= (from <= to ? to : from);
    });
  }, [archiveRows, archiveRange, archiveFrom, archiveTo]);
  if (loading)
    return (
      <div className="elestet-inset py-16 text-center text-sm text-slate-400">
        Загрузка заявок…
      </div>
    );

  return (
    <div className="flex min-h-full flex-[1_0_auto] flex-col">
      <div className="elestet-main-header">
        <div className="elestet-search min-w-[240px] flex-1">
          <input
            type="text"
            placeholder=" "
            value={requestSearch}
            onChange={(event) => { setRequestSearch(event.target.value); setSelectedRequestIds([]); }}
            className={`elestet-search-input${requestSearch ? " has-clear" : ""}`}
          />
          <span className="elestet-search-label">Поиск</span>
          {requestSearch && (
            <button
              type="button"
              onClick={() => { setRequestSearch(""); setSelectedRequestIds([]); }}
              title="Очистить поиск"
              aria-label="Очистить поиск"
              className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-200 hover:text-slate-700"
            >
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
        {requestSearch && (
          <span className="whitespace-nowrap text-xs text-slate-400">
            {visibleRows.length === 0
              ? "Не найдено"
              : `${visibleRows.length} из ${filteredRows.length}`}
          </span>
        )}
        <div className="flex gap-2">
          {(["all", "outgoing", "incoming"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                if (requestFilter === "archived") setRequestFilter("active");
                setDirectionFilter(value);
                setSelectedRequestIds([]);
              }}
              className={!isArchiveTab && directionFilter === value ? "elestet-btn elestet-btn-primary" : "elestet-btn is-quiet"}
            >
              {value === "all" ? "Все" : value === "outgoing" ? "Исходящие" : "Входящие"}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void openArchive()}
            className={isArchiveTab ? "elestet-btn elestet-btn-primary" : "elestet-btn is-quiet"}
          >
            Архив
          </button>
        </div>
        {onMyDrafts && <button type="button" onClick={onMyDrafts} className="elestet-btn">Мои сохранённые черновики</button>}
        {canCreateLink && !clientMode && (
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void act(async () => {
                const invite = await createServiceRequestInvite(accountId);
                const url = `${window.location.origin}/request-invite/${invite.token}`;
                setInviteCopied(false);
                setInviteUrl(url);
              })
            }
            className="elestet-btn"
          >
            Ссылка для клиента
          </button>
        )}
        {canCreate && (
          <>
            <button type="button" onClick={() => setRequestSettingsOpen(true)} className="elestet-btn elestet-btn-compact" aria-label="Настройки" title="Настройки">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
            <button type="button" onClick={createDraft} className="elestet-btn elestet-btn-primary">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
              Новая заявка
            </button>
          </>
        )}
      </div>
      {inviteUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="service-request-invite-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeInvite();
          }}
        >
          <div className="w-full max-w-xl rounded-3xl bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="service-request-invite-title"
                  className="text-lg font-semibold text-slate-900"
                >
                  Ссылка для клиента
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Первоначальный срок действия — 30 дней.
                </p>
              </div>
              <button
                type="button"
                onClick={closeInvite}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Закрыть окно"
              >
                ×
              </button>
            </div>
            <button
              type="button"
              onClick={() => void copyInviteUrl()}
              className={`mt-5 block w-full break-all rounded-2xl border px-4 py-4 text-left font-mono text-sm transition focus:outline-none focus:ring-2 ${inviteCopied ? "border-emerald-300 bg-emerald-50 text-emerald-700 ring-emerald-200" : "border-blue-200 bg-blue-50 text-blue-700 hover:border-blue-400 hover:bg-blue-100 focus:ring-blue-300"}`}
            >
              {inviteUrl}
            </button>
            <p
              role="status"
              className={`mt-3 text-center text-sm ${inviteCopied ? "text-emerald-600" : "text-slate-500"}`}
            >
              {inviteCopied ? "Ссылка скопирована" : "Скопируйте ссылку"}
            </p>
          </div>
        </div>
      )}
      <div className="elestet-section-tabs">
        <ChromeTabs
          tabs={[
            { id: "active", label: "Активные" },
            { id: "cancelled", label: "Отменённые" },
            { id: "archived", label: "Архив" },
          ]}
          value={requestFilter}
          onChange={(value) => {
            if (value === "archived") void openArchive();
            else {
              setRequestFilter(value);
              setSelectedRequestIds([]);
            }
          }}
        />
      </div>
      <div className="elestet-inset py-4">
      {error && (
        <div className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}
      {visibleRows.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-400">
          {error ? "Не удалось завершить операцию. Подробности указаны выше." : requestSearch.trim() ? "Не найдено" : "Заявок пока нет"}
        </div>
      ) : (
        <div className="-mx-2 overflow-x-auto">
          {selectedRequestIds.length > 0 && canCreate && !isArchiveTab && (
            <div className="flex items-center justify-between border-b border-slate-100 px-3 py-1.5 text-sm">
              <span>Выбрано: {selectedRequestIds.length}</span>
              <button type="button" disabled={saving} onClick={() => setArchiveConfirm(selectedRequestIds)} className="rounded-xl bg-rose-50 px-3 py-1.5 text-rose-600 disabled:opacity-50">
                Удалить выбранные
              </button>
            </div>
          )}
          <table className="w-full text-center text-sm">
            <thead className="bg-slate-50 text-center text-[11px] uppercase text-slate-500">
              <tr>
                <th className="w-8 px-3 py-1.5">
                  {!isArchiveTab && <input type="checkbox" aria-label="Выбрать все заявки" checked={visibleRows.filter((row) => row.kind === "outgoing" && row.request.status !== "cancelled").length > 0 && visibleRows.filter((row) => row.kind === "outgoing" && row.request.status !== "cancelled").every((row) => selectedRequestIds.includes(row.request.id))} onChange={(event) => setSelectedRequestIds(event.target.checked ? visibleRows.filter((row) => row.kind === "outgoing" && row.request.status !== "cancelled").map((row) => row.request.id) : [])} disabled={!canCreate} />}
                </th>
                <th className="px-3 py-1.5">ID</th>
                <th className="px-3 py-1.5">Номер заказа</th>
                <th className="px-3 py-1.5">Заявка</th>
                <th className="px-3 py-1.5">Магазины / партии</th>
                <th className="px-3 py-1.5">Статус</th>
                <th className="px-3 py-1.5">Дата</th>
                <th className="w-px whitespace-nowrap py-1.5 pl-2 pr-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map(({ request, kind }) => {
                const isApplicant = request.applicant_account_id === accountId;
                const isOutgoing = kind === "outgoing";
                return (
                  <tr
                    key={`${request.id}-${kind}`}
                    className={isArchiveTab ? "" : "cursor-pointer hover:bg-slate-50/70"}
                    onClick={() => { if (!isArchiveTab) void openEditor(request, kind); }}
                  >
                    <td className="w-8 px-3 py-1.5" onClick={(event) => event.stopPropagation()}>
                      {!isArchiveTab && canCreate && isOutgoing && request.status !== "cancelled" && <input type="checkbox" aria-label={`Выбрать заявку R-${request.short_id}`} checked={selectedRequestIds.includes(request.id)} onChange={(event) => setSelectedRequestIds((current) => event.target.checked ? [...current, request.id] : current.filter((id) => id !== request.id))} />}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs font-bold text-black">
                      <span>
                        C-
                        {request.applicant_company_short_id ??
                          (isApplicant ? accountShortId : "—")}
                      </span>
                      <br />
                      R-{request.short_id}
                    </td>
                    <td className="px-3 py-1.5 text-sm text-slate-800">
                      {request.order_number?.trim() || "—"}
                    </td>
                    <td className="px-3 py-1.5">
                      <p className="font-medium text-slate-800">
                        {request.title || `Заявка R-${request.short_id}`}
                      </p>
                      <p className="text-xs text-slate-400">
                        {isOutgoing
                          ? "Исходящая"
                          : isApplicant
                            ? "Входящая"
                            : `Заказчик: ${request.applicant_name || "—"}`}
                      </p>
                    </td>
                    <td className="px-3 py-1.5">
                      {(request.stores ?? []).map((row) => {
                        const store = stores.find(
                          (item) => item.id === row.applicant_store_id,
                        );
                        return (
                          <div key={row.id} className="text-center text-xs text-slate-600">
                            A-{store?.short_id ?? "—"} ·{" "}
                            {store?.name ?? "Магазин"}{" "}
                            {row.batch_id ? "· P создана" : ""}
                          </div>
                        );
                      })}
                    </td>
                    <td className="px-3 py-1.5">
                      <span
                        className={`rounded-xl px-2 py-1 text-xs font-medium ${tones[request.status]}`}
                      >
                        {labels[request.status]}
                      </span>
                      {request.rejection_comment && (
                        <p className="mx-auto mt-1 max-w-52 text-center text-xs text-rose-500">
                          {request.rejection_comment}
                        </p>
                      )}
                      {request.status === "cancelled" && <p className="mt-1 text-xs text-rose-500">Отменено заказчиком</p>}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-slate-400">
                      {new Date(request.created_at).toLocaleDateString("ru-RU")}
                    </td>
                    <td className="w-px whitespace-nowrap py-1.5 pl-2 pr-3" onClick={(event) => event.stopPropagation()}>
                      <div className="flex flex-nowrap items-center justify-end gap-1">
                        {isArchiveTab && canCreate && isOutgoing && (
                          <button
                            type="button"
                            disabled={restoringId === request.id}
                            onClick={() => void restoreRequest(request)}
                            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                          >
                            {restoringId === request.id ? "Восстановление…" : "Восстановить"}
                          </button>
                        )}
                        {!isArchiveTab && canCreate && isOutgoing && request.status === "rejected" && (
                          <button type="button" onClick={() => { setReassigning(request); setExecutor(null); setError(""); }} className="rounded-xl border px-2.5 py-1.5 text-xs">
                            Другой исполнитель
                          </button>
                        )}
                        {!isArchiveTab && canCreate &&
                          isOutgoing &&
                          request.status !== "draft" && (
                            <button
                              type="button"
                              title="Копия"
                              aria-label="Копия"
                              onClick={() => setCopyConfirmId(request.id)}
                              className="rounded-xl p-1.5 text-slate-300 hover:bg-blue-50 hover:text-blue-400"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                className="h-3.5 w-3.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                              >
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </svg>
                            </button>
                          )}
                        {!isArchiveTab && canCreate &&
                          isOutgoing &&
                          ["draft", "submitted", "accepted"].includes(
                            request.status,
                          ) && (
                            <button
                              type="button"
                              className="rounded-xl p-1.5 text-slate-300 hover:bg-blue-50 hover:text-blue-400"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                className="h-3.5 w-3.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                              >
                                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                              </svg>
                            </button>
                          )}
                        {!isArchiveTab && canCreate && isOutgoing && request.status !== "cancelled" && (
                          <button type="button" disabled={saving} onClick={() => setArchiveConfirm([request.id])} className="rounded-xl p-1.5 text-slate-300 hover:bg-red-50 hover:text-red-400 disabled:opacity-50">
                            <svg
                              viewBox="0 0 24 24"
                              className="h-3.5 w-3.5"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                            >
                              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                            </svg>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </div>

      {archiveConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !isArchiving && setArchiveConfirm(null)}
        >
          <div
            className="w-full max-w-sm overflow-hidden rounded-3xl bg-white shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="px-6 py-5">
              <p className="font-semibold text-slate-800">
                Переместить в архив?
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {archiveConfirm.length === 1
                  ? `«${requests.find((request) => request.id === archiveConfirm[0])?.title || `Заявка R-${requests.find((request) => request.id === archiveConfirm[0])?.short_id ?? ""}`}» будет перемещена в архив. Все данные и история сохранятся. Вы сможете восстановить заявку из архива.`
                  : `${archiveConfirm.length} ${archiveConfirm.length === 1 ? "заявка будет перемещена" : "заявок будет перемещено"} в архив. Все данные и история сохранятся. Вы сможете восстановить их из архива.`}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
              <button
                type="button"
                onClick={() => setArchiveConfirm(null)}
                className="rounded-2xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => void archiveRequests()}
                disabled={isArchiving}
                className="rounded-2xl bg-amber-500 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:opacity-50"
              >
                {isArchiving ? "Архивирование…" : "В архив"}
              </button>
            </div>
          </div>
        </div>
      )}

      {reassigning && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/45 p-4">
        <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl">
          <h2 className="text-lg font-semibold">Исполнитель заявки R-{reassigning.short_id}</h2>
          <p className="mt-2 text-sm text-slate-500">Заявка и партии сохранят свои номера. Новый исполнитель получит заявку после отправки.</p>
          <RequestExecutorSelect value={executor} onChange={setExecutor} accountId={accountId} excludeAccountId={reassigning.executor_account_id} />
          {error && <p className="mt-3 text-sm text-rose-600">{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" disabled={saving} onClick={() => setReassigning(null)} className="rounded-xl border px-4 py-2">Отмена</button>
            <button type="button" disabled={saving || !executor} onClick={async () => {
              if (!executor) return;
              setSaving(true); setError("");
              try { await reassignRejectedServiceRequest(reassigning.id, executor.id); setReassigning(null); await load(); onBatchesChanged?.(); }
              catch (e) { setError(e instanceof Error ? e.message : "Не удалось отправить заявку"); }
              finally { setSaving(false); }
            }} className="rounded-xl bg-blue-600 px-4 py-2 text-white disabled:opacity-50">Подтвердить и отправить</button>
          </div>
        </div>
      </div>}

      {requestSettingsOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-4" onMouseDown={() => !saving && setRequestSettingsOpen(false)}>
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <div className="border-b border-slate-100 px-6 py-5">
              <p className="text-base font-semibold text-slate-800">Настройки заявок</p>
            </div>
            <div className="flex items-center justify-between gap-4 px-6 py-5">
              <div>
                <p className="text-sm text-slate-800">Номер заказа обязателен</p>
                <p className="mt-1 text-xs text-slate-400">Если включено, поле есть при создании заявки и его нужно заполнить.</p>
              </div>
              <button type="button" disabled={saving} aria-pressed={orderNumberRequired} onClick={() => void saveOrderNumberRequired(!orderNumberRequired)} className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${orderNumberRequired ? "bg-blue-600" : "bg-slate-200"}`}>
                <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${orderNumberRequired ? "translate-x-[22px]" : "translate-x-[2px]"}`} />
              </button>
            </div>
            <div className="border-t border-slate-100 px-6 py-5">
              <p className="text-sm text-slate-800">Автовыбор тип услуги</p>
              <div className="mt-3 space-y-2">
                {([
                  ["production", "Производство"],
                  ["fulfillment", "Фулфилмент"],
                  ["transport", "Перевозка"],
                ] as const).map(([value, label]) => {
                  const checked = preferredServiceType === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      disabled={saving}
                      aria-pressed={checked}
                      onClick={() => void savePreferredServiceType(checked ? "" : value)}
                      className="flex w-full items-center gap-3 rounded-xl px-1 py-1.5 text-left text-sm text-slate-800 disabled:opacity-50"
                    >
                      <span className={`flex h-4 w-4 items-center justify-center rounded border ${checked ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white"}`}>
                        {checked && (
                          <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3">
                            <path d="M5 12l5 5 9-9" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </span>
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end border-t border-slate-100 px-6 py-4">
              <button type="button" onClick={() => setRequestSettingsOpen(false)} className="rounded-2xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50">Закрыть</button>
            </div>
          </div>
        </div>
      )}

      {serviceTypeAsk && (
        <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/40 p-4" onMouseDown={() => setServiceTypeAsk(false)}>
          <div className="relative w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <button
              type="button"
              aria-label="Закрыть"
              onClick={() => setServiceTypeAsk(false)}
              className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-50 hover:text-slate-700"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              </svg>
            </button>
            <p className="pr-8 text-base font-semibold text-slate-800">Выберите тип услуги</p>
          </div>
        </div>
      )}

      {naming && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-4" onMouseDown={() => setNaming(false)}>
          <div className="w-full max-w-2xl overflow-visible rounded-3xl bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <div className="flex items-center gap-3 rounded-t-3xl border-b border-slate-100 px-6 py-5">
              <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-blue-50">
                <svg viewBox="0 0 24 24" className="h-5 w-5 text-blue-600" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14" /></svg>
              </div>
              <p className="text-base font-semibold text-slate-800">Новая заявка</p>
            </div>
            <form onSubmit={(event) => { event.preventDefault(); beginCreate(false); }} className="space-y-6 p-8">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-slate-500">Название</label>
                <input autoFocus type="text" value={title} onChange={(event) => setTitle(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-slate-500">Тип услуги</label>
                <select
                  value={serviceType}
                  disabled={Boolean(preferredServiceType)}
                  onChange={(event) => {
                    setServiceType(event.target.value as "" | "production" | "fulfillment" | "transport");
                    setServiceTypeMissing(false);
                  }}
                  className={`w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:ring-2 disabled:bg-slate-50 disabled:text-slate-700 ${serviceTypeMissing ? "border-rose-500 focus:border-rose-500 focus:ring-rose-100" : "border-slate-200 focus:border-blue-300 focus:ring-blue-100"}`}
                >
                  <option value="">Выберите тип услуги</option>
                  <option value="production">Производство</option>
                  <option value="fulfillment">Фулфилмент</option>
                  <option value="transport">Перевозка</option>
                </select>
              </div>
              {orderNumberRequired && <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-slate-500">Номер заказа</label>
                <input type="text" value={orderNumber} onChange={(event) => setOrderNumber(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
              </div>}
              <RequestExecutorSelect
                value={executor}
                onChange={setExecutor}
                accountId={accountId}
                selfAccount={accountShortId != null ? { id: accountId, short_id: accountShortId, name: accountName } : null}
              />
              <div className="flex items-center justify-between pt-1">
                <button type="button" disabled={saving} onClick={() => beginCreate(true)} className="rounded-2xl bg-slate-700 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">{saving && closeOnlyRef.current ? "Создание…" : "Создать и закрыть"}</button>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={saving} onClick={() => setNaming(false)} className="rounded-2xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50 disabled:opacity-50">Отмена</button>
                  <button type="submit" disabled={saving} className="rounded-2xl bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">{saving && !closeOnlyRef.current ? "Создание…" : "Далее"}</button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {(editing || creating) && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/40"
          onMouseDown={() => !saving && closeEditor()}
        >
          <div
            className="flex h-[99vh] w-[99vw] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            onMouseDown={(e) => e.stopPropagation()}
            onChangeCapture={() => { lastActivityRef.current = Date.now(); }}
            onKeyDown={() => { lastActivityRef.current = Date.now(); }}
          >
            <RequestWindowVariants
              title={title}
              requestId={editing?.short_id != null ? `R-${editing.short_id}` : "—"}
              requestUuid={editing?.id}
              workshopOrderNumber={editing?.order_number ?? ""}
              serviceTypeLabel={serviceTypeLabel(editing?.service_type)}
              serviceType={editing?.service_type}
              storeDrafts={storeDrafts}
              stores={stores}
              saving={saving}
              onStoreDraftsChange={(drafts) => { editorDirtyRef.current = true; setStoreDrafts(drafts); }}
              canSubmit={Boolean(resolvedExecutorId) && storeDrafts.length > 0}
              submitLabel={(editing?.current_version ?? 0) > 0 ? "Подтвердить корректировку" : "Подтвердить и отправить"}
              incoming={windowMode === "incoming"}
              canDecide={windowMode === "incoming" && canManage && editing?.status === "submitted" && editing.executor_account_id === accountId}
              onClose={() => void closeEditor()}
              onSave={() => void save(false)}
              onSubmit={() => void save(true)}
              onArchive={() => {
                if (!editing) return;
                void fetchRequestChanges(editing.id).then(async (rows) => {
                  const today = localDayKey(new Date());
                  setArchiveRows(rows);
                  setArchiveRange("today");
                  setArchiveFrom(today);
                  setArchiveTo(today);
                  setLatestDeviceNames(await fetchSiteDeviceNames([...new Set(rows.map((row) => row.device_id).filter(Boolean))]));
                  setArchiveOpen(true);
                }).catch((e) => setError(e instanceof Error ? e.message : "Не удалось открыть архив"));
              }}
              onAccept={() => {
                if (!editing) return;
                if (editing.service_type === "production") {
                  setPlanStart("");
                  setPlanEnd("");
                  setAcceptAsk(true);
                  return;
                }
                void act(async () => {
                  await acceptServiceRequest(editing.id);
                  await closeEditor(false);
                });
              }}
              onReject={() => {
                setRejectReason("");
                setRejectAsk(true);
              }}
            />
          </div>
        </div>
      )}
      {copyConfirmId && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setCopyConfirmId(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите создать копию?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                type="button"
                className="elestet-btn"
                onClick={() => setCopyConfirmId(null)}
              >
                Нет
              </button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const id = copyConfirmId;
                  setCopyConfirmId(null);
                  void act(async () => {
                    openEditor(await copyServiceRequest(id));
                  });
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
      {acceptAsk && editing && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setAcceptAsk(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Укажите плановые даты
            </p>
            <div className="mt-4 flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-slate-500">С</label>
                <input type="date" value={planStart} onChange={(event) => setPlanStart(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-slate-500">По</label>
                <input type="date" value={planEnd} onChange={(event) => setPlanEnd(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
              </div>
            </div>
            <div className="mt-5 flex justify-center gap-2">
              <button type="button" className="elestet-btn" onClick={() => setAcceptAsk(false)}>Нет</button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  if ((planStart && !planEnd) || (!planStart && planEnd)) {
                    showToast("Укажите обе даты плана");
                    return;
                  }
                  if (planStart && planEnd && planEnd < planStart) {
                    showToast("Дата конца плана раньше даты начала");
                    return;
                  }
                  const id = editing.id;
                  setAcceptAsk(false);
                  void act(async () => {
                    await acceptServiceRequest(id, planStart || null, planEnd || null);
                    await closeEditor(false);
                  });
                }}
              >
                Принять
              </button>
            </div>
          </div>
        </div>
      )}
      {rejectAsk && editing && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setRejectAsk(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите отклонить заявку?
            </p>
            <div className="mt-4 flex flex-col gap-1">
              <label className="text-xs font-medium text-slate-500">Причина</label>
              <input type="text" value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
            </div>
            <div className="mt-5 flex justify-center gap-2">
              <button type="button" className="elestet-btn" onClick={() => setRejectAsk(false)}>Нет</button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const id = editing.id;
                  const reason = rejectReason;
                  setRejectAsk(false);
                  void act(async () => {
                    await rejectServiceRequest(id, reason);
                    await closeEditor(false);
                  });
                }}
              >
                Отклонить
              </button>
            </div>
          </div>
        </div>
      )}
      {archiveOpen && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45" onMouseDown={() => setArchiveOpen(false)}>
          <div className="flex h-[90vh] w-[90vw] flex-col rounded-3xl bg-white p-6 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <p className="text-base font-semibold text-slate-800">Архив</p>
              <button type="button" className="elestet-btn" onClick={() => setArchiveOpen(false)}>Закрыть</button>
            </div>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              {([
                ["today", "Сегодня"],
                ["yesterday", "Вчера"],
                ["week", "7 дней"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={archiveRange === value ? "elestet-btn elestet-btn-primary" : "elestet-btn is-quiet"}
                  onClick={() => {
                    const today = localDayKey(new Date());
                    setArchiveRange(value);
                    if (value === "today") {
                      setArchiveFrom(today);
                      setArchiveTo(today);
                    } else if (value === "yesterday") {
                      const yesterday = shiftLocalDay(-1);
                      setArchiveFrom(yesterday);
                      setArchiveTo(yesterday);
                    } else {
                      setArchiveFrom(shiftLocalDay(-6));
                      setArchiveTo(today);
                    }
                  }}
                >
                  {label}
                </button>
              ))}
              <input
                type="date"
                value={archiveFrom}
                onChange={(event) => {
                  setArchiveFrom(event.target.value);
                  setArchiveRange("period");
                }}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100"
              />
              <input
                type="date"
                value={archiveTo}
                onChange={(event) => {
                  setArchiveTo(event.target.value);
                  setArchiveRange("period");
                }}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-300 focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-auto font-bold">
              {archiveRows.length === 0 ? <p className="text-sm text-slate-400">Правок пока нет</p> : visibleArchiveRows.length === 0 ? <p className="text-sm text-slate-400">{archiveRange === "week" || (archiveRange === "period" && archiveFrom !== archiveTo) ? "За этот период правок нет" : "За этот день правок нет"}</p> : visibleArchiveRows.map((row) => {
                const latest = latestDeviceNames[row.device_id];
                const deviceLabel = latest && latest !== row.device_name ? `${row.device_name} (${latest})` : row.device_name;
                const actionLabel = row.action === "add" ? "Создан" : row.action === "delete" ? "Удалён" : "Изменён";
                const actionClass = row.action === "add" ? "text-emerald-600" : row.action === "delete" ? "text-rose-600" : "text-orange-500";
                const fieldLabel = row.field_name === "qty" ? "Кол-во" : row.field_name === "cost" ? "Себестоимость" : row.field_name === "priority" ? "Приоритет" : row.field_name === "spec" ? "ТЗ" : row.field_name === "comment" ? "Комментарий" : "";
                const showBarcode = row.field_name === "qty" && Boolean(row.barcode);
                return (
                  <div key={row.id} className="border-b border-slate-100 py-3 text-sm text-slate-800">
                    <p className={actionClass}>{actionLabel}</p>
                    <p>артикул</p>
                    <p>{row.wb_article || "—"}</p>
                    <p>{row.article || "—"}</p>
                    {showBarcode ? <p>баркод {row.barcode}{row.size ? ` ${row.size}` : ""}</p> : null}
                    {fieldLabel ? <p>{fieldLabel}</p> : null}
                    {row.action === "update" ? (
                      <p><span className="underline line-through">{row.old_value || "—"}</span> {row.new_value || "—"}</p>
                    ) : null}
                    <p className="mt-1 text-xs text-slate-400">{new Date(row.created_at).toLocaleString("ru-RU")} · {row.actor_name} · {row.actor_email} · {deviceLabel} · {row.timezone_offset} {row.timezone_name}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {closeAsk && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4">
          <div className="w-max max-w-[calc(100vw-2rem)] rounded-3xl bg-white p-6 shadow-2xl">
            <p className="text-base font-semibold text-slate-800">Сохранить изменения?</p>
            <div className="mt-5 flex flex-nowrap justify-end gap-2">
              <button type="button" className="elestet-btn" onClick={() => setCloseAsk(false)}>Остаться</button>
              <button type="button" className="elestet-btn" onClick={() => void discardEditor()}>Закрыть без сохранения</button>
              <button type="button" className="elestet-btn elestet-btn-primary" onClick={() => { setCloseAsk(false); void save(false, true); }}>Сохранить и выйти</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
