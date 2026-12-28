"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addressLabel } from "@/lib/customerAddress.mjs";
import { useCustomerProfile } from "@/hooks/storefront/useCustomerProfile";
import { DeliveryAddress } from "@/components/orders/OrderSections";
import { AddressForm } from "./AddressForm";

export function SavedAddresses({ user, selectedId, quotedAddress, disabled, checkout = false }) {
  const { update, selectAddress } = useCustomerProfile();
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const saved = user.addresses ?? [];
  const editedAddress = editing?._id ? saved.find((address) => address._id === editing._id) : null;
  const primary = saved.find((address) => address.isDefault) ?? saved[0];

  async function apply(addresses, afterSave) {
    setBusy(true);
    setMessage("");
    try {
      const updated = await update({ addresses });
      if (updated) afterSave?.(updated);
    } catch (error) {
      setMessage(error.response?.data?.message || "Could not update delivery addresses");
    } finally {
      setBusy(false);
    }
  }

  async function save(address) {
    const updated = await update({
      addresses: address._id
        ? saved.map((entry) => (entry._id === address._id ? address : entry))
        : [...saved, { ...address, isDefault: saved.length === 0 }],
    });
    if (!updated) return;
    if (checkout) selectAddress(address._id || updated.addresses.at(-1)?._id);
    setEditing(null);
  }

  const locked = disabled || busy;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">
          {checkout ? "Delivery address" : "Saved addresses"}
        </h2>
        <Button
          type="button"
          variant="ghost"
          disabled={locked || saved.length >= 20}
          onClick={() => setEditing({})}
        >
          <Plus className="size-4" /> Add address
        </Button>
      </div>
      {!saved.length && !editing && (
        <p className="text-sm text-muted-foreground">No delivery address saved yet.</p>
      )}
      <div className="grid gap-3">
        {saved.map((address) => (
          <div
            key={address._id}
            className={
              "rounded-lg border p-3 " + (selectedId === address._id ? "border-primary" : "")
            }
          >
            <div className="flex items-start gap-3">
              {checkout && (
                <input
                  type="radio"
                  name="deliveryAddress"
                  disabled={locked}
                  aria-label={addressLabel(address) + " " + address.postalCode}
                  checked={selectedId === address._id}
                  onChange={() => selectAddress(address._id)}
                />
              )}
              <div className="min-w-0 text-sm">
                <p className="mb-1 font-medium">
                  {addressLabel(address)}
                  {primary?._id === address._id && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">Primary</span>
                  )}
                </p>
                <DeliveryAddress
                  address={selectedId === address._id ? { ...address, ...quotedAddress } : address}
                />
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={locked}
                onClick={() => setEditing(address)}
              >
                Edit
              </Button>
              {primary?._id !== address._id && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() =>
                    apply(
                      saved.map((entry) => ({ ...entry, isDefault: entry._id === address._id })),
                      () => selectAddress(null)
                    )
                  }
                >
                  Set as primary
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={locked}
                onClick={() =>
                  apply(
                    saved.filter((entry) => entry._id !== address._id),
                    () => {
                      if (selectedId === address._id || primary?._id === address._id)
                        selectAddress(null);
                    }
                  )
                }
              >
                Remove
              </Button>
            </div>
          </div>
        ))}
      </div>
      {editing && (!editing._id || editedAddress) && (
        <AddressForm
          key={(editing._id ?? "new") + ":" + user.addressVersion}
          user={user}
          address={editedAddress ?? undefined}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
    </div>
  );
}
