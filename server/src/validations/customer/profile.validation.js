import { z } from "zod";
import { objectId } from "../shared.js";

const text = (label, max) =>
  z
    .string()
    .trim()
    .min(1, label + " is required")
    .max(max);
export const personName = text("Full name", 120).refine(
  (value) => /\p{L}/u.test(value) && /^[\p{L}\p{M} .’'-]+$/u.test(value),
  "Enter a valid full name"
);
const locality = (label) =>
  text(label, 100).refine(
    (value) => /\p{L}/u.test(value) && !/[\p{Cc}]/u.test(value),
    "Enter a valid " + label.toLowerCase()
  );
export const deliveryPhone = z
  .string()
  .trim()
  .max(25)
  .refine(
    (value) =>
      /^(?:\+91[ -]?)?[6-9][0-9 -]*$/.test(value) &&
      /^[6-9]\d{9}$/.test(value.replace(/^\+91[ -]?/, "").replace(/[ -]/g, "")),
    "Enter a valid 10-digit Indian mobile number"
  )
  .transform((value) => "+91" + value.replace(/^\+91[ -]?/, "").replace(/[ -]/g, ""));

export const deliveryAddressSchema = z.object({
  _id: objectId.optional(),
  type: z.enum(["home", "work"]).optional(),
  label: z.string().trim().max(40).optional(),
  fullName: personName,
  phone: deliveryPhone,
  line1: text("Address line 1", 250).refine(
    (value) => !/[\p{Cc}]/u.test(value),
    "Enter a valid address"
  ),
  line2: z
    .string()
    .trim()
    .max(250)
    .refine((value) => !/[\p{Cc}]/u.test(value), "Enter a valid address")
    .optional(),
  city: locality("City"),
  state: locality("State"),
  postalCode: z
    .string()
    .trim()
    .regex(/^[1-9]\d{5}$/, "Enter a six-digit pincode starting with 1–9"),
  country: z.enum(["India", "IN"]).optional(),
  isDefault: z.boolean().optional(),
});

const savedEntry = z.record(z.string(), z.unknown());
export const profileUpdateSchema = z
  .object({
    name: personName.optional(),
    email: z.union([z.email(), z.literal("")]).optional(),
    address: savedEntry.optional(),
    addresses: z.array(savedEntry).max(20, "You can save up to 20 addresses").optional(),
    addressVersion: z.number().int().nonnegative().optional(),
  })
  .refine(({ address, addresses }) => !address || !addresses, "Supply either address or addresses");
