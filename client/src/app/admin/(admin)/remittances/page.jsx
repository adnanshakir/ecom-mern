"use client";

import { useCallback, useState } from "react";
import { useSelector } from "react-redux";
import Link from "next/link";
import api from "@/services/admin/axios";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import { ShippingPagination } from "@/components/admin/orders/ShippingPagination";
import { OrderSection, orderDate, statusLabel } from "@/components/orders/OrderSections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPrice } from "@/lib/formatCurrency";

const amounts = [
  ["codGeneratedPaise", "COD generated"],
  ["codRemittedPaise", "COD remitted"],
  ["billAdjustedPaise", "Bill adjusted"],
  ["refundAdjustedPaise", "Refund adjusted"],
  ["transactionChargesPaise", "Transaction charges"],
  ["transactionGstChargesPaise", "Transaction GST"],
  ["walletAmountPaise", "Wallet amount"],
  ["advanceHoldPaise", "Advance hold"],
];
const scenarios = {
  matching: "Matching remittance",
  missing: "Missing detail",
  mismatch: "Amount mismatch",
  partial: "Partial amount",
  wrong_reference: "Incorrect order reference",
  duplicate: "Duplicate detail",
  unknown: "Unknown AWB",
  deductions: "Carrier deductions",
  multiple: "Multiple summaries",
};
const money = (paise) => (paise == null ? "Unavailable" : formatPrice(paise / 100));

function Details({ records, review, busy }) {
  return (
    <ul className="divide-y">
      {records.map((row) => {
        const { reconciliation: state, reported } = row;
        return (
          <li key={row._id} className="grid gap-2 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="min-w-0">
                <p className="break-all font-medium">AWB {reported[0].awb || "unavailable"}</p>
                <p className="break-all text-muted-foreground">
                  {reported[0].orderReference || "Order reference unavailable"}
                </p>
              </div>
              <p className="font-medium">{statusLabel(state.status)}</p>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              <span>Expected {money(state.expectedPaise)}</span>
              <span>Confirmed collection {money(state.collectedPaise)}</span>
              <span>Reported {reported.map((item) => money(item.amountPaise)).join(", ")}</span>
              {reported[0].deliveredAt && (
                <span>Delivered {orderDate(reported[0].deliveredAt)}</span>
              )}
            </div>
            {state.issues.length > 0 && <p>{state.issues.map(statusLabel).join(" · ")}</p>}
            {state.historical && <p>Historical booking</p>}
            {state.orderId && (
              <Link
                className="w-fit underline underline-offset-2"
                href={"/admin/orders/" + state.orderId}
              >
                View order
              </Link>
            )}
            {state.review && (
              <p className="break-words text-muted-foreground">Review note · {state.review.note}</p>
            )}
            {state.status !== "reconciled" && (
              <form
                key={row.evidenceVersion}
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const field = event.currentTarget.elements.note;
                  review(row._id, row.evidenceVersion ?? null, field.value);
                }}
              >
                <Input
                  className="min-w-0 flex-1"
                  aria-label="Review note"
                  name="note"
                  required
                  minLength={5}
                  maxLength={1000}
                />
                <Button variant="outline" size="sm" type="submit" disabled={busy}>
                  Save review note
                </Button>
              </form>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function RemittancesPage() {
  const [date, setDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
  );
  const [tab, setTab] = useState("details");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [summaryPage, setSummaryPage] = useState(1);
  const [scenario, setScenario] = useState("matching");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const role = useSelector((state) => state.auth.user?.role);
  const allowed = ["admin", "super_admin"].includes(role);
  const loadSummaries = useCallback(
    async () =>
      (
        await api.get("/shipping/remittances", {
          params: { date, page: summaryPage },
        })
      ).data,
    [date, summaryPage],
  );
  const loadDetails = useCallback(
    async () =>
      (
        await api.get("/shipping/remittances/" + tab, {
          params: {
            page,
            ...(tab === "details" && { date, ...(search && { search }) }),
          },
        })
      ).data.data,
    [tab, page, date, search],
  );
  const summaries = useOrderResource(
    allowed && date && "cod-summary:" + date + ":" + summaryPage,
    loadSummaries,
  );
  const details = useOrderResource(
    allowed && date && `cod-${tab}:${date}:${page}:${search}`,
    loadDetails,
  );
  const mock = summaries.data?.mode === "mock";
  if (!allowed) return <p>Admin permission is required.</p>;

  async function run(action, body) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (action === "mock") await api.patch("/shipping/mock/remittances", { date, scenario });
      const response = await api.post(
        "/shipping/remittances/" + (action === "review" ? "review" : "sync"),
        body || { date },
      );
      setMessage(
        action === "review"
          ? "Review note saved."
          : response.data.data.detailsEnabled
            ? "Remittance date synchronized."
            : "Summaries synchronized. Staging remittance details require a verified endpoint.",
      );
      summaries.reload();
      details.reload();
    } catch (error) {
      if (action === "review" && error.response?.status === 409) details.reload();
      setMessage(error.response?.data?.message || "Remittance operation unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto grid max-w-5xl gap-4">
      <h1 className="text-xl font-semibold">COD remittances</h1>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          Remittance date
          <Input
            type="date"
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              setPage(1);
              setSummaryPage(1);
            }}
          />
        </label>
        <Button disabled={busy || !date} onClick={() => run("sync")}>
          Synchronize remittances
        </Button>
      </div>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      <OrderSection title={mock ? "Mock remittance summaries" : "Reported remittance summaries"}>
        {summaries.error ? (
          <p role="alert">
            Summaries unavailable.{" "}
            <Button variant="link" onClick={summaries.reload}>
              Retry
            </Button>
          </p>
        ) : !summaries.data ? (
          <p role="status">Loading summaries…</p>
        ) : !summaries.data.data.records.length ? (
          <p className="text-muted-foreground">No summaries have been reported for this date.</p>
        ) : (
          <ul className="divide-y">
            {summaries.data.data.records.map(({ _id, key, reported }) => (
              <li key={_id} className="grid gap-2 py-3">
                <p className="break-all font-medium">Remittance {key}</p>
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {amounts.map(([field, label]) => (
                    <div key={field}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="tabular-nums">{money(reported[field])}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        )}
        <ShippingPagination
          page={summaryPage}
          onPage={setSummaryPage}
          hasMore={summaries.data?.data.hasMore}
        />
      </OrderSection>
      <OrderSection title="COD reconciliation">
        <div className="flex flex-wrap gap-2">
          {[
            ["details", "AWB details"],
            ["pending", "Awaiting remittance"],
          ].map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant={tab === key ? "default" : "outline"}
              aria-pressed={tab === key}
              onClick={() => {
                setTab(key);
                setPage(1);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        {tab === "details" && (
          <>
            <form
              className="flex flex-wrap items-end gap-2"
              key={date}
              onSubmit={(event) => {
                event.preventDefault();
                setSearch(new FormData(event.currentTarget).get("search").trim());
                setPage(1);
              }}
            >
              <label className="grid max-w-xs gap-1">
                AWB or provider order number{" "}
                <Input name="search" maxLength={100} defaultValue={search} />
              </label>
              <Button variant="outline" type="submit">
                Search
              </Button>
            </form>
            {details.data && (
              <p className="text-muted-foreground">
                {details.data.discrepancies ?? 0} discrepancies for this date
              </p>
            )}
          </>
        )}
        {details.error ? (
          <p role="alert">
            Reconciliation data is unavailable.{" "}
            <Button variant="link" onClick={details.reload}>
              Retry
            </Button>
          </p>
        ) : !details.data ? (
          <p role="status">Loading reconciliation…</p>
        ) : !details.data.records.length ? (
          <p className="text-muted-foreground">No matching records.</p>
        ) : tab === "details" ? (
          <Details
            records={details.data.records}
            busy={busy}
            review={(id, evidenceVersion, note) => run("review", { id, evidenceVersion, note })}
          />
        ) : (
          <ul className="divide-y">
            {details.data.records.map((row) => (
              <li key={row._id} className="grid gap-1 py-2">
                <Link
                  className="w-fit underline underline-offset-2"
                  href={"/admin/orders/" + row._id}
                >
                  {row.order.orderNumber}
                </Link>
                <p className="break-all text-muted-foreground">
                  {row.awb} · {money(row.order.totalPaise)} · Collection{" "}
                  {statusLabel(row.codCollection?.status)}
                </p>
              </li>
            ))}
          </ul>
        )}
        <ShippingPagination page={page} onPage={setPage} hasMore={details.data?.hasMore} />
      </OrderSection>
      {summaries.data?.data.mockControls && (
        <OrderSection title="Mock remittance controls">
          <label className="grid w-fit gap-1">
            Scenario
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={scenario}
              onChange={(event) => setScenario(event.target.value)}
            >
              {Object.entries(scenarios).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="outline"
            className="w-fit"
            disabled={busy || !date}
            onClick={() => run("mock")}
          >
            Simulate and synchronize
          </Button>
        </OrderSection>
      )}
    </section>
  );
}
