import { z } from "zod";
import { objectId } from "./shared.js";
import ApiError from "../utils/apiError.js";
import { config } from "../config/config.js";
import { shipmentStages } from "../services/shipmentLifecycle.js";
export const mockControls = config.shipping.mode === "mock" && !config.isProduction;
const fault = z.enum(["failure", "timeout"]);
export const pincode = z.strictObject({
  pincode: z.string().regex(/^[1-9]\d{5}$/, "Invalid pincode"),
});
export const booking = z.strictObject({
  orderId: objectId,
  ...(mockControls && { fault: fault.optional() }),
});
export const rates = z
  .strictObject({
    orderId: objectId.optional(),
    addressId: objectId.optional(),
    paymentMethod: z.enum(["cod", "prepaid"]).optional(),
  })
  .refine((b) => Boolean(b.orderId) !== Boolean(b.addressId), "Supply an order ID or address ID");
export const control = z
  .strictObject({ status: z.enum(shipmentStages).optional(), fault: fault.nullable().optional() })
  .refine((b) => Object.keys(b).length > 0);
export const orderParam = (req, res, next, id) =>
  next(objectId.safeParse(id).success ? undefined : new ApiError(400, "Invalid order reference"));
