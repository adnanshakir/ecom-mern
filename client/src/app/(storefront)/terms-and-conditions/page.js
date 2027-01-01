import Link from "next/link";
import { ScrollText, ShoppingBag, Receipt, Truck, Undo2, ShieldCheck, Mail } from "lucide-react";
import { PolicyPage } from "@/components/storefront/PolicyPage";
import { pageMetadata, publicPages } from "@/lib/seo";
import { company, office } from "@/lib/business";
const path = "/terms-and-conditions";
export const metadata = pageMetadata({ path, ...publicPages[path] });
export default function Page() {
  return (
    <PolicyPage
      path={path}
      icon={ScrollText}
      headline="Shopping with Fibio"
      sections={[
        [
          ShoppingBag,
          "Using our store",
          `Fibio is a brand of ${company}, registered at ${office}. These terms apply when you use Fibio or place an order. Provide accurate contact and delivery details, protect your login codes and check the product model, variant and quantity before paying.`,
        ],
        [
          Receipt,
          "Prices, GST and payment",
          <>
            Product prices include applicable GST. Delivery charges are shown separately. All
            orders, including bulk purchases, are prepaid and subject to stock availability. Review
            your total before paying and find your order details in{" "}
            <Link className="underline" href="/account/orders">
              My Orders
            </Link>
            .
          </>,
        ],
        [
          Truck,
          "Delivery within India",
          <>
            Estimated delivery takes 5–7 days. Delivery is free above ₹500. A fixed fee applies at
            ₹500 or below. See our{" "}
            <Link className="underline" href="/shipping-policy">
              shipping policy
            </Link>{" "}
            for details.
          </>,
        ],
        [
          Undo2,
          "Cancellations, returns and refunds",
          <>
            You may cancel the whole order without a fee before delivery, including after dispatch.
            Request a full-order return within 2 days of delivery. Keep all items unused with their
            original packaging, tags, invoice and accessories. We review refunds after inspection.
            We do not offer exchanges or replacements. Read our{" "}
            <Link className="underline" href="/return-policy">
              return policy
            </Link>{" "}
            and{" "}
            <Link className="underline" href="/cancellation-refund-policy">
              cancellation and refund policy
            </Link>
            .
          </>,
        ],
        [
          ShieldCheck,
          "Product warranty and consumer rights",
          "Fibio offers no product warranty. If you receive a damaged, defective or incorrect item, contact us promptly with the order details. These terms do not limit any rights or remedies available to you under applicable Indian law.",
        ],
        [
          Mail,
          "Questions and complaints",
          <>
            For an order issue or complaint,{" "}
            <Link className="underline" href="/contact-us">
              contact our support team
            </Link>{" "}
            with the relevant details. Our{" "}
            <Link className="underline" href="/privacy-policy">
              Privacy Policy
            </Link>{" "}
            explains how we handle your information.
          </>,
        ],
      ]}
    />
  );
}
