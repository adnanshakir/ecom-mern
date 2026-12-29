"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addressLabel } from "@/lib/customerAddress.mjs";
import { useCustomerProfile } from "@/hooks/storefront/useCustomerProfile";
import { DeliveryAddress } from "@/components/orders/OrderSections";
import { AddressForm } from "./AddressForm";

export function SavedAddresses({ user, selectedId, disabled, checkout = false, quotedAddress }) {
  const { update, reload, selectAddress } = useCustomerProfile();
  const [editing, setEditing] = useState(null);
  const [conflict, setConflict] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const saved = user.addresses ?? [];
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

  function openEditor(address, profile = user) {
    setConflict("");
    setEditing({
      address,
      addresses: profile.addresses ?? [],
      version: profile.addressVersion,
    });
  }

  async function reloadEditor() {
    setBusy(true);
    try {
      const latest = await reload();
      if (!latest) return;
      const address = editing.address;
      const refreshed = latest.addresses?.find((entry) => entry._id === address?._id);
      if (address?._id && !refreshed) {
        setEditing(null);
        setConflict("");
        setMessage("This address was removed. Add a new address to save it again.");
      } else {
        openEditor(refreshed, latest);
      }
    } catch {
      setConflict("The saved addresses could not be reloaded. Your draft is still open.");
    } finally {
      setBusy(false);
    }
  }

  async function save(address) {
    const original = editing.addresses;
    try {
      const updated = await update(
        {
          addresses: address._id
            ? original.map((entry) => (entry._id === address._id ? address : entry))
            : [...original, { ...address, isDefault: original.length === 0 }],
        },
        editing.version
      );
      if (!updated) return;
      if (checkout) selectAddress(address._id || updated.addresses.at(-1)?._id);
      setEditing(null);
    } catch (error) {
      if (error.response?.status !== 409) throw error;
      setConflict(
        "Your saved addresses changed. Reload them when you are ready to replace this draft."
      );
    }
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
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          disabled={locked || saved.length >= 20}
          onClick={() => openEditor()}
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
                  address={selectedId === address._id ? (quotedAddress ?? address) : address}
                />
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="pointer-coarse:min-h-11"
                disabled={locked}
                onClick={() => openEditor(address)}
              >
                Edit
              </Button>
              {primary?._id !== address._id && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="pointer-coarse:min-h-11"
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
                variant="destructive"
                size="sm"
                className="pointer-coarse:min-h-11"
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
      {editing && conflict && (
        <div className="grid gap-2 text-sm" role="alert">
          <p>{conflict}</p>
          <Button className="w-fit" variant="outline" disabled={locked} onClick={reloadEditor}>
            Reload saved addresses
          </Button>
        </div>
      )}
      {editing && (
        <AddressForm
          key={(editing.address?._id ?? "new") + ":" + editing.version}
          user={user}
          address={editing.address}
          saveBlocked={Boolean(conflict)}
          onSave={save}
          onCancel={() => {
            setConflict("");
            setEditing(null);
          }}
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
