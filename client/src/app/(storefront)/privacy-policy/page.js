import Link from "next/link";
import {
  ShieldCheck,
  UserRound,
  Package,
  MessageCircle,
  Cookie,
  Database,
  Mail,
} from "lucide-react";
import { PolicyPage } from "@/components/storefront/PolicyPage";
import { pageMetadata, publicPages } from "@/lib/seo";
import { company } from "@/lib/business";
const path = "/privacy-policy";
export const metadata = pageMetadata({ path, ...publicPages[path] });
export default function Page() {
  return (
    <PolicyPage
      path={path}
      icon={ShieldCheck}
      headline="Your information at Fibio"
      sections={[
        [
          UserRound,
          "What we collect",
          `Fibio is a brand of ${company}. When you sign in, shop or contact us, we collect the details you provide, such as your name, phone number, email, delivery address and messages. We also use cart and wishlist items, order history, payment references and return details to manage your purchases.`,
        ],
        [
          Package,
          "How we use and share information",
          "We use your details to verify sign-ins, process payments, deliver orders, handle refunds and respond to complaints. We share relevant details with providers that support these tasks, including Razorpay for online payments, messaging services for verification codes and couriers for delivery. We may also disclose records when required by law.",
        ],
        [
          MessageCircle,
          "Service messages and offers",
          "We may send verification codes and order updates by SMS, WhatsApp or email. Where permitted and with consent when required, we may also send offers through these channels. To stop offers, use the unsubscribe option where available or contact support with the channel and number or email you want removed. Essential order and security messages may continue.",
        ],
        [
          Cookie,
          "Cookies and browser storage",
          "We use cookies for sign-in and browser storage for features such as guest carts and recently viewed items. Clearing site data may sign you out and remove saved items on that device. We may use analytics in the future. We will update this notice to describe any new tracking tools and request consent where required.",
        ],
        [
          Database,
          "Retention and account deletion",
          "We keep information as needed to provide services, resolve disputes and meet record-keeping obligations. You can request deletion from your profile after verifying your identity. Deleting your account does not cancel existing orders. We may retain necessary transaction records for legal and accounting purposes.",
        ],
        [
          Mail,
          "Your privacy choices",
          <>
            To ask about your information, request a correction or deletion, withdraw consent or
            raise a privacy complaint,{" "}
            <Link className="underline" href="/contact-us">
              contact Fibio support
            </Link>
            . We may ask you to verify your identity before acting on a request.
          </>,
        ],
      ]}
    />
  );
}
