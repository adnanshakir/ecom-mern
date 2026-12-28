import { Suspense } from "react";
import { SignInView } from "@/components/storefront/auth/SignInView";

export const metadata = {
  title: "Sign In | Fibio Wholesale",
  description: "Sign in to your account with a verification code sent to your mobile number.",
  robots: { index: false, follow: true },
};

export default function CustomerSignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInView />
    </Suspense>
  );
}
