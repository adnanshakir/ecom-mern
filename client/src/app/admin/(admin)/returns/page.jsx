"use client";

import { Suspense, useCallback, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { RoleGate } from "@/components/admin/RoleGate";
import { ShippingPagination } from "@/components/admin/orders/ShippingPagination";
import StatusBadge from "@/components/admin/orders/StatusBadge";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { getAdminOrder } from "@/services/admin/orders";
import api from "@/services/admin/axios";
import { returnReasons, returnStatus, returnTypes } from "@/lib/returnLabels";

const selectStyle = "h-9 rounded-md border bg-background px-2 text-sm";
const roles = ["admin", "super_admin"];
const actions = {
  review: "Start review",
  approve: "Approve request",
  reject: "Reject request",
  cancel: "Cancel request",
  schedule_pickup: "Schedule pickup",
  retry_pickup: "Retry pickup",
  cancel_pickup: "Cancel pickup",
  receive: "Record receipt",
  inspect: "Record inspection",
  initiate_refund: "Approve refund",
  settle_cod: "Confirm COD settlement",
  reselect: "Change exchange variant",
  dispatch: "Dispatch replacement",
  complete: "Complete request",
  resolve: "Resolve exception",
  note: "Add internal note",
};
const statuses = Object.entries({
  requested: "Requested",
  under_review: "Under review",
  approved: "Approved",
  rejected: "Rejected",
  pickup_scheduled: "Pickup scheduled",
  pickup_failed: "Pickup failed",
  picked_up: "Picked up",
  in_transit: "In transit",
  received_at_warehouse: "Awaiting receipt",
  inspection_pending: "Inspection pending",
  inspection_passed: "Inspection passed",
  inspection_failed: "Inspection failed",
  refund_pending: "Refund pending",
  refund_failed: "Refund failed",
  refunded: "Refunded",
  replacement_pending: "Replacement pending",
  replacement_shipped: "Replacement shipped",
  replacement_delivered: "Replacement delivered",
  completed: "Completed",
  cancelled: "Cancelled",
  manual_resolution: "Manual resolution",
});
const conditions = Object.entries({
  sellable: "Sellable",
  damaged: "Damaged",
  wrong_item: "Wrong item",
  missing: "Missing item",
  incomplete: "Incomplete accessories",
  manual_review: "Manual review required",
});
const money = (paise) =>
  paise == null
    ? "Unavailable"
    : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
const date = (value) => new Date(value).toLocaleString("en-IN");
const detailPath = (id) => "/returns/" + id;
const errorMessage = (error) => error.response?.data?.message || "Could not complete the request.";

function AssistedRequest({ orderId, onCreated }) {
  const load = useCallback(() => getAdminOrder(orderId), [orderId]);
  const { data: order } = useOrderResource("assisted-return:" + orderId, load);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submission = useRef(null);
  if (order?.orderStatus !== "delivered") return null;
  async function submit(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setError("");
    setBusy(true);
    try {
      const payload = JSON.stringify([orderId, fields]);
      if (submission.current?.payload !== payload)
        submission.current = { payload, key: crypto.randomUUID() };
      const { data } = await api.post("/returns/orders/" + orderId, {
        ...fields,
        assisted: true,
        key: submission.current.key,
        itemIndex: Number(fields.itemIndex),
        quantity: Number(fields.quantity),
      });
      submission.current = null;
      onCreated(data.data._id);
      setOpen(false);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (!open) return <Button onClick={() => setOpen(true)}>Open assisted request</Button>;
  return (
    <form className="surface grid gap-3 p-4" onSubmit={submit}>
      <h2 className="font-medium">Assisted request</h2>
      <label className="grid gap-1">
        Original item
        <select name="itemIndex" className={selectStyle}>
          {order.items.map((item, index) => (
            <option value={index} key={index}>
              {item.name} · {item.sku}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        Quantity
        <Input name="quantity" type="number" min={1} required />
      </label>
      <label className="grid gap-1">
        Resolution
        <select name="type" className={selectStyle}>
          {Object.entries(returnTypes).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        Reason
        <select name="reason" className={selectStyle}>
          {Object.entries(returnReasons).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        Customer explanation
        <Textarea name="description" maxLength={2000} />
      </label>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          Open request
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

function ReturnActions({ record, reload }) {
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef(null);
  const previous = useRef(null);
  const options = [
    ...record.actions,
    "note",
    ...(record.reverseEvents.length || record.replacementEvents.length ? ["carrier_event"] : []),
    ...(record.refund?.method === "razorpay" && record.refund.status === "pending"
      ? ["refund_event"]
      : []),
  ];
  const selected = options.includes(action) ? action : "";
  const pickup = ["schedule_pickup", "retry_pickup"].includes(selected);
  const simulation = ["carrier_event", "refund_event"].includes(selected);
  const comments = ["reject", "inspect", "resolve", "reselect", "note"].includes(selected);
  const confirmation = !["review", "complete", "note"].includes(selected) && !simulation;

  async function submit() {
    if (!form.current.reportValidity()) return;
    const fields = Object.fromEntries(new FormData(form.current));
    const input = {
      action: selected,
      ...fields,
      ...(fields.quantity !== undefined && { quantity: Number(fields.quantity) }),
      ...(fields.deliveryAt !== undefined && {
        deliveryAt: fields.deliveryAt ? new Date(fields.deliveryAt).toISOString() : undefined,
      }),
      ...(confirmation && { confirmed: true }),
    };
    if (selected === "carrier_event") {
      const reverse = record.reverseEvents.length > 0;
      input.leg = reverse ? "reverse" : "replacement";
      input.reference = (reverse ? record.reverse : record.replacement).awb;
    } else if (selected === "refund_event") {
      input.reference = record.refund.id;
      input.paymentId = record.refund.paymentId;
      input.amountPaise = record.refund.amountPaise;
    }
    const payload = JSON.stringify(input);
    if (previous.current?.payload !== payload)
      previous.current = {
        payload,
        key: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
      };
    setBusy(true);
    setError("");
    try {
      await api.post(detailPath(record._id) + "/actions", {
        ...input,
        key: previous.current.key,
        ...(simulation && { occurredAt: previous.current.occurredAt }),
      });
      previous.current = null;
      setAction("");
      reload();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!confirmation) void submit();
      }}
    >
      <label className="grid gap-1 font-medium">
        Action
        <select
          className={selectStyle}
          value={selected}
          onChange={(event) => {
            setAction(event.target.value);
            setError("");
          }}
        >
          <option value="">Choose an action</option>
          {options.map((value) => (
            <option value={value} key={value}>
              {actions[value] ??
                (value === "carrier_event" ? "Simulate carrier event" : "Simulate refund event")}
            </option>
          ))}
        </select>
      </label>
      {pickup && (
        <label className="grid gap-1">
          Pickup date
          <Input name="scheduledFor" type="date" required />
        </label>
      )}
      {["receive", "inspect"].includes(selected) && (
        <label className="grid gap-1">
          Quantity
          <Input
            name="quantity"
            type="number"
            min={selected === "receive" ? 0 : 1}
            max={record.quantity}
            required
          />
        </label>
      )}
      {selected === "inspect" && (
        <label className="grid gap-1">
          Condition
          <select name="condition" className={selectStyle}>
            {conditions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected === "resolve" && !record.deliveryAt && (
        <label className="grid gap-1">
          Verified delivery time
          <Input name="deliveryAt" type="datetime-local" required />
        </label>
      )}
      {(selected === "reselect" ||
        (selected === "resolve" &&
          record.type === "exchange" &&
          !record.replacement?.variantId)) && (
        <label className="grid gap-1">
          Verified replacement variant ID
          <Input name="replacementVariantId" required pattern="[a-fA-F0-9]{24}" />
        </label>
      )}
      {selected === "settle_cod" && (
        <label className="grid gap-1">
          Payment settlement reference
          <Input name="reference" required maxLength={150} />
        </label>
      )}
      {simulation && (
        <label className="grid gap-1">
          Event
          <select className={selectStyle} name="outcome">
            {(selected === "refund_event"
              ? ["processed", "failed"]
              : record.reverseEvents.length
                ? record.reverseEvents
                : record.replacementEvents
            ).map((value) => (
              <option key={value} value={value}>
                {returnStatus(value)}
              </option>
            ))}
          </select>
        </label>
      )}
      {comments && (
        <label className="grid gap-1">
          Reason or notes
          <Textarea name="reason" required minLength={3} maxLength={1000} />
        </label>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {selected &&
        (confirmation ? (
          <div>
            <ConfirmOrderAction
              title={actions[selected]}
              disabled={busy}
              description={`Apply this action to ${record.number}.`}
              onConfirm={submit}
            />
          </div>
        ) : (
          <Button type="submit" disabled={busy}>
            Apply action
          </Button>
        ))}
    </form>
  );
}

function ReturnDetail({ id, close, refreshList }) {
  const load = useCallback(() => api.get(detailPath(id)).then(({ data }) => data.data), [id]);
  const { data, error, reload } = useOrderResource(id && "admin-return:" + id, load);
  return (
    <Sheet
      open={Boolean(id)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="break-all">{data?.number ?? "Return request"}</SheetTitle>
          <SheetDescription>{data?.item.name ?? "Request details"}</SheetDescription>
        </SheetHeader>
        {error && (
          <p role="alert" className="px-4">
            {errorMessage(error)}
          </p>
        )}
        {data && (
          <div className="grid gap-4 px-4 pb-4">
            <div className="grid gap-2 break-words">
              <div>
                <StatusBadge status={data.status} />
              </div>
              <Link className="text-primary hover:underline" href={`/admin/orders/${data.order}`}>
                {data.orderNumber}
              </Link>
              <p>{data.customerSearch.join(" · ")}</p>
              <p>
                {data.item.sku} · {data.item.variant} · {data.quantity} · {returnTypes[data.type]}
              </p>
              <p>
                {returnReasons[data.reason]} {data.description && `· ${data.description}`}
              </p>
              <p>
                Original payment · {money(data.orderTotalPaise)} · {data.payment?.method} ·{" "}
                {returnStatus(data.payment?.status)}
              </p>
              {data.payment?.refundAmountPaise != null && (
                <p>
                  Prior order refund · {money(data.payment.refundAmountPaise)} ·{" "}
                  {returnStatus(data.payment.refundStatus)}
                </p>
              )}
              {data.refund && (
                <p>
                  Request refund · {money(data.refund.amountPaise)} ·{" "}
                  {returnStatus(data.refund.status)} {data.refund.settlementReference}
                </p>
              )}
              {data.reverse && (
                <p>
                  Pickup · {data.reverse.awb} · {returnStatus(data.reverse.status)} ·{" "}
                  {data.reverse.scheduledFor}
                </p>
              )}
              {data.replacement?.awb && (
                <p>
                  Replacement · {data.replacement.sku} · {data.replacement.awb} ·{" "}
                  {returnStatus(data.replacement.status)}
                </p>
              )}
              {data.received > 0 && (
                <p>
                  Received {data.received} · inspected {data.inspected} · sellable {data.sellable}
                </p>
              )}
              {data.inspections.map((row, index) => (
                <p key={index}>
                  {returnStatus(row.condition)} · {row.quantity} · {row.reason}
                </p>
              ))}
            </div>
            {data.evidence?.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {data.evidence.map((src, index) => (
                  <Image
                    key={index}
                    src={src}
                    alt={`Evidence ${index + 1}`}
                    unoptimized
                    width={176}
                    height={132}
                    className="h-32 w-44 rounded-md object-contain"
                  />
                ))}
              </div>
            )}
            <ReturnActions
              key={id}
              record={data}
              reload={() => {
                reload();
                refreshList();
              }}
            />
            <div>
              <h3 className="font-medium">Timeline</h3>
              <ol className="mt-1 grid list-disc gap-1 pl-5 text-muted-foreground">
                {data.audit.map((entry, index) => (
                  <li key={index}>
                    {date(entry.at)} · {returnStatus(entry.action)} · {returnStatus(entry.status)}{" "}
                    {entry.reason}
                  </li>
                ))}
              </ol>
            </div>
            {data.notes.length > 0 && (
              <div>
                <h3 className="font-medium">Internal notes</h3>
                {data.notes.map((entry, index) => (
                  <p key={index}>{entry.reason}</p>
                ))}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ReturnsWorkspace() {
  const orderId = useSearchParams().get("orderId") || "";
  const [id, setId] = useState("");
  const [page, setPage] = useState(1);
  const [params, setParams] = useState({});
  const load = useCallback(
    () =>
      api
        .get("/returns", { params: { ...params, page, orderId: orderId || undefined } })
        .then(({ data }) => data.data),
    [orderId, page, params]
  );
  const { data, error, reload } = useOrderResource(JSON.stringify([orderId, page, params]), load);
  return (
    <section className="mx-auto grid w-full max-w-6xl gap-4">
      <h1 className="text-xl font-semibold">Returns &amp; exchanges</h1>
      {orderId && (
        <Link href="/admin/returns" className="text-sm text-primary hover:underline">
          View all orders’ returns
        </Link>
      )}
      {error?.response?.status === 404 ? (
        <p>Post-delivery returns are unavailable in this environment.</p>
      ) : (
        <>
          {orderId && data && (
            <AssistedRequest
              orderId={orderId}
              onCreated={(id) => {
                setId(id);
                reload();
              }}
            />
          )}
          <form
            className="flex flex-wrap items-end gap-3 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              const entries = [...new FormData(event.currentTarget)].filter(([, value]) =>
                String(value).trim()
              );
              setPage(1);
              setParams(
                Object.fromEntries(
                  entries.map(([name, value]) => [
                    name,
                    name === "from"
                      ? new Date(value + "T00:00:00.000").toISOString()
                      : name === "to"
                        ? new Date(value + "T23:59:59.999").toISOString()
                        : value,
                  ])
                )
              );
            }}
          >
            <label className="grid gap-1">
              Search
              <Input name="search" placeholder="Request, order, SKU or customer" maxLength={100} />
            </label>
            <label className="grid gap-1">
              Type
              <select name="type" className={selectStyle}>
                <option value="">All types</option>
                {Object.entries(returnTypes).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              Status
              <select name="status" className={selectStyle}>
                <option value="">All statuses</option>
                {statuses.map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              From
              <Input type="date" name="from" />
            </label>
            <label className="grid gap-1">
              To
              <Input type="date" name="to" />
            </label>
            <Button type="submit">Filter</Button>
          </form>
          <nav aria-label="Returns queues" className="flex flex-wrap gap-2">
            {Object.entries({
              approval: "Pending approvals",
              pickup: "Pending pickups",
              inspection: "Warehouse inspection",
              refund: "Refund pending",
              replacement: "Replacement pending",
            }).map(([queue, label]) => (
              <Button
                key={queue}
                size="sm"
                variant={params.queue === queue ? "default" : "outline"}
                onClick={() => {
                  setPage(1);
                  setParams({ queue });
                }}
              >
                {label}
              </Button>
            ))}
          </nav>
          {error && <p role="alert">{errorMessage(error)}</p>}
          {!data && !error && <p role="status">Loading requests…</p>}
          {data?.total === 0 && <p>No requests match these filters.</p>}
          {data?.records.length > 0 && (
            <div className="surface overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {["Request", "Order", "Item", "Status"].map((label) => (
                      <th scope="col" className="p-3" key={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.records.map((row) => (
                    <tr key={row._id} className="border-t">
                      <td className="p-3">
                        <button
                          type="button"
                          onClick={() => setId(row._id)}
                          className="text-primary hover:underline"
                        >
                          {row.number}
                        </button>
                      </td>
                      <td className="p-3">{row.orderNumber}</td>
                      <td className="p-3">
                        {row.item.sku} · {row.quantity}
                      </td>
                      <td className="p-3">
                        <StatusBadge status={row.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data && (
            <ShippingPagination
              page={page}
              onPage={setPage}
              hasMore={page * data.limit < data.total}
            />
          )}
          <ReturnDetail id={id} close={() => setId("")} refreshList={reload} />
        </>
      )}
    </section>
  );
}

export default function ReturnsPage() {
  return (
    <RoleGate allow={roles}>
      <Suspense fallback={<p>Loading requests…</p>}>
        <ReturnsWorkspace />
      </Suspense>
    </RoleGate>
  );
}
