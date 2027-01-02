import { sanitizeDescription, descriptionText } from "../../utils/productDescription.js";
import { z } from "zod";
import { objectId } from "../shared.js";
import { KG_PER_UNIT, PARCEL_LIMITS, packedWeightKg } from "../../services/catalogShipping.js";

const imageSchema = z.object({
  url: z.string().url("Invalid image URL"),
  fileId: z.string().nullable().optional(),
  source: z.enum(["imagekit", "external"]).optional().default("imagekit"),
  altText: z.string().trim().optional(),
  position: z.number().int().min(0).optional(),
});

// ------ Brand ------
// Note: slug is auto-generated server-side from `name` in the controller,
// so it's intentionally not part of this schema.

export const createBrandSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Brand name must be at least 2 characters")
    .max(100, "Brand name cannot exceed 100 characters"),

  logo: z.string().url("Invalid logo URL").optional(),

  isActive: z.boolean().optional(),
});

export const updateBrandSchema = createBrandSchema.partial();

// ------- Category -------
// Note: slug is auto-generated server-side from `name`, same as Brand.

export const createCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters")
    .max(100, "Category name cannot exceed 100 characters"),

  description: z.string().trim().optional(),

  parent: objectId.nullable().optional(),

  isActive: z.boolean().optional(),

  image: z
    .object({
      url: z.string().optional().or(z.literal("")),
      fileId: z.string().optional().or(z.literal("")),
    })
    .optional(),
});

export const updateCategorySchema = createCategorySchema.partial();

// --------- Product Variant ---------

// base schema kept separate (no refine) so both create and update
// can independently apply .partial() / .omit() before adding refine checks
const money = z
  .number()
  .min(0)
  .refine((value) => {
    const paise = Math.round(value * 100);
    return Number.isSafeInteger(paise) && paise / 100 === value;
  }, "Enter a price in rupees with at most two decimal places");
const dimension = z.number().positive().max(PARCEL_LIMITS.dimensionCm);
const dimensionsCm = z.object({ length: dimension, width: dimension, height: dimension });
const weight = z
  .object({
    value: z.number().positive(),
    unit: z.enum(Object.keys(KG_PER_UNIT)),
  })
  .refine(
    (value) => packedWeightKg(value) <= PARCEL_LIMITS.weightKg,
    "Packed weight must be at most 10 kg"
  );

const baseVariantSchema = z.object({
  product: objectId,

  sku: z.string().trim().min(1, "SKU is required").max(100).optional(),

  barcode: z.string().trim().optional(),

  options: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Option name is required"),
        value: z.string().trim().min(1, "Option value is required"),
      })
    )
    .optional(),

  price: money,
  salePrice: money.nullable().optional(),
  costPrice: money.nullable().optional(),

  stock: z
    .number({
      invalid_type_error: "Stock must be a number",
    })
    .int()
    .min(0, "Stock cannot be negative")
    .optional(),

  dimensionsCm: dimensionsCm.nullable().optional(),
  hsnCode: z
    .string()
    .regex(/^\d{4,8}$/)
    .nullable()
    .optional(),
  weight: weight.nullable().optional(),
  gstRate: z.number().min(0).max(100).nullable().optional(),
  lowStockThreshold: z.number().int().min(0).nullable().optional(),
  minPurchaseQuantity: z.number().int().min(1).nullable().optional(),
  maxPurchaseQuantity: z.number().int().min(1).nullable().optional(),

  images: z
    .array(
      z.object({
        url: z.string().url("Invalid image URL"),
        fileId: z.string().nullable().optional(),
      })
    )
    .max(4, "A variant can have at most 4 images")
    .optional(),

  isActive: z.boolean().optional(),
});

// shared check: salePrice, if present, must not exceed price
const salePriceCheck = (data) =>
  data.salePrice == null || data.price == null || data.salePrice <= data.price;
const salePriceCheckOptions = {
  message: "Sale price cannot be greater than price",
  path: ["salePrice"],
};

export const createVariantSchema = baseVariantSchema.refine(salePriceCheck, salePriceCheckOptions);

// Used when creating a product with nested variants.
// Product ID doesn't exist yet, so omit it.
export const nestedCreateVariantSchema = baseVariantSchema
  .omit({ product: true })
  .refine(salePriceCheck, salePriceCheckOptions);

// `product` is deliberately excluded from updates — a variant shouldn't be
// reassignable to a different product through an edit request.
// `stock` is deliberately excluded — stock is ledger-only, mutated exclusively
// via POST /inventory/movements (adjustStock). Direct writes are blocked here
// to ensure the inventory movement history is always the source of truth.
export const updateVariantSchema = baseVariantSchema
  .omit({ product: true, stock: true })
  .partial()
  .refine(salePriceCheck, salePriceCheckOptions);

// ------- Product --------
// Note: slug is auto-generated server-side from `name`, same as Brand/Category.

const baseProductSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Product name must be at least 2 characters")
    .max(200, "Product name cannot exceed 200 characters"),

  description: z
    .string()
    .trim()
    .transform(sanitizeDescription)
    .refine((val) => descriptionText(val).split(/\s+/).filter(Boolean).length <= 500, {
      message: "Description cannot exceed 500 words",
    }),

  keyFeatures: z.string().trim().optional(),

  productDimensions: z.string().trim().optional(),

  category: objectId.nullable().optional(),

  brand: objectId.nullable().optional(),
  slug: z
    .string()
    .trim()
    .max(200)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  shippingDefaults: z
    .object({
      weight: weight.nullable().optional(),
      dimensionsCm: dimensionsCm.nullable().optional(),
    })
    .nullable()
    .optional(),
  shippingPolicy: z.enum(["standard", "free"]).optional(),

  status: z.enum(["draft", "active", "archived"]).optional(),
  draftSku: z.string().trim().min(1).max(100).optional(),

  featured: z.boolean().optional(),

  images: z.array(imageSchema).optional(),
  attributeGalleries: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        value: z.string().trim().min(1).max(150),
        images: z.array(imageSchema).min(1).max(4),
      })
    )
    .max(100)
    .refine(
      (entries) =>
        new Set(
          entries.map(({ name, value }) =>
            JSON.stringify([name.toLowerCase(), value.toLowerCase()])
          )
        ).size === entries.length,
      "Each option can have one shared gallery"
    )
    .optional(),

  seo: z
    .object({
      metaTitle: z.string().trim().optional(),
      metaDescription: z.string().trim().optional(),
      keywords: z.array(z.string().trim()).optional(),
    })
    .optional(),

  optionTypes: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Option type name is required"),
        values: z.array(z.string().trim().min(1)).min(1, "Add at least one value"),
      })
    )
    .max(4)
    .optional(),

  variantDefaults: z
    .object({
      price: money.nullable().optional(),
      salePrice: money.nullable().optional(),
      costPrice: money.nullable().optional(),
      openingStock: z.number().int().min(0).optional(),
      lowStockThreshold: z.number().int().min(0).nullable().optional(),
      minPurchaseQuantity: z.number().int().min(1).nullable().optional(),
      maxPurchaseQuantity: z.number().int().min(1).nullable().optional(),
    })
    .refine(salePriceCheck, salePriceCheckOptions)
    .refine(
      (values) =>
        values.maxPurchaseQuantity == null ||
        values.maxPurchaseQuantity >= (values.minPurchaseQuantity ?? 1),
      "Maximum purchase quantity must be at least the minimum"
    )
    .optional(),

  variants: z.array(nestedCreateVariantSchema).min(1).max(100).optional(),
});

export const createProductSchema = baseProductSchema
  .extend({
    description: baseProductSchema.shape.description.optional(),
    simpleVariant: nestedCreateVariantSchema.optional(),
    keyFeatures: z.string().trim().optional().default(""),
    productDimensions: z.string().trim().optional().default(""),
  })
  .refine(
    (value) => !value.simpleVariant || !value.variants?.length,
    "Provide simple pricing or a variant list"
  );

export const updateProductSchema = baseProductSchema.partial().extend({
  variantChanges: z
    .object({
      create: z.array(nestedCreateVariantSchema).max(100).optional(),
      update: z
        .array(z.object({ id: objectId, changes: updateVariantSchema }))
        .max(100)
        .optional(),
    })
    .optional(),
});
