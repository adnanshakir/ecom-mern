import * as shipping from "../services/shipping.js";
import { provider, customerRates } from "../services/shippingQuotes.js";
import { config } from "../config/config.js";
const send = (res, data) => res.json({ success: true, mode: config.shipping.mode, data });
export const serviceability = async (req, res) =>
  send(res, await provider.checkServiceability(req.body.pincode));
export const rates = async (req, res) =>
  send(res, await customerRates(req.customerProfile, req.body));
export const book = async (req, res) =>
  send(res.status(201), await shipping.createShipment(req.body.orderId, req.body.fault));
export const warehouses = async (req, res) => send(res, await provider.getWarehouses());
export const track = async (req, res) => {
  if (req.customerProfile) await shipping.ownedOrder(req.params.orderId, req.customerProfile._id);
  send(
    res,
    await shipping.trackShipment(req.params.orderId, { customer: Boolean(req.customerProfile) })
  );
};
export const document = (kind) => async (req, res) => {
  const doc = await shipping.shipmentDocument(req.params.orderId, kind, req.customerProfile?._id);
  if (req.query.download !== "1") return send(res, doc);
  const content = await shipping.downloadDocument(doc);
  res
    .attachment(
      kind + "-" + req.params.orderId + (doc.contentType === "application/pdf" ? ".pdf" : ".txt")
    )
    .type(doc.contentType)
    .send(content);
};
export const details = async (req, res) =>
  send(res, await shipping.inspectBooking(req.params.orderId));
export const awb = async (req, res) =>
  send(res, await shipping.inspectBooking(req.params.orderId, true));
export const cancel = async (req, res) => {
  const s = await shipping.cancelShipment(req.params.orderId);
  send(res.status(s.cancellationPending ? 202 : 200), s);
};
export const control = async (req, res) =>
  send(res, await shipping.mockControl(req.params.orderId, req.body));
