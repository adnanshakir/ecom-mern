"use client";

import { useRef, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

export function ShipmentIconButton({ label, icon: Icon, busy, disabled, onClick }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="p-0 pointer-coarse:size-11"
          />
        }
        aria-label={label}
        aria-disabled={disabled || busy || undefined}
        aria-busy={busy || undefined}
        onClick={disabled || busy ? undefined : onClick}
        className="aria-disabled:opacity-60"
      >
        {busy ? <Loader2 aria-hidden className="motion-safe:animate-spin" /> : <Icon aria-hidden />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function CopyAwb({ awb }) {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  async function copy() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(awb);
      setFeedback("AWB copied");
      toast.success("AWB copied");
    } catch {
      setFeedback("Could not copy AWB");
      toast.error("Could not copy AWB");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <ShipmentIconButton
        label="Copy AWB"
        icon={feedback === "AWB copied" ? Check : Copy}
        busy={busy}
        onClick={copy}
      />
      <span role="status" className="sr-only">
        {feedback}
      </span>
    </>
  );
}

export function ShipmentAwb({ awb, copy = true }) {
  return (
    <Collapsible className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-muted-foreground">AWB</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" />} />
            }
            aria-label={"AWB " + awb}
            className="block min-w-0 shrink truncate px-1 text-left font-mono text-sm underline decoration-dotted underline-offset-4 pointer-coarse:min-h-11"
          >
            {awb}
          </TooltipTrigger>
          <TooltipContent className="break-all">{awb}</TooltipContent>
        </Tooltip>
        {copy && <CopyAwb key={awb} awb={awb} />}
      </div>
      <CollapsibleContent className="break-all rounded-md bg-muted px-2 py-1 font-mono text-sm">
        {awb}
      </CollapsibleContent>
    </Collapsible>
  );
}
