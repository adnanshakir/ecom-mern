import { Suspense } from "react";
import { SignUpView } from "@/components/storefront/auth/SignUpView";

export const metadata = {
  title: "Sign In | Fibio Wholesale",
  description: "Sign in or create an account with your mobile number.",
  robots: { index: false, follow: true },
};

export default function CustomerSignUpPage() {
  return (
    <Suspense fallback={null}>
      <SignUpView />
    </Suspense>
  );
}
