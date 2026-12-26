"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useCustomerProfile } from "@/hooks/storefront/useCustomerProfile";
import { validPersonName } from "@/lib/customerAddress.mjs";

export function EditProfileDialog({ user, onClose }) {
  const { update } = useCustomerProfile();
  const [name, setName] = useState(user.name || "");
  const [email, setEmail] = useState(user.email || "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState({});
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Edit profile</DialogTitle>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            if (name !== user.name && !validPersonName(name)) {
              setErrors({ name: "Enter a valid full name" });
              return;
            }
            setBusy(true);
            setErrors({});
            setMessage("");
            try {
              const saved = await update({ ...(name !== user.name && { name }), email });
              if (saved) onClose();
            } catch (error) {
              setMessage(error.response?.data?.message || "Could not save your profile");
              setErrors(error.response?.data?.fields ?? {});
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-1">
            <label className="text-sm" htmlFor="profile-name">
              Full name
            </label>
            <Input
              id="profile-name"
              value={name}
              maxLength={120}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? "profile-name-error" : undefined}
              onChange={(e) => {
                setName(e.target.value);
                if (errors.name && validPersonName(e.target.value))
                  setErrors((current) => ({ ...current, name: undefined }));
              }}
            />
            {errors.name && (
              <p id="profile-name-error" className="text-xs text-destructive">
                {errors.name}
              </p>
            )}
          </div>
          <div className="grid gap-1">
            <label className="text-sm" htmlFor="profile-email">
              Contact email (optional)
            </label>
            <Input
              id="profile-email"
              type="email"
              maxLength={254}
              value={email}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? "profile-email-error" : undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errors.email) setErrors((current) => ({ ...current, email: undefined }));
              }}
            />
            {errors.email && (
              <p id="profile-email-error" className="text-xs text-destructive">
                {errors.email}
              </p>
            )}
          </div>
          {message && (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              Save profile
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
