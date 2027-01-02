"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useConfirm } from "@/hooks/shared/useConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { activationTarget } from "@/lib/catalogActivation.mjs";
import {
  EditorField,
  EditorInput,
  TaxFields,
  editorSelect,
  InventorySettings,
} from "./ProductEditorFields";
import { BulkVariantInventory } from "./BulkVariantInventory";

const prices = [
  ["price", "MRP"],
  ["salePrice", "Selling price"],
  ["costPrice", "Cost price"],
];
const defaultFields = [
  ...prices,
  ["openingStock", "Opening stock"],
  ["lowStockThreshold", "Low-stock threshold"],
  ["minPurchaseQuantity", "Minimum quantity"],
  ["maxPurchaseQuantity", "Maximum quantity"],
];
const columns =
  "xl:grid-cols-[1.5rem_minmax(0,1.4fr)_minmax(0,1.4fr)_repeat(4,minmax(0,1fr))_4rem]";
const selectedKey = (row) => row._id ?? row.generatedSku;
export const variantName = (row) =>
  row.options.map(({ value }) => value).join(" / ") || "Default variant";

export function VariantMatrix({
  productId,
  rows,
  defaults,
  setDefaults,
  updateRow,
  setRows,
  variantProblems,
  renderImages,
  onStockAdjusted,
}) {
  const [selection, setSelection] = useState([]);
  const [scope, setScope] = useState("empty");
  const [adjusting, setAdjusting] = useState(false);
  const { confirmState, requestConfirm, handleConfirm, handleCancel } = useConfirm();
  const selected = rows.filter((row, index) => selection.includes(selectedKey(row, index)));
  const openInventory = selected.filter((row) => row._id);
  const optionGroups = [
    ...new Map(
      rows.flatMap((row) => row.options).map((option) => [JSON.stringify(option), option])
    ).entries(),
  ];
  const choose = (key, checked) =>
    setSelection((current) =>
      checked ? [...current, key] : current.filter((item) => item !== key)
    );

  function apply(values, targets, mode) {
    const changed = rows.map((row, index) => {
      if (!targets.includes(index)) return row;
      const fields = Object.entries(values).filter(
        ([field, value]) =>
          !(field === "openingStock" && row._id) &&
          !(field === "price" && value === "") &&
          (mode === "reset" || value !== "") &&
          (mode !== "empty" || row[field] === "" || row[field] == null)
      );
      return { ...row, ...Object.fromEntries(fields) };
    });
    const overwrites = rows.some((row, index) =>
      defaultFields.some(
        ([key]) =>
          row[key] !== "" && row[key] != null && String(row[key]) !== String(changed[index][key])
      )
    );
    if (overwrites)
      requestConfirm({
        title: "Replace existing variant values?",
        description:
          "This will replace values in the targeted variants. Review the changes before saving the product.",
        confirmLabel: "Replace values",
        onConfirm: () => setRows(changed),
      });
    else setRows(changed);
  }
  const indexes = rows.flatMap((row, index) => {
    if (scope === "selected" && !selection.includes(selectedKey(row, index))) return [];
    if (scope.startsWith("{") && !row.options.some((option) => JSON.stringify(option) === scope))
      return [];
    return [index];
  });
  const selectedIndexes = rows.flatMap((row, index) =>
    selection.includes(selectedKey(row, index)) ? [index] : []
  );

  return (
    <>
      <section
        className="grid gap-3 rounded-lg bg-muted/25 p-3"
        aria-label="Shared variant defaults"
      >
        <h3 className="font-medium">Shared pricing and inventory</h3>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {defaultFields.map(([key, label]) => (
            <EditorInput
              key={key}
              label={label}
              value={defaults[key]}
              type="number"
              min={key === "minPurchaseQuantity" || key === "maxPurchaseQuantity" ? 1 : 0}
              step={key.endsWith("rice") ? "0.01" : 1}
              inputMode={key.endsWith("rice") ? "decimal" : "numeric"}
              list={key === "lowStockThreshold" ? "low-stock-presets" : undefined}
              onChange={(value) => setDefaults({ ...defaults, [key]: value })}
            />
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <EditorField label="Apply defaults to">
            <select
              className={editorSelect}
              value={scope}
              onChange={(event) => setScope(event.target.value)}
            >
              <option value="empty">Empty fields</option>
              <option value="all">All variants</option>
              <option value="selected">Selected variants</option>
              {optionGroups.map(([key, { name, value }]) => (
                <option value={key} key={key}>
                  {name} · {value}
                </option>
              ))}
            </select>
          </EditorField>
          <Button
            type="button"
            variant="secondary"
            disabled={!indexes.length}
            onClick={() => apply(defaults, indexes, scope)}
          >
            Apply defaults
          </Button>
          {productId && (
            <Button
              type="button"
              variant="outline"
              disabled={!openInventory.length}
              onClick={() => setAdjusting(true)}
            >
              Adjust selected stock
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          New combinations inherit these defaults. Opening stock applies to unsaved variants.
        </p>
      </section>
      <div aria-label="Variant matrix" className="grid min-w-0 gap-2">
        <div
          className={cn(
            "hidden items-center gap-2 px-2 text-xs text-muted-foreground xl:grid",
            columns
          )}
          aria-hidden="true"
        >
          <span />
          <span>Variant</span>
          <span>SKU</span>
          {prices.map(([field, label]) => (
            <span key={field}>{label}</span>
          ))}
          <span>Stock</span>
          <span>Status</span>
        </div>
        {rows.map((row, index) => {
          const id = row._id ?? index;
          const key = selectedKey(row, index);
          const name = variantName(row);
          const target = (field) => activationTarget(field, id);
          return (
            <div
              key={row._id ?? row.generatedSku}
              id={"variant-" + id}
              className={cn(
                "min-w-0 scroll-mt-24 rounded-lg border p-2",
                selection.includes(key) && "border-primary/50 bg-primary/5"
              )}
            >
              <div className={cn("grid grid-cols-2 items-center gap-2", columns)}>
                <div className="col-span-2 flex items-center gap-2 xl:col-span-1">
                  <input
                    type="checkbox"
                    aria-label={"Select " + name}
                    checked={selection.includes(key)}
                    onChange={(event) => choose(key, event.target.checked)}
                    className="size-4 accent-primary"
                  />
                  <span className="xl:hidden font-medium">{name}</span>
                </div>
                <span className="hidden break-words text-sm font-medium xl:block">{name}</span>
                <label className="col-span-2 grid min-w-0 text-xs text-muted-foreground xl:col-span-1">
                  <span className="xl:sr-only">SKU</span>
                  <Input
                    id={target("sku")}
                    aria-label={name + " SKU"}
                    value={row.sku}
                    maxLength={100}
                    aria-invalid={variantProblems.some((issue) => issue.target === target("sku"))}
                    onChange={(event) => updateRow(index, "sku", event.target.value)}
                  />
                </label>
                {prices.map(([field, label]) => (
                  <label key={field} className="grid min-w-0 text-xs text-muted-foreground">
                    <span className="xl:sr-only">{label}</span>
                    <Input
                      id={target(field)}
                      aria-label={name + " " + label}
                      type="number"
                      min={0}
                      step="0.01"
                      inputMode="decimal"
                      value={row[field]}
                      aria-invalid={variantProblems.some((issue) => issue.target === target(field))}
                      onChange={(event) => updateRow(index, field, event.target.value)}
                    />
                  </label>
                ))}
                {row._id ? (
                  <a
                    href={"/admin/inventory?variant=" + row._id}
                    className="text-sm underline"
                    aria-label={"Stock history for " + name}
                  >
                    {row.stock ?? 0}
                  </a>
                ) : (
                  <label className="grid min-w-0 text-xs text-muted-foreground">
                    <span className="xl:sr-only">Opening stock</span>
                    <Input
                      aria-label={name + " opening stock"}
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={row.openingStock}
                      onChange={(event) => updateRow(index, "openingStock", event.target.value)}
                    />
                  </label>
                )}
                <label className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    aria-label={name + " active"}
                    checked={row.isActive}
                    onChange={(event) => updateRow(index, "isActive", event.target.checked)}
                  />
                  Active
                </label>
              </div>
              <div className="mt-2 flex flex-wrap items-start gap-3">
                <details className="min-w-0 flex-1 text-xs text-muted-foreground">
                  <summary className="cursor-pointer py-1">Variant settings</summary>
                  <div className="grid gap-3 py-2">
                    <InventorySettings
                      row={row}
                      update={(field, value) => updateRow(index, field, value)}
                    />
                    <TaxFields
                      row={row}
                      target={target}
                      update={(field, value) => updateRow(index, field, value)}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => apply(defaults, [index], "reset")}
                      >
                        Reset to shared defaults
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!selectedIndexes.length}
                        onClick={() =>
                          apply(
                            Object.fromEntries(prices.map(([field]) => [field, row[field]])),
                            selectedIndexes,
                            "all"
                          )
                        }
                      >
                        Copy pricing to selected
                      </Button>
                      {!row._id && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!selectedIndexes.length}
                          onClick={() =>
                            apply({ openingStock: row.openingStock }, selectedIndexes, "all")
                          }
                        >
                          Copy opening stock to selected
                        </Button>
                      )}
                    </div>
                  </div>
                </details>
                {renderImages(row, index, selectedIndexes)}
              </div>
            </div>
          );
        })}
      </div>
      <ConfirmDialog {...confirmState} onConfirm={handleConfirm} onCancel={handleCancel} />
      {adjusting && (
        <BulkVariantInventory
          productId={productId}
          rows={openInventory}
          name={variantName}
          onClose={() => setAdjusting(false)}
          onAdjusted={onStockAdjusted}
        />
      )}
    </>
  );
}
