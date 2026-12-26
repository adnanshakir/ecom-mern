import Ndr from "../models/ndr.model.js";
import { carrierTimestamp } from "../utils/shippingDates.js";

export const returns = ["rto_initiated", "rto_in_transit", "rto_delivered", "return_received"];

export async function recordDeliveryScans(shipment, events, session) {
  const { awb, mode, provider, bookingReference } = shipment;
  if (!awb) return null;
  const booking = { order: shipment._id, awb, mode, provider, bookingReference };
  let current;
  let active = shipment.activeNdr && (await Ndr.findById(shipment.activeNdr).session(session));
  for (const event of events) {
    const at = carrierTimestamp(event.at);
    if (!at) continue;
    if (event.status === "delivery_failed") {
      const scanKey = at;
      if (active && (!event.attempt || !active.attempt || event.attempt === active.attempt)) {
        current = active;
        continue;
      }
      if (event.attempt) {
        const sameAttempt = await Ndr.findOne({ ...booking, attempt: event.attempt }).session(
          session
        );
        if (sameAttempt) {
          current = sameAttempt;
          active = sameAttempt.status === "resolved" ? null : sameAttempt;
          continue;
        }
      }
      current = await Ndr.findOneAndUpdate(
        { ...booking, scanKey },
        {
          $setOnInsert: {
            ...booking,
            scanKey,
            failedAt: at,
            reason: event.reason || "Carrier reported an unsuccessful delivery",
            attempt: event.attempt,
            providerStatus: event.providerStatus,
            status: "open",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { session, upsert: true, returnDocument: "after", timestamps: false }
      );
      active = current.status === "resolved" ? null : current;
    } else if (["out_for_delivery", "delivered", ...returns].includes(event.status)) {
      await Ndr.updateMany(
        { ...booking, failedAt: { $lte: at }, status: { $ne: "resolved" } },
        { $set: { status: "resolved", resolvedAt: at } },
        { session }
      );
      active = null;
    }
  }
  return current;
}
