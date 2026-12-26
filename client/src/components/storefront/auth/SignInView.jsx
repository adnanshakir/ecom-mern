"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import { Loader2, Phone, ArrowLeft, CheckCircle2, AlertCircle } from "lucide-react";
import { REGEXP_ONLY_DIGITS } from "input-otp";

import { authClient } from "@/lib/authClient";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";
import { fetchCart } from "@/redux/slices/cartSlice";
import { getGuestCart } from "@/lib/guestStorage";
import { fetchWishlist } from "@/redux/slices/wishlistSlice";
import { getSafeRedirectUrl } from "@/lib/redirect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";

export function SignInView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const dispatch = useDispatch();

  const authStatus = useSelector((state) => state.customerAuth.status);
  const authReady = useSelector((state) => state.customerAuth.authReady);

  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState("input"); // "input" | "otp"
  const inFlight = useRef(false);
  const [pending, setPending] = useState(null);
  const [phoneDeadlines, setPhoneDeadlines] = useState({});
  const [ipDeadline, setIpDeadline] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState(null);
  const [resendMessage, setResendMessage] = useState(null);

  const deadline = Math.max(phoneDeadlines[phone] ?? 0, ipDeadline);
  const secondsUntilSend = Math.max(0, Math.ceil((deadline - now) / 1000));

  const coolingDown = secondsUntilSend > 0;
  useEffect(() => {
    if (!coolingDown) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [coolingDown]);

  // If already authenticated, redirect safely
  useEffect(() => {
    if (authReady && authStatus === "authenticated") {
      const from = searchParams.get("from");
      router.replace(getSafeRedirectUrl(from));
    }
  }, [authReady, authStatus, router, searchParams]);

  // Strict numeric input enforcement for phone number
  const handlePhoneKeyDown = (e) => {
    const allowedKeys = [
      "Backspace",
      "Delete",
      "Tab",
      "Escape",
      "Enter",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
    ];
    if (allowedKeys.includes(e.key) || e.ctrlKey || e.metaKey) return;
    if (!/^\d$/.test(e.key)) {
      e.preventDefault();
    }
  };

  const handlePhoneChange = (e) => {
    const raw = e.target.value.replace(/\D/g, "");
    setPhone(raw.slice(0, 10));
  };

  async function sendOtp(isResend) {
    if (inFlight.current || Date.now() < deadline) return;
    if (!/^[6-9]\d{9}$/.test(phone)) {
      setError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }

    inFlight.current = true;
    setPending(isResend ? "resend" : "send");
    setError(null);
    setResendMessage(null);
    // An admitted send replaces the earlier challenge, even if delivery fails.
    if (isResend) setOtp("");
    try {
      const { error: apiError } = await authClient.phoneNumber.sendOtp(
        { phoneNumber: `+91${phone}` },
        {
          retry: 0,
          onResponse({ response }) {
            const ipDelay = response.headers.get("X-Retry-After");
            const phoneDelay = response.headers.get(
              response.ok ? "X-OTP-Resend-After" : "Retry-After"
            );
            const current = Date.now();
            if (ipDelay !== null && Number.isFinite(Number(ipDelay))) {
              setIpDeadline(current + Number(ipDelay) * 1000);
            }
            const wait = phoneDelay ?? (response.ok ? "60" : null);
            if (ipDelay === null && wait !== null && Number.isFinite(Number(wait))) {
              setPhoneDeadlines((deadlines) => ({
                ...deadlines,
                [phone]: current + Number(wait) * 1000,
              }));
            }
            setNow(current);
          },
        }
      );
      if (apiError) {
        setError(apiError.message || "Could not send a verification code. Please try again.");
        return;
      }

      setStep("otp");
      if (isResend) setResendMessage("A new verification code was requested.");
    } catch {
      setError("Could not send a verification code. Please try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  async function handleVerifyOtp(event) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!/^\d{6}$/.test(otp)) {
      setError("Please enter the complete 6-digit verification code.");
      return;
    }

    inFlight.current = true;
    setPending("verify");
    setError(null);
    setResendMessage(null);

    try {
      const { error: apiError } = await authClient.phoneNumber.verify(
        { phoneNumber: `+91${phone}`, code: otp },
        { retry: 0 }
      );
      if (apiError) {
        setError(apiError.message || "Invalid or expired verification code.");
        return;
      }

      const result = await dispatch(restoreCustomerSession());
      if (restoreCustomerSession.fulfilled.match(result) && result.payload) {
        const hasGuestItems = getGuestCart().length > 0;
        const cart = dispatch(fetchCart());
        dispatch(fetchWishlist());
        if (hasGuestItems) await cart;
        router.push(getSafeRedirectUrl(searchParams.get("from")));
      } else {
        setError("Signed in but failed to restore session. Please try again.");
      }
    } catch {
      setError("Verification failed. Please try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  if (!authReady || authStatus === "authenticated") return null;

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md space-y-6 rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
        <div>
          <h1 className="text-2xl font-bold text-foreground tracking-tight">Sign in / Register</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Enter your mobile number to receive a 6-digit verification code.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs text-destructive"
          >
            <AlertCircle className="size-4 shrink-0 mt-0.5" />
            <div className="flex-1">{error}</div>
          </div>
        )}

        {resendMessage && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-700 dark:text-emerald-300"
          >
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
            <span>{resendMessage}</span>
          </div>
        )}

        {step === "input" ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              sendOtp(false);
            }}
            className="space-y-4"
          >
            <div>
              <label
                htmlFor="signin-phone"
                className="block text-xs font-semibold text-foreground mb-1.5"
              >
                Mobile Number *
              </label>
              <div className="relative flex items-center rounded-md border border-input shadow-xs focus-within:ring-2 focus-within:ring-primary">
                <span className="flex h-10 items-center justify-center border-r bg-muted px-3 text-sm font-semibold text-muted-foreground select-none">
                  +91
                </span>
                <Input
                  id="signin-phone"
                  type="text"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="Enter 10-digit mobile number"
                  className="border-0 shadow-none focus-visible:ring-0 text-sm font-medium"
                  value={phone}
                  onKeyDown={handlePhoneKeyDown}
                  onChange={handlePhoneChange}
                  maxLength={10}
                  disabled={Boolean(pending)}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                New users will be registered automatically upon verification.
              </p>
            </div>

            <Button
              type="submit"
              className="w-full bg-primary text-primary-foreground font-semibold h-11"
              disabled={Boolean(pending) || coolingDown || !/^[6-9]\d{9}$/.test(phone)}
            >
              {pending === "send" ? (
                <>
                  <Loader2 className="size-4 animate-spin mr-2" />
                  Sending Code...
                </>
              ) : coolingDown ? (
                `Send code in ${secondsUntilSend}s`
              ) : (
                "Send Verification Code"
              )}
            </Button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="space-y-5">
            <div className="flex items-center justify-between rounded-xl border bg-muted/40 p-3">
              <div className="flex items-center gap-2 text-xs font-medium truncate pr-2">
                <Phone className="size-4 text-primary shrink-0" />
                <span>+91 {phone.replace(/(\d{5})(\d{5})/, "$1 $2")}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStep("input");
                  setError(null);
                  setOtp("");
                  setResendMessage(null);
                }}
                disabled={Boolean(pending)}
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline font-semibold shrink-0"
              >
                <ArrowLeft className="size-3" /> Change
              </button>
            </div>

            <div className="space-y-2 text-center">
              <label
                htmlFor="signin-otp"
                className="block text-xs font-semibold text-foreground text-left"
              >
                Enter 6-Digit OTP *
              </label>
              <div className="flex justify-center pt-1">
                <InputOTP
                  id="signin-otp"
                  maxLength={6}
                  autoComplete="one-time-code"
                  disabled={Boolean(pending)}
                  pattern={REGEXP_ONLY_DIGITS}
                  value={otp}
                  onChange={(val) => {
                    const digitsOnly = val.replace(/\D/g, "");
                    setOtp(digitsOnly);
                  }}
                >
                  <InputOTPGroup>
                    <InputOTPSlot index={0} />
                    <InputOTPSlot index={1} />
                    <InputOTPSlot index={2} />
                    <InputOTPSlot index={3} />
                    <InputOTPSlot index={4} />
                    <InputOTPSlot index={5} />
                  </InputOTPGroup>
                </InputOTP>
              </div>
            </div>

            <Button
              type="submit"
              className="w-full bg-primary text-primary-foreground font-semibold h-11"
              disabled={Boolean(pending) || otp.length !== 6}
            >
              {pending === "verify" ? (
                <>
                  <Loader2 className="size-4 animate-spin mr-2" />
                  Verifying...
                </>
              ) : (
                "Verify Code & Continue"
              )}
            </Button>

            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => sendOtp(true)}
                disabled={Boolean(pending) || coolingDown}
                className="text-xs text-muted-foreground hover:text-foreground font-medium disabled:opacity-50"
              >
                {pending === "resend"
                  ? "Resending..."
                  : coolingDown
                    ? `Resend in ${secondsUntilSend}s`
                    : "Didn't receive the code? Resend OTP"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
