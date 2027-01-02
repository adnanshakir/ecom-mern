"use client";

import { AdminRowsSkeleton } from "@/components/admin/AdminSkeleton";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useSelector } from "react-redux";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { InventorySheet, displayDate } from "@/components/admin/inventory/InventorySheet";
import {
  EditorField,
  EditorInput,
  editorSelect,
} from "@/components/admin/products/ProductEditorFields";
import { ShippingPagination } from "@/components/admin/orders/ShippingPagination";
import { useBrands } from "@/hooks/admin/useBrands";
import { useCategories } from "@/hooks/admin/useCategories";
import { exportInventory, getInventory } from "@/services/admin/inventory";

const stockLabel = (row) =>
  !row.active
    ? "Inactive"
    : row.stock <= 0
      ? "Out of stock"
      : row.stock < row.threshold
        ? "Low stock"
        : "In stock";
const failureText = (error) => error.response?.data?.message ?? error.message;
const status = [
  ["", "All stock"],
  ["in", "In stock"],
  ["low", "Low stock"],
  ["out", "Out of stock"],
  ["inactive", "Inactive variants"],
];
const ordering = [
  ["name:asc", "Product name"],
  ["sku:asc", "SKU"],
  ["stock:asc", "Stock, low to high"],
  ["stock:desc", "Stock, high to low"],
];

function InventoryOverview() {
  const params = useSearchParams();
  const variant = params.get("variant") || undefined;
  const canWrite = ["super_admin", "admin"].includes(useSelector((state) => state.auth.user?.role));
  const { categories } = useCategories();
  const { brands } = useBrands();
  const [filters, setFilters] = useState({
    search: params.get("search") || "",
    stock: "",
    category: "",
    brand: "",
    order: "name:asc",
    page: 1,
  });
  const [selected, setSelected] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  const directOpened = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const { order, ...query } = filters;
      const [sort, direction] = order.split(":");
      getInventory({ ...query, variant, sort, direction }, controller.signal)
        .then(({ data }) => {
          setError(null);
          setResult(data);
          if (
            variant &&
            canWrite &&
            directOpened.current !== variant &&
            data.data[0]?._id === variant
          ) {
            directOpened.current = variant;
            setSheet({ row: data.data[0], mode: "adjust" });
          }
        })
        .catch((failure) => {
          if (!controller.signal.aborted) setError(failureText(failure));
        });
    }, 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filters, revision, variant, canWrite]);

  const setFilter = (field, value) => {
    setSelected([]);
    setFilters((previous) => ({ ...previous, page: 1, [field]: value }));
  };

  async function download() {
    setExporting(true);
    setError(null);
    try {
      const { order, ...query } = filters;
      const [sort, direction] = order.split(":");
      const { data } = await exportInventory({
        ...query,
        variant,
        sort,
        direction,
        ...(selected.length && { ids: selected.join(",") }),
      });
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "fibio-inventory.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setExporting(false);
    }
  }
  const rows = result?.data ?? [];
  const selectedAll = rows.length > 0 && rows.every((row) => selected.includes(row._id));

  return (
    <div className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Inventory</h1>
        <Button variant="outline" disabled={exporting} onClick={download}>
          <Download />
          {exporting
            ? "Exporting..."
            : selected.length
              ? "Export selected (" + selected.length + ")"
              : "Export CSV"}
        </Button>
      </header>
      {variant && (
        <Link href="/admin/inventory" className="w-fit text-sm underline underline-offset-4">
          Show all inventory
        </Link>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <EditorInput
          label="Search inventory"
          type="search"
          className="min-w-0"
          placeholder="Product or SKU"
          value={filters.search}
          onChange={(value) => setFilter("search", value)}
        />
        <EditorField label="Stock status">
          <select
            className={editorSelect}
            value={filters.stock}
            onChange={(e) => setFilter("stock", e.target.value)}
          >
            {status.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </EditorField>
        {[
          ["category", "Category", categories],
          ["brand", "Brand", brands],
        ].map(([key, label, options]) => (
          <EditorField key={key} label={label}>
            <select
              className={editorSelect}
              value={filters[key]}
              onChange={(e) => setFilter(key, e.target.value)}
            >
              <option value="">All</option>
              {options.map(({ _id, name }) => (
                <option key={_id} value={_id}>
                  {name}
                </option>
              ))}
            </select>
          </EditorField>
        ))}
        <EditorField label="Sort by">
          <select
            className={editorSelect}
            value={filters.order}
            onChange={(e) => setFilter("order", e.target.value)}
          >
            {ordering.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </EditorField>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {!result && !error && <AdminRowsSkeleton label="Loading inventory" />}
      {result && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <input
                  type="checkbox"
                  aria-label="Select all rows on this page"
                  checked={selectedAll}
                  onChange={(e) => setSelected(e.target.checked ? rows.map(({ _id }) => _id) : [])}
                />
              </TableHead>
              <TableHead>Product and variant</TableHead>
              <TableHead className="text-right">Available</TableHead>
              <TableHead className="hidden md:table-cell">Status</TableHead>
              <TableHead className="hidden lg:table-cell">Last stock change</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!rows.length && (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground">
                  No matching inventory.
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => (
              <TableRow key={row._id}>
                <TableCell className="align-top">
                  <input
                    type="checkbox"
                    aria-label={"Select " + row.sku}
                    checked={selected.includes(row._id)}
                    onChange={(e) =>
                      setSelected((ids) =>
                        e.target.checked ? [...ids, row._id] : ids.filter((id) => id !== row._id)
                      )
                    }
                  />
                </TableCell>
                <TableCell className="max-w-52 whitespace-normal">
                  <div className="flex items-start gap-2">
                    {row.product.thumbnail && (
                      <span
                        aria-hidden="true"
                        className="hidden size-9 shrink-0 rounded-md bg-muted bg-cover bg-center sm:block"
                        style={{
                          backgroundImage: "url(" + JSON.stringify(row.product.thumbnail) + ")",
                        }}
                      />
                    )}
                    <div className="min-w-0">
                      <Link
                        href={"/admin/products/" + row.product._id}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {row.product.name}
                      </Link>
                      <p className="break-words text-xs text-muted-foreground">
                        {row.options?.map(({ value }) => value).join(" / ") || "Default variant"} ·{" "}
                        {row.sku || "SKU unavailable"}
                      </p>
                      <p className="text-xs text-muted-foreground md:hidden">
                        {stockLabel(row)} · Alert below {row.threshold}
                      </p>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">{row.stock}</TableCell>
                <TableCell className="hidden md:table-cell">
                  {stockLabel(row)}
                  <p className="text-xs text-muted-foreground">Alert below {row.threshold}</p>
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  {displayDate(row.lastInventoryUpdate)}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-end gap-0.5 sm:flex-row sm:justify-end">
                    {canWrite && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setSheet({ row, mode: "adjust" })}
                        aria-label={"Adjust " + row.sku}
                      >
                        Adjust
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSheet({ row, mode: "history" })}
                      aria-label={"History for " + row.sku}
                    >
                      History
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {result && (
        <ShippingPagination
          page={filters.page}
          onPage={(page) => setFilter("page", page)}
          hasMore={filters.page < result.pagination.pages}
        />
      )}
      {sheet && (
        <InventorySheet
          key={sheet.row._id + sheet.mode}
          {...sheet}
          canWrite={canWrite}
          onClose={() => setSheet(null)}
          onSaved={() => {
            setNotice("Stock adjustment saved.");
            setSheet(null);
            setSelected([]);
            setRevision((value) => value + 1);
          }}
        />
      )}
    </div>
  );
}

export default function InventoryPage() {
  return (
    <Suspense fallback={<AdminRowsSkeleton label="Loading inventory" />}>
      <InventoryOverview />
    </Suspense>
  );
}
