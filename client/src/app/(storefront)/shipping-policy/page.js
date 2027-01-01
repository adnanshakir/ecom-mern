import { CreditCard, MapPin, Package, Truck } from "lucide-react";
import { PolicyPage } from "@/components/storefront/PolicyPage";
import { pageMetadata, publicPages } from "@/lib/seo";
const path = "/shipping-policy";
export const metadata = pageMetadata({ path, ...publicPages[path] });
export default function Page() {
  return (
    <PolicyPage
      path={path}
      icon={Truck}
      headline="Free delivery on orders above ₹500"
      sections={[
        [
          CreditCard,
          "How can I pay?",
          "Pay online when placing your order. All products are prepaid only. Cash on delivery is unavailable at every order value.",
        ],
        [
          Package,
          "What will delivery cost?",
          "A fixed delivery fee applies to orders of ₹500 or less. Check the order summary for the fee before paying. Orders above ₹500 ship free.",
        ],
        [
          MapPin,
          "Where is my parcel?",
          "Open My Orders and select your order to see its latest status. If your delivery is late, email us with your order number and delivery PIN code.",
        ],
      ]}
    />
  );
}
