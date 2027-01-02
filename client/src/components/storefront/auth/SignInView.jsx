"use client";

import { BrandLogo } from "@/components/layout/BrandLogo";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { useCustomerSignIn } from "@/hooks/storefront/useCustomerSignIn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";

export function SignInView() {
  const auth = useCustomerSignIn();
  const phoneRef = useRef(null);
  const otpRef = useRef(null);
  useEffect(() => {
    if (auth.authReady && auth.authStatus !== "authenticated") {
      (auth.step === "otp" ? otpRef : phoneRef).current?.focus();
    }
  }, [auth.step, auth.authReady, auth.authStatus, auth.error]);
  if (!auth.authReady || auth.authStatus === "authenticated")
    return (
      <p role="status" className="p-8 text-center text-sm text-muted-foreground">
        Restoring your session…
      </p>
    );
  return (
    <section
      aria-labelledby="signin-heading"
      className="mx-auto w-full max-w-sm px-5 py-8 sm:px-0 sm:py-14"
    >
      <BrandLogo className="mb-4 size-16 sm:size-20" />
      <h1 id="signin-heading" className="text-3xl font-semibold tracking-tight text-balance">
        {auth.step === "input" ? "Welcome to Fibio" : "Verify your number"}
      </h1>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        {auth.step === "input"
          ? "Sign in or create an account with your mobile number."
          : "Enter the 6-digit code sent to your mobile number."}
      </p>
      {auth.step === "otp" && (
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span className="font-medium tabular-nums">
            +91 {"\u2022".repeat(6)}
            {auth.phone.slice(-4)}
          </span>
          <button
            type="button"
            onClick={auth.changeNumber}
            disabled={Boolean(auth.pending)}
            className="min-h-11 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 disabled:opacity-50"
          >
            Change number
          </button>
        </div>
      )}
      {auth.error && (
        <p id="signin-error" role="alert" className="mt-5 text-sm leading-6 text-destructive">
          {auth.error}
        </p>
      )}
      {auth.resendMessage && (
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          {auth.resendMessage}
        </p>
      )}
      {auth.step === "input" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            auth.sendOtp(false);
          }}
          className="mt-8 space-y-5"
          aria-busy={Boolean(auth.pending)}
          noValidate
        >
          <div>
            <label htmlFor="signin-phone" className="mb-2 block text-sm font-medium">
              Mobile number
            </label>
            <div className="flex h-12 items-center rounded-lg border border-input focus-within:ring-2 focus-within:ring-foreground focus-within:ring-offset-2">
              <span className="border-r px-3 text-sm tabular-nums">+91</span>
              <Input
                ref={phoneRef}
                id="signin-phone"
                name="phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="Enter mobile number"
                value={auth.phone}
                onChange={auth.handlePhoneChange}
                disabled={Boolean(auth.pending)}
                aria-invalid={Boolean(auth.error)}
                aria-describedby={auth.error ? "signin-error" : undefined}
                className="h-full min-w-0 border-0 text-base shadow-none focus-visible:ring-0"
              />
            </div>
          </div>
          <Button
            type="submit"
            disabled={Boolean(auth.pending) || auth.coolingDown}
            className="h-12 w-full rounded-lg text-sm font-medium"
          >
            {auth.pending === "send" ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="size-4 animate-spin motion-reduce:animate-none"
                />
                Sending code…
              </>
            ) : auth.coolingDown ? (
              `Continue in ${auth.secondsUntilSend}s`
            ) : (
              "Continue"
            )}
          </Button>
          <p className="text-center text-xs leading-5 text-muted-foreground">
            By continuing, you agree to our{" "}
            <Link href="/terms-and-conditions" className="underline">
              Terms &amp; Conditions
            </Link>
            . Read our{" "}
            <Link href="/privacy-policy" className="underline">
              Privacy Policy
            </Link>
            .
          </p>
        </form>
      ) : (
        <form
          onSubmit={auth.handleVerifyOtp}
          className="mt-6 space-y-6"
          aria-busy={Boolean(auth.pending)}
        >
          <div>
            <label htmlFor="signin-otp" className="mb-3 block text-sm font-medium">
              Verification code
            </label>
            <InputOTP
              ref={otpRef}
              id="signin-otp"
              name="otp"
              maxLength={6}
              value={auth.otp}
              onChange={auth.setOtp}
              pattern={REGEXP_ONLY_DIGITS}
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              pasteTransformer={(value) => value.replace(/\D/g, "")}
              disabled={Boolean(auth.pending)}
              aria-invalid={Boolean(auth.error)}
              aria-describedby={auth.error ? "signin-error" : undefined}
              containerClassName="justify-start"
            >
              <InputOTPGroup>
                {Array.from({ length: 6 }, (_, index) => (
                  <InputOTPSlot
                    key={index}
                    index={index}
                    className="size-11 rounded-lg sm:size-12"
                  />
                ))}
              </InputOTPGroup>
            </InputOTP>
          </div>
          <Button
            type="submit"
            disabled={Boolean(auth.pending) || auth.otp.length !== 6}
            className="h-12 w-full rounded-lg text-sm font-medium"
          >
            {auth.pending === "verify" ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="size-4 animate-spin motion-reduce:animate-none"
                />
                Verifying…
              </>
            ) : (
              "Verify and continue"
            )}
          </Button>
          <div className="text-center">
            <button
              type="button"
              onClick={() => auth.sendOtp(true)}
              disabled={Boolean(auth.pending) || auth.coolingDown}
              className="min-h-11 text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 disabled:no-underline disabled:text-muted-foreground"
            >
              {auth.pending === "resend"
                ? "Resending…"
                : auth.coolingDown
                  ? `Resend in ${auth.secondsUntilSend}s`
                  : "Resend OTP"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
