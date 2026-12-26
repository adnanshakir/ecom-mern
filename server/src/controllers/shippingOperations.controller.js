import { config } from "../config/config.js";
import * as ndr from "../services/ndr.js";
import * as remittance from "../services/remittance.js";
import { approveReturnRefund } from "../services/orderRefund.js";
import { mockControls } from "../validations/shipping.js";

const send = (res, data) => res.json({ success: true, mode: config.shipping.mode, data });
export const failures = async (req, res) => send(res, await ndr.listNdr(req.shippingQuery));
export const alerts = async (_req, res) => send(res, await ndr.shippingAlerts());
export const history = async (req, res) => send(res, await ndr.ndrHistory(req.params.orderId));
export const action = (kind) => async (req, res) =>
  send(res, await ndr.requestNdrAction(req.params.orderId, kind, req.body, req.user.id));
export const reconcile = async (req, res) =>
  send(res, await ndr.reconcileNdrAction(req.params.orderId, req.body, req.user.id));
export const receive = async (req, res) =>
  send(res, await ndr.receiveReturn(req.params.orderId, req.body, req.user.id));
export const refund = async (req, res) =>
  send(res, await approveReturnRefund(req.params.orderId, req.user.id));
export const summaries = async (req, res) =>
  send(res, {
    ...(await remittance.listRemittances(req.shippingQuery, "summary")),
    mockControls,
  });
export const details = async (req, res) =>
  send(res, await remittance.listRemittances(req.shippingQuery, "detail"));
export const pending = async (req, res) =>
  send(res, await remittance.pendingCod(req.shippingQuery));
export const sync = async (req, res) =>
  send(res, await remittance.syncRemittance(req.body.date, req.user.id));
export const mockScenario = async (req, res) =>
  send(res, await remittance.mockRemittanceScenario(req.body.date, req.body.scenario));
export const collection = async (req, res) =>
  send(res, await remittance.confirmCodCollection(req.params.orderId, req.user.id));
export const review = async (req, res) =>
  send(
    res,
    await remittance.reviewRemittance(
      req.body.id,
      req.body.evidenceVersion,
      req.body.note,
      req.user.id,
    ),
  );
