"use client";
import { CatalogProductRow } from "@/components/admin/products/CatalogProductRow";
import Link from "next/link";
import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Columns3, LayoutGrid, Table2 } from "lucide-react";
import { useSelector } from "react-redux";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { ProductPaginationBar } from "@/components/admin/products/ProductPaginationBar";
import { ProductFilterSheet, catalogOptions } from "@/components/admin/products/ProductFilterSheet";
import { useProducts } from "@/hooks/admin/useProducts";
import { useBrands } from "@/hooks/admin/useBrands";
import { useCategories } from "@/hooks/admin/useCategories";
import {
  getProducts,
  getShippingReadiness,
  previewRemoval,
  bulkUpdateProducts,
  bulkDeleteProducts,
} from "@/services/admin/products";
import { downloadCatalogCsv } from "@/services/admin/csvImport";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const defaultColumns = ["Category", "Brand", "Price", "Stock", "Status"];
const optionalColumns = [...defaultColumns, "Shipping"];
const responsiveView = "(max-width: 767px)";
const viewKey = "admin-product-view";
const columnKey = "admin-product-columns";
const preferenceEvent = "admin-catalog-preferences";
const defaultView = () => "table";
const defaultColumnList = () => defaultColumns.join(",");
const getView = () =>
  localStorage.getItem(viewKey) ?? (window.matchMedia(responsiveView).matches ? "grid" : "table");
const getColumns = () => localStorage.getItem(columnKey) ?? defaultColumnList();

function subscribePreferences(listener) {
  const media = window.matchMedia(responsiveView);
  media.addEventListener("change", listener);
  window.addEventListener("storage", listener);
  window.addEventListener(preferenceEvent, listener);
  return () => {
    media.removeEventListener("change", listener);
    window.removeEventListener("storage", listener);
    window.removeEventListener(preferenceEvent, listener);
  };
}

function savePreference(key, value) {
  localStorage.setItem(key, value);
  window.dispatchEvent(new Event(preferenceEvent));
}
const sorts = {
  newest: "Newest first",
  oldest: "Oldest first",
  updated: "Recently updated",
  az: "Name A–Z",
  za: "Name Z–A",
  cheap: "Price: low to high",
  expensive: "Price: high to low",
  least: "Stock: low to high",
  most: "Stock: high to low",
};
const limitOptions = [10, 20, 50, 100].map((n) => ({ value: String(n), label: n + " per page" }));
function Search({ value, onSearch }) {
  const [text, setText] = useState(value);
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    setText(value);
  }
  useEffect(() => {
    if (value === text) return;
    const timer = setTimeout(() => onSearch("search", text), 350);
    return () => clearTimeout(timer);
  }, [value, text, onSearch]);
  return (
    <Input
      type="search"
      aria-label="Search products by name, SKU or barcode"
      placeholder="Name, SKU or barcode"
      value={text}
      onChange={(e) => setText(e.target.value)}
      className="w-full sm:w-52"
    />
  );
}

function Workspace() {
  const {
    products,
    pagination,
    loading,
    error,
    filters,
    setFilter,
    setPage,
    updateParams,
    fetchProducts,
    requestConfirm,
    confirmState,
    handleConfirm,
    handleCancel,
  } = useProducts();
  const canWrite = useSelector((state) => ["super_admin", "admin"].includes(state.auth.user?.role));
  const { categories } = useCategories();
  const { brands } = useBrands();
  const options = catalogOptions(categories, brands);
  const applied = Object.keys(options).filter((k) => filters[k]);
  const scope = JSON.stringify([filters.search, ...Object.keys(options).map((k) => filters[k])]);
  const [selection, setSelection] = useState({ scope, ids: [] });
  if (selection.scope !== scope) setSelection({ scope, ids: [] });
  const ids = selection.scope === scope ? selection.ids : [];
  const selectedIds = new Set(ids);
  const select = (values) => setSelection({ scope, ids: values });
  const anchor = useRef(null);
  const view = useSyncExternalStore(subscribePreferences, getView, defaultView);
  const grid = view === "grid";
  const [pending, setPending] = useState(false);
  const columnList = useSyncExternalStore(subscribePreferences, getColumns, defaultColumnList);
  const columns = optionalColumns.filter((key) => columnList.split(",").includes(key));
  const all = products.length > 0 && products.every((p) => selectedIds.has(p._id));
  function toggle(id, checked, shift) {
    const index = products.findIndex((p) => p._id === id);
    const start = products.findIndex((p) => p._id === anchor.current);
    const range =
      shift && start >= 0
        ? products.slice(Math.min(start, index), Math.max(start, index) + 1).map((p) => p._id)
        : [id];
    anchor.current = id;
    select(checked ? [...new Set([...ids, ...range])] : ids.filter((x) => !range.includes(x)));
  }
  const previewRequest = useRef(null);
  useEffect(() => () => previewRequest.current?.abort(), [scope]);
  async function act(label, updates, target = ids) {
    let frozen = [...target];
    let skipped = 0;
    previewRequest.current?.abort();
    if (!updates || updates.status === "archived") {
      const controller = new AbortController();
      previewRequest.current = controller;
      try {
        const { data } = await previewRemoval(
          frozen,
          updates ? "archive" : "delete",
          controller.signal
        );
        if (controller.signal.aborted) return;
        frozen = data.ids;
        skipped = data.skipped;
        if (!frozen.length) {
          toast.info("All selected products are already archived.");
          return;
        }
      } catch (error) {
        if (!controller.signal.aborted)
          toast.error(error.response?.data?.message || "Unable to verify the selection.");
        return;
      }
    }
    requestConfirm({
      title: label + " " + frozen.length + " product(s)?",
      description: updates
        ? "Apply this change to the selected products." +
          (skipped ? " Already archived: " + skipped + "." : "")
        : "Permanent deletion is blocked for products with order or inventory history.",
      confirmLabel: label,
      destructive: !updates || updates.status === "archived",
      onConfirm: async () => {
        const { data } = updates
          ? await bulkUpdateProducts(frozen, updates)
          : await bulkDeleteProducts(frozen);
        toast.success(data.message + (data.skipped ? " · " + data.skipped + " skipped" : ""));
        select([]);
        fetchProducts();
      },
    });
  }
  async function selectMatching() {
    setPending(true);
    try {
      const { data } = await getProducts({ ...filters, selection: "ids" });
      setSelection((current) => (current.scope === scope ? { scope, ids: data.data } : current));
    } catch {
      toast.error("Could not select matching products.");
    } finally {
      setPending(false);
    }
  }
  async function report() {
    try {
      const { data } = await getShippingReadiness();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data.data, null, 2)], { type: "application/json" })
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "fibio-shipping-readiness.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error("Could not download the readiness report.");
    }
  }
  const pageIds = products.map((p) => p._id);
  const checkbox = (
    <input
      aria-label="Select visible products"
      className="size-4 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      type="checkbox"
      checked={all}
      disabled={loading || !products.length}
      ref={(node) => {
        if (node) node.indeterminate = !all && pageIds.some((id) => selectedIds.has(id));
      }}
      onChange={() =>
        select(all ? ids.filter((x) => !pageIds.includes(x)) : [...new Set([...ids, ...pageIds])])
      }
    />
  );
  const rows = products.map((product) => (
    <CatalogProductRow
      key={product._id}
      product={product}
      selected={selectedIds.has(product._id)}
      {...{ grid, canWrite, toggle, act, requestConfirm, columns }}
    />
  ));
  return (
    <section className="grid min-w-0 gap-3 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">
          Products <span className="text-muted-foreground">{pagination.total}</span>
        </h1>
        {canWrite && (
          <>
            <Button asChild>
              <Link href="/admin/products/new">New product</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/admin/csv-import">Import</Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => downloadCatalogCsv("export").catch(() => toast.error("Export failed"))}
            >
              Export
            </Button>
            <details>
              <summary>More</summary>
              <button onClick={report}>Download readiness report</button>
            </details>
          </>
        )}
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <Search value={filters.search} onSearch={setFilter} />
        <ProductFilterSheet
          options={options}
          filters={filters}
          setFilter={setFilter}
          count={applied.length}
        />
        <select
          className="h-8 max-w-full rounded-lg border bg-background px-2 focus-visible:outline-2 focus-visible:outline-ring"
          aria-label="Sort products"
          value={filters.sort || "newest"}
          onChange={(e) => setFilter("sort", e.target.value)}
        >
          {Object.entries(sorts).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <div
          role="group"
          aria-label="Product view"
          className="flex rounded-lg border bg-muted/50 p-0.5"
        >
          {[
            ["table", "Table view", Table2],
            ["grid", "Grid view", LayoutGrid],
          ].map(([key, label, Icon]) => (
            <Button
              key={key}
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={label}
              title={label}
              aria-pressed={view === key}
              onClick={() => savePreference(viewKey, key)}
              className={cn(
                "size-7 rounded-md text-muted-foreground",
                view === key && "bg-background text-foreground shadow-xs"
              )}
            >
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </div>
        {!grid && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Columns3 /> Columns
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {optionalColumns.map((key) => (
                <DropdownMenuCheckboxItem
                  key={key}
                  checked={columns.includes(key)}
                  closeOnClick={false}
                  onCheckedChange={(checked) =>
                    savePreference(
                      columnKey,
                      optionalColumns
                        .filter((name) => (name === key ? checked : columns.includes(name)))
                        .join(",")
                    )
                  }
                >
                  {key}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!!applied.length && (
        <div className="flex flex-wrap gap-2">
          {applied.map((k) => (
            <Button size="sm" variant="secondary" key={k} onClick={() => setFilter(k, "")}>
              {options[k][0]} · {options[k][1]?.find(([v]) => v === filters[k])?.[1] || filters[k]}{" "}
              ×
            </Button>
          ))}
          <Button
            variant="ghost"
            onClick={() => updateParams(Object.fromEntries(applied.map((k) => [k, ""])))}
          >
            Clear filters
          </Button>
        </div>
      )}
      {canWrite && ids.length > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded border bg-background p-2">
          <strong>{ids.length} selected</strong>
          <Button variant="outline" disabled={pending} onClick={selectMatching}>
            {pending ? "Selecting…" : "Select all matching"}
          </Button>
          <Button onClick={() => act("Archive", { status: "archived" })}>Archive</Button>
          <Button variant="outline" onClick={() => act("Activate", { status: "active" })}>
            Set active
          </Button>
          <Button variant="outline" onClick={() => act("Move to draft", { status: "draft" })}>
            Move to draft
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              downloadCatalogCsv("selected", ids).catch(() => toast.error("Export failed"))
            }
          >
            Export selected
          </Button>
          <select
            aria-label="Additional bulk actions"
            value=""
            className="rounded border bg-background p-2"
            onChange={(e) => {
              const [key, value] = e.target.value.split(":");
              act(
                e.target.selectedOptions[0].text,
                key === "delete" ? null : { [key]: key === "featured" ? value === "true" : value }
              );
            }}
          >
            <option value="">More actions</option>
            {["category", "brand", "paymentPolicy", "shippingPolicy", "featured"].map((k) => (
              <optgroup key={k} label={options[k][0]}>
                {options[k][1].map(([v, n]) => (
                  <option key={v} value={k + ":" + v}>
                    {options[k][0]} · {n}
                  </option>
                ))}
              </optgroup>
            ))}
            <option value="delete:">Delete permanently</option>
          </select>
          <Button variant="ghost" onClick={() => select([])}>
            Clear selection
          </Button>
        </div>
      )}
      {loading ? (
        <p role="status">Loading products…</p>
      ) : error ? (
        <p role="alert">
          {error} <button onClick={fetchProducts}>Retry</button>
        </p>
      ) : !products.length ? (
        <p>No matching products.</p>
      ) : grid ? (
        <>
          {canWrite && (
            <label className="flex min-h-8 w-fit cursor-pointer items-center gap-2">
              {checkbox} Select visible products
            </label>
          )}
          <div className="grid min-w-0 auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows}
          </div>
        </>
      ) : (
        <div
          role="region"
          aria-label="Products table"
          tabIndex={0}
          className="max-h-[70dvh] min-w-0 overflow-auto rounded-xl border focus-visible:outline-2 focus-visible:outline-ring"
        >
          <table className="w-full border-separate border-spacing-0 text-left">
            <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
              <tr>
                {canWrite && (
                  <th scope="col" className="w-10 px-3 py-2.5">
                    <div className="flex">{checkbox}</div>
                  </th>
                )}
                {["Product", ...columns, "Actions"].map((name) => (
                  <th
                    key={name}
                    scope="col"
                    className={cn(
                      "px-2 py-2.5 font-medium",
                      ["Price", "Stock", "Actions"].includes(name) && "text-right"
                    )}
                  >
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )}
      <ProductPaginationBar
        {...{
          pagination,
          filters,
          setFilter,
          setPage,
          productsLength: products.length,
          limitOptions,
        }}
      />
      <ConfirmDialog {...confirmState} onConfirm={handleConfirm} onCancel={handleCancel} />
    </section>
  );
}
export default function ProductsPage() {
  return (
    <Suspense>
      <Workspace />
    </Suspense>
  );
}
