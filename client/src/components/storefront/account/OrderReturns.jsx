"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import api from "@/services/storefront/customerAxios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmOrderAction } from "@/components/orders/ConfirmOrderAction";
import { DeliveryAddress, OrderSection } from "@/components/orders/OrderSections";
import { returnReasons, returnStatus } from "@/lib/returnLabels";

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

function ReturnForm({ eligibility, orderId, change, close }) {
  const [files, setFiles] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const previous = useRef(null);

  async function submit(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      if (files.length > 3 || files.some((file) => file.size > 250000))
        throw new Error("Choose up to three photos of 250 KB each.");
      const evidence = await Promise.all(files.map(readImage));
      const payload = { ...fields, evidence };
      const signature = JSON.stringify(payload);
      if (previous.current?.signature !== signature)
        previous.current = { signature, key: crypto.randomUUID() };
      await api.post(base + "/orders/" + orderId, { ...payload, key: previous.current.key });
      change();
      close();
    } catch (failure) {
      setError(failure.response?.data?.message || failure.message || "Could not request a return.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-3 rounded-lg bg-muted/50 p-3" onSubmit={submit}>
      <h3 className="font-medium">Return the full order</h3>
      <ul className="list-disc pl-5">
        {eligibility.items.map((item) => (
          <li key={item.index}>
            {item.name} {item.variant} × {item.quantity}
          </li>
        ))}
      </ul>
      <DeliveryAddress address={eligibility.pickupAddress} />
      <label className="grid gap-1">
        Reason
        <select className={selectStyle} name="reason" defaultValue="" required>
          <option value="" disabled>
            Select a reason
          </option>
          {eligibility.reasons.map((reason) => (
            <option key={reason} value={reason}>
              {returnReasons[reason]}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        Additional details (optional)
        <Textarea name="description" maxLength={2000} />
      </label>
      <label className="grid gap-1">
        Photos (optional)
        <Input
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => setFiles([...event.target.files])}
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          Submit return request
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function OrderReturns({ orderId, accountKey, delivered }) {
  const [requesting, setRequesting] = useState(false);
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
  const eligibility = data?.eligibility;
  return (
    <OrderSection
      id="order-returns"
      title="Returns"
      actions={
        <Button size="sm" variant="outline" onClick={reload}>
          Refresh requests
        </Button>
      }
    >
      {error && <p role="alert">Could not load returns. Try refreshing.</p>}
      {message && <p role="status">{message}</p>}
      {delivered && eligibility && (
        <div className="grid gap-2">
          {eligibility.deadline && (
            <p className="text-muted-foreground">Request by {date(eligibility.deadline)}</p>
          )}
          {eligibility.issues.map((issue) => (
            <p key={issue} className="text-muted-foreground">
              {issue}
            </p>
          ))}
          {eligibility.canRequest && !requesting && (
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={() => setRequesting(true)}
            >
              Request full-order return
            </Button>
          )}
          {eligibility.canRequest && requesting && (
            <ReturnForm
              eligibility={eligibility}
              orderId={orderId}
              close={() => setRequesting(false)}
              change={() => {
                setMessage("Return request submitted.");
                if (page === 1) reload();
                else setPage(1);
              }}
            />
          )}
        </div>
      )}
      {data?.requests.map((request) => (
        <article key={request._id} className="grid gap-2 border-t py-3">
          <p className="font-medium break-all">{request.number}</p>
          <ul className="list-disc pl-5">
            {request.items.map((item, index) => (
              <li key={index}>
                {item.name} {item.variant} × {item.quantity}
              </li>
            ))}
          </ul>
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
