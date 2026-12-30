"use client";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";

export const catalogOptions = (categories, brands) => ({
  category: ["Category", categories.map((x) => [x._id, x.name])],
  categoryTree: ["Category including descendants", categories.map((x) => [x._id, x.name])],
  brand: ["Brand", brands.map((x) => [x._id, x.name])],
  status: [
    "Status",
    [
      ["active", "Active"],
      ["draft", "Draft"],
      ["archived", "Archived"],
    ],
  ],
  stock: [
    "Stock",
    [
      ["in", "In stock"],
      ["low", "Low stock"],
      ["out", "Out of stock"],
    ],
  ],
  shipping: [
    "Shipping readiness",
    [
      ["missing", "Missing or invalid measurements"],
      ["ready", "Ready"],
    ],
  ],
  paymentPolicy: [
    "Payment policy",
    [
      ["all", "All payment methods"],
      ["cod_only", "COD only"],
      ["prepaid_only", "Prepaid only"],
    ],
  ],
  shippingPolicy: [
    "Shipping policy",
    [
      ["standard", "Standard"],
      ["free", "Free shipping"],
    ],
  ],
  type: [
    "Product type",
    [
      ["simple", "Simple"],
      ["variable", "Variable"],
    ],
  ],
  featured: [
    "Featured",
    [
      ["true", "Featured"],
      ["false", "Unfeatured"],
    ],
  ],
  minPrice: ["Minimum price"],
  maxPrice: ["Maximum price"],
});

export function ProductFilterSheet({ options, filters, setFilter, count }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline">Filters{count ? " (" + count + ")" : ""}</Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto p-4">
        <SheetHeader>
          <SheetTitle>Product filters</SheetTitle>
          <SheetDescription>Refine the catalog.</SheetDescription>
        </SheetHeader>
        <div className="grid gap-3">
          {Object.entries(options).map(([key, [label, choices]]) => (
            <label className="grid gap-1 text-sm" key={key}>
              {label}
              {choices ? (
                <select
                  value={filters[key]}
                  onChange={(e) => setFilter(key, e.target.value)}
                  className="rounded border bg-background p-2"
                >
                  <option value="">Any</option>
                  {choices.map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="rounded border p-2"
                  type="number"
                  min="0"
                  step=".01"
                  defaultValue={filters[key]}
                  onBlur={(e) => e.target.validity.valid && setFilter(key, e.target.value)}
                />
              )}
            </label>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
