import { useEffect, useRef, useState } from "react";
import { getStoreSelectorLabel } from "../../lib/storeDisplay";
import { fetchProducts } from "../../services/productService";
import { kizPhotoUrl, kizProductMatches, kizSizeRows } from "../../services/kizLinkService";
import type { Product, ServiceRequestItemDraft, Store } from "../../types";
import { InfoMark } from "../ui/InfoMark";
import { PhotoThumb } from "../ui/PhotoThumb";
import type { RequestStoreDraft } from "./RequestWindowVariants";

const readItems = (value: string): ServiceRequestItemDraft[] => {
  try {
    const parsed = JSON.parse(value) as ServiceRequestItemDraft[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export function RequestAddProductModal({
  open,
  stores,
  storeDrafts,
  requestId,
  workshopOrderNumber,
  onClose,
  onAdd,
}: {
  open: boolean;
  stores: Store[];
  storeDrafts: RequestStoreDraft[];
  requestId?: string;
  workshopOrderNumber?: string;
  onClose: () => void;
  onAdd: (storeId: string, items: ServiceRequestItemDraft[]) => void;
}) {
  const [step, setStep] = useState<"choice" | "catalog" | "new">("choice");
  const availableStores = stores.filter((store) => !store.deleted_at);
  const [storeId, setStoreId] = useState(availableStores[0]?.id ?? "");
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [storeOpen, setStoreOpen] = useState(false);
  const [storeQuery, setStoreQuery] = useState("");
  const storeBox = useRef<HTMLDivElement>(null);
  const [newSubject, setNewSubject] = useState("");
  const [newColor, setNewColor] = useState("");
  const [newArticle, setNewArticle] = useState("");
  const [newSpec, setNewSpec] = useState("");
  const [newSizes, setNewSizes] = useState<Array<{ size: string; qty: string }>>([{ size: "", qty: "" }]);
  const [newPhotos, setNewPhotos] = useState<Array<{ mime: string; file_data: string; url: string }>>([]);
  const [newError, setNewError] = useState("");

  useEffect(() => {
    if (!open) return;
    setStep("choice");
    setStoreId(availableStores[0]?.id ?? "");
    setQuery("");
    setSelectedIds([]);
    setQty({});
    setLoadError("");
    setStoreOpen(false);
    setStoreQuery("");
    setNewSubject("");
    setNewColor("");
    setNewArticle("");
    setNewSpec("");
    setNewSizes([{ size: "", qty: "" }]);
    setNewPhotos([]);
    setNewError("");
  }, [open]);

  useEffect(() => {
    if (!storeOpen) return;
    const close = (event: PointerEvent) => {
      if (!storeBox.current?.contains(event.target as Node)) {
        setStoreOpen(false);
        setStoreQuery("");
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [storeOpen]);

  useEffect(() => {
    if (!open || step !== "catalog" || !storeId) return;
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    setProducts([]);
    setSelectedIds([]);
    setQty({});
    void fetchProducts(storeId)
      .then((rows) => {
        if (!cancelled) setProducts(rows);
      })
      .catch(() => {
        if (!cancelled) {
          setProducts([]);
          setLoadError("Не удалось загрузить товары магазина.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, step, storeId]);

  if (!open) return null;

  const selected = selectedIds
    .map((id) => products.find((product) => product.id === id))
    .filter((product): product is Product => Boolean(product));
  const found = products.filter((product) => !selectedIds.includes(product.id) && kizProductMatches(product, query));
  const selectedStore = availableStores.find((store) => store.id === storeId) ?? null;
  const storeNeedle = storeQuery.trim().toLowerCase();
  const visibleStores = availableStores.filter((store) => !storeNeedle || getStoreSelectorLabel(store).toLowerCase().includes(storeNeedle));

  const addSelected = () => {
    if (!storeId || selected.length === 0) return;
    const existing = new Set(
      storeDrafts
        .filter((draft) => draft.storeId === storeId)
        .flatMap((draft) => readItems(draft.itemsText).map((item) => item.barcode))
        .filter(Boolean),
    );
    const items: ServiceRequestItemDraft[] = [];
    selected.forEach((product) => {
      kizSizeRows(product).forEach((row) => {
        const barcode = row.barcode === "—" ? "" : row.barcode;
        if (barcode && existing.has(barcode)) return;
        const amount = Math.max(0, Number.parseInt(qty[row.rowKey] ?? "0", 10) || 0);
        if (!amount) return;
        const catalogBarcodes = kizSizeRows(product).map((size) => size.barcode).filter((value) => value && value !== "—");
        items.push({
          barcode,
          name: product.name ?? "",
          article: product.vendor_code ?? "",
          subject: product.category ?? "",
          size: row.techSize === "—" ? "" : row.techSize,
          color: product.color ?? "",
          qty: amount,
          photo: kizPhotoUrl(product.photos) ?? "",
          wb_article: String(product.nm_id),
          source: "catalog",
          request_id: requestId,
          workshop_order_number: workshopOrderNumber || undefined,
          catalog_wb_article: String(product.nm_id),
          catalog_seller_article: product.vendor_code ?? "",
          catalog_barcodes: catalogBarcodes,
        });
        if (barcode) existing.add(barcode);
      });
    });
    if (items.length) onAdd(storeId, items);
    onClose();
  };

  if (step === "choice") {
    return (
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/40 p-4" onMouseDown={onClose}>
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
          <p className="text-base font-semibold text-slate-800">Добавить товар</p>
          <div className="mt-4 flex flex-col gap-2">
            <button type="button" onClick={() => setStep("catalog")} className="elestet-btn elestet-btn-primary justify-center">Из каталога</button>
            <button type="button" onClick={() => setStep("new")} className="elestet-btn justify-center">Новый товар</button>
          </div>
          <div className="mt-4 flex justify-end">
            <button type="button" onClick={onClose} className="elestet-btn">Закрыть</button>
          </div>
        </div>
      </div>
    );
  }

  const readPhoto = (file: File) => new Promise<{ mime: string; file_data: string; url: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      const image = new Image();
      image.onload = () => {
        if (image.width > 3072 || image.height > 1920) {
          reject(new Error("Фото больше 3072 × 1920. Выберите файл меньшего размера."));
          return;
        }
        const comma = url.indexOf(",");
        resolve({ mime: file.type || "image/jpeg", file_data: comma >= 0 ? url.slice(comma + 1) : url, url });
      };
      image.onerror = () => reject(new Error("Не удалось прочитать фото."));
      image.src = url;
    };
    reader.onerror = () => reject(new Error("Не удалось прочитать фото."));
    reader.readAsDataURL(file);
  });

  const saveNewProduct = () => {
    const subject = newSubject.trim();
    const color = newColor.trim();
    const article = newArticle.trim();
    const sizes = newSizes.map((row) => ({ size: row.size.trim().toUpperCase(), qty: Number.parseInt(row.qty, 10) || 0 }));
    if (!storeId) { setNewError("Выберите магазин"); return; }
    if (!subject) { setNewError("Укажите предмет"); return; }
    if (!color) { setNewError("Укажите цвет"); return; }
    if (!article) { setNewError("Укажите артикул заказа"); return; }
    if (sizes.some((row) => !row.size || row.qty < 1)) { setNewError("Укажите размер и количество больше нуля"); return; }
    if (new Set(sizes.map((row) => row.size)).size !== sizes.length) { setNewError("Один размер нельзя указать дважды"); return; }
    const existing = storeDrafts
      .filter((draft) => draft.storeId === storeId)
      .flatMap((draft) => readItems(draft.itemsText))
      .filter((item) => item.source === "new" && (item.article ?? "").trim() === article);
    if (existing.length && !window.confirm("Такой товар уже есть. Количество прибавится. Продолжить?")) return;
    const firstPhoto = newPhotos[0];
    const items: ServiceRequestItemDraft[] = sizes.map((row) => ({
      barcode: "",
      name: subject,
      article,
      subject,
      color,
      size: row.size,
      qty: row.qty,
      spec: newSpec,
      source: "new",
      request_id: requestId,
      workshop_order_number: workshopOrderNumber || undefined,
      photo: firstPhoto?.url ?? "",
      photos: newPhotos.map((photo) => ({ mime: photo.mime, file_data: photo.file_data })),
    }));
    onAdd(storeId, items);
    onClose();
  };

  if (step === "new") {
    return (
      <div className="fixed inset-0 z-[120] flex items-center justify-center overflow-hidden bg-slate-950/40" onMouseDown={onClose}>
        <div className="flex h-[90vh] w-[90vw] max-h-[90vh] max-w-[90vw] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
          <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
            <p className="text-base font-semibold text-slate-800">Новый товар</p>
            <button type="button" onClick={onClose} className="elestet-btn">Закрыть</button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
            {newError && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{newError}</p>}
            <div className="grid grid-cols-2 gap-4">
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Магазин
                <select value={storeId} onChange={(event) => setStoreId(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm">
                  {availableStores.map((store) => <option key={store.id} value={store.id}>{getStoreSelectorLabel(store)}</option>)}
                </select>
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Предмет
                <input value={newSubject} onChange={(event) => setNewSubject(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" />
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Цвет
                <input value={newColor} onChange={(event) => setNewColor(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" />
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                <span className="inline-flex items-center gap-1">Артикул заказа
                  <InfoMark active>Это не артикул продавца или WB</InfoMark>
                </span>
                <input value={newArticle} onChange={(event) => setNewArticle(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" />
              </label>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Фото</p>
              <input type="file" accept="image/*" multiple className="mt-1 block text-sm" onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void Promise.all(files.map(readPhoto)).then((rows) => setNewPhotos((current) => [...current, ...rows])).catch((error: Error) => setNewError(error.message));
              }} />
              <div className="mt-2 flex flex-wrap gap-2">
                {newPhotos.map((photo, index) => (
                  <div key={`${photo.file_data.slice(0, 12)}-${index}`} className="flex items-center gap-1 rounded-xl border border-slate-200 p-1">
                    <img src={photo.url} alt="" className="h-9 w-9 rounded-lg object-cover" />
                    <button type="button" className="elestet-btn" disabled={index === 0} onClick={() => setNewPhotos((current) => {
                      const next = [...current];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      return next;
                    })}>Влево</button>
                    <button type="button" className="elestet-btn" disabled={index === newPhotos.length - 1} onClick={() => setNewPhotos((current) => {
                      const next = [...current];
                      [next[index + 1], next[index]] = [next[index], next[index + 1]];
                      return next;
                    })}>Вправо</button>
                    <button type="button" className="elestet-btn" onClick={() => setNewPhotos((current) => current.filter((_, photoIndex) => photoIndex !== index))}>Удалить</button>
                  </div>
                ))}
              </div>
            </div>
            <div className="divide-y divide-slate-200">
              {newSizes.map((row, index) => (
                <div key={index} className="flex gap-2 py-2">
                  <input value={row.size} onChange={(event) => setNewSizes((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, size: event.target.value.toUpperCase() } : item))} placeholder="Размер" className="w-40 rounded-xl border border-slate-200 px-3 py-2 text-sm" />
                  <input value={!row.qty || row.qty === "0" ? "" : row.qty} onChange={(event) => setNewSizes((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, qty: event.target.value.replace(/\D/g, "") } : item))} placeholder="0" className="w-28 rounded-xl border border-slate-200 px-3 py-2 text-sm placeholder:text-slate-400" />
                </div>
              ))}
              <button type="button" className="elestet-btn mt-2" onClick={() => setNewSizes((current) => [...current, { size: "", qty: "" }])}>+ размер</button>
            </div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Техническое задание
              <textarea value={newSpec} onChange={(event) => setNewSpec(event.target.value)} className="mt-1 min-h-28 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            </label>
          </div>
          <div className="flex shrink-0 justify-end gap-3 border-t border-slate-200 px-6 py-3">
            <button type="button" onClick={onClose} className="elestet-btn">Отмена</button>
            <button type="button" onClick={saveNewProduct} className="elestet-btn elestet-btn-primary">Добавить</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center overflow-hidden bg-slate-950/40" onMouseDown={onClose}>
      <div className="relative flex h-[90vh] w-[90vw] max-h-[90vh] max-w-[90vw] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <h2 className="text-xl font-semibold text-slate-900">Из каталога</h2>
          <button type="button" onClick={onClose} className="elestet-btn">Закрыть</button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {loadError && (
            <div className="shrink-0 border-b border-slate-100 px-4 py-3">
              <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <div className="flex w-[40%] min-w-0 flex-col overflow-visible border-r border-slate-200 p-4">
              <div ref={storeBox} className="relative mb-3">
                <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Магазин</label>
                <input
                  value={storeOpen ? storeQuery : (selectedStore ? getStoreSelectorLabel(selectedStore) : "")}
                  placeholder="Выберите магазин"
                  onFocus={() => { setStoreOpen(true); setStoreQuery(""); }}
                  onChange={(event) => { setStoreOpen(true); setStoreQuery(event.target.value); }}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400"
                />
                {storeOpen && (
                  <div className="absolute z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                    {visibleStores.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                    {visibleStores.map((store) => (
                      <button
                        key={store.id}
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setStoreId(store.id);
                          setStoreOpen(false);
                          setStoreQuery("");
                        }}
                        className={`block w-full px-3 py-2 text-left text-sm hover:bg-slate-50 ${store.id === storeId ? "bg-slate-50 font-medium text-slate-800" : "text-slate-700"}`}
                      >
                        {getStoreSelectorLabel(store)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Артикул</label>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Название, артикул или баркод"
                className="mt-1 w-full shrink-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-400"
              />
              <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                {loading && <p className="px-3 py-2 text-sm text-slate-400">Загружаем товары…</p>}
                {!loading && !storeId && <p className="px-3 py-2 text-sm text-slate-400">Нет магазина</p>}
                {!loading && storeId && found.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Ничего не найдено</p>}
                {found.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => {
                      setSelectedIds((current) => current.includes(product.id) ? current : [...current, product.id]);
                      setQty((current) => {
                        const next = { ...current };
                        kizSizeRows(product).forEach((row) => { next[row.rowKey] = next[row.rowKey] ?? ""; });
                        return next;
                      });
                    }}
                    className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-50"
                  >
                    <PhotoThumb url={kizPhotoUrl(product.photos)} previewZIndex={140} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-800">{product.name || "Без названия"}</span>
                      <span className="block truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || "без артикула продавца"}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                {selected.length === 0 && <p className="text-sm text-slate-400">Выберите артикул слева. Размеры появятся здесь.</p>}
                <div className="space-y-3">
                  {selected.map((product) => {
                    const rows = kizSizeRows(product);
                    return (
                      <section key={product.id} className="rounded-2xl border border-slate-200 p-3">
                        <div className="flex items-start gap-3">
                          <PhotoThumb url={kizPhotoUrl(product.photos)} className="h-14 w-11 rounded-lg" previewZIndex={140} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-slate-800">{product.name || "Без названия"}</p>
                            <p className="truncate text-xs text-slate-400">{product.nm_id} · {product.vendor_code || "—"} · {product.color || "цвет не указан"}</p>
                          </div>
                          <button
                            type="button"
                            aria-label="Убрать товар"
                            onClick={() => setSelectedIds((current) => current.filter((id) => id !== product.id))}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
                          </button>
                        </div>
                        <div className="mt-3 divide-y divide-slate-200">
                          {rows.map((row) => (
                            <div key={row.rowKey} className="flex items-center gap-3 py-2">
                              <div className="min-w-0 flex-1 text-sm">
                                <span className="font-medium text-slate-700">{row.techSize}</span>
                                <span className="ml-2 font-mono text-xs text-slate-400">{row.barcode}</span>
                              </div>
                              <input
                                value={!qty[row.rowKey] || qty[row.rowKey] === "0" ? "" : qty[row.rowKey]}
                                onChange={(event) => setQty((current) => ({ ...current, [row.rowKey]: event.target.value.replace(/\D/g, "") }))}
                                inputMode="numeric"
                                placeholder="0"
                                aria-label={`Количество ${row.techSize}`}
                                className="w-24 rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-sm outline-none placeholder:text-slate-400 focus:border-emerald-400"
                              />
                            </div>
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 justify-end gap-3 border-t border-slate-200 px-6 py-3">
          <button type="button" onClick={onClose} className="elestet-btn">Закрыть</button>
          <button type="button" onClick={addSelected} disabled={selected.length === 0} className="elestet-btn elestet-btn-primary">Добавить</button>
        </div>
      </div>
    </div>
  );
}
