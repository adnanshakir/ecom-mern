"use client";
import { returnReasons, returnTypes } from "@/lib/returnLabels";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cleanText as plainDescription } from "@/lib/cleanText.mjs";
import dynamic from "next/dynamic";
import { DraftProductPreview } from "./DraftProductPreview";
import { Textarea } from "@/components/ui/textarea";
import { ImageUploader } from "./ImageUploader";
import { QuickCreateEntityDialog } from "./QuickCreateEntityDialog";
import { createCategory } from "@/services/admin/categories";
import { createBrand } from "@/services/admin/brands";
import {
  EditorField,
  EditorInput,
  editorSelect,
  InventoryFields,
  Measurements,
  PriceFields,
} from "./ProductEditorFields";
import { useCategories } from "@/hooks/admin/useCategories";
import { useBrands } from "@/hooks/admin/useBrands";
import { createProduct, updateProduct } from "@/services/admin/products";
import { combinationKey, generateCombinations, slugFromTitle } from "@/lib/catalogEditor.mjs";

const numericFields = [
  "price",
  "salePrice",
  "costPrice",
  "gstRate",
  "lowStockThreshold",
  "minPurchaseQuantity",
  "maxPurchaseQuantity",
];
const axes = ["length", "width", "height"];
const units = { g: 0.001, kg: 1, lb: 0.45359237, oz: 0.028349523125 };
const layout = "grid gap-4 border-b border-border/50 pb-7 scroll-mt-24";
const heading = "text-base font-semibold";

const DescriptionEditor = dynamic(() => import("./DescriptionEditor"), { ssr: false });
function measurements(value) {
  return {
    weight: value?.weight?.value ?? "",
    unit: value?.weight?.unit ?? "g",
    ...Object.fromEntries(axes.map((axis) => [axis, value?.dimensionsCm?.[axis] ?? ""])),
  };
}

function toMeasurements(value) {
  if (axes.some((axis) => value[axis] !== "") && !axes.every((axis) => Number(value[axis]) > 0)) {
    throw new Error("Enter all three packed dimensions or clear the dimension fields.");
  }
  if (
    value.weight !== "" &&
    !(
      Number(value.weight) * units[value.unit] > 0 && Number(value.weight) * units[value.unit] <= 10
    )
  ) {
    throw new Error("Packed weight must be greater than zero and at most 10 kg.");
  }
  return {
    weight: value.weight === "" ? null : { value: Number(value.weight), unit: value.unit },
    dimensionsCm:
      value.length === ""
        ? null
        : Object.fromEntries(axes.map((axis) => [axis, Number(value[axis])])),
  };
}

function variantRow(variant = {}) {
  return {
    ...Object.fromEntries(numericFields.map((key) => [key, variant[key] ?? ""])),
    sku: variant.sku ?? "",
    barcode: variant.barcode ?? "",
    hsnCode: variant.hsnCode ?? "",
    isActive: variant.isActive ?? true,
    options: variant.options ?? [],
    stock: variant.stock,
    images: variant.images ?? [],
    _id: variant._id,
    openingStock: "",
    packed: measurements(variant),
  };
}

function initialForm(product) {
  const p = product ?? {};
  const seen = new Map();
  const variants = (p.variants ?? []).map(variantRow);
  for (const variant of variants) {
    for (const { name, value } of variant.options) {
      if (!seen.has(name)) seen.set(name, new Set());
      seen.get(name).add(value);
    }
  }
  const types = p.optionTypes?.length
    ? p.optionTypes
    : [...seen].map(([name, values]) => ({ name, values: [...values] }));
  return {
    canonicalSlugLocked: Boolean(p.canonicalSlugLocked),
    name: p.name ?? "",
    slug: p.slug ?? "",
    description: p.description ?? "",
    keyFeatures: p.keyFeatures ?? "",
    productDimensions: p.productDimensions ?? "",
    category: p.category?._id ?? p.category ?? "",
    brand: p.brand?._id ?? p.brand ?? "",
    images: [...(p.images ?? [])].sort((first, second) => first.position - second.position),
    variants: variants.length ? variants : [variantRow()],
    variable: types.length > 0 || variants.filter((row) => row.isActive).length > 1,
    attributes: types.map(({ name, values }) => ({ name, values: values.join(", ") })),
    packed: measurements(p.shippingDefaults),
    paymentPolicy: p.paymentPolicy ?? "all",
    shippingPolicy: p.shippingPolicy ?? "standard",
    returnPolicy: p.returnPolicy ?? { mode: "disabled" },
    status: p.status ?? "draft",
    featured: p.featured ?? false,
    metaTitle: p.seo?.metaTitle ?? "",
    metaDescription: p.seo?.metaDescription ?? "",
    keywords: (p.seo?.keywords ?? []).join(", "),
  };
}

function ShippingException({ row, shared, onChange }) {
  const p = row.packed;
  const [weight, setWeight] = useState(p.weight !== "");
  const [dimensions, setDimensions] = useState(axes.some((axis) => p[axis] !== ""));
  const name = row.options.map(({ value }) => value).join(" / ") || "Default variant";
  const effective = p.weight === "" ? shared : p;
  const box = axes.some((key) => p[key] !== "") ? p : shared;
  return (
    <details className="border-t py-3 text-sm">
      <summary className="cursor-pointer">
        <strong>{name}</strong> · {weight || dimensions ? "Custom" : "Shared"} ·{" "}
        {effective.weight || "—"} {effective.unit} · {axes.map((k) => box[k] || "—").join(" × ")} cm
      </summary>
      <div className="mt-3 grid gap-3">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={weight}
            onChange={(e) => {
              setWeight(e.target.checked);
              onChange({
                ...p,
                weight: e.target.checked ? shared.weight : "",
                unit: e.target.checked ? shared.unit : "g",
              });
            }}
          />
          Custom weight
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={dimensions}
            onChange={(e) => {
              setDimensions(e.target.checked);
              const source = e.target.checked ? shared : measurements();
              onChange({ ...p, ...Object.fromEntries(axes.map((key) => [key, source[key]])) });
            }}
          />
          Custom dimensions
        </label>
        {(weight || dimensions) && (
          <Measurements
            values={p}
            weight={weight}
            dimensions={dimensions}
            onChange={(key, value) => onChange({ ...p, [key]: value })}
          />
        )}
        <p className="text-muted-foreground">
          Untick an option to use the shared value. Blank fields inherit shared settings.
        </p>
      </div>
    </details>
  );
}

const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);

function variantChanges(row, previous) {
  const changed = (field) => !previous || !same(row[field], previous[field]);
  const changes = {};
  for (const field of numericFields) {
    if (changed(field)) changes[field] = row[field] === "" ? null : Number(row[field]);
  }
  for (const field of ["sku", "barcode", "hsnCode", "images", "options", "isActive"]) {
    if (changed(field)) changes[field] = row[field];
  }
  if (!changes.sku) delete changes.sku;
  if (changes.hsnCode === "") changes.hsnCode = null;
  if (changed("packed")) Object.assign(changes, toMeasurements(row.packed));
  if (!previous && row.openingStock !== "") changes.stock = Number(row.openingStock);
  return changes;
}

function readiness(row, shared) {
  const weight = row.packed.weight === "" ? shared : row.packed;
  const dimensions = axes.some((axis) => row.packed[axis] !== "") ? row.packed : shared;
  const kilograms = Number(weight.weight) * units[weight.unit];
  const missing = [];
  if (!(kilograms > 0 && kilograms <= 10)) missing.push("packed weight");
  if (!axes.every((axis) => Number(dimensions[axis]) > 0 && Number(dimensions[axis]) <= 1000))
    missing.push("packed dimensions");
  return missing;
}

export function ProductEditor({ product, initialBrand }) {
  const router = useRouter();
  const [original, setOriginal] = useState(() => ({
    ...initialForm(product),
    ...(!product && initialBrand && { brand: initialBrand }),
  }));
  const [form, setForm] = useState(original);
  const [error, setError] = useState();
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bulk, setBulk] = useState({ price: "", costPrice: "" });
  const { categories } = useCategories();
  const { brands } = useBrands();
  const [newEntities, setNewEntities] = useState({ category: [], brand: [] });
  function selectCreated(field, entity) {
    setNewEntities((previous) => ({ ...previous, [field]: [...previous[field], entity] }));
    update(field, entity._id);
  }
  const dirty = !same(form, original);
  const update = (key, value) => setForm((state) => ({ ...state, [key]: value }));
  const updateRow = (index, key, value) =>
    setForm((state) => ({
      ...state,
      variants: state.variants.map((row, i) => (i === index ? { ...row, [key]: value } : row)),
    }));

  useEffect(() => {
    if (!dirty) return;
    function protectUnload(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    function protectLink(event) {
      const link = event.target.closest?.("a[href]");
      if (
        !link ||
        link.target === "_blank" ||
        link.origin !== location.origin ||
        link.pathname === location.pathname ||
        event.metaKey ||
        event.ctrlKey
      )
        return;
      if (!window.confirm("Discard unsaved product changes?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", protectUnload);
    document.addEventListener("click", protectLink, true);
    return () => {
      window.removeEventListener("beforeunload", protectUnload);
      document.removeEventListener("click", protectLink, true);
    };
  }, [dirty]);

  function generate() {
    try {
      const { combinations } = generateCombinations(form.attributes);
      const existing = new Map(form.variants.map((row) => [combinationKey(row.options), row]));
      const template = form.variants.find((row) => row.options.length === 0);
      const rows = combinations.map((options) => {
        const key = combinationKey(options);
        const prior = existing.get(key);
        existing.delete(key);
        if (prior) return { ...prior, options };
        return {
          ...variantRow(),
          price: template?.price ?? "",
          salePrice: template?.salePrice ?? "",
          costPrice: template?.costPrice ?? "",
          options,
        };
      });
      update("variants", [
        ...rows,
        ...[...existing.values()]
          .filter((row) => row._id)
          .map((row) => ({ ...row, isActive: false })),
      ]);
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }

  function applyBulk() {
    try {
      update(
        "variants",
        form.variants.map((row) =>
          !row.isActive
            ? row
            : {
                ...row,
                ...(bulk.price !== "" && { price: bulk.price }),
                ...(bulk.costPrice !== "" && { costPrice: bulk.costPrice }),
              }
        )
      );
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }

  async function save(event) {
    event.preventDefault();
    const status = event.nativeEvent.submitter?.value || form.status;
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      if (!form.name.trim()) throw new Error("Enter a product title.");
      if (
        status === "active" &&
        (!plainDescription(form.description) || !form.category || !form.brand)
      )
        throw new Error("Add a description, category and brand before publishing.");
      if (form.variable && !same(form.attributes, original.attributes)) {
        const { combinations } = generateCombinations(form.attributes);
        const activeKeys = new Set(
          form.variants.filter((row) => row.isActive).map((row) => combinationKey(row.options))
        );
        const allowed = new Set(combinations.map(combinationKey));
        if (
          [...activeKeys].some((key) => !allowed.has(key)) ||
          form.variants.every((row) => row.options.length === 0)
        )
          throw new Error("Generate the variant combinations after changing attributes.");
      }
      const productFields = [
        "name",
        "description",
        "keyFeatures",
        "productDimensions",
        "category",
        "brand",
        "featured",
        "paymentPolicy",
        "shippingPolicy",
      ];
      const payload = Object.fromEntries(
        productFields
          .filter((field) => !product || form[field] !== original[field])
          .map((field) => [
            field,
            ["category", "brand"].includes(field) ? form[field] || null : form[field],
          ])
      );
      payload.status = status;
      if (!same(form.returnPolicy, original.returnPolicy)) {
        const { mode, types, windowDays, reasons } = form.returnPolicy;
        payload.returnPolicy =
          mode === "custom" ? { mode, types, windowDays: Number(windowDays), reasons } : { mode };
      }
      if (
        form.slug &&
        form.slug !== original.slug &&
        (product || form.slug !== slugFromTitle(form.name))
      )
        payload.slug = form.slug;
      if (!same(form.images, original.images))
        payload.images = form.images.map((image, position) => ({ ...image, position }));
      if (!same(form.packed, original.packed))
        payload.shippingDefaults = toMeasurements(form.packed);
      if (["metaTitle", "metaDescription", "keywords"].some((key) => form[key] !== original[key])) {
        payload.seo = {
          metaTitle: form.metaTitle,
          metaDescription: form.metaDescription,
          keywords: form.keywords
            .split(",")
            .map((word) => word.trim())
            .filter(Boolean),
        };
      }
      if (!same(form.attributes, original.attributes) || form.variable !== original.variable)
        payload.optionTypes = form.variable ? generateCombinations(form.attributes).types : [];
      const changes = { create: [], update: [] };
      for (const row of form.variants) {
        const previous = row._id ? original.variants.find((item) => item._id === row._id) : null;
        if (row.price === "" && !previous) {
          if (status === "active" && row.isActive)
            throw new Error("Enter an MRP for every active variant.");
          if (!same(row, variantRow()))
            throw new Error("Enter an MRP before saving this variant or its opening stock.");
          continue;
        }
        if (row.price === "" || (row.salePrice !== "" && Number(row.salePrice) > Number(row.price)))
          throw new Error("Enter an MRP and a selling price at or below it.");
        const fields = variantChanges(row, previous);
        if (!previous) changes.create.push(fields);
        else if (Object.keys(fields).length) changes.update.push({ id: row._id, changes: fields });
      }
      if (product && (changes.create.length || changes.update.length))
        payload.variantChanges = changes;
      if (!product && changes.create.length) {
        if (form.variable) payload.variants = changes.create;
        else payload.simpleVariant = changes.create[0];
      }
      const { data } = product
        ? await updateProduct(product._id, payload)
        : await createProduct(payload);
      const next = initialForm(data.data);
      setOriginal(next);
      setForm(next);
      setSaved(true);
      if (!product) router.replace(`/admin/products/${data.data._id}`);
    } catch (failure) {
      setError(failure.response?.data?.message ?? failure.message);
    } finally {
      setSaving(false);
    }
  }

  const activeRow = form.variants.find((row) => row.isActive) ?? form.variants[0];
  const simpleIndex = form.variants.indexOf(activeRow);
  const updateSimple = (key, value) => updateRow(simpleIndex, key, value);
  const missingShipping = form.variants.filter(
    (row) => row.isActive && readiness(row, form.packed).length > 0
  );
  const missingPublication = [
    [form.name.trim(), "title"],
    [plainDescription(form.description), "description"],
    [form.category, "category"],
    [form.brand, "brand"],
    [form.variants.some((row) => row.isActive && row.price !== ""), "sellable variant"],
  ]
    .filter(([present]) => !present)
    .map(([, label]) => label);
  const toggleVariants = (enabled) => {
    if (!enabled && form.variants.filter((row) => row.isActive).length > 1) {
      setError("Deactivate all but one variant before switching to a simple product.");
      return;
    }
    setForm((current) => ({
      ...current,
      variable: enabled,
      variants: enabled
        ? current.variants
        : current.variants.map((row, index) =>
            index === simpleIndex ? { ...row, options: [] } : row
          ),
    }));
    setError(null);
  };

  return (
    <div className="mx-auto grid max-w-5xl gap-5">
      <header className="grid gap-2">
        <Link
          href="/admin/products"
          className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground"
        >
          <ArrowLeft size={16} /> Products
        </Link>
        <h1 className="text-2xl font-semibold">
          {product ? form.name || "Edit product" : "New product"}
        </h1>
      </header>
      <form onSubmit={save} className="grid min-w-0 gap-6">
        <section className={layout} aria-labelledby="basic-information">
          <h2 id="basic-information" className={heading}>
            Basic information
          </h2>
          <EditorInput
            label="Product title"
            value={form.name}
            onChange={(name) =>
              setForm((state) => ({
                ...state,
                name,
                slug:
                  !product && (!state.slug || state.slug === slugFromTitle(state.name))
                    ? slugFromTitle(name)
                    : state.slug,
              }))
            }
            maxLength={200}
            required
          />
          <div className="grid gap-1">
            <span className="text-sm font-medium">Description</span>
            <DescriptionEditor
              value={form.description}
              onChange={(value) => update("description", value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ["category", "Category", categories, createCategory],
              ["brand", "Brand", brands, createBrand],
            ].map(([key, label, entities, create]) => {
              const options = [
                ...new Map(
                  [...entities, ...newEntities[key]].map((entity) => [entity._id, entity])
                ).values(),
              ];
              return (
                <div className="grid grid-cols-[1fr_auto] items-end gap-2" key={key}>
                  <EditorField label={label}>
                    <select
                      className={editorSelect}
                      value={form[key]}
                      onChange={(e) => update(key, e.target.value)}
                    >
                      <option value="">Select {label.toLowerCase()}</option>
                      {options.map((option) => (
                        <option key={option._id} value={option._id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  </EditorField>
                  <div className="pb-1">
                    <QuickCreateEntityDialog
                      label={label}
                      createFn={create}
                      onCreated={(entity) => selectCreated(key, entity)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <details className="grid gap-3 text-sm">
            <summary className="cursor-pointer font-medium">
              Key features and product dimensions
            </summary>
            <div className="mt-3 grid gap-3">
              <EditorField label="Key features">
                <Textarea
                  value={form.keyFeatures}
                  onChange={(e) => update("keyFeatures", e.target.value)}
                />
              </EditorField>
              <EditorInput
                label="Product dimensions (description)"
                value={form.productDimensions}
                onChange={(value) => update("productDimensions", value)}
              />
            </div>
          </details>
          <ImageUploader
            sortable
            label="Product images"
            maxImages={Math.max(4, form.images.length)}
            images={form.images}
            onChange={(value) => update("images", value)}
          />
        </section>
        <section className={layout} aria-labelledby="variant-heading">
          <h2 id="variant-heading" className={heading}>
            Variants
          </h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.variable}
              onChange={(e) => toggleVariants(e.target.checked)}
            />{" "}
            This product has variants
          </label>
          {form.variable && (
            <>
              {form.attributes.map((attribute, index) => (
                <div key={index} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
                  {[
                    ["name", "Attribute name"],
                    ["values", "Values, separated by commas"],
                  ].map(([key, label]) => (
                    <EditorInput
                      key={key}
                      label={label}
                      value={attribute[key]}
                      onChange={(value) =>
                        update(
                          "attributes",
                          form.attributes.map((entry, i) =>
                            i === index ? { ...entry, [key]: value } : entry
                          )
                        )
                      }
                    />
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      update(
                        "attributes",
                        form.attributes.filter((_, i) => i !== index)
                      )
                    }
                  >
                    Remove attribute
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={form.attributes.length >= 4}
                  onClick={() =>
                    update("attributes", [...form.attributes, { name: "", values: "" }])
                  }
                >
                  Add attribute
                </Button>
                <Button type="button" variant="secondary" onClick={generate}>
                  Generate combinations
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                Existing combinations keep their SKU and stock. Combinations removed from the
                attributes become inactive when you generate again.
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">
                  Update active variants in bulk
                </summary>
                <div className="mt-3 grid gap-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      ["price", "Bulk MRP (₹)"],
                      ["costPrice", "Bulk cost price (₹)"],
                    ].map(([key, label]) => (
                      <EditorInput
                        key={key}
                        label={label}
                        type="number"
                        min="0"
                        step="0.01"
                        value={bulk[key]}
                        onChange={(value) => setBulk({ ...bulk, [key]: value })}
                      />
                    ))}
                  </div>
                  <Button type="button" variant="outline" className="w-fit" onClick={applyBulk}>
                    Apply to active variants
                  </Button>
                </div>
              </details>
              <div className="divide-y divide-border/60 border-y border-border/60">
                {form.variants.map((row, index) => (
                  <details key={row._id ?? combinationKey(row.options)} className="py-3 text-sm">
                    <summary className="cursor-pointer font-medium">
                      {row.options.map(({ value }) => value).join(" / ") || "Default variant"} ·{" "}
                      {row.sku || "Automatic SKU"} · {row.isActive ? "Active" : "Inactive"}
                    </summary>
                    <div className="grid gap-3 pt-3">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={row.isActive}
                          onChange={(e) => updateRow(index, "isActive", e.target.checked)}
                        />{" "}
                        Active variant
                      </label>
                      <PriceFields
                        row={row}
                        update={(key, value) => updateRow(index, key, value)}
                      />
                      <InventoryFields
                        row={row}
                        update={(key, value) => updateRow(index, key, value)}
                      />
                    </div>
                    <div className="mt-4 space-y-2">
                      <h4 className="font-medium">
                        {row.options.map(({ value }) => value).join(" / ")} photos
                      </h4>
                      <p className="text-muted-foreground">
                        {row.images.length
                          ? "Using this variant’s photos. Remove all to use product photos."
                          : "Using product photos. Upload a separate set below to replace them for this variant."}
                      </p>
                      <ImageUploader
                        sortable
                        label="Variant images"
                        images={row.images}
                        onChange={(value) => updateRow(index, "images", value)}
                      />
                    </div>
                  </details>
                ))}
              </div>
            </>
          )}
        </section>
        {!form.variable && (
          <>
            <section className={layout} aria-labelledby="pricing-heading">
              <h2 id="pricing-heading" className={heading}>
                Pricing
              </h2>
              <PriceFields row={activeRow} update={updateSimple} />
              {activeRow.images.length > 0 && (
                <ImageUploader
                  sortable
                  label="Variant images"
                  images={activeRow.images}
                  onChange={(value) => updateSimple("images", value)}
                />
              )}
            </section>
            <section className={layout} aria-labelledby="inventory-heading">
              <h2 id="inventory-heading" className={heading}>
                Inventory
              </h2>
              <InventoryFields row={activeRow} update={updateSimple} />
            </section>
          </>
        )}
        <section className={layout} aria-labelledby="shipping-heading">
          <h2 id="shipping-heading" className={heading}>
            Shipping
          </h2>
          <p className="text-sm text-muted-foreground">
            Measure the packed item. Variants use these values unless they have their own packed
            measurements.
          </p>
          <Measurements
            values={form.packed}
            onChange={(key, value) => update("packed", { ...form.packed, [key]: value })}
          />
          {form.variants.map((row, index) =>
            (form.variable && row.isActive) ||
            (!form.variable &&
              row === activeRow &&
              (row.packed.weight !== "" || axes.some((axis) => row.packed[axis] !== ""))) ? (
              <ShippingException
                key={row._id ?? combinationKey(row.options)}
                row={row}
                shared={form.packed}
                onChange={(value) => updateRow(index, "packed", value)}
              />
            ) : null
          )}
          <EditorField label="Shipping policy">
            <select
              className={editorSelect}
              value={form.shippingPolicy}
              onChange={(e) => update("shippingPolicy", e.target.value)}
            >
              <option value="standard">Standard shipping</option>
              <option value="free">Free shipping</option>
            </select>
          </EditorField>
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {missingShipping.length
              ? `Check ${[...new Set(missingShipping.flatMap((row) => readiness(row, form.packed)))].join(" and ")} for ${missingShipping.length} active variant(s) before enabling carrier delivery.`
              : "Packed measurements complete for active variants."}
          </p>
        </section>
        <section className={layout} aria-labelledby="payment-heading">
          <h2 id="payment-heading" className={heading}>
            Payment
          </h2>
          <EditorField label="Allowed payment methods">
            <select
              className={editorSelect}
              value={form.paymentPolicy}
              onChange={(e) => update("paymentPolicy", e.target.value)}
            >
              <option value="all">All available payment methods</option>
              <option value="prepaid_only">Prepaid only</option>
              <option value="cod_only">Cash on delivery only</option>
            </select>
          </EditorField>
        </section>
        <section className={layout} aria-labelledby="returns-heading">
          <h2 id="returns-heading" className={heading}>
            Returns &amp; exchanges
          </h2>
          <EditorField label="Returns policy">
            <select
              className={editorSelect}
              value={form.returnPolicy.mode}
              onChange={(e) =>
                update(
                  "returnPolicy",
                  e.target.value === "custom"
                    ? { mode: "custom", types: [], windowDays: "", reasons: [] }
                    : { mode: e.target.value }
                )
              }
            >
              <option value="disabled">Self-service disabled</option>
              <option value="inherit">Use store defaults</option>
              <option value="custom">Use product policy</option>
            </select>
          </EditorField>
          {form.returnPolicy.mode === "custom" && (
            <>
              <EditorInput
                label="Eligibility window in days"
                type="number"
                min={1}
                max={3650}
                value={form.returnPolicy.windowDays}
                onChange={(windowDays) =>
                  update("returnPolicy", { ...form.returnPolicy, windowDays })
                }
              />
              {Object.entries({ types: returnTypes, reasons: returnReasons }).map(
                ([field, options]) => (
                  <fieldset key={field} className="flex flex-wrap gap-3 text-sm">
                    <legend className="mb-2">
                      {field === "types"
                        ? "Allowed resolutions"
                        : "Limit to selected reasons (optional)"}
                    </legend>
                    {Object.entries(options).map(([value, label]) => {
                      const selected = form.returnPolicy[field] ?? [];
                      return (
                        <label className="flex items-center gap-2" key={value}>
                          <input
                            type="checkbox"
                            checked={selected.includes(value)}
                            onChange={({ target }) =>
                              update("returnPolicy", {
                                ...form.returnPolicy,
                                [field]: target.checked
                                  ? [...selected, value]
                                  : selected.filter((item) => item !== value),
                              })
                            }
                          />
                          {label}
                        </label>
                      );
                    })}
                  </fieldset>
                )
              )}
            </>
          )}
        </section>
        <section className={layout} aria-labelledby="publication-heading">
          <h2 id="publication-heading" className={heading}>
            Search and publication
          </h2>
          <EditorInput
            label="Product URL slug"
            value={form.slug}
            onChange={(value) => update("slug", value)}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            disabled={Boolean(
              product && (original.status !== "draft" || original.canonicalSlugLocked)
            )}
          />
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Search listing</summary>
            <div className="mt-3 grid gap-3">
              <EditorInput
                label="Page title"
                value={form.metaTitle}
                onChange={(value) => update("metaTitle", value)}
              />
              <EditorField label="Meta description">
                <Textarea
                  value={form.metaDescription}
                  onChange={(e) => update("metaDescription", e.target.value)}
                />
              </EditorField>
              <EditorInput
                label="Keywords, separated by commas"
                value={form.keywords}
                onChange={(value) => update("keywords", value)}
              />
              <div className="grid gap-1 break-words rounded-md bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">
                  /product/{form.slug || "product-url"}
                </p>
                <p className="font-medium">{form.metaTitle || form.name || "Product title"}</p>
                <p className="line-clamp-2 text-muted-foreground">
                  {form.metaDescription || plainDescription(form.description)}
                </p>
              </div>
            </div>
          </details>
          <div className="grid gap-3 sm:grid-cols-2">
            <EditorField label="Status">
              <select
                className={editorSelect}
                value={form.status}
                onChange={(e) => update("status", e.target.value)}
              >
                <option value="draft">Draft</option>
                <option value="active">Active</option>
                <option value="archived">Archived</option>
              </select>
            </EditorField>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox"
                checked={form.featured}
                onChange={(e) => update("featured", e.target.checked)}
              />{" "}
              Featured product
            </label>
          </div>
          {missingPublication.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Required to publish: {missingPublication.join(", ")}.
            </p>
          )}
        </section>
        <footer className="sticky bottom-0 z-10 grid gap-2 border-t bg-background py-3 sm:flex sm:items-center sm:justify-between">
          <div aria-live="polite" className="text-sm">
            <p className={error ? "text-destructive" : "text-muted-foreground"}>
              {error ||
                (saving ? "Saving…" : dirty ? "Unsaved changes" : saved ? "Product saved" : "")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {product && original.status === "active" && (
              <a
                href={`/product/${original.slug}`}
                target="_blank"
                rel="noreferrer"
                className="px-2 py-1 text-sm underline underline-offset-4"
              >
                Preview product
              </a>
            )}
            <DraftProductPreview
              trigger={
                <Button type="button" variant="ghost">
                  {original.status === "active" ? "Preview changes" : "Preview draft"}
                </Button>
              }
              product={{
                name: form.name,
                brand: [...brands, ...newEntities.brand].find((brand) => brand._id === form.brand),
                description: form.description,
                keyFeatures: form.keyFeatures,
                productDimensions: form.productDimensions,
                images: form.images,
                variants: (form.variable ? form.variants : [activeRow]).map((row, index) => ({
                  ...row,
                  _id: row._id || "preview-" + index,
                  stock: row.stock ?? Number(row.openingStock),
                  options: form.variable ? row.options : [],
                  ...Object.fromEntries(
                    numericFields.map((key) => [
                      key,
                      row[key] === "" ? undefined : Number(row[key]),
                    ])
                  ),
                })),
              }}
            />

            {(!product || form.status === "draft") && (
              <Button type="submit" value="draft" variant="outline" disabled={saving}>
                Save draft
              </Button>
            )}
            {product && (
              <Button
                type="submit"
                disabled={saving || !dirty}
                variant={form.status === "draft" ? "outline" : "default"}
              >
                Update product
              </Button>
            )}
            {(!product || original.status !== "active") && form.status !== "archived" && (
              <Button type="submit" value="active" disabled={saving}>
                Publish
              </Button>
            )}
          </div>
        </footer>
      </form>
    </div>
  );
}
