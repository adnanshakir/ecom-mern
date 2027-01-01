import { ClipboardCheck, Clock, CreditCard, PackageX, ReceiptText } from "lucide-react";
import { PolicyPage } from "@/components/storefront/PolicyPage";
import { pageMetadata, publicPages } from "@/lib/seo";
const path = "/cancellation-refund-policy";
export const metadata = pageMetadata({ path, ...publicPages[path] });
export default function Page() {
  return (
    <PolicyPage
      path={path}
      icon={ReceiptText}
      headline="Cancel free of charge, even after dispatch"
      sections={[
        [
          PackageX,
          "How do I cancel?",
          "Email us with your order number and ask to cancel the entire order. We cannot cancel individual items. If the parcel has shipped, contact us for instructions while it is in transit. There is no cancellation fee.",
        ],
        [
          ClipboardCheck,
          "When is a refund approved?",
          "Our team manually reviews cancellations and return claims. For a return, we initiate a refund only after the order passes the warehouse quality check and our team approves the claim. Pickup alone does not trigger a refund.",
        ],
        [
          Clock,
          "How long will it take?",
          "Allow 10–15 days for refund processing after approval. Contact us to confirm the amount, including how any original delivery fee is treated. If the refund is overdue, include your order number and payment reference.",
        ],
        [
          CreditCard,
          "My payment failed but I was charged",
          "If Fibio did not receive the payment, your bank handles the reversal. Contact your bank with the transaction reference. If Fibio received the funds for a failed order, email us the reference and amount so we can verify the payment and arrange a refund.",
        ],
      ]}
    />
  );
}
