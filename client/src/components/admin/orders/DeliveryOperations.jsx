"use client";

import { useCallback, useState } from "react";
import api from "@/services/admin/axios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import { OrderSection, orderDate, statusLabel } from "@/components/orders/OrderSections";

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const descriptions = {
  reattempt:
    "The courier will confirm the next delivery attempt through tracking. Enter the date and time in India Standard Time.",
  rto: "The carrier will be asked to send this shipment back. Stock becomes available after warehouse inspection.",
  reconcile:
    "Verify the instruction with the carrier, then record the result and a case reference or other evidence.",
  receive: "Account for every unit. Only the restockable quantity will be added to sellable stock.",
};
const titles = {
  reattempt: "Request reattempt",
  rto: "Request return to origin",
  reconcile: "Record carrier outcome",
  receive: "Confirm warehouse receipt",
};

function nextIndiaDate() {
  return new Date(Date.now() + (24 * 60 + 330) * 60_000).toISOString().slice(0, 10);
}

function Field({ label, children }) {
  return (
    <label className="grid min-w-0 gap-1.5">
      <span>{label}</span>
      {children}
    </label>
  );
}

function OperationForm({ kind, order, submit, busy }) {
  const address = order.shippingAddress;
  function onSubmit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (kind === "reattempt") {
      const time = data.get("time");
      submit({
        reattemptDate: data.get("date"),
        ...(time && { reattemptTime: time.length === 5 ? time + ":00" : time }),
        phone: data.get("phone"),
        address: data.get("address"),
        addressType: data.get("type"),
      });
    } else if (kind === "rto") {
      submit({ confirmed: true, reason: data.get("reason") });
    } else if (kind === "reconcile") {
      submit({ outcome: data.get("outcome"), note: data.get("note") });
    } else {
      const items = order.items.map((item, index) => {
        const restockable = Number(data.get("restockable-" + index));
        const damaged = Number(data.get("damaged-" + index));
        return {
          index,
          restockable,
          damaged,
          received: restockable + damaged,
          missing: item.quantity - restockable - damaged,
        };
      });
      submit({ confirmed: true, items, notes: data.get("notes") });
    }
  }
  return (
    <form className="grid gap-3" onSubmit={onSubmit}>
      {kind === "reattempt" && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Delivery date">
              <Input required type="date" name="date" defaultValue={nextIndiaDate()} />
            </Field>
            <Field label="Delivery time">
              <Input type="time" name="time" step="1" />
            </Field>
          </div>
          <Field label="Recipient mobile">
            <Input required name="phone" type="tel" defaultValue={address.phone} />
          </Field>
          <Field label="Corrected address">
            <Input
              required
              name="address"
              minLength={10}
              maxLength={350}
              defaultValue={[
                address.line1,
                address.line2,
                address.city,
                address.state,
                address.postalCode,
              ]
                .filter(Boolean)
                .join(", ")}
            />
          </Field>
          <Field label="Address type">
            <select className={selectClass} name="type">
              <option value="home">Home</option>
              <option value="work">Work</option>
            </select>
          </Field>
        </>
      )}
      {kind === "rto" && (
        <Field label="Return reason">
          <Textarea name="reason" minLength={5} maxLength={500} required />
        </Field>
      )}
      {kind === "reconcile" && (
        <>
          <Field label="Verified outcome">
            <select className={selectClass} name="outcome" defaultValue="" required>
              <option value="" disabled>
                Select an outcome
              </option>
              <option value="accepted">Carrier accepted the instruction</option>
              <option value="not_applied">Carrier confirmed no instruction took effect</option>
            </select>
          </Field>
          <Field label="Carrier reference or evidence">
            <Textarea name="note" minLength={5} maxLength={1000} required />
          </Field>
        </>
      )}
      {kind === "receive" && (
        <>
          {order.items.map((item, index) => (
            <fieldset key={index} className="grid grid-cols-2 gap-2 border-t pt-2">
              <legend className="break-words pr-2 font-medium">
                {item.name} · {item.quantity} shipped
              </legend>
              <Field label="Restockable">
                <Input
                  name={"restockable-" + index}
                  type="number"
                  required
                  min="0"
                  max={item.quantity}
                  defaultValue={item.quantity}
                />
              </Field>
              <Field label="Damaged">
                <Input
                  name={"damaged-" + index}
                  type="number"
                  required
                  min="0"
                  max={item.quantity}
                  defaultValue={0}
                />
              </Field>
            </fieldset>
          ))}
          <p className="text-muted-foreground">
            Units left over after entering these quantities are recorded as missing.
          </p>
          <Field label="Inspection notes">
            <Textarea name="notes" maxLength={1000} />
          </Field>
        </>
      )}
      <Button className="justify-self-end" type="submit" disabled={busy}>
        {kind === "rto"
          ? "Confirm return to origin"
          : kind === "receive"
            ? "Save inspection"
            : kind === "reconcile"
              ? "Save carrier outcome"
              : "Submit reattempt"}
      </Button>
    </form>
  );
}

export function DeliveryOperations({ order, reload }) {
  const { shipment } = order;
  const base = "/shipping/" + order._id;
  const [active, setActive] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(async () => (await api.get(base + "/ndr")).data.data, [base]);
  const shouldLoad =
    shipment?.awb &&
    [
      "delivery_failed",
      "delivered",
      "return_received",
      "rto_initiated",
      "rto_in_transit",
      "rto_delivered",
    ].includes(shipment.status);
  const history = useOrderResource(shouldLoad && "ndr:" + order._id + ":" + shipment.status, load);
  const current = history.data?.find((row) => row._id === shipment?.activeNdr);
  if (!shouldLoad && !shipment?.cancellationConflict) return null;
  const canReattempt = shipment.status === "delivery_failed" && current?.status === "open";
  const canReturn =
    shipment.status === "delivery_failed" &&
    (canReattempt || (current?.status === "action_failed" && current.action.kind === "reattempt"));
  const canReconcile =
    shipment.status === "delivery_failed" &&
    ["uncertain", "reattempt_requested", "rto_requested"].includes(current?.status);
  const canRefund =
    shipment.status === "return_received" &&
    order.payment.method === "razorpay" &&
    order.payment.paidAt &&
    ["paid", "refund_pending"].includes(order.payment.status);
  const canConfirmCollection =
    shipment.status === "delivered" &&
    order.payment.method === "cod" &&
    !["collected", "disputed"].includes(shipment.codCollection?.status);

  async function run(path, body) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await api.post(base + path, body);
      setActive(null);
      setMessage("Update saved.");
    } catch (error) {
      if (error.response?.status === 409) setActive(null);
      setMessage(error.response?.data?.message || "Shipping operation unavailable");
    } finally {
      await reload();
      history.reload();
      setBusy(false);
    }
  }

  function dialog(kind, path) {
    return (
      <Dialog
        open={active?.kind === kind}
        onOpenChange={(open) => {
          setActive(
            open
              ? {
                  kind,
                  ...(kind !== "receive" && {
                    attempt: current,
                    claim: current?.action,
                  }),
                }
              : null,
          );
          setMessage("");
        }}
      >
        <DialogTrigger
          render={
            <Button size="sm" variant="outline" disabled={busy}>
              {titles[kind]}
            </Button>
          }
        />
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{titles[kind]}</DialogTitle>
            <DialogDescription>{descriptions[kind]}</DialogDescription>
          </DialogHeader>
          {active?.attempt && (
            <p className="break-words text-sm">
              AWB {active.attempt.awb} ? {orderDate(active.attempt.failedAt)} ?{" "}
              {active.attempt.reason}
              {kind === "reconcile" && " ? " + statusLabel(active.claim.kind)}
            </p>
          )}
          <OperationForm
            order={order}
            kind={kind}
            busy={busy}
            submit={(body) =>
              run(path, {
                ...body,
                ...(active?.attempt && { attemptId: active.attempt._id }),
                ...(kind === "reconcile" && {
                  claimId: active.claim.claimId ?? null,
                  requestedAt: active.claim.requestedAt,
                }),
              })
            }
          />
          {message && (
            <p role="status" className="text-muted-foreground">
              {message}
            </p>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <OrderSection title="Delivery operations">
      {shipment.cancellationConflict && (
        <p role="alert">{shipment.cancellationConflict}. Review the carrier booking.</p>
      )}
      {current && (
        <div className="grid gap-1">
          <p className="font-medium">{current.reason}</p>
          <p className="text-muted-foreground">
            {orderDate(current.failedAt)}
            {current.attempt ? " · Attempt " + current.attempt : ""} · {statusLabel(current.status)}
          </p>
          {["uncertain", "reattempt_requested", "rto_requested"].includes(current.status) && (
            <p className="text-muted-foreground">
              Verify the outstanding request with the carrier before submitting another action.
            </p>
          )}
        </div>
      )}
      {shipment.returnReceipt && (
        <div>
          <p className="font-medium">Warehouse receipt confirmed</p>
          <p className="text-muted-foreground">{orderDate(shipment.returnReceipt.at)}</p>
          {shipment.returnReceipt.items.map((item) => (
            <p key={item.index}>
              {item.name} · {item.restockable} restocked · {item.damaged} damaged · {item.missing}{" "}
              missing
            </p>
          ))}
          {shipment.returnReceipt.notes && <p>{shipment.returnReceipt.notes}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {canReattempt && dialog("reattempt", "/ndr/reattempt")}
        {canReturn && dialog("rto", "/ndr/rto")}
        {canReconcile && dialog("reconcile", "/ndr/reconcile")}
        {shipment.status === "rto_delivered" && dialog("receive", "/rto/receive")}
        {canRefund && (
          <ConfirmOrderAction
            title={
              order.returnRefundApprovedAt ? "Reconcile return refund" : "Approve return refund"
            }
            disabled={busy}
            description="Review the warehouse receipt before authorizing a full refund to the original payment. The gateway verifies the refundable balance."
            onConfirm={() => run("/rto/refund", { confirmed: true })}
          />
        )}
        {canConfirmCollection && (
          <ConfirmOrderAction
            title="Confirm COD collection"
            disabled={busy}
            description="Confirm that carrier evidence shows the full COD amount was collected from the customer."
            onConfirm={() => run("/cod/confirm-collection", { confirmed: true })}
          />
        )}
      </div>
      {history.data?.length > 0 && (
        <details className="border-t pt-2">
          <summary className="cursor-pointer">View delivery exception history</summary>
          <ol className="divide-y">
            {history.data.map((row) => (
              <li key={row._id} className="py-2">
                <p>
                  {row.reason} · {statusLabel(row.status)}
                </p>
                <p className="break-all text-muted-foreground">
                  {orderDate(row.failedAt)} · {row.awb}
                </p>
                {[row.previousAction, ...(row.priorActions ?? []), row.action]
                  .filter((action) => action?.kind)
                  .map((action) => (
                    <p key={action.requestedAt} className="text-muted-foreground">
                      {statusLabel(action.kind)} · {statusLabel(action.outcome)} ·{" "}
                      {orderDate(action.requestedAt)}
                      {action.verification?.note && " ? " + action.verification.note}
                    </p>
                  ))}
              </li>
            ))}
          </ol>
        </details>
      )}
      {history.error && (
        <p role="alert">
          Delivery exception history is unavailable.{" "}
          <Button variant="link" onClick={history.reload}>
            Retry
          </Button>
        </p>
      )}
      {message && !active && <p role="status">{message}</p>}
    </OrderSection>
  );
}
