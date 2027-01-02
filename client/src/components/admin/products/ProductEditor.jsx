"use client";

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
import {
  AttributeGalleries,
  inheritedGallery,
  sharedGallery,
  useCatalogImageUpload,
  VariantGallery,
} from "./CatalogGalleries";
import { VariantMatrix, variantName } from "./VariantMatrix";
import { useConfirm } from "@/hooks/shared/useConfirm";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { formatPrice } from "@/lib/formatCurrency";
import { QuickCreateEntityDialog } from "./QuickCreateEntityDialog";
import {
  EditorField,
  EditorInput,
  editorSelect,
  InventoryFields,
  Measurements,
  PriceFields,
  TaxFields,
} from "./ProductEditorFields";
import { useCategories } from "@/hooks/admin/useCategories";
import { useBrands } from "@/hooks/admin/useBrands";
import { createProduct, updateProduct } from "@/services/admin/products";
import {
  combinationKey,
  generateCombinations,
  slugFromTitle,
  variationDefaults,
  newSku,
} from "@/lib/catalogEditor.mjs";
import { activationTarget } from "@/lib/catalogActivation.mjs";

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
  const generatedSku = variant._id ? undefined : variant.sku || newSku(variant.options);

  return {
    ...Object.fromEntries(numericFields.map((key) => [key, variant[key] ?? ""])),
    sku: variant.sku ?? generatedSku ?? "",
    generatedSku,
    barcode: variant.barcode ?? "",
    hsnCode: variant.hsnCode ?? "",
    isActive: variant.isActive ?? true,
    options: variant.options ?? [],
    stock: variant.stock,
    images: variant.images ?? [],
    _id: variant._id,
    openingStock: variant._id ? "" : (variant.openingStock ?? 0),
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
    variants: variants.length
      ? variants
      : [variantRow({ ...variationDefaults, ...p.variantDefaults, sku: p.draftSku })],
    defaults: Object.fromEntries(
      Object.entries({ ...variationDefaults, ...p.variantDefaults }).map(([key, value]) => [
        key,
        value ?? "",
      ])
    ),
    attributeGalleries: (p.attributeGalleries ?? []).map(({ name, value, images }) => ({
      name,
      value,
      images: images.map(({ url, fileId, altText }) => ({ url, fileId, altText })),
    })),
    variable: types.length > 0 || variants.filter((row) => row.isActive).length > 1,
    attributes: types.map(({ name, values }) => ({ name, values: values.join(", ") })),
    packed: measurements(p.shippingDefaults),
    shippingPolicy: p.shippingPolicy ?? "standard",
    status: p.status ?? "draft",
    featured: p.featured ?? false,
    metaTitle: p.seo?.metaTitle ?? "",
    metaDescription: p.seo?.metaDescription ?? "",
    keywords: (p.seo?.keywords ?? []).join(", "),
  };
}

function ShippingException({ row, id, shared, onChange }) {
  const p = row.packed;
  const [weight, setWeight] = useState(p.weight !== "");
  const [dimensions, setDimensions] = useState(axes.some((axis) => p[axis] !== ""));
  const name = row.options.map(({ value }) => value).join(" / ") || "Default variant";
  const effective = p.weight === "" ? shared : p;
  const box = axes.some((key) => p[key] !== "") ? p : shared;
  return (
    <details
      id={id}
      data-shared-measurements={(!weight && !dimensions) || undefined}
      className="scroll-mt-24 border-t py-3 text-sm"
    >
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

function shippingProblems(row, shared) {
  const weight = row.packed.weight === "" ? shared : row.packed;
  const dimensions = axes.some((axis) => row.packed[axis] !== "") ? row.packed : shared;
  const kilograms = Number(weight.weight) * units[weight.unit];
  const missing = [];
  if (!(kilograms > 0 && kilograms <= 10))
    missing.push({
      inherited: weight === shared,
      message: "Enter a packed weight above zero and at most 10 kg.",
    });
  if (!axes.every((axis) => Number(dimensions[axis]) > 0 && Number(dimensions[axis]) <= 1000))
    missing.push({
      inherited: dimensions === shared,
      message: "Enter the packed length, width and height, at most 1,000 cm each.",
    });
  return missing;
}

function focusReadiness(target) {
  let element =
    document.getElementById(target) ??
    (target.startsWith("shipping-") ? document.getElementById("shipping-heading") : null);
  if (!element) return;
  if (element.hasAttribute("data-shared-measurements"))
    element = document.getElementById("shipping-heading") ?? element;
  let details = element.closest("details");
  while (details) {
    details.open = true;
    details = details.parentElement.closest("details");
  }
  element.scrollIntoView({ block: "start" });
  (element.matches("details") ? element.querySelector("summary") : element).focus({
    preventScroll: true,
  });
}

export function ProductEditor({ product, initialBrand }) {
  const router = useRouter();
  const [original, setOriginal] = useState(() => ({
    ...initialForm(product),
    ...(!product && initialBrand && { brand: initialBrand }),
  }));
  const [form, setForm] = useState(original);
  const [error, setError] = useState();
  const [serverPublication, setServerPublication] = useState(product?.publication);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const uploadService = useCatalogImageUpload();
  const { confirmState, requestConfirm, handleConfirm, handleCancel } = useConfirm();
  const { categories, create: createCategory } = useCategories();
  const { brands, create: createBrand } = useBrands();
  const dirty = !same(form, original);
  const update = (key, value) => setForm((state) => ({ ...state, [key]: value }));
  const updateRow = (index, key, value) =>
    setForm((state) => ({
      ...state,
      variants: state.variants.map((row, i) => (i === index ? { ...row, [key]: value } : row)),
    }));

  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (target) focusReadiness(target);
  }, []);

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
        return variantRow({
          ...form.defaults,
          price: form.defaults.price === "" ? (template?.price ?? "") : form.defaults.price,
          options,
        });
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

  function updateAdjustedStock(movements) {
    const stocks = new Map(movements.map((movement) => [movement.variant, movement.newStock]));
    const update = (current) => ({
      ...current,
      variants: current.variants.map((row) =>
        stocks.has(row._id) ? { ...row, stock: stocks.get(row._id) } : row
      ),
    });
    setOriginal(update);
    setForm(update);
  }

  function renderImages(row, index, selected = []) {
    const apply = (images) =>
      requestConfirm({
        title: "Apply this image set?",
        description: "Selected variants will use these images as their individual overrides.",
        confirmLabel: "Apply images",
        onConfirm: () =>
          update(
            "variants",
            form.variants.map((entry, offset) =>
              selected.includes(offset) ? { ...entry, images } : entry
            )
          ),
      });
    return (
      <VariantGallery
        id={activationTarget("images", row._id ?? index)}
        row={row}
        inherited={inheritedGallery(form, row)}
        shared={sharedGallery(form, row)}
        uploadService={uploadService}
        onChange={(images) =>
          setForm((current) => ({
            ...current,
            variants: current.variants.map((entry) =>
              (entry._id ?? entry.generatedSku) === (row._id ?? row.generatedSku)
                ? { ...entry, images }
                : entry
            ),
          }))
        }
        onApply={selected.length ? apply : undefined}
      />
    );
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
        original.status !== "active" &&
        (missingPublication.length ||
          missingShipping.length ||
          variantProblems.some((item) => !item.serverOnly))
      ) {
        focusReadiness("activation-checklist");
        throw new Error("Fix the required fields before publishing.");
      }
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
      if (
        form.slug &&
        form.slug !== original.slug &&
        (product || form.slug !== slugFromTitle(form.name))
      )
        payload.slug = form.slug;
      if (!same(form.images, original.images))
        payload.images = form.images.map((image, position) => ({ ...image, position }));
      if (!same(form.attributeGalleries, original.attributeGalleries))
        payload.attributeGalleries = form.attributeGalleries.map(({ name, value, images }) => ({
          name,
          value,
          images: images.map(({ url, fileId, altText }) => ({ url, fileId, altText })),
        }));
      if (!same(form.defaults, original.defaults)) {
        payload.variantDefaults = Object.fromEntries(
          Object.entries(form.defaults).map(([field, value]) => [
            field,
            value === "" ? (field === "openingStock" ? 0 : null) : Number(value),
          ])
        );
      }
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
          if (
            form.variable ||
            !same({ ...row, sku: original.variants[0]?.sku }, original.variants[0])
          )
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
      if (!form.variable && !form.variants.some((row) => row._id) && !changes.create.length)
        payload.draftSku = form.variants[0].sku;
      const { data } = product
        ? await updateProduct(product._id, payload)
        : await createProduct(payload);
      const next = initialForm(data.data);
      setOriginal(next);
      setForm(next);
      setSaved(true);
      if (!product) router.replace(`/admin/products/${data.data._id}`);
    } catch (failure) {
      const result = failure.response?.data;
      if (result?.fields?.publication) {
        setServerPublication(result.fields.publication);
        focusReadiness("activation-checklist");
      }
      if (result?.code === "DUPLICATE_SKU" && result.fields?.sku) {
        const { sku, variantId } = result.fields;
        setServerPublication((current) => ({
          variants: [
            ...(current?.variants ?? []).filter((variant) => variant.variantId !== variantId),
            { sku, variantId, issues: [{ field: "sku", message: result.message }] },
          ],
        }));
        focusReadiness(variantId ? activationTarget("sku", variantId) : "activation-checklist");
      }
      setError(failure.response?.data?.message ?? failure.message);
    } finally {
      setSaving(false);
    }
  }

  const activeRow = form.variants.find((row) => row.isActive) ?? form.variants[0];
  const simpleIndex = form.variants.indexOf(activeRow);
  const updateSimple = (key, value) => updateRow(simpleIndex, key, value);
  const activeVariants = form.variants.flatMap((row, index) =>
    row.isActive ? [{ row, index }] : []
  );
  const noGallery =
    !form.images.length &&
    !activeVariants.some(({ row }) => row.images.length || inheritedGallery(form, row).length);
  const skuCounts = new Map();
  for (const { sku } of form.variants) {
    const key = sku.trim().toUpperCase();
    if (key) skuCounts.set(key, (skuCounts.get(key) ?? 0) + 1);
  }
  const fieldTarget = (row, index) => (field) => activationTarget(field, row._id ?? index);
  const sharedShippingMessages = new Set();
  let affectedBySharedShipping = 0;
  const missingShipping = activeVariants.flatMap(({ row, index }) => {
    const problems = shippingProblems(row, form.packed);
    const inherited = problems.filter((problem) => problem.inherited);
    if (inherited.length) affectedBySharedShipping++;
    for (const { message } of inherited) sharedShippingMessages.add(message);
    const messages = problems.filter((problem) => !problem.inherited).map(({ message }) => message);
    return messages.length
      ? [
          {
            name: variantName(row),
            target: `shipping-${row._id ?? index}`,
            messages,
          },
        ]
      : [];
  });
  if (sharedShippingMessages.size)
    missingShipping.unshift({
      name: `Shared shipping · ${affectedBySharedShipping} ${affectedBySharedShipping === 1 ? "variant" : "variants"}`,
      target: "shipping-heading",
      messages: [...sharedShippingMessages],
    });
  const variantProblems = activeVariants.flatMap(({ row, index }) => {
    const items = [];
    const sku = row.sku.trim().toUpperCase();
    const issue = (field, message, serverOnly = false) =>
      items.push({
        name: variantName(row),
        target: fieldTarget(row, index)(field),
        messages: [message],
        serverOnly,
      });
    const saved = serverPublication?.variants?.find(
      (variant) =>
        (!variant.variantId || variant.variantId === row._id) &&
        variant.sku?.trim().toUpperCase() === sku
    );
    if (!noGallery && !row.images.length && !inheritedGallery(form, row).length)
      issue("images", "Upload an image for this variant or add a product image.");
    if (row._id && !sku) issue("sku", "Enter a unique SKU.");
    else if (skuCounts.get(sku) > 1) issue("sku", "Enter a different SKU for this variant.");
    else if (saved?.issues) {
      const duplicate = saved.issues.find(({ field }) => field === "sku");
      if (duplicate) issue("sku", duplicate.message, true);
    }
    if (row.price === "" || Number(row.price) < 0) issue("price", "Enter an MRP of zero or more.");
    if (
      row.salePrice !== "" &&
      (Number(row.salePrice) < 0 || Number(row.salePrice) > Number(row.price))
    )
      issue(
        "salePrice",
        "Enter a selling price between zero and the MRP, or leave it blank to use MRP."
      );
    return items;
  });
  const taxWarnings = activeVariants.flatMap(({ row, index }) => {
    const messages = [];
    if (!row.hsnCode.trim()) messages.push("Add the applicable HSN code.");
    if (row.gstRate === "") messages.push("Enter the applicable GST rate.");
    return messages.length
      ? [
          {
            name: variantName(row),
            target: fieldTarget(row, index)(row.hsnCode.trim() ? "gstRate" : "hsnCode"),
            messages,
          },
        ]
      : [];
  });
  const missingPublication = [
    [plainDescription(form.description), "description", "Add a description."],
    [form.category, "category", "Select a category."],
    [form.brand, "brand", "Select a brand."],
    [!noGallery, "images", "Add a product image."],
    [activeVariants.length > 0, "variants", "Add or enable at least one variant."],
  ]
    .filter(([present]) => !present)
    .map(([, field, message]) => ({ target: activationTarget(field), messages: [message] }));

  function readinessLinks(entries) {
    return (
      <ul className="grid list-disc gap-1 pl-5 text-sm">
        {entries.map(({ name, target, messages }) => (
          <li key={target}>
            <a
              className="underline underline-offset-2"
              href={`#${target}`}
              onClick={(event) => {
                event.preventDefault();
                focusReadiness(target);
              }}
            >
              {name && `${name} · `}
              {messages.join(" ")}
            </a>
          </li>
        ))}
      </ul>
    );
  }
  const totalStock = activeVariants.reduce(
    (sum, { row }) => sum + Number(row.stock ?? row.openingStock ?? 0),
    0
  );
  const prices = activeVariants.flatMap(({ row }) =>
    row.price === "" ? [] : [Number(row.salePrice === "" ? row.price : row.salePrice)]
  );
  const minimumPrice = Math.min(...prices);
  const maximumPrice = Math.max(...prices);
  const priceRange = prices.length
    ? minimumPrice === maximumPrice
      ? formatPrice(minimumPrice)
      : formatPrice(minimumPrice) + " – " + formatPrice(maximumPrice)
    : null;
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
    <div className="grid w-full min-w-0 gap-5">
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
      <form
        onSubmit={save}
        className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(16rem,3fr)] xl:items-start"
      >
        <datalist id="low-stock-presets">
          {[5, 10, 20, 25, 50].map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
        <div className="grid min-w-0 gap-6 xl:col-start-1 xl:row-start-1">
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
            <div id="product-description" tabIndex={-1} className="grid scroll-mt-24 gap-1">
              <span className="text-sm font-medium">Description</span>
              <DescriptionEditor
                value={form.description}
                onChange={(value) => update("description", value)}
              />
            </div>
            <details className="grid gap-3 text-sm">
              <summary className="cursor-pointer font-medium">
                Key features and product dimensions
              </summary>
              <div className="mt-3 grid gap-3">
                <EditorField label="Key features">
                  <Textarea
                    placeholder={"One feature per line, e.g. Non-slip surface"}
                    value={form.keyFeatures}
                    onChange={(e) => update("keyFeatures", e.target.value)}
                  />
                </EditorField>
                <EditorInput
                  label="Product dimensions"
                  placeholder="For customers, e.g. 45 cm diameter"
                  value={form.productDimensions}
                  onChange={(value) => update("productDimensions", value)}
                />
              </div>
            </details>
            <div id="product-gallery" className="grid gap-3 scroll-mt-24" tabIndex={-1}>
              <h3 className="font-medium">Product gallery</h3>
              <p className="text-sm text-muted-foreground">
                These images apply to every variant that uses the product gallery.
              </p>
              <ImageUploader
                sortable
                label="Product images"
                uploadService={uploadService}
                maxImages={Math.max(4, form.images.length)}
                images={form.images}
                onChange={(value) => update("images", value)}
              />
              {form.variable && (
                <AttributeGalleries
                  rows={form.variants}
                  galleries={form.attributeGalleries}
                  uploadService={uploadService}
                  onChange={(change) =>
                    setForm((current) => ({
                      ...current,
                      attributeGalleries: change(current.attributeGalleries),
                    }))
                  }
                />
              )}
            </div>
          </section>
          <section className={layout} aria-labelledby="variant-heading">
            <h2 id="variant-heading" tabIndex={-1} className={heading}>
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
                <a
                  href="#product-gallery"
                  className="w-fit text-sm underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    focusReadiness("product-gallery");
                  }}
                >
                  Manage images shared by colour or other options
                </a>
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
                <VariantMatrix
                  productId={product?._id}
                  rows={form.variants}
                  defaults={form.defaults}
                  setDefaults={(values) => update("defaults", values)}
                  updateRow={updateRow}
                  setRows={(rows) => update("variants", rows)}
                  variantProblems={variantProblems}
                  renderImages={renderImages}
                  onStockAdjusted={updateAdjustedStock}
                />
              </>
            )}
          </section>
          {!form.variable && (
            <>
              <section className={layout} aria-labelledby="pricing-heading">
                <h2 id="pricing-heading" tabIndex={-1} className={heading}>
                  Pricing
                </h2>
                <PriceFields
                  row={activeRow}
                  update={updateSimple}
                  target={fieldTarget(activeRow, simpleIndex)}
                />
                <TaxFields
                  row={activeRow}
                  update={updateSimple}
                  target={fieldTarget(activeRow, simpleIndex)}
                />
                {renderImages(activeRow, simpleIndex)}
              </section>
              <section
                id={activeRow._id ? `variant-${activeRow._id}` : undefined}
                tabIndex={-1}
                className={layout}
                aria-labelledby="inventory-heading"
              >
                <h2 id="inventory-heading" className={heading}>
                  Inventory
                </h2>
                {!activeRow.isActive && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => updateSimple("isActive", true)}
                  >
                    Enable variant
                  </Button>
                )}
                <InventoryFields
                  row={activeRow}
                  update={updateSimple}
                  target={fieldTarget(activeRow, simpleIndex)}
                />
              </section>
            </>
          )}
          <section className={layout} aria-labelledby="shipping-heading">
            <h2 id="shipping-heading" tabIndex={-1} className={heading}>
              Shipping
            </h2>
            <p className="text-sm text-muted-foreground">
              Enter the weight and dimensions as packed for delivery. For example, 250 g and 20 × 15
              × 4 cm. Variants can override these measurements.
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
                  id={`shipping-${row._id ?? index}`}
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
          </section>
        </div>
        <aside
          aria-label="Publishing settings"
          tabIndex={0}
          className="grid min-w-0 content-start gap-6 xl:sticky xl:top-4 xl:col-start-2 xl:row-start-1 xl:max-h-[calc(100dvh-9rem)] xl:self-start xl:overflow-y-auto xl:pr-2 xl:[scrollbar-width:none] xl:[&::-webkit-scrollbar]:hidden"
        >
          {missingPublication.length + variantProblems.length + missingShipping.length > 0 && (
            <details className="border-b border-border/50 pb-4">
              <summary
                id="activation-checklist"
                className="cursor-pointer rounded py-2 font-semibold focus-visible:outline-2 focus-visible:outline-ring"
              >
                Required to publish{" "}
                <span className="ml-1 font-normal text-muted-foreground">
                  ({missingPublication.length + variantProblems.length + missingShipping.length})
                </span>
              </summary>
              <div className="pt-2">
                {readinessLinks([...missingPublication, ...variantProblems, ...missingShipping])}
              </div>
            </details>
          )}
          <section className={layout} aria-labelledby="publication-heading">
            <h2 id="publication-heading" tabIndex={-1} className={heading}>
              Search and publication
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              {[
                ["category", "Category", categories, createCategory],
                ["brand", "Brand", brands, createBrand],
              ].map(([key, label, entities, create]) => {
                const options = entities.filter(
                  (entity) => entity.isActive !== false || entity._id === form[key]
                );
                return (
                  <div className="grid grid-cols-[1fr_auto] items-end gap-2" key={key}>
                    <EditorField label={label}>
                      <select
                        id={`product-${key}`}
                        className={editorSelect}
                        value={form[key]}
                        onChange={(e) => update(key, e.target.value)}
                      >
                        <option value="">Select {label.toLowerCase()}</option>
                        {options.map((option) => (
                          <option key={option._id} value={option._id}>
                            {option.name}
                            {option.isActive === false && " (inactive)"}
                          </option>
                        ))}
                      </select>
                    </EditorField>
                    <div className="pb-1">
                      <QuickCreateEntityDialog
                        label={label}
                        createFn={create}
                        onCreated={(entity) => update(key, entity._id)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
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
              <p className="text-xs text-muted-foreground sm:col-span-2">
                Featured products appear first when shoppers sort by Featured.
              </p>
            </div>
            {taxWarnings.length > 0 && (
              <details className="space-y-2 text-muted-foreground">
                <summary className="cursor-pointer text-sm font-medium">
                  Optional tax details ({taxWarnings.length})
                </summary>
                {readinessLinks(taxWarnings)}
              </details>
            )}
          </section>
          <section className="grid gap-2 text-sm" aria-label="Variant totals">
            <p>
              {activeVariants.length} active of {form.variants.length} variants · {totalStock} in
              stock
            </p>
            {priceRange && <p className="text-muted-foreground">{priceRange}</p>}
          </section>
        </aside>
        <footer className="sticky bottom-0 xl:col-span-2 z-10 grid gap-2 border-t bg-background py-3 sm:flex sm:items-center sm:justify-between">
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
                brand: brands.find((brand) => brand._id === form.brand),
                description: form.description,
                keyFeatures: form.keyFeatures,
                productDimensions: form.productDimensions,
                images: form.images,
                variants: (form.variable ? form.variants : [activeRow]).map((row, index) => ({
                  ...row,
                  _id: row._id || "preview-" + index,
                  stock: row.stock ?? Number(row.openingStock),
                  options: form.variable ? row.options : [],
                  images: row.images.length ? row.images : inheritedGallery(form, row),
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
      <ConfirmDialog {...confirmState} onConfirm={handleConfirm} onCancel={handleCancel} />
    </div>
  );
}
