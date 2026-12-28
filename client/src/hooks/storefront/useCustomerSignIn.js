"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import { authClient } from "@/lib/authClient";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";
import { fetchCart } from "@/redux/slices/cartSlice";
import { getGuestCart } from "@/lib/guestStorage";
import { fetchWishlist } from "@/redux/slices/wishlistSlice";
import { getSafeRedirectUrl } from "@/lib/redirect";
export function useCustomerSignIn() {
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

  const handlePhoneChange = (e) => {
    const raw = e.target.value.replace(/\D/g, "");
    setPhone(raw.length === 12 && raw.startsWith("91") ? raw.slice(2) : raw.slice(0, 10));
    setError(null);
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

  return {
    authReady,
    authStatus,
    phone,
    otp,
    setOtp,
    step,
    pending,
    coolingDown,
    secondsUntilSend,
    error,
    resendMessage,
    handlePhoneChange,
    sendOtp,
    handleVerifyOtp,
    changeNumber: () => {
      setStep("input");
      setError(null);
      setOtp("");
      setResendMessage(null);
    },
  };
}
