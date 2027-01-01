"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import api from "@/services/storefront/customerAxios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import { DeliveryAddress, OrderSection } from "@/components/orders/OrderSections";
import { returnReasons, returnStatus, returnTypes } from "@/lib/returnLabels";

const base = "/customers/returns";
const selectStyle = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const date = (value) => new Date(value).toLocaleDateString("en-IN");
const readImage = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read an evidence image."));
    reader.readAsDataURL(file);
  });

function ReturnForm({ line, address, orderId, change, close, assisted, type }) {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    type,
    quantity: 1,
    reason: "",
    description: "",
    replacementVariantId: "",
  });
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submission = useRef(null);
  const reasons = assisted ? Object.keys(returnReasons) : line.reasons;
  const update = ({ target }) =>
    setForm((current) => ({ ...current, [target.name]: target.value }));
  const option = line.exchangeOptions.find(({ id }) => id === form.replacementVariantId);
  const max = assisted ? line.available : Math.min(line.available, option?.stock ?? line.available);

  async function submit(event) {
    event.preventDefault();
    setError("");
    if (step === 1) {
      setStep(2);
      return;
    }
    if (files.length > 3 || files.some((file) => file.size > 250000)) {
      setError("Choose up to three images under 250 KB each.");
      return;
    }
    setBusy(true);
    try {
      const body = {
        ...form,
        itemIndex: line.itemIndex,
        quantity: Number(form.quantity),
        assisted,
        replacementVariantId:
          form.type === "exchange" ? form.replacementVariantId || undefined : undefined,
        evidence: await Promise.all(files.map(readImage)),
      };
      const payload = JSON.stringify(body);
      if (submission.current?.payload !== payload)
        submission.current = { payload, key: crypto.randomUUID() };
      await api.post(base + "/orders/" + orderId, { ...body, key: submission.current.key });
      change();
      close();
    } catch (error) {
      setError(error.response?.data?.message || error.message || "Could not submit request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg bg-muted/50 p-3">
      <h3 className="font-medium">
        {assisted ? "Request support review" : returnTypes[type]} · {line.name}
      </h3>
      {step === 1 ? (
        <>
          {assisted && (
            <label className="grid gap-1">
              Requested resolution
              <select className={selectStyle} name="type" value={form.type} onChange={update}>
                {Object.entries(returnTypes).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="grid gap-1">
            Quantity
            <Input
              type="number"
              name="quantity"
              min={1}
              max={max}
              required
              value={form.quantity}
              onChange={update}
            />
          </label>
          <label className="grid gap-1">
            Reason
            <select
              className={selectStyle}
              name="reason"
              value={form.reason}
              onChange={update}
              required
            >
              <option value="">Choose a reason</option>
              {reasons.map((reason) => (
                <option value={reason} key={reason}>
                  {returnReasons[reason]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            Comments (optional)
            <Textarea
              name="description"
              value={form.description}
              maxLength={2000}
              onChange={update}
            />
          </label>
          <label className="grid gap-1">
            Evidence images (optional)
            <Input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              onChange={(event) => setFiles([...event.target.files])}
            />
          </label>
          {files.length > 0 && (
            <p className="text-xs text-muted-foreground">{files.length} image(s) selected</p>
          )}
          {form.type === "exchange" && !assisted && (
            <label className="grid gap-1">
              New variant
              <select
                className={selectStyle}
                name="replacementVariantId"
                value={form.replacementVariantId}
                onChange={update}
                required
              >
                <option value="">Choose a variant</option>
                {line.exchangeOptions.map(({ id, name }) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">
                For a price difference, request support review.
              </span>
            </label>
          )}
        </>
      ) : (
        <>
          <div>
            <strong>Pickup address</strong>
            <DeliveryAddress address={address} />
          </div>
          <p>
            {form.quantity} × {line.name} {line.variant && `· ${line.variant}`}
          </p>
          {option && <p>New variant · {option.name}</p>}
          <p>Reason · {returnReasons[form.reason]}</p>
          {form.type === "return" && (
            <p>
              {line.unitRefundPaise == null
                ? "Support will review the refundable amount."
                : `Estimated merchandise refund ${money.format((line.unitRefundPaise * form.quantity) / 100)}`}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {step === 1 ? "Review request" : "Submit request"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={step === 1 ? close : () => setStep(1)}
        >
          {step === 1 ? "Close" : "Back"}
        </Button>
      </div>
    </form>
  );
}

export function OrderReturns({ orderId, accountKey, delivered }) {
  const [selection, setSelection] = useState(null);
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(1);
  const cancellations = useRef(new Map());
  const scrolled = useRef(null);
  const load = useCallback(async () => {
    const [eligibility, requests] = await Promise.all([
      api.get(base + "/orders/" + orderId + "/eligibility"),
      api.get(base, { params: { orderId, page } }),
    ]);
    return {
      eligibility: eligibility.data.data,
      requests: requests.data.data.records,
      total: requests.data.data.total,
      limit: requests.data.data.limit,
    };
  }, [orderId, page]);
  const { data, error, reload } = useOrderResource(
    accountKey && `returns:${accountKey}:${orderId}:${page}`,
    load
  );
  useEffect(() => {
    if (!data || scrolled.current === orderId || window.location.hash !== "#order-returns") return;
    const section = document.getElementById("order-returns");
    if (section) {
      section.scrollIntoView();
      scrolled.current = orderId;
    }
  }, [data, orderId]);
  if (error?.response?.status === 404 || (!delivered && !data?.requests.length)) return null;
  if (!data && !error) return null;
  const line = data?.eligibility.items.find(({ itemIndex }) => itemIndex === selection?.index);
  return (
    <OrderSection
      id="order-returns"
      title="Returns & exchanges"
      actions={
        <Button size="sm" variant="outline" onClick={reload}>
          Refresh requests
        </Button>
      }
    >
      {error && <p role="alert">Could not load returns. Try refreshing.</p>}
      {message && <p role="status">{message}</p>}
      {delivered &&
        data?.eligibility.items.map((item) => (
          <div key={item.itemIndex} className="grid gap-2 py-2">
            <p className="font-medium">
              {item.name} {item.variant && `· ${item.variant}`}
            </p>
            {item.deadline && (
              <p className="text-muted-foreground">Request by {date(item.deadline)}</p>
            )}
            {item.issues.map((issue) => (
              <p className="text-muted-foreground" key={issue}>
                {issue}
              </p>
            ))}
            <div className="flex flex-wrap gap-2">
              {item.types.map((type) => (
                <Button
                  key={type}
                  size="sm"
                  variant="outline"
                  disabled={type === "exchange" && !item.exchangeOptions.length}
                  onClick={() => setSelection({ index: item.itemIndex, type })}
                >
                  {returnTypes[type]}
                </Button>
              ))}
              {item.canRequestAssistance && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setSelection({ index: item.itemIndex, type: "return", assisted: true })
                  }
                >
                  Request support review
                </Button>
              )}
            </div>
            {item.types.includes("exchange") && !item.exchangeOptions.length && (
              <p className="text-muted-foreground">No in-stock variants at the original price.</p>
            )}
          </div>
        ))}
      {line && (
        <ReturnForm
          key={`${selection.index}:${selection.type}:${selection.assisted}`}
          line={line}
          type={selection.type}
          assisted={Boolean(selection.assisted)}
          address={data.eligibility.pickupAddress}
          orderId={orderId}
          close={() => setSelection(null)}
          change={() => (page === 1 ? reload() : setPage(1))}
        />
      )}
      {data?.requests.map((request) => (
        <article key={request._id} className="grid gap-2 border-t py-3">
          <p className="font-medium break-all">{request.number}</p>
          <p>
            {request.item.name} · {request.quantity} · {returnTypes[request.type]}
          </p>
          <p className="capitalize">{returnStatus(request.status)}</p>
          {request.reverse?.awb && (
            <p className="break-all">
              Pickup tracking · {request.reverse.courier} · {request.reverse.awb}
            </p>
          )}
          {request.replacement?.awb && (
            <p className="break-all">
              Replacement tracking · {request.replacement.courier} · {request.replacement.awb}
            </p>
          )}
          {request.refund && (
            <p>
              Refund {returnStatus(request.refund.status)} ·{" "}
              {money.format(request.refund.amountPaise / 100)}
            </p>
          )}
          <ol className="list-disc pl-5 text-muted-foreground">
            {request.timeline.map((event, index) => (
              <li key={index}>
                {date(event.at)} · {returnStatus(event.status)}
                {event.reason && ` · ${event.reason}`}
              </li>
            ))}
          </ol>
          {request.canCancel && (
            <div>
              <ConfirmOrderAction
                title="Cancel request"
                description="Cancel this returns request."
                onConfirm={async () => {
                  try {
                    const keys = cancellations.current;
                    if (!keys.has(request._id)) keys.set(request._id, crypto.randomUUID());
                    await api.post(base + "/" + request._id + "/cancel", {
                      key: keys.get(request._id),
                      confirmed: true,
                    });
                    keys.delete(request._id);
                    setMessage("Request cancelled.");
                    reload();
                  } catch (error) {
                    setMessage(error.response?.data?.message || "Could not cancel request.");
                  }
                }}
              />
            </div>
          )}
        </article>
      ))}
      {(page > 1 || data?.total > data?.limit) && (
        <nav aria-label="Return requests" className="flex items-center gap-3">
          <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span>Page {page}</span>
          <Button
            disabled={!data || page * data.limit >= data.total}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </OrderSection>
  );
}
