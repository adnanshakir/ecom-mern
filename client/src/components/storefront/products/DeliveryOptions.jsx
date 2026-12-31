"use client";
import { useState, useEffect, useRef } from "react";
import { useSelector } from "react-redux";
import api from "@/services/storefront/customerAxios";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
const cache = new Map();
export function DeliveryOptions({ productId, variantId, quantity, disabled }) {
  const saved = useSelector((s) => s.customerAuth.user?.addresses);
  const [manual, setManual] = useState(null),
    [result, setResult] = useState(null);
  const pin = manual ?? (saved?.find((a) => a.isDefault) || saved?.[0])?.postalCode ?? "";
  const active = useRef();
  const key = disabled ? null : JSON.stringify([productId, variantId, quantity, pin]);
  useEffect(() => () => active.current?.abort(), [key]);
  if (result && result.key !== key) setResult(null);
  async function check(e) {
    e.preventDefault();
    if (!key) return;
    active.current?.abort();
    const cached = cache.get(key);
    if (cached?.until > Date.now()) {
      setResult({ key, data: cached.data });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setResult({ key, loading: true });
    try {
      const response = await api.post(
        "/shipping/serviceability",
        { pincode: pin, productId, variantId, quantity },
        { signal: controller.signal }
      );
      const data = response.data.data;
      if (!controller.signal.aborted) {
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(key, { data, until: Date.now() + 300000 });
        setResult({ key, data });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setResult({
          key,
          error:
            error.response?.status === 422
              ? "The selected quantity is unavailable."
              : "Unable to check delivery. Try again.",
        });
    }
  }
  const shown = result?.key === key ? result : null;
  return (
    <form onSubmit={check} className="grid gap-2 py-3">
      <label htmlFor="delivery-pin" className="text-sm font-medium">
        Delivery options
      </label>
      <div className="flex gap-2">
        <Input
          id="delivery-pin"
          inputMode="numeric"
          pattern="[1-9][0-9]{5}"
          required
          maxLength={6}
          placeholder="Six-digit pincode"
          value={pin}
          onChange={(e) => setManual(e.target.value)}
        />
        <Button type="submit" variant="outline" disabled={disabled || shown?.loading}>
          {shown?.loading ? "Checking…" : "Check"}
        </Button>
      </div>
      <p aria-live="polite" className="min-h-5 text-sm">
        {shown?.error ||
          (shown?.data &&
            (shown.data.serviceable
              ? [
                  "Delivery available",
                  shown.data.cod ? "COD available" : "COD unavailable",
                  shown.data.prepaid ? "Prepaid available" : "Prepaid unavailable",
                  shown.data.estimatedDelivery,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Delivery unavailable"))}
      </p>
    </form>
  );
}
