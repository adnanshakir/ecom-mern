"use client";

import { useId, useRef, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Briefcase, ChevronDown, House } from "lucide-react";
import {
  addressDraft,
  mobileDigits,
  numericAddressInput,
  validateAddress,
} from "@/lib/customerAddress.mjs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const fields = [
  ["fullName", "Full name", "name"],
  ["phone", "Mobile number", "tel-national"],
  ["line1", "Address line 1", "address-line1"],
  ["line2", "Address line 2 (optional)", "address-line2"],
  ["city", "City", "address-level2"],
  ["state", "State", "address-level1"],
  ["postalCode", "Pincode", "postal-code"],
];

const inlineErrorFields = new Set(["type", ...fields.map(([name]) => name)]);

function StatePicker({ id, value, states, onChange, onBlur, invalid, disabled }) {
  const names = [...new Set(Object.values(states))];
  return (
    <Combobox.Root
      items={names}
      value={names.includes(value) ? value : null}
      inputValue={value}
      onInputValueChange={(query, details) => {
        if (details.reason === "input-change" || details.reason === "input-clear") onChange(query);
      }}
      onValueChange={(name) => onChange(name ?? "")}
      disabled={disabled}
    >
      <div className="relative min-w-0">
        <Combobox.Input
          render={<Input className="pr-10" />}
          id={id}
          autoComplete="address-level1"
          placeholder="Select or search"
          aria-invalid={invalid}
          aria-describedby={invalid ? id + "-error" : undefined}
          onBlur={(event) => {
            const key = event.target.value.trim().replace(/ +/g, " ").toLowerCase();
            const selected = Object.hasOwn(states, key) ? states[key] : event.target.value;
            onChange(selected);
            onBlur(selected);
          }}
        />
        <Combobox.Trigger
          aria-label="Show states and union territories"
          render={<Button type="button" variant="ghost" size="icon-sm" />}
          className="absolute inset-y-0 right-0 h-full w-9"
        >
          <ChevronDown aria-hidden />
        </Combobox.Trigger>
      </div>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="isolate z-50">
          <Combobox.Popup className="max-h-(--available-height) w-(--anchor-width) min-w-48 overflow-auto rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md">
            <Combobox.Empty className="px-3 py-2 text-muted-foreground">
              No matching states
            </Combobox.Empty>
            <Combobox.List>
              {(name) => (
                <Combobox.Item
                  key={name}
                  value={name}
                  className="flex min-h-10 cursor-default items-center rounded-md px-3 py-1 outline-none data-highlighted:bg-accent data-selected:font-semibold"
                >
                  {name}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

export function AddressForm({ user, address, onSave, onCancel, saveBlocked = false }) {
  const [draft, setDraft] = useState(() => addressDraft(user, address));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const rejected = useRef({});
  const fieldId = useId();
  const states = user.addressStates ?? {};

  function edit(key, value) {
    const next = ["phone", "postalCode"].includes(key) ? numericAddressInput(key, value) : value;
    if (next === null) {
      rejected.current[key] =
        key === "phone" ? "Enter 10 digits or paste a valid +91 number" : "Enter up to six digits";
      setErrors((current) => ({ ...current, [key]: rejected.current[key] }));
      return;
    }
    delete rejected.current[key];
    const updated = { ...draft, [key]: next };
    setDraft(updated);
    setErrors((current) =>
      current[key] ? { ...current, [key]: validateAddress(updated, states).errors[key] } : current
    );
  }

  function blur(key, value = draft[key]) {
    const error =
      rejected.current[key] || validateAddress({ ...draft, [key]: value }, states).errors[key];
    setErrors((current) => ({ ...current, [key]: error }));
  }

  async function submit(event) {
    event.preventDefault();
    if (lock.current || saveBlocked) return;
    const result = validateAddress(draft, states);
    const issues = { ...result.errors, ...rejected.current };
    setErrors(issues);
    setMessage("");
    if (Object.keys(issues).length) return;
    lock.current = true;
    setBusy(true);
    try {
      await onSave(result.address);
    } catch (error) {
      const detail = error.response?.data;
      const fieldErrors = detail?.fields ?? {};
      setErrors(fieldErrors);
      const keys = Object.keys(fieldErrors);
      setMessage(
        keys.length && keys.every((key) => inlineErrorFields.has(key))
          ? ""
          : detail?.message || "Could not save the address"
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} className="grid min-w-0 gap-4 rounded-lg border p-4">
      <fieldset disabled={busy}>
        <legend id={fieldId + "-type"} className="mb-2 text-sm font-medium">
          Address type
        </legend>
        <RadioGroup
          aria-labelledby={fieldId + "-type"}
          value={draft.type}
          onValueChange={(value) => edit("type", value)}
          disabled={busy}
          required
          className="flex gap-2"
        >
          {[
            ["home", "Home", House],
            ["work", "Work", Briefcase],
          ].map(([value, label, Icon]) => (
            <Tooltip key={value}>
              <TooltipTrigger
                nativeButton={false}
                render={
                  <Radio.Root
                    value={value}
                    aria-label={label}
                    className="inline-flex size-11 cursor-pointer items-center justify-center rounded-md border border-input text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-checked:border-primary data-checked:bg-primary/10 data-checked:text-primary data-disabled:cursor-not-allowed data-disabled:opacity-50"
                  />
                }
              >
                <Icon aria-hidden className="size-4" />
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </RadioGroup>
        {errors.type && <p className="mt-1 text-xs text-destructive">{errors.type}</p>}
      </fieldset>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {fields.map(([name, label, autoComplete]) => {
          const id = fieldId + "-" + name;
          const phone = name === "phone";
          const numeric = phone || name === "postalCode";
          return (
            <div
              key={name}
              className={
                "grid min-w-0 content-start gap-1 " +
                (name.startsWith("line") ? "sm:col-span-2" : "")
              }
            >
              <label className="text-sm font-medium" htmlFor={id}>
                {label}
              </label>
              {name === "state" ? (
                <StatePicker
                  id={id}
                  value={draft.state}
                  states={states}
                  onChange={(value) => edit(name, value)}
                  onBlur={(value) => blur(name, value)}
                  invalid={Boolean(errors[name])}
                  disabled={busy}
                />
              ) : (
                <div className="relative min-w-0">
                  {phone && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
                    >
                      +91
                    </span>
                  )}
                  <Input
                    id={id}
                    name={name}
                    autoComplete={autoComplete}
                    className={phone ? "pl-11" : undefined}
                    type={phone ? "tel" : "text"}
                    inputMode={numeric ? "numeric" : undefined}
                    required={name !== "line2"}
                    disabled={busy}
                    aria-label={phone ? "Mobile number (+91)" : undefined}
                    aria-invalid={Boolean(errors[name])}
                    aria-describedby={errors[name] ? id + "-error" : undefined}
                    value={draft[name] ?? ""}
                    onChange={(event) => edit(name, event.target.value)}
                    onBlur={() => blur(name)}
                    onPaste={
                      numeric
                        ? (event) => {
                            event.preventDefault();
                            const value = event.clipboardData.getData("text").trim();
                            if (phone && mobileDigits(value)) {
                              edit(name, value);
                              return;
                            }
                            const {
                              value: current,
                              selectionStart,
                              selectionEnd,
                            } = event.currentTarget;
                            edit(
                              name,
                              current.slice(0, selectionStart) + value + current.slice(selectionEnd)
                            );
                          }
                        : undefined
                    }
                  />
                </div>
              )}
              {errors[name] && (
                <p id={id + "-error"} className="text-xs text-destructive">
                  {errors[name]}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || saveBlocked}>
          Save address
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
