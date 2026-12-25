"use client";

import { useState } from "react";
import { useDispatch } from "react-redux";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/authClient";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";

export function VerifyAccountEmailDialog({ hasAccountEmail, onClose }) {
  const dispatch = useDispatch();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const newEmail = email.trim();
      const result = sent
        ? await authClient.emailOtp.changeEmail({ newEmail, otp: code })
        : await authClient.emailOtp.requestEmailChange({ newEmail });
      if (result.error) {
        setError(result.error.message || "Could not verify your account email");
      } else if (sent) {
        onClose();
        dispatch(restoreCustomerSession());
      } else {
        setSent(true);
      }
    } catch {
      setError("Could not verify your account email. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{hasAccountEmail ? "Change account email" : "Add account email"}</DialogTitle>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-1">
            <label htmlFor="account-email">New email address</label>
            <Input
              id="account-email"
              type="email"
              autoComplete="email"
              maxLength={254}
              required
              readOnly={sent || busy}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          {sent && (
            <div className="grid gap-1">
              <label htmlFor="account-email-code">Six-digit email code</label>
              <Input
                id="account-email-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                required
                readOnly={busy}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {sent ? "Verify email" : "Send code"}
            </Button>
            {sent && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSent(false);
                  setCode("");
                  setError("");
                }}
              >
                Back
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
