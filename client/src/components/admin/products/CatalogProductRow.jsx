"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ellipsis } from "lucide-react";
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
  const name = (
    <Link className="flex items-center gap-2 hover:underline" href={"/admin/products/" + p._id}>
      <ImageThumbnail src={p.images?.[0]?.url} name={p.name} />
      <span className="font-medium">
        {p.name}
        <small className="block text-muted-foreground">
          {p.variants.length === 1 ? p.variants[0].sku : p.variants.length + " variants"}
        </small>
      </span>
    </Link>
  );
  const check = canWrite && (
    <input
      className="size-4"
      type="checkbox"
      aria-label={"Select " + p.name}
      checked={selected}
      onChange={(e) => toggle(p._id, e.target.checked, e.nativeEvent.shiftKey)}
    />
  );
  const actions = (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="grid size-10 place-items-center rounded hover:bg-muted sm:size-8"
        title={"Actions for " + p.name}
        aria-label={"Actions for " + p.name}
      >
        <Ellipsis size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onClick={() => router.push("/admin/products/" + p._id)}>
          Open product
        </DropdownMenuItem>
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
  return grid ? (
    <article key={p._id} className="grid gap-2 rounded border p-3">
      {check}
      {name}
      <p>
        {price} · {stock} in stock
      </p>
      <StatusBadge status={p.status} />
      {actions}
    </article>
  ) : (
    <tr key={p._id} className="border-b">
      {[
        ...(canWrite ? [check] : []),
        name,
        ...columns.map(
          (key) =>
            ({
              Category: p.category?.name,
              Brand: p.brand?.name,
              Price: price,
              Stock: stock,
              Status: <StatusBadge status={p.status} />,
              Shipping: p.shippingReadiness?.ready ? "Ready" : "Incomplete",
            })[key]
        ),
        actions,
      ].map((cell, i) => (
        <td key={i} className="px-2 py-2">
          {cell ?? "—"}
        </td>
      ))}
    </tr>
  );
}
