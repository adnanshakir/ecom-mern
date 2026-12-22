"use client";

import { Check, ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { deliveryMilestones, deliveryStatus, trackingEvents } from "@/lib/deliveryTimeline.mjs";
import { orderDate } from "./OrderSections";

export function CarrierEvents({ history, courier }) {
  const events = trackingEvents(history);
  if (!events.length) return null;
  return (
    <Collapsible className="border-t pt-2">
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" />}
        className="group min-h-11 w-fit gap-2 px-2 text-muted-foreground"
      >
        View tracking history
        <ChevronDown
          aria-hidden
          className="motion-safe:transition-transform group-data-panel-open:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="divide-y" aria-label="Carrier tracking events">
          {events.map(({ key, label, at, location, detail }) => (
            <li
              key={key}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2"
            >
              <div className="min-w-0">
                <p>{label}</p>
                {(location || detail) && (
                  <p className="break-words text-xs text-muted-foreground">
                    {[location, detail].filter(Boolean).join(" · ")}
                  </p>
                )}
              </div>
              {orderDate(at) && (
                <time
                  dateTime={new Date(at).toISOString()}
                  className="text-xs text-muted-foreground"
                >
                  {orderDate(at)}
                </time>
              )}
            </li>
          ))}
        </ol>
        {courier && (
          <p className="py-2 text-xs text-muted-foreground">Carrier updates from {courier}</p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function DeliveryTimeline({ order, shipment }) {
  const milestones = deliveryMilestones(order, shipment);
  const status = deliveryStatus(order, shipment);
  const issue = shipment?.cancellationPending
    ? "Awaiting carrier cancellation confirmation"
    : shipment?.status === "failed"
      ? "Shipment booking failed"
      : shipment?.status === "cancelled" && order.orderStatus !== "cancelled"
        ? "Carrier booking cancelled"
        : shipment?.stale
          ? "Showing the last available tracking update"
          : null;
  return (
    <div className="@container grid min-w-0 gap-2">
      <ol className="grid gap-0 @lg:grid-cols-5" aria-label="Delivery milestones">
        {milestones.map(({ key, label, complete, current, at }, index) => (
          <li
            key={key}
            className="relative flex items-start gap-3 pb-3 last:pb-0 @lg:flex-col @lg:gap-2 @lg:pb-0 @lg:pr-2"
            aria-current={current ? "step" : undefined}
          >
            {index < milestones.length - 1 && (
              <span
                aria-hidden
                className={
                  "absolute top-5 bottom-0 left-3 w-px last:hidden @lg:top-3 @lg:right-0 @lg:bottom-auto @lg:h-px @lg:w-auto " +
                  (complete ? "bg-primary/50" : "bg-border")
                }
              />
            )}
            <span
              className={
                "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border " +
                (complete
                  ? "border-primary bg-primary text-primary-foreground"
                  : current
                    ? "border-primary bg-card text-primary ring-2 ring-primary/20"
                    : "border-border bg-card text-muted-foreground")
              }
            >
              {complete ? (
                <Check aria-label="Completed" className="size-3.5" />
              ) : (
                current && <span aria-hidden className="size-1.5 rounded-full bg-current" />
              )}
            </span>
            <div
              className={
                complete || current ? "min-w-0 font-medium" : "min-w-0 text-muted-foreground"
              }
            >
              <p>{label}</p>
              {orderDate(at) && (
                <time
                  dateTime={new Date(at).toISOString()}
                  className="block text-xs font-normal text-muted-foreground"
                >
                  {orderDate(at)}
                </time>
              )}
            </div>
          </li>
        ))}
      </ol>
      {issue && <p className="text-sm text-muted-foreground">{issue}</p>}
      {status &&
        !shipment?.status?.startsWith("rto_") &&
        shipment?.status !== "return_received" && (
          <p className="text-sm text-muted-foreground">
            {status === "Delivery unsuccessful"
              ? "Delivery could not be completed."
              : status === "Delivery reattempt requested"
                ? "Another delivery attempt has been requested."
                : status}
          </p>
        )}
      {shipment?.reattemptDate && (
        <p className="text-sm text-muted-foreground">
          Requested delivery date {shipment.reattemptDate}
        </p>
      )}
      <CarrierEvents history={shipment?.history} courier={shipment?.courier} />
    </div>
  );
}
