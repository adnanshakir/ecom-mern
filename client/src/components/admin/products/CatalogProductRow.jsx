"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ellipsis, Eye, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DraftProductPreview } from "./DraftProductPreview";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { ImageThumbnail } from "@/components/admin/ImageThumbnail";
import { StatusBadge } from "./StatusBadge";
import { formatPrice } from "@/lib/formatCurrency";
import { duplicateProduct } from "@/services/admin/products";

export function CatalogProductRow({
  product: p,
  selected,
  grid,
  canWrite,
  toggle,
  act,
  requestConfirm,
  columns,
}) {
  const router = useRouter();
  const active = p.variants.filter((v) => v.isActive !== false);
  const prices = active.map((v) => v.salePrice ?? v.price).filter(Number.isFinite);
  const min = Math.min(...prices),
    max = Math.max(...prices);
  const price = prices.length
    ? formatPrice(min) + (max > min ? " – " + formatPrice(max) : "")
    : "—";
  const stock = active.reduce((n, v) => n + v.stock, 0);
  const href = "/admin/products/" + p._id;
  const name = (
    <Link
      className="flex min-w-0 items-center gap-2.5 rounded hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      href={href}
    >
      <ImageThumbnail
        src={p.thumbnail || p.images?.[0]?.url || active[0]?.images?.[0]?.url}
        name={p.name}
        className="size-11 rounded-md"
      />
      <span className="min-w-0">
        <span className="block truncate font-medium" title={p.name}>
          {p.name}
        </span>
        <small className="block truncate text-xs text-muted-foreground">
          {p.variants.length === 1
            ? p.variants[0].sku || "SKU unavailable"
            : p.variants.length + " variants"}
        </small>
        {p.activationIncomplete && (
          <small className="block text-xs text-muted-foreground">Needs attention</small>
        )}
      </span>
    </Link>
  );
  const check = canWrite && (
    <input
      className="size-4 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      type="checkbox"
      aria-label={"Select " + p.name}
      checked={selected}
      onChange={(e) => toggle(p._id, e.target.checked, e.nativeEvent.shiftKey)}
    />
  );
  const quickActions = (
    <>
      {canWrite && (
        <Button asChild size="icon" variant="ghost" className="size-9">
          <Link href={href} title={"Edit " + p.name} aria-label={"Edit " + p.name}>
            <Pencil size={16} />
          </Link>
        </Button>
      )}
      <DraftProductPreview
        productId={p._id}
        trigger={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-9"
            aria-label={"Preview " + p.name}
            title={"Preview " + p.name}
          >
            <Eye size={16} />
          </Button>
        }
      />
    </>
  );
  const actions = (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        title={"Actions for " + p.name}
        aria-label={"Actions for " + p.name}
      >
        <Ellipsis size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {p.status === "active" && (
          <DropdownMenuItem onClick={() => router.push("/product/" + p.slug)}>
            View storefront
          </DropdownMenuItem>
        )}
        {canWrite && (
          <>
            <DropdownMenuItem
              onClick={() =>
                requestConfirm({
                  title: "Duplicate as draft?",
                  description: "Create a copy with new SKUs and zero opening stock.",
                  destructive: false,
                  confirmLabel: "Duplicate",
                  onConfirm: async () => {
                    const result = await duplicateProduct(p._id);
                    router.push("/admin/products/" + result.data.data._id);
                  },
                })
              }
            >
              Duplicate as draft
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                router.push(
                  p.variants.length === 1
                    ? "/admin/inventory?variant=" + p.variants[0]._id
                    : "/admin/inventory?search=" + encodeURIComponent(p.name)
                )
              }
            >
              Adjust stock
            </DropdownMenuItem>
            {[
              ["active", "Activate"],
              ["draft", "Move to draft"],
              ["archived", "Archive"],
            ]
              .filter(([status]) => status !== p.status)
              .map(([status, label]) => (
                <DropdownMenuItem key={status} onClick={() => act(label, { status }, [p._id])}>
                  {label}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem onClick={() => act("Delete", null, [p._id])}>
              Delete permanently
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const values = {
    Category: p.category?.name,
    Brand: p.brand?.name,
    Price: price,
    Stock: stock,
    Status: <StatusBadge status={p.status} />,
    Shipping: p.shippingReadiness?.ready ? "Ready" : "Incomplete",
  };

  return grid ? (
    <article
      className={cn(
        "surface surface-hover grid min-w-0 grid-rows-[auto_1fr_auto] gap-2 overflow-hidden rounded-xl p-2 ring-1 ring-transparent",
        selected && "ring-2 ring-primary"
      )}
    >
      <div className="relative aspect-[5/3] min-h-28 overflow-hidden rounded-lg bg-muted">
        <Link
          href={href}
          aria-label={"View " + p.name}
          className="absolute inset-0 rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <ImageThumbnail
            src={p.thumbnail || p.images?.[0]?.url || active[0]?.images?.[0]?.url}
            name={p.name}
            className="absolute inset-0 h-full w-full rounded-none"
            imageClassName="object-contain"
          />
        </Link>
        {canWrite && (
          <label className="absolute left-1 top-1 grid size-10 cursor-pointer place-items-center">
            <span className="grid size-6 place-items-center rounded-md bg-background/90 shadow-sm">
              {check}
            </span>
          </label>
        )}
        <StatusBadge status={p.status} className="absolute right-2 top-2 bg-background" />
      </div>
      <div className="min-w-0 space-y-1 px-1">
        <Link href={href} className="line-clamp-2 min-h-9 text-sm font-medium hover:underline">
          {p.name}
        </Link>
        <p className="text-xs text-muted-foreground">
          {p.variants.length} {p.variants.length === 1 ? "variant" : "variants"} · {stock} in stock
        </p>
        {p.activationIncomplete && <p className="text-xs text-muted-foreground">Needs attention</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 px-1 tabular-nums">
        <span className="text-sm font-semibold">{price}</span>
        <div className="ml-auto flex items-center">
          {quickActions}
          {actions}
        </div>
      </div>
    </article>
  ) : (
    <tr
      aria-selected={selected}
      className={cn(
        "border-b border-border/60 last:border-0 hover:bg-muted/40",
        selected && "bg-primary/5 hover:bg-primary/10"
      )}
    >
      {canWrite && (
        <td className="px-3 py-2 align-middle">
          <div className="flex">{check}</div>
        </td>
      )}
      <th scope="row" className="min-w-40 px-2 py-2 text-left font-normal align-middle">
        <div className="max-w-[min(32vw,24rem)]">{name}</div>
      </th>
      {columns.map((key) => (
        <td
          key={key}
          className={cn(
            "px-2 py-2 align-middle",
            ["Price", "Stock"].includes(key) && "whitespace-nowrap text-right tabular-nums",
            key === "Stock" && "font-medium"
          )}
        >
          <div className="max-w-48 truncate">{values[key] ?? "—"}</div>
        </td>
      ))}
      <td className="px-2 py-2 align-middle">
        <div className="flex justify-end">
          {quickActions}
          {actions}
        </div>
      </td>
    </tr>
  );
}
