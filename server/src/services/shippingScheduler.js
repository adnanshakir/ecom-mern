import Shipment from "../models/shipment.model.js";
import { config } from "../config/config.js";
import { trackShipment } from "./shipping.js";
export function startShippingScheduler() {
  if (!config.shipping.syncEnabled) return;
  const interval = config.shipping.syncMinutes * 60000;
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 10; count++) {
        const shipment = await Shipment.findOneAndUpdate(
          {
            mode: config.shipping.mode,
            awb: { $type: "string" },
            status: { $nin: ["cancelled", "delivered", "rto_delivered"] },
            $or: [{ nextPollAt: null }, { nextPollAt: { $lte: new Date() } }],
          },
          {
            $set: {
              nextPollAt: new Date(
                Date.now() + Math.max(interval, config.shipping.timeoutMs + 30000)
              ),
            },
          },
          { sort: { nextPollAt: 1, _id: 1 } }
        );
        if (!shipment) break;
        await trackShipment(shipment._id);
      }
    } catch {
      console.warn("Shipment polling interrupted");
    } finally {
      running = false;
    }
  }
  setInterval(poll, 60000).unref();
  void poll();
}
