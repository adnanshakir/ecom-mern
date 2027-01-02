"use client";

import { Input } from "@/components/ui/input";
import { formatPrice } from "@/lib/formatCurrency";
import { priceMetrics } from "@/lib/catalogEditor.mjs";

export const editorSelect =
  "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm";

export function EditorField({ label, children }) {
  return (
    <label className="grid min-w-0 content-start gap-1.5 text-sm font-medium">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function EditorInput({ label, value, onChange, ...props }) {
  return (
    <EditorField label={label}>
      <Input value={value ?? ""} onChange={(event) => onChange(event.target.value)} {...props} />
    </EditorField>
  );
}

export function PriceFields({ row, update, target }) {
  const { discount, profit, margin } = priceMetrics(row.price, row.salePrice, row.costPrice);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ["MRP (₹)", "price"],
          ["Selling price (₹)", "salePrice"],
          ["Cost price (₹)", "costPrice"],
        ].map(([label, key]) => (
          <EditorInput
            key={key}
            id={target?.(key)}
            label={label}
            type="number"
            min="0"
            step="0.01"
            inputMode="decimal"
            value={row[key]}
            onChange={(value) => update(key, value)}
          />
        ))}
      </div>
      {discount !== undefined && (
        <p
          aria-live="polite"
          className={discount < 0 ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
        >
          {discount < 0
            ? "Selling price must be at most the MRP."
            : `${discount.toFixed(1)}% discount`}
          {profit != null && ` · ${formatPrice(profit)} estimated gross profit`}
          {margin != null && ` · ${margin.toFixed(1)}% margin`}
        </p>
      )}
    </>
  );
}

export function TaxFields({ row, update, target }) {
  return (
    <details className="space-y-2 text-sm">
      <summary className="cursor-pointer font-medium">Tax &amp; compliance</summary>
      <p className="text-xs text-muted-foreground">
        Product prices include GST. Use the applicable tax classification and rate.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <EditorInput
          label="HSN code"
          id={target?.("hsnCode")}
          inputMode="numeric"
          maxLength={8}
          pattern="[0-9]{4,8}"
          value={row.hsnCode}
          onChange={(value) => update("hsnCode", value)}
        />
        <EditorInput
          label="GST rate (%)"
          id={target?.("gstRate")}
          type="number"
          min="0"
          max="100"
          step="0.01"
          value={row.gstRate}
          onChange={(value) => update("gstRate", value)}
        />
      </div>
    </details>
  );
}

export function InventoryFields({ row, update, target }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <EditorInput
          label="SKU"
          id={target?.("sku")}
          maxLength={100}
          placeholder={row._id ? undefined : "Generated on save if blank"}
          value={row.sku}
          onChange={(value) => update("sku", value)}
        />
        {row._id ? (
          <div className="grid content-start gap-1.5 text-sm">
            <span className="font-medium">Available stock</span>
            <a
              href={`/admin/inventory?variant=${row._id}`}
              className="w-fit rounded px-1 py-1 underline underline-offset-4"
            >
              {row.stock ?? 0} · Adjust stock
            </a>
          </div>
        ) : (
          <EditorInput
            label="Opening stock"
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            value={row.openingStock}
            onChange={(value) => update("openingStock", value)}
          />
        )}
      </div>
      <InventorySettings row={row} update={update} />
    </>
  );
}

export function InventorySettings({ row, update }) {
  return (
    <>
      <EditorInput
        label="Barcode"
        value={row.barcode}
        onChange={(value) => update("barcode", value)}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ["Low-stock threshold", "lowStockThreshold", 0],
          ["Minimum quantity", "minPurchaseQuantity", 1],
          ["Maximum quantity", "maxPurchaseQuantity", 1],
        ].map(([label, key, min]) => (
          <EditorInput
            key={key}
            label={label}
            type="number"
            min={min}
            step="1"
            inputMode="numeric"
            list={key === "lowStockThreshold" ? "low-stock-presets" : undefined}
            value={row[key]}
            onChange={(value) => update(key, value)}
          />
        ))}
      </div>
    </>
  );
}

export function Measurements({ values, onChange, weight = true, dimensions = true }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      {weight && (
        <>
          <EditorInput
            label="Packed weight"
            type="number"
            min="0.000001"
            step="any"
            value={values.weight}
            onChange={(value) => onChange("weight", value)}
          />
          <EditorField label="Weight unit">
            <select
              className={editorSelect}
              value={values.unit}
              onChange={(e) => onChange("unit", e.target.value)}
            >
              <option value="g">Grams</option>
              <option value="kg">Kilograms</option>
              <option value="lb">Pounds</option>
              <option value="oz">Ounces</option>
            </select>
          </EditorField>
        </>
      )}
      {dimensions &&
        [
          ["Length (cm)", "length"],
          ["Width (cm)", "width"],
          ["Height (cm)", "height"],
        ].map(([label, key]) => (
          <EditorInput
            key={key}
            label={label}
            type="number"
            min="0.000001"
            max="1000"
            step="any"
            value={values[key]}
            onChange={(value) => onChange(key, value)}
          />
        ))}
    </div>
  );
}
