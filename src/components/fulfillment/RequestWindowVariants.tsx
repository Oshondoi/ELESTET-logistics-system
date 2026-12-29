import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fetchProducts } from "../../services/productService";
import type { Product, RequestSupplyDraft, ServiceRequestItemDraft, Store } from "../../types";
import { PhotoThumb } from "../ui/PhotoThumb";
import { RequestAddProductModal } from "./RequestAddProductModal";

export type RequestStoreDraft = {
  storeId: string;
  deliveryMode: "pickup" | "self_delivery";
  intakeMode: "bulk" | "catalog" | "barcodes" | "boxes";
  itemsText: string;
  supplies: RequestSupplyDraft[];
};

type ItemLine = {
  photo: string;
  wbArticle: string;
  sellerArticle: string;
  subject: string;
  color: string;
  qty: string;
  size: string;
  barcode: string;
  status: string;
  discrepancy: string;
  defect: string;
  priority: string;
  spec: string;
  comment: string;
  source: string;
  photoData: string;
  cost: string;
  costMissing: boolean;
};

const emptyLine = (): ItemLine => ({
  photo: "",
  wbArticle: "",
  size: "",
  barcode: "",
  sellerArticle: "",
  subject: "",
  color: "",
  qty: "",
  status: "",
  discrepancy: "",
  defect: "",
  priority: "",
  spec: "",
  comment: "",
  source: "",
  photoData: "",
  cost: "",
  costMissing: true,
});

const TABLE_COLUMNS: { key: keyof ItemLine | "orderType"; label: string }[] = [
  { key: "photo", label: "фото" },
  { key: "wbArticle", label: "Артикул ВБ/Продавца" },
  { key: "subject", label: "предмет" },
  { key: "color", label: "цвет" },
  { key: "qty", label: "Кол-во товара" },
  { key: "cost", label: "Себестоимость" },
  { key: "orderType", label: "Источник" },
  { key: "status", label: "статус заказа" },
  { key: "discrepancy", label: "расхождение шт/%" },
  { key: "defect", label: "брак шт/%" },
  { key: "priority", label: "приоритет" },
  { key: "spec", label: "ТЗ" },
  { key: "comment", label: "комментарии" },
];

const LETTER_SIZE_ORDER: Array<[string, number]> = [
  ["XXXL", 8], ["XXL", 7], ["XXS", 1],
  ["6XL", 11], ["5XL", 10], ["4XL", 9], ["3XL", 8], ["2XL", 7],
  ["XL", 6], ["XS", 2], ["S", 3], ["M", 4], ["L", 5],
];

const sizeRank = (techSize: string): [number, number] => {
  const raw = techSize.trim().toUpperCase().replace(/\s+/g, "");
  if (!raw || raw === "—" || raw === "-") return [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const [head, tail = ""] = raw.split(/[/(]/);
  const letter = LETTER_SIZE_ORDER.find(([token]) => head === token || head.startsWith(token));
  const tailNumber = Number.parseFloat(tail.replace(",", "."));
  if (letter) return [letter[1], Number.isFinite(tailNumber) ? tailNumber : 0];
  const number = Number.parseFloat(head.replace(",", "."));
  if (Number.isFinite(number)) return [1000 + number, 0];
  return [Number.POSITIVE_INFINITY, 0];
};

const compareSizes = (left: string, right: string) => {
  const [leftRank, leftTie] = sizeRank(left);
  const [rightRank, rightTie] = sizeRank(right);
  if (leftRank !== rightRank) return leftRank < rightRank ? -1 : 1;
  if (leftTie !== rightTie) return leftTie < rightTie ? -1 : 1;
  return left.localeCompare(right, "ru");
};

type SizeRow = { spec: string; barcode: string; size: string; qty: string; discrepancy: string; defect: string; comment: string; rowKey: string };

type ProductRow = { id: string; storeId: string; line: ItemLine; sizes: SizeRow[] };

type CatalogIndex = {
  nmIds: Set<string>;
  vendorCodes: Set<string>;
  barcodes: Set<string>;
  subjectByNm: Map<string, string>;
  subjectByVendor: Map<string, string>;
  subjectByBarcode: Map<string, string>;
  costByNm: Map<string, string>;
  costByVendor: Map<string, string>;
  costByBarcode: Map<string, string>;
};

const emptyCatalog = (): CatalogIndex => ({
  nmIds: new Set(),
  vendorCodes: new Set(),
  barcodes: new Set(),
  subjectByNm: new Map(),
  subjectByVendor: new Map(),
  subjectByBarcode: new Map(),
  costByNm: new Map(),
  costByVendor: new Map(),
  costByBarcode: new Map(),
});

const costText = (value: number | null | undefined) => (
  value == null || !Number.isFinite(value) ? "" : String(value)
);

const addCatalogProduct = (catalog: CatalogIndex, product: Product) => {
  const subject = product.category?.trim() ?? "";
  const cost = costText(product.cost_price);
  if (product.nm_id != null) {
    catalog.nmIds.add(String(product.nm_id));
    if (subject) catalog.subjectByNm.set(String(product.nm_id), subject);
    if (cost) catalog.costByNm.set(String(product.nm_id), cost);
  }
  const vendorCode = product.vendor_code?.trim().toLowerCase();
  if (vendorCode) {
    catalog.vendorCodes.add(vendorCode);
    if (subject) catalog.subjectByVendor.set(vendorCode, subject);
    if (cost) catalog.costByVendor.set(vendorCode, cost);
  }
  const rememberBarcode = (barcode: string) => {
    const value = barcode.trim();
    if (!value) return;
    catalog.barcodes.add(value);
    if (subject) catalog.subjectByBarcode.set(value, subject);
    if (cost) catalog.costByBarcode.set(value, cost);
  };
  (product.barcodes ?? []).forEach(rememberBarcode);
  const sizes = Array.isArray(product.sizes) ? product.sizes as Array<{ skus?: string[] }> : [];
  sizes.forEach((size) => {
    (size.skus ?? []).forEach(rememberBarcode);
  });
};

const rowHasOrder = (row: ProductRow) => Boolean(
  row.line.wbArticle.trim()
  || row.line.sellerArticle.trim()
  || row.line.barcode.trim()
  || row.sizes.some((size) => size.barcode.trim()),
);

const catalogHasOrder = (catalog: CatalogIndex, row: ProductRow) => {
  const wbArticle = row.line.wbArticle.trim();
  const sellerArticle = row.line.sellerArticle.trim().toLowerCase();
  if (wbArticle && catalog.nmIds.has(wbArticle)) return true;
  if (sellerArticle && catalog.vendorCodes.has(sellerArticle)) return true;
  return [row.line.barcode, ...row.sizes.map((size) => size.barcode)]
    .map((barcode) => barcode.trim())
    .some((barcode) => barcode && catalog.barcodes.has(barcode));
};

const catalogCost = (catalog: CatalogIndex, row: ProductRow) => {
  const wbArticle = row.line.wbArticle.trim();
  if (wbArticle && catalog.costByNm.has(wbArticle)) return catalog.costByNm.get(wbArticle) ?? "";
  const sellerArticle = row.line.sellerArticle.trim().toLowerCase();
  if (sellerArticle && catalog.costByVendor.has(sellerArticle)) return catalog.costByVendor.get(sellerArticle) ?? "";
  const barcode = [row.line.barcode, ...row.sizes.map((size) => size.barcode)]
    .map((value) => value.trim())
    .find((value) => value && catalog.costByBarcode.has(value));
  return barcode ? catalog.costByBarcode.get(barcode) ?? "" : "";
};

const groupDigits = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");

const formatMoney = (value: number) => {
  if (!Number.isFinite(value)) return "—";
  const rounded = Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  const negative = rounded.startsWith("-");
  const body = negative ? rounded.slice(1) : rounded;
  const [whole, fraction] = body.split(".");
  const text = fraction == null ? groupDigits(whole) : `${groupDigits(whole)}.${fraction}`;
  return negative ? `-${text}` : text;
};

const formatCountText = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return "—";
  const number = Number(trimmed.replace(",", "."));
  return Number.isFinite(number) ? formatMoney(number) : trimmed;
};

const parseCount = (value: string) => {
  const match = value.trim().replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) || 0 : 0;
};

const formatShare = (count: number, qty: number) => {
  if (!count) return "—";
  if (!qty) return `${formatMoney(count)}/—`;
  return `${formatMoney(count)}/${formatMoney((count / qty) * 100)}%`;
};

const catalogSubject = (catalog: CatalogIndex, row: ProductRow) => {
  if (!catalog.subjectByNm || !catalog.subjectByVendor || !catalog.subjectByBarcode) return "";
  const wbArticle = row.line.wbArticle.trim();
  if (wbArticle && catalog.subjectByNm.has(wbArticle)) return catalog.subjectByNm.get(wbArticle) ?? "";
  const sellerArticle = row.line.sellerArticle.trim().toLowerCase();
  if (sellerArticle && catalog.subjectByVendor.has(sellerArticle)) return catalog.subjectByVendor.get(sellerArticle) ?? "";
  const barcode = [row.line.barcode, ...row.sizes.map((size) => size.barcode)]
    .map((value) => value.trim())
    .find((value) => value && catalog.subjectByBarcode.has(value));
  return barcode ? catalog.subjectByBarcode.get(barcode) ?? "" : "";
};

const parseLines = (value: string): ItemLine[] => {
  try {
    const parsed = JSON.parse(value) as Array<Record<string, unknown>>;
    if (Array.isArray(parsed)) {
      return parsed.map((item) => ({
        photo: String(item.photo ?? ""),
        wbArticle: String(item.wb_article ?? ""),
        sellerArticle: String(item.article ?? ""),
        subject: String(item.subject ?? ""),
        color: String(item.color ?? ""),
        qty: item.qty == null || item.qty === "" ? "" : String(item.qty),
        size: String(item.size ?? ""),
        barcode: String(item.barcode ?? ""),
        status: String(item.order_status ?? ""),
        discrepancy: String(item.discrepancy ?? ""),
        defect: String(item.defect ?? ""),
        priority: String(item.priority ?? ""),
        spec: String(item.spec ?? ""),
        comment: String(item.notes ?? ""),
        source: item.source === "new" ? "new" : item.source === "catalog" ? "catalog" : "",
        photoData: String(item.photo ?? ""),
        cost: item.cost == null || item.cost === "" ? "" : String(item.cost),
        costMissing: item.cost === undefined,
      })).filter((line) => line.wbArticle || line.sellerArticle || line.subject || line.barcode || line.photo || line.source === "new");
    }
  } catch {
    // Старые строки черновика.
  }
  return value.split("\n").filter((line) => line.trim()).map((line) => {
    const [barcode = "", , qty = "", article = ""] = line.split(";").map((part) => part.trim());
    return { ...emptyLine(), wbArticle: barcode, barcode, qty, sellerArticle: article };
  }).filter((line) => line.wbArticle || line.sellerArticle || line.subject || line.barcode || line.photo);
};

const groupProductRows = (storeDrafts: RequestStoreDraft[]): ProductRow[] => {
  const groups = new Map<string, ProductRow>();
  const order: string[] = [];
  storeDrafts.forEach((draft) => {
    parseLines(draft.itemsText).forEach((line, index) => {
      const identity = line.source === "new"
        ? `new|${line.sellerArticle}`
        : [line.wbArticle, line.sellerArticle, line.color].filter(Boolean).join("|");
      const id = identity ? `${draft.storeId}:${identity}` : `${draft.storeId}:${index}`;
      const sizeRow = { spec: line.spec, barcode: line.barcode, size: line.size, qty: line.qty, discrepancy: line.discrepancy, defect: line.defect, comment: line.comment, rowKey: `${id}-${index}` };
      const existing = groups.get(id);
      if (!existing) {
        groups.set(id, { id, storeId: draft.storeId, line: { ...line }, sizes: [sizeRow] });
        order.push(id);
        return;
      }
      existing.sizes.push(sizeRow);
      if (!existing.line.comment && line.comment) existing.line.comment = line.comment;
      if (!existing.line.priority && line.priority) existing.line.priority = line.priority;
      if (!existing.line.defect && line.defect) existing.line.defect = line.defect;
      if (existing.line.costMissing && !line.costMissing) {
        existing.line.cost = line.cost;
        existing.line.costMissing = false;
      } else if (!existing.line.cost && line.cost) {
        existing.line.cost = line.cost;
      }
      const total = existing.sizes.reduce((sum, size) => sum + (Number(size.qty) || 0), 0);
      if (total) existing.line.qty = String(total);
    });
  });
  return order.map((id) => {
    const row = groups.get(id)!;
    row.sizes.sort((left, right) => compareSizes(left.size, right.size) || left.barcode.localeCompare(right.barcode, "ru"));
    return row;
  });
};

export function RequestWindowVariants({
  title,
  requestId,
  requestUuid,
  workshopOrderNumber,
  serviceTypeLabel,
  serviceType,
  storeDrafts,
  stores,
  saving,
  canSubmit,
  submitLabel,
  incoming = false,
  canDecide = false,
  onClose,
  onSave,
  onSubmit,
  onArchive,
  onAccept,
  onReject,
  onStoreDraftsChange,
}: {
  title: string;
  requestId: string;
  requestUuid?: string;
  workshopOrderNumber?: string;
  serviceTypeLabel?: string;
  serviceType?: "production" | "fulfillment" | "transport" | null;
  storeDrafts: RequestStoreDraft[];
  stores: Store[];
  saving: boolean;
  canSubmit: boolean;
  submitLabel: string;
  incoming?: boolean;
  canDecide?: boolean;
  onClose: () => void;
  onSave: () => void;
  onSubmit: () => void;
  onArchive: () => void;
  onAccept?: () => void;
  onReject?: () => void;
  onStoreDraftsChange: (drafts: RequestStoreDraft[]) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [editingSpecId, setEditingSpecId] = useState<string | null>(null);
  const [specDraft, setSpecDraft] = useState("");
  const [specEditHeight, setSpecEditHeight] = useState(0);
  const [specScrollPad, setSpecScrollPad] = useState(0);
  const [specLock, setSpecLock] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [specEditNonce, setSpecEditNonce] = useState(0);
  const [clearAskId, setClearAskId] = useState<string | null>(null);
  const [costSplit, setCostSplit] = useState<{ l: number; r: number }>({ l: 0, r: 0 });
  const [costEditId, setCostEditId] = useState<string | null>(null);
  const [costEditValue, setCostEditValue] = useState("");
  const [costConfirm, setCostConfirm] = useState<{ rowId: string; value: string } | null>(null);
  const [costClearId, setCostClearId] = useState<string | null>(null);
  const [priorityWidth, setPriorityWidth] = useState(0);
  const [priorityOpenId, setPriorityOpenId] = useState<string | null>(null);
  const [priorityConfirm, setPriorityConfirm] = useState<{ rowId: string; value: string } | null>(null);
  const [priorityClearId, setPriorityClearId] = useState<string | null>(null);
  const costEditRef = useRef<HTMLInputElement>(null);
  const showPriority = serviceType === "production";
  const visibleColumns = TABLE_COLUMNS.filter((column) => column.key !== "priority" || showPriority);
  const specDraftRef = useRef("");
  const costTableRef = useRef<HTMLTableElement>(null);
  const requestScrollRef = useRef<HTMLDivElement>(null);
  const specBlockRef = useRef<HTMLDivElement>(null);
  const specEditorRef = useRef<HTMLDivElement>(null);
  const rows = groupProductRows(storeDrafts);
  const storeIdsKey = [...new Set(storeDrafts.map((draft) => draft.storeId).filter(Boolean))].sort().join(",");
  const [catalogByStore, setCatalogByStore] = useState<Record<string, CatalogIndex>>({});
  const [catalogReady, setCatalogReady] = useState(false);
  useEffect(() => {
    const storeIds = storeIdsKey ? storeIdsKey.split(",") : [];
    let cancelled = false;
    if (storeIds.length === 0) {
      setCatalogByStore({});
      setCatalogReady(true);
      return;
    }
    setCatalogReady(false);
    void Promise.all(storeIds.map(async (storeId) => [storeId, await fetchProducts(storeId)] as const))
      .then((entries) => {
        if (cancelled) return;
        const next: Record<string, CatalogIndex> = {};
        entries.forEach(([storeId, products]) => {
          const catalog = emptyCatalog();
          products.forEach((product) => addCatalogProduct(catalog, product));
          next[storeId] = catalog;
        });
        setCatalogByStore(next);
        setCatalogReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setCatalogByStore({});
        setCatalogReady(false);
      });
    return () => { cancelled = true; };
  }, [storeIdsKey]);
  useLayoutEffect(() => {
    const table = costTableRef.current;
    if (!table) return;
    const read = () => {
      const next = { l: 0, r: 0 };
      const nodes = Array.from(table.querySelectorAll<HTMLElement>("[data-split]")).filter((el) => !el.closest("tfoot"));
      const widths = nodes.map((el) => el.style.width);
      nodes.forEach((el) => { el.style.width = "auto"; });
      nodes.forEach((el) => {
        const side = el.dataset.side === "r" ? "r" : "l";
        next[side] = Math.max(next[side], el.scrollWidth + el.offsetWidth - el.clientWidth);
      });
      nodes.forEach((el, index) => { el.style.width = widths[index]; });
      setCostSplit((prev) => (prev.l === next.l && prev.r === next.r ? prev : next));
    };
    read();
    let cancelled = false;
    void document.fonts?.ready.then(() => { if (!cancelled) read(); });
    return () => { cancelled = true; };
  }, [rows, costEditId, costEditValue, catalogReady, incoming]);
  useLayoutEffect(() => {
    const table = costTableRef.current;
    if (!table || !showPriority) return;
    const read = () => {
      let next = 0;
      const nodes = Array.from(table.querySelectorAll<HTMLElement>("[data-priority]")).filter((el) => !el.closest("tfoot"));
      const widths = nodes.map((el) => el.style.width);
      nodes.forEach((el) => { el.style.width = "auto"; });
      nodes.forEach((el) => {
        next = Math.max(next, el.scrollWidth + el.offsetWidth - el.clientWidth);
      });
      nodes.forEach((el, index) => { el.style.width = widths[index]; });
      setPriorityWidth((prev) => (prev === next ? prev : next));
    };
    read();
    let cancelled = false;
    void document.fonts?.ready.then(() => { if (!cancelled) read(); });
    return () => { cancelled = true; };
  }, [rows, showPriority, priorityOpenId, catalogReady, incoming]);
  useEffect(() => {
    if (incoming || !showPriority) return;
    const max = rows.length;
    const stale = rows.filter((row) => {
      const value = Number(rowPriority(row));
      return rowPriority(row) !== "" && (!Number.isInteger(value) || value < 1 || value > max);
    });
    if (!stale.length) return;
    const staleIds = new Set(stale.map((row) => row.id));
    onStoreDraftsChange(storeDrafts.map((draft) => {
      let items: ServiceRequestItemDraft[] = [];
      try {
        const parsed = JSON.parse(draft.itemsText) as ServiceRequestItemDraft[];
        if (!Array.isArray(parsed)) return draft;
        items = parsed;
      } catch {
        return draft;
      }
      return {
        ...draft,
        itemsText: JSON.stringify(items.map((item) => {
          const row = stale.find((entry) => entry.storeId === draft.storeId && sameProductItem(entry, item));
          return row && staleIds.has(row.id) ? { ...item, priority: "" } : item;
        })),
      };
    }));
  }, [rows, incoming, showPriority]);
  useEffect(() => {
    if (!priorityOpenId) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-priority-picker]")) return;
      setPriorityOpenId(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [priorityOpenId]);
  const orderTypeLabel = (row: ProductRow) => {
    if (row.line.source === "new") return "Новый";
    if (row.line.source === "catalog") return "Каталог";
    if (!rowHasOrder(row) || !catalogReady) return "—";
    return catalogHasOrder(catalogByStore[row.storeId] ?? emptyCatalog(), row) ? "Каталог" : "Новый";
  };
  const rowCostText = (row: ProductRow) => (row.line.costMissing ? "" : row.line.cost.trim());
  const finishCostEdit = (row: ProductRow, raw: string) => {
    if (incoming) return;
    const stored = rowCostText(row);
    const normalized = raw.trim().replace(",", ".");
    if (normalized !== "" && (!Number.isFinite(Number(normalized)) || Number(normalized) < 0)) {
      setCostEditId(null);
      setCostEditValue("");
      return;
    }
    const nextValue = normalized === "" ? "" : String(Number(normalized));
    if (nextValue === stored) {
      setCostEditId(null);
      setCostEditValue("");
      return;
    }
    if (!stored) {
      saveCost(row, nextValue);
      setCostEditId(null);
      setCostEditValue("");
      return;
    }
    setCostConfirm({ rowId: row.id, value: nextValue });
  };
  const rowDiscrepancy = (row: ProductRow) => row.sizes.reduce((sum, size) => sum + parseCount(size.discrepancy), 0);
  const rowDefect = (row: ProductRow) => {
    const fromSizes = row.sizes.reduce((sum, size) => sum + parseCount(size.defect), 0);
    return fromSizes || parseCount(row.line.defect);
  };
  const rowHasSpec = (row: ProductRow) => Boolean((row.line.spec || row.sizes.map((item) => item.spec).find(Boolean) || "").trim());
  const rowHasComment = (row: ProductRow) => Boolean((row.line.comment || row.sizes.map((item) => item.comment).find(Boolean) || "").trim());
  const rowPriority = (row: ProductRow) => row.line.priority.trim();
  const sameProductItem = (row: ProductRow, item: ServiceRequestItemDraft) => {
    const barcodes = new Set(row.sizes.map((size) => size.barcode.trim()).filter(Boolean));
    const identity = [row.line.wbArticle, row.line.sellerArticle, row.line.color].filter(Boolean).join("|");
    const itemIdentity = [item.wb_article, item.article, item.color].map((value) => String(value ?? "").trim()).filter(Boolean).join("|");
    return row.line.source === "new"
      ? item.source === "new" && (item.article ?? "").trim() === row.line.sellerArticle.trim()
      : item.source !== "new" && ((identity && itemIdentity === identity) || Boolean(item.barcode && barcodes.has(item.barcode)));
  };
  const savePriority = (row: ProductRow, value: string) => {
    if (incoming || !showPriority) return;
    onStoreDraftsChange(storeDrafts.map((draft) => {
      if (draft.storeId !== row.storeId) return draft;
      let items: ServiceRequestItemDraft[] = [];
      try {
        const parsed = JSON.parse(draft.itemsText) as ServiceRequestItemDraft[];
        if (!Array.isArray(parsed)) return draft;
        items = parsed;
      } catch {
        return draft;
      }
      return {
        ...draft,
        itemsText: JSON.stringify(items.map((item) => sameProductItem(row, item) ? { ...item, priority: value } : item)),
      };
    }));
  };
  const choosePriority = (row: ProductRow, value: string) => {
    if (incoming || !showPriority) return;
    const stored = rowPriority(row);
    setPriorityOpenId(null);
    if (value === stored) return;
    if (!stored) {
      if (value) savePriority(row, value);
      return;
    }
    setPriorityConfirm({ rowId: row.id, value });
  };
  const saveCost = (row: ProductRow, raw: string) => {
    if (incoming) return;
    const normalized = raw.trim().replace(",", ".");
    const nextCost = normalized === "" ? null : Number(normalized);
    if (nextCost != null && (!Number.isFinite(nextCost) || nextCost < 0)) return;
    const barcodes = new Set(row.sizes.map((size) => size.barcode.trim()).filter(Boolean));
    const identity = [row.line.wbArticle, row.line.sellerArticle, row.line.color].filter(Boolean).join("|");
    onStoreDraftsChange(storeDrafts.map((draft) => {
      if (draft.storeId !== row.storeId) return draft;
      let items: ServiceRequestItemDraft[] = [];
      try {
        const parsed = JSON.parse(draft.itemsText) as ServiceRequestItemDraft[];
        if (!Array.isArray(parsed)) return draft;
        items = parsed;
      } catch {
        return draft;
      }
      return {
        ...draft,
        itemsText: JSON.stringify(items.map((item) => {
          const itemIdentity = [item.wb_article, item.article, item.color].map((value) => String(value ?? "").trim()).filter(Boolean).join("|");
          const sameRow = row.line.source === "new"
            ? item.source === "new" && (item.article ?? "").trim() === row.line.sellerArticle.trim()
            : item.source !== "new" && ((identity && itemIdentity === identity) || Boolean(item.barcode && barcodes.has(item.barcode)));
          return sameRow ? { ...item, cost: nextCost } : item;
        })),
      };
    }));
  };
  useLayoutEffect(() => {
    if (!editingSpecId) return;
    const editor = specEditorRef.current;
    const block = specBlockRef.current;
    const scroller = requestScrollRef.current;
    if (editor && editor.dataset.ready !== String(specEditNonce)) {
      editor.textContent = specDraftRef.current;
      editor.dataset.ready = String(specEditNonce);
      editor.focus();
    } else if (editor && !readSpecEditor(editor) && specDraftRef.current) {
      editor.textContent = specDraftRef.current;
    }
    if (!block || !scroller) return;
    const blockBottom = block.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const baseHeight = scroller.scrollHeight - specScrollPad;
    const nextPad = Math.max(0, Math.ceil(blockBottom + 16 - baseHeight));
    if (nextPad !== specScrollPad) setSpecScrollPad(nextPad);
  }, [editingSpecId, specDraft, specEditHeight, specEditNonce, specScrollPad]);
  const subjectLabel = (row: ProductRow) => {
    if (row.line.source === "new") return row.line.subject || "—";
    const fromCatalog = catalogReady ? catalogSubject(catalogByStore[row.storeId] ?? emptyCatalog(), row) : "";
    return fromCatalog || row.line.subject || "—";
  };
  const totalQty = rows.reduce((sum, row) => sum + (Number(row.line.qty) || 0), 0);
  const totalSubjects = new Set(rows.map((row) => subjectLabel(row)).filter((value) => value && value !== "—")).size;
  const totalCost = rows.reduce((sum, row) => {
    const costText = rowCostText(row);
    const cost = Number(costText.replace(",", "."));
    const qty = Number(row.line.qty);
    if (!costText.trim() || !Number.isFinite(cost) || !Number.isFinite(qty)) return sum;
    return sum + qty * cost;
  }, 0);
  const totalDiscrepancy = rows.reduce((sum, row) => sum + rowDiscrepancy(row), 0);
  const totalDefect = rows.reduce((sum, row) => sum + rowDefect(row), 0);
  const totalSpec = rows.filter((row) => rowHasSpec(row)).length;
  const totalComment = rows.filter((row) => rowHasComment(row)).length;
  const hasCostTotal = rows.some((row) => rowCostText(row).trim());
  const saveSpec = (row: ProductRow, text: string) => {
    if (incoming) return;
    const barcodes = new Set(row.sizes.map((size) => size.barcode.trim()).filter(Boolean));
    const identity = [row.line.wbArticle, row.line.sellerArticle, row.line.color].filter(Boolean).join("|");
    onStoreDraftsChange(storeDrafts.map((draft) => {
      if (draft.storeId !== row.storeId) return draft;
      let items: ServiceRequestItemDraft[] = [];
      try {
        const parsed = JSON.parse(draft.itemsText) as ServiceRequestItemDraft[];
        if (!Array.isArray(parsed)) return draft;
        items = parsed;
      } catch {
        return draft;
      }
      return {
        ...draft,
        itemsText: JSON.stringify(items.map((item) => {
          const itemIdentity = [item.wb_article, item.article, item.color].map((value) => String(value ?? "").trim()).filter(Boolean).join("|");
          const sameRow = row.line.source === "new"
            ? item.source === "new" && (item.article ?? "").trim() === row.line.sellerArticle.trim()
            : item.source !== "new" && ((identity && itemIdentity === identity) || Boolean(item.barcode && barcodes.has(item.barcode)));
          return sameRow ? { ...item, spec: text } : item;
        })),
      };
    }));
    setEditingSpecId(null);
    setSpecDraft("");
    specDraftRef.current = "";
    setSpecEditHeight(0);
    setSpecScrollPad(0);
    setSpecLock(null);
  };
  const readSpecEditor = (node: HTMLElement) => {
    const text = node.innerText.replace(/\u00a0/g, " ");
    return text.endsWith("\n") ? text.slice(0, -1) : text;
  };
  const specTextToSave = () => {
    const editor = specEditorRef.current;
    if (!editor) return specDraft;
    const text = readSpecEditor(editor);
    return text || specDraftRef.current || specDraft;
  };
  const removeRow = (row: ProductRow) => {
    if (incoming) return;
    const barcodes = new Set(row.sizes.map((size) => size.barcode.trim()).filter(Boolean));
    const identity = [row.line.wbArticle, row.line.sellerArticle, row.line.color].filter(Boolean).join("|");
    onStoreDraftsChange(storeDrafts.map((draft) => {
      if (draft.storeId !== row.storeId) return draft;
      let items: ServiceRequestItemDraft[] = [];
      try {
        const parsed = JSON.parse(draft.itemsText) as ServiceRequestItemDraft[];
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
      const next = items.filter((item) => {
        if (row.line.source === "new") {
          if (item.source === "new" && (item.article ?? "").trim() === row.line.sellerArticle.trim()) return false;
        } else {
          const itemIdentity = [item.wb_article, item.article, item.color].map((value) => String(value ?? "").trim()).filter(Boolean).join("|");
          if (item.source !== "new" && identity && itemIdentity === identity) return false;
          if (item.source !== "new" && item.barcode && barcodes.has(item.barcode)) return false;
        }
        return Boolean(item.barcode || item.name || item.article || item.wb_article || item.photo || item.source === "new" || item.subject);
      });
      return { ...draft, itemsText: JSON.stringify(next) };
    }));
    setSelectedIds((current) => current.filter((id) => id !== row.id));
    setExpandedIds((current) => {
      const next = new Set(current);
      next.delete(row.id);
      return next;
    });
  };
  const allSelected = rows.length > 0 && rows.every((row) => selectedIds.includes(row.id));
  const toggleExpanded = (id: string) => setExpandedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="flex shrink-0 items-center gap-4 border-b border-slate-100 px-6 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <p className="truncate text-lg font-semibold text-slate-800">
              {title || "Заявка"}
            </p>
            <p className="shrink-0 text-sm text-slate-400">Заказ №<span className="font-bold">{workshopOrderNumber?.trim() || "—"}</span></p>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-medium text-slate-800">
            <span>ID заявки: {requestId}</span>
            {serviceTypeLabel ? (
              <>
                <span>(Тип услуги)</span>
                <span className="inline-flex rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                  {serviceTypeLabel}
                </span>
              </>
            ) : null}
          </p>
        </div>
        <button type="button" onClick={onClose} className="elestet-btn">Закрыть</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50 p-4">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-soft">
          <div ref={requestScrollRef} className="min-h-0 flex-1 overflow-auto" style={{ paddingBottom: specScrollPad || undefined }}>
            <table ref={costTableRef} className="min-w-full w-max text-sm">
              <thead className="sticky top-0 z-20 bg-slate-50">
                <tr className="border-b border-slate-100 bg-slate-50">
                  <th className="w-8 bg-slate-50 px-3 py-2.5" />
                  {!incoming && (
                    <th className="w-9 bg-slate-50 px-3 py-2.5">
                      <input type="checkbox" aria-label="Выбрать все строки" checked={allSelected} onChange={(event) => setSelectedIds(event.target.checked ? rows.map((row) => row.id) : [])} className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-0" />
                    </th>
                  )}
                  {visibleColumns.map((column) => (
                    <th key={column.key} className={`relative bg-slate-50 px-4 py-2.5 text-left text-xs font-medium text-slate-500 ${column.key === "qty" ? "" : "whitespace-nowrap"}`}>
                      {column.key === "cost" ? (
                        <div className="flex flex-col items-center gap-1">
                          <span>Себестоимость</span>
                          <span className="flex max-w-full items-center overflow-hidden rounded border border-slate-200 font-medium">
                            <span className="px-1.5 py-0.5">За единицу</span>
                            <span className="border-l border-slate-200 px-1.5 py-0.5">Сумма</span>
                          </span>
                          <span className="pointer-events-none absolute opacity-0">
                            <span data-split="cost" data-side="l" className="box-border px-1.5 py-0.5 text-xs tabular-nums">000</span>
                            <span data-split="cost" data-side="r" className="box-border px-1.5 py-0.5 text-xs tabular-nums">000</span>
                          </span>
                        </div>
                      ) : column.key === "qty" ? (
                        <span className="inline-block leading-tight">
                          Кол-во
                          <br />
                          товара
                        </span>
                      ) : column.label}
                    </th>
                  ))}
                  {!incoming && <th className="w-12 bg-slate-50 px-3 py-2.5" />}
                </tr>
              </thead>
              {rows.map((row) => {
                const isExpanded = expandedIds.has(row.id);
                return (
                  <tbody key={row.id} className="divide-y divide-slate-50">
                    <tr className="cursor-pointer align-middle transition-colors duration-150 hover:bg-slate-50" onClick={() => toggleExpanded(row.id)}>
                      <td className="px-3 py-3 text-slate-400">
                        <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="2.5">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </td>
                      {!incoming && (
                        <td className="px-3 py-3" onClick={(event) => event.stopPropagation()}>
                          <input type="checkbox" aria-label="Выбрать строку" checked={selectedIds.includes(row.id)} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id))} className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-0" />
                        </td>
                      )}
                      {visibleColumns.map((column) => (
                        <td key={column.key} className={column.key === "photo" ? "whitespace-nowrap px-2 py-2" : column.key === "wbArticle" ? "whitespace-nowrap px-4 py-3" : column.key === "subject" ? "whitespace-nowrap px-4 py-3 font-medium text-slate-800" : "whitespace-nowrap px-4 py-3 text-xs text-slate-500"}>
                          {column.key === "photo"
                            ? <PhotoThumb url={row.line.photo || null} previewZIndex={130} />
                            : column.key === "wbArticle"
                              ? (
                                <div className="leading-tight">
                                  <div className="font-mono text-xs text-blue-500">{row.line.wbArticle || "—"}</div>
                                  <div className="mt-0.5 text-xs text-slate-600">{row.line.sellerArticle || "—"}</div>
                                </div>
                              )
                            : column.key === "qty"
                              ? formatCountText(row.line.qty)
                            : column.key === "orderType"
                              ? orderTypeLabel(row)
                            : column.key === "subject"
                              ? subjectLabel(row)
                            : column.key === "cost"
                              ? (() => {
                                const stored = rowCostText(row);
                                const qty = Number(row.line.qty);
                                const costNumber = Number(stored.replace(",", "."));
                                const unit = stored && Number.isFinite(costNumber) ? formatMoney(costNumber) : "";
                                const sum = stored && Number.isFinite(costNumber) && Number.isFinite(qty)
                                  ? formatMoney(qty * costNumber)
                                  : "";
                                const sideStyle = (side: "l" | "r") => (costSplit[side] > 0 ? { width: costSplit[side] } : undefined);
                                const editing = !incoming && costEditId === row.id;
                                const crossActive = editing ? Boolean(stored || costEditValue) : Boolean(stored);
                                return (
                                  <div className="flex items-center justify-center gap-1" onClick={(event) => event.stopPropagation()}>
                                    <span className="relative mx-auto flex w-max shrink-0 items-stretch">
                                      <span className={`flex w-max shrink-0 items-stretch rounded border border-slate-200 align-middle tabular-nums ${editing ? "invisible" : ""}`}>
                                        <span data-split="cost" data-side="l" className="box-border flex min-h-[1.375rem] shrink-0 items-center justify-center whitespace-nowrap px-1.5 py-0.5 text-center leading-4" style={sideStyle("l")}>{unit}</span>
                                        <span data-split="cost" data-side="r" className="box-border flex min-h-[1.375rem] shrink-0 items-center justify-center whitespace-nowrap border-l border-slate-200 px-1.5 py-0.5 text-center leading-4" style={sideStyle("r")}>{sum}</span>
                                      </span>
                                      {editing && (
                                        <input
                                          ref={costEditRef}
                                          type="text"
                                          inputMode="numeric"
                                          pattern="[0-9]*"
                                          aria-label="Себестоимость"
                                          disabled={saving}
                                          value={costEditValue}
                                          autoFocus
                                          onChange={(event) => setCostEditValue(event.target.value.replace(/\D/g, ""))}
                                          onBlur={(event) => finishCostEdit(row, event.target.value)}
                                          onKeyDown={(event) => {
                                            if (event.key === "Enter") event.currentTarget.blur();
                                          }}
                                          className="absolute inset-0 box-border min-h-[1.375rem] rounded border border-slate-200 bg-white px-1.5 py-0.5 text-center text-xs tabular-nums text-slate-700 outline-none"
                                        />
                                      )}
                                    </span>
                                    {!incoming && (
                                      <button
                                        type="button"
                                        title={editing ? "Вернуть прежнее значение" : "Очистить себестоимость"}
                                        aria-label={editing ? "Вернуть прежнее значение" : "Очистить себестоимость"}
                                        disabled={saving || !crossActive}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => {
                                          if (editing) {
                                            setCostEditId(null);
                                            setCostEditValue("");
                                            return;
                                          }
                                          if (stored) setCostClearId(row.id);
                                        }}
                                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${crossActive ? "text-rose-500 hover:bg-rose-50 hover:text-rose-600" : "cursor-not-allowed text-slate-300"} disabled:opacity-50`}
                                      >
                                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                          <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                                        </svg>
                                      </button>
                                    )}
                                    {!incoming && !editing && (
                                      <button
                                        type="button"
                                        title="Себестоимость"
                                        aria-label="Ввести себестоимость"
                                        disabled={saving}
                                        onClick={() => {
                                          setCostEditId(row.id);
                                          setCostEditValue(stored);
                                        }}
                                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-50"
                                      >
                                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9">
                                          <path d="M4 20h4l10-10-4-4L4 16v4z" />
                                          <path d="M12 6l4 4" />
                                        </svg>
                                      </button>
                                    )}
                                    {!incoming && editing && (
                                      <button
                                        type="button"
                                        title="Сохранить себестоимость"
                                        aria-label="Сохранить себестоимость"
                                        disabled={saving}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => finishCostEdit(row, costEditValue)}
                                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-50"
                                      >
                                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                          <path d="M5 12l5 5 9-9" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                      </button>
                                    )}
                                  </div>
                                );
                              })()
                            : column.key === "discrepancy"
                              ? formatShare(rowDiscrepancy(row), Number(row.line.qty) || 0)
                            : column.key === "defect"
                              ? formatShare(rowDefect(row), Number(row.line.qty) || 0)
                            : column.key === "priority"
                              ? (() => {
                                const stored = rowPriority(row);
                                const open = priorityOpenId === row.id;
                                const crossActive = Boolean(stored) && !open;
                                return (
                                  <div className="relative flex items-center justify-center gap-1" data-priority-picker="" onClick={(event) => event.stopPropagation()}>
                                    <span className="relative mx-auto flex w-max shrink-0 items-stretch">
                                      <button
                                        type="button"
                                        data-priority=""
                                        disabled={incoming || saving}
                                        onClick={() => { if (!incoming) setPriorityOpenId(open ? null : row.id); }}
                                        className={`box-border flex min-h-[1.375rem] shrink-0 items-center justify-center whitespace-nowrap rounded border border-slate-200 px-1.5 py-0.5 text-center text-xs leading-4 tabular-nums ${incoming ? "cursor-default" : "hover:border-blue-300"}`}
                                        style={priorityWidth ? { width: priorityWidth } : undefined}
                                      >
                                        {stored}
                                      </button>
                                      <span className="pointer-events-none absolute opacity-0">
                                        <span data-priority="" className="box-border px-1.5 py-0.5 text-xs tabular-nums">000</span>
                                      </span>
                                    </span>
                                    {open && !incoming && (
                                      <div className="absolute left-1/2 top-full z-30 mt-1 max-h-48 min-w-full -translate-x-1/2 overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                                        <button type="button" className="block w-full px-3 py-1 text-center text-xs text-slate-600 hover:bg-slate-50" onClick={() => choosePriority(row, "")}>Нет</button>
                                        {Array.from({ length: rows.length }, (_, index) => String(index + 1)).map((value) => (
                                          <button key={value} type="button" className={`block w-full px-3 py-1 text-center text-xs hover:bg-slate-50 ${value === stored ? "font-semibold text-blue-700" : "text-slate-700"}`} onClick={() => choosePriority(row, value)}>{value}</button>
                                        ))}
                                      </div>
                                    )}
                                    {!incoming && (
                                      <button
                                        type="button"
                                        title="Очистить приоритет"
                                        aria-label="Очистить приоритет"
                                        disabled={saving || !crossActive}
                                        onClick={() => { if (crossActive) setPriorityClearId(row.id); }}
                                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${crossActive ? "text-rose-500 hover:bg-rose-50 hover:text-rose-600" : "cursor-not-allowed text-slate-300"} disabled:opacity-50`}
                                      >
                                        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                          <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                                        </svg>
                                      </button>
                                    )}
                                  </div>
                                );
                              })()
                            : column.key === "spec"
                              ? (() => {
                                const hasSpec = rowHasSpec(row);
                                return (
                                  <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${hasSpec ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                      {hasSpec
                                        ? (
                                          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                            <circle cx="12" cy="12" r="9" />
                                            <path d="M8 12l3 3 5-5" strokeLinecap="round" strokeLinejoin="round" />
                                          </svg>
                                        )
                                        : (
                                          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                            <circle cx="12" cy="12" r="9" />
                                            <path d="M15 9l-6 6M9 9l6 6" strokeLinecap="round" />
                                          </svg>
                                        )}
                                    </span>
                                    {hasSpec ? "Есть" : "Нет"}
                                  </span>
                                );
                              })()
                              : (row.line[column.key] || "—")}
                        </td>
                      ))}
                      {!incoming && (
                        <td className="px-3 py-2" onClick={(event) => event.stopPropagation()}>
                          <button
                            type="button"
                            title="Удалить"
                            aria-label="Удалить артикул"
                            disabled={saving}
                            onClick={() => removeRow(row)}
                            className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-300 transition hover:bg-rose-50 hover:text-rose-500 disabled:opacity-50"
                          >
                            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
                              <path d="M9 4h6" /><path d="M5 7h14" />
                              <path d="M8 7v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V7" />
                              <path d="M10 11v4" /><path d="M14 11v4" />
                            </svg>
                          </button>
                        </td>
                      )}
                    </tr>
                    <tr>
                      <td className="p-0" colSpan={visibleColumns.length + (incoming ? 1 : 3)}>
                        <div className="w-0 min-w-full" style={{ display: "grid", gridTemplateRows: isExpanded ? "1fr" : "0fr", transition: "grid-template-rows 220ms ease" }}>
                          <div className={isExpanded && editingSpecId === row.id ? "overflow-visible" : "overflow-hidden"}>
                            <div className="border-t border-slate-100 bg-slate-50/70">
                              <table className="w-full table-auto text-[13px]">
                                <thead className="text-left text-[10px] uppercase tracking-[0.12em] text-slate-400">
                                  <tr>
                                    <th className="w-9 px-3 py-2" />
                                    <th className="w-px whitespace-nowrap px-4 py-2 font-semibold">Баркод</th>
                                    <th className="w-px whitespace-nowrap px-4 py-2 font-semibold">Размер</th>
                                    <th className="w-px whitespace-nowrap px-4 py-2 font-semibold">Кол-во</th>
                                    <th className="w-px whitespace-nowrap px-4 py-2 font-semibold">расхождение шт/%</th>
                                    <th className="w-full px-4 py-2 font-semibold">Техническое задание</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100/80">
                                  {row.sizes.map((sizeRow, sizeIndex) => {
                                    const specText = row.line.spec || row.sizes.map((item) => item.spec).find(Boolean) || "";
                                    return (
                                    <tr key={sizeRow.rowKey} className="align-middle">
                                      <td className="w-9 px-3 py-2" />
                                      <td className="w-px whitespace-nowrap px-4 py-2 font-mono text-xs text-slate-500">{sizeRow.barcode || "—"}</td>
                                      <td className="w-px whitespace-nowrap px-4 py-2">
                                        {sizeRow.size
                                          ? <span className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-600">{sizeRow.size}</span>
                                          : <span className="text-xs text-slate-300">—</span>}
                                      </td>
                                      <td className="w-px whitespace-nowrap px-4 py-2 text-xs text-slate-500">{formatCountText(sizeRow.qty)}</td>
                                      <td className="w-px whitespace-nowrap px-4 py-2 text-xs text-slate-500">{formatShare(parseCount(sizeRow.discrepancy), Number(sizeRow.qty) || 0)}</td>
                                      {sizeIndex === 0 && (
                                        <td rowSpan={row.sizes.length} className="relative h-px w-full overflow-visible px-4 py-2 align-top" style={editingSpecId === row.id && specEditHeight ? { height: specEditHeight } : undefined}>
                                          <div
                                            ref={editingSpecId === row.id ? specBlockRef : undefined}
                                            data-spec-block=""
                                            className={`flex flex-col rounded-xl border border-slate-300 px-3 py-2 text-left ${editingSpecId === row.id ? "absolute z-30 bg-white" : "h-full min-h-full bg-slate-100"}`}
                                            style={editingSpecId === row.id && specLock ? { top: specLock.top, left: specLock.left, width: specLock.width, minHeight: specLock.height } : undefined}
                                          >
                                            {!incoming && (
                                              <div className="mb-1 flex items-center gap-2">
                                                <button
                                                  type="button"
                                                  disabled={saving}
                                                  onClick={(event) => {
                                                    if (editingSpecId === row.id) {
                                                      const editor = specEditorRef.current;
                                                      saveSpec(row, specTextToSave());
                                                      return;
                                                    }
                                                    if (editingSpecId) {
                                                      const current = rows.find((item) => item.id === editingSpecId);
                                                      const editor = specEditorRef.current;
                                                      if (current) saveSpec(current, specTextToSave());
                                                    }
                                                    const cell = event.currentTarget.closest("td");
                                                    const block = event.currentTarget.closest("[data-spec-block]");
                                                    setSpecEditHeight(cell instanceof HTMLElement ? cell.offsetHeight : 0);
                                                    if (block instanceof HTMLElement) {
                                                      setSpecLock({ top: block.offsetTop, left: block.offsetLeft, width: block.offsetWidth, height: block.offsetHeight });
                                                    }
                                                    setEditingSpecId(row.id);
                                                    setSpecDraft(specText);
                                                    specDraftRef.current = specText;
                                                    setSpecEditNonce((current) => current + 1);
                                                  }}
                                                  className="relative inline-flex h-6 shrink-0 items-center justify-center rounded-full bg-blue-100 px-2.5 text-xs font-medium text-blue-700 hover:bg-blue-200 hover:text-blue-800 disabled:opacity-50"
                                                >
                                                  <span className="invisible">Редактировать</span>
                                                  <span className="absolute inset-0 flex items-center justify-center">
                                                    {editingSpecId === row.id ? "Сохранить" : "Редактировать"}
                                                  </span>
                                                </button>
                                                {(() => {
                                                  const currentText = editingSpecId === row.id ? specDraft : specText;
                                                  const canClear = Boolean(currentText.trim());
                                                  return (
                                                    <button
                                                      type="button"
                                                      disabled={saving || !canClear}
                                                      onClick={() => setClearAskId(row.id)}
                                                      className={`inline-flex h-6 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-medium ${canClear ? "bg-blue-100 text-blue-700 hover:bg-blue-200 hover:text-blue-800" : "cursor-not-allowed bg-slate-200 text-slate-400"}`}
                                                    >
                                                      Очистить
                                                    </button>
                                                  );
                                                })()}
                                              </div>
                                            )}
                                            <div
                                              ref={editingSpecId === row.id ? specEditorRef : undefined}
                                              data-spec-text=""
                                              contentEditable={!incoming && editingSpecId === row.id}
                                              suppressContentEditableWarning
                                              onInput={(event) => {
                                                if (editingSpecId === row.id) {
                                                  const text = readSpecEditor(event.currentTarget);
                                                  specDraftRef.current = text;
                                                  setSpecDraft(text);
                                                }
                                              }}
                                              onPaste={(event) => {
                                                if (editingSpecId !== row.id) return;
                                                event.preventDefault();
                                                const text = event.clipboardData.getData("text/plain");
                                                const selection = window.getSelection();
                                                if (!selection || selection.rangeCount === 0) return;
                                                selection.deleteFromDocument();
                                                selection.getRangeAt(0).insertNode(document.createTextNode(text));
                                                selection.collapseToEnd();
                                                const pasted = readSpecEditor(event.currentTarget);
                                                specDraftRef.current = pasted;
                                                setSpecDraft(pasted);
                                              }}
                                              className={`m-0 block min-h-5 w-full flex-1 overflow-auto p-0 font-[inherit] text-xs leading-5 text-slate-600 whitespace-pre-wrap break-all outline-none ${editingSpecId === row.id ? "cursor-text" : "cursor-default"}`}
                                            >
                                              {editingSpecId === row.id ? null : specText}
                                            </div>
                                          </div>
                                        </td>
                                      )}
                                    </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                );
              })}
              {rows.length > 0 && (
                <tfoot className="sticky bottom-0 z-20 bg-slate-50">
                  <tr className="border-t border-slate-200 bg-slate-50 text-sm font-bold text-slate-800">
                    <td className="bg-slate-50 px-3 py-3" />
                    {!incoming && <td className="bg-slate-50 px-3 py-3" />}
                    <td className="bg-slate-50 px-4 py-3 text-base" colSpan={2}>ИТОГО</td>
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{totalSubjects}</td>
                    <td className="bg-slate-50 px-4 py-3" />
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{formatMoney(totalQty)}</td>
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-center text-sm">{hasCostTotal ? formatMoney(totalCost) : "—"}</td>
                    <td className="bg-slate-50 px-4 py-3" />
                    <td className="bg-slate-50 px-4 py-3" />
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{formatShare(totalDiscrepancy, totalQty)}</td>
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{formatShare(totalDefect, totalQty)}</td>
                    {showPriority && <td className="bg-slate-50 px-4 py-3" />}
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{totalSpec}</td>
                    <td className="whitespace-nowrap bg-slate-50 px-4 py-3 text-sm">{totalComment}</td>
                    {!incoming && <td className="bg-slate-50 px-3 py-2" />}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {rows.length === 0 && <p className="px-5 py-8 text-center text-sm text-slate-400">Строк пока нет</p>}
        </div>
      </div>
      {incoming ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-3">
          <button type="button" disabled={saving} onClick={onArchive} className="elestet-btn">Архив</button>
          {canDecide ? (
            <div className="flex items-center gap-3">
              <button type="button" disabled={saving} onClick={onReject} className="elestet-btn">Отклонить</button>
              <button type="button" disabled={saving} onClick={onAccept} className="elestet-btn elestet-btn-primary">Принять</button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center gap-3">
            <button type="button" disabled={saving} onClick={() => setAddOpen(true)} className="elestet-btn elestet-btn-primary">Добавить товар</button>
            <button type="button" disabled={saving} onClick={onArchive} className="elestet-btn">Архив</button>
          </div>
          <div className="flex items-center gap-3">
            {submitLabel === "Подтвердить и отправить" ? (
              <button type="button" disabled={saving || !canSubmit} onClick={onSubmit} className="elestet-btn !border-transparent !bg-slate-800 !font-semibold !text-white hover:!bg-slate-900">{submitLabel}</button>
            ) : null}
          </div>
        </div>
      )}
      {!incoming && <RequestAddProductModal
        open={addOpen}
        stores={stores}
        storeDrafts={storeDrafts}
        requestId={requestUuid}
        workshopOrderNumber={workshopOrderNumber}
        onClose={() => setAddOpen(false)}
        onAdd={(storeId, items) => {
          const current = storeDrafts.find((draft) => draft.storeId === storeId);
          const previous = (() => {
            try {
              const parsed = JSON.parse(current?.itemsText ?? "[]") as ServiceRequestItemDraft[];
              return Array.isArray(parsed) ? parsed.filter((item) => item.barcode || item.name || item.article || item.wb_article || item.photo || item.source === "new" || item.subject) : [];
            } catch {
              return [];
            }
          })();
          const nextDraft: RequestStoreDraft = {
            storeId,
            deliveryMode: current?.deliveryMode ?? "pickup",
            intakeMode: "catalog",
            itemsText: JSON.stringify(items.reduce((rows, item) => {
              if (item.source !== "new") return [...rows, item];
              const sameSize = rows.findIndex((row) => row.source === "new" && (row.article ?? "").trim() === (item.article ?? "").trim() && (row.size ?? "").trim().toUpperCase() === (item.size ?? "").trim().toUpperCase());
              if (sameSize >= 0) {
                return rows.map((row, index) => index === sameSize ? { ...row, qty: (Number(row.qty) || 0) + (Number(item.qty) || 0) } : row);
              }
              const sameArticle = rows.find((row) => row.source === "new" && (row.article ?? "").trim() === (item.article ?? "").trim());
              if (sameArticle) return [...rows, { ...item, photo: sameArticle.photo, photos: sameArticle.photos, subject: sameArticle.subject, color: sameArticle.color, spec: item.spec || sameArticle.spec, cost: item.cost ?? sameArticle.cost }];
              return [...rows, item];
            }, previous)),
            supplies: current?.supplies ?? [],
          };
          onStoreDraftsChange(current
            ? storeDrafts.map((draft) => draft.storeId === storeId ? nextDraft : draft)
            : [...storeDrafts, nextDraft]);
        }}
      />}
      {priorityClearId && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setPriorityClearId(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите очистить приоритет?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button type="button" className="elestet-btn" onClick={() => setPriorityClearId(null)}>Нет</button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const row = rows.find((item) => item.id === priorityClearId);
                  setPriorityClearId(null);
                  if (!row) return;
                  savePriority(row, "");
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
      {priorityConfirm && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setPriorityConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите изменить приоритет?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button type="button" className="elestet-btn" onClick={() => setPriorityConfirm(null)}>Нет</button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const row = rows.find((item) => item.id === priorityConfirm.rowId);
                  const value = priorityConfirm.value;
                  setPriorityConfirm(null);
                  if (!row) return;
                  savePriority(row, value);
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
      {costClearId && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setCostClearId(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите очистить себестоимость?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                type="button"
                className="elestet-btn"
                onClick={() => setCostClearId(null)}
              >
                Нет
              </button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const row = rows.find((item) => item.id === costClearId);
                  setCostClearId(null);
                  if (!row) return;
                  saveCost(row, "");
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
      {costConfirm && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setCostConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите изменить себестоимость?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                type="button"
                className="elestet-btn"
                onClick={() => {
                  setCostConfirm(null);
                  setCostEditId(null);
                  setCostEditValue("");
                }}
              >
                Нет
              </button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const row = rows.find((item) => item.id === costConfirm.rowId);
                  const value = costConfirm.value;
                  setCostConfirm(null);
                  setCostEditId(null);
                  setCostEditValue("");
                  if (!row) return;
                  saveCost(row, value);
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
      {clearAskId && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/45 p-4"
          onMouseDown={() => !saving && setClearAskId(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <p className="text-base font-semibold text-slate-800">
              Вы действительно хотите очистить техническое задание?
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                type="button"
                className="elestet-btn"
                onClick={() => setClearAskId(null)}
              >
                Нет
              </button>
              <button
                type="button"
                className="elestet-btn elestet-btn-primary"
                disabled={saving}
                onClick={() => {
                  const row = rows.find((item) => item.id === clearAskId);
                  setClearAskId(null);
                  if (!row) return;
                  saveSpec(row, "");
                }}
              >
                Да
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
