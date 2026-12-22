"use client";

import { useId, useState } from "react";
import { Briefcase, House } from "lucide-react";
import { addressDraft, mobileDigits, validateAddress } from "@/lib/customerAddress.mjs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

const fields = [
  ["fullName", "Full name", 120],
  ["phone", "Mobile number", 10],
  ["line1", "Address line 1", 250],
  ["line2", "Address line 2 (optional)", 250],
  ["city", "City", 100],
  ["state", "State", 100],
  ["postalCode", "Pincode", 6],
];

export function AddressForm({ user, address, onSave, onCancel, canSaveName = false }) {
  const [draft, setDraft] = useState(() => addressDraft(user, address));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveName, setSaveName] = useState(false);
  const fieldId = useId();

  function edit(key, value) {
    if (key === "phone" && value.startsWith("+")) {
      const digits = mobileDigits(value);
      if (digits) value = digits;
    }
    const limits = { phone: /^\d{0,10}$/, postalCode: /^\d{0,6}$/ };
    if (limits[key] && !limits[key].test(value)) {
      setErrors((current) => ({
        ...current,
        [key]:
          key === "phone"
            ? "Enter up to 10 digits or paste a valid +91 number"
            : "Enter up to six digits",
      }));
      return;
    }
    setErrors((current) => ({ ...current, [key]: "" }));
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const result = validateAddress(draft);
    setErrors(result.errors);
    setMessage("");
    if (Object.keys(result.errors).length) return;
    setBusy(true);
    try {
      await onSave(result.address, saveName ? result.address.fullName : undefined);
    } catch (error) {
      const detail = error.response?.data;
      setErrors(detail?.fields ?? {});
      setMessage(detail?.message || "Could not save the address");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} className="grid gap-4 rounded-lg border p-4">
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Address type</legend>
        <div className="grid grid-cols-2 gap-2">
          {[
            ["home", "Home", House],
            ["work", "Work", Briefcase],
          ].map(([value, label, Icon]) => (
            <label
              key={value}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border p-2 has-[:checked]:border-primary"
            >
              <input
                type="radio"
                name={fieldId + "-type"}
                checked={draft.type === value}
                onChange={() => edit("type", value)}
              />
              <Icon aria-hidden className="size-4" />
              {label}
            </label>
          ))}
        </div>
        {errors.type && <p className="text-xs text-destructive">{errors.type}</p>}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(([name, label, max]) => {
          const id = fieldId + "-" + name;
          const numeric = name === "phone" || name === "postalCode";
          return (
            <div
              key={name}
              className={name.startsWith("line") ? "grid gap-1 sm:col-span-2" : "grid gap-1"}
            >
              <label className="text-sm font-medium" htmlFor={id}>
                {label}
              </label>
              <div className="flex items-center gap-2">
                {name === "phone" && (
                  <span aria-hidden className="text-sm text-muted-foreground">
                    +91
                  </span>
                )}
                <Input
                  id={id}
                  name={name}
                  type={name === "phone" ? "tel" : "text"}
                  inputMode={numeric ? "numeric" : undefined}
                  maxLength={name === "phone" ? undefined : max}
                  required={name !== "line2"}
                  aria-invalid={Boolean(errors[name])}
                  aria-describedby={errors[name] ? id + "-error" : undefined}
                  value={draft[name] ?? ""}
                  onChange={(event) => edit(name, event.target.value)}
                  onPaste={
                    numeric
                      ? (event) => {
                          const value = event.clipboardData.getData("text").trim();
                          event.preventDefault();
                          edit(name, name === "phone" ? mobileDigits(value) || value : value);
                        }
                      : undefined
                  }
                />
              </div>
              {errors[name] && (
                <p id={id + "-error"} className="text-xs text-destructive">
                  {errors[name]}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {canSaveName && !user.name && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={saveName}
            onChange={(event) => setSaveName(event.target.checked)}
          />
          Save this recipient name as my account name
        </label>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          Save address
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
