import { ClipboardCheck, Mail, Package, PackageOpen, Truck } from "lucide-react";
import { PolicyPage } from "@/components/storefront/PolicyPage";
import { pageMetadata, publicPages } from "@/lib/seo";
const path = "/return-policy";
export const metadata = pageMetadata({ path, ...publicPages[path] });
export default function Page() {
  return (
    <PolicyPage
      path={path}
      icon={PackageOpen}
      headline="Request a return within 2 days of delivery"
      sections={[
        [
          Mail,
          "1. Request a full-order return",
          "Email us with your order number and the reason for the return. You can request a return for any reason. If an item arrived damaged, defective or incorrect, describe the issue before sending it back. Our team reviews each request manually. We cannot accept individual items from a multi-item order.",
        ],
        [
          Package,
          "2. Pack everything together",
          "Keep every item unused. Include the original packaging, tags, invoice and all accessories. If you notice damage on arrival, keep the packaging and report it immediately.",
        ],
        [
          Truck,
          "3. Arrange pickup",
          "Fibio covers reverse pickup for approved requests. If pickup is unavailable at your PIN code, you can self-ship. Ask us for the return address and shipping instructions first, then keep your courier receipt.",
        ],
        [
          ClipboardCheck,
          "4. Wait for inspection",
          "Our warehouse checks the complete order before we approve a refund. We decline refunds for used, damaged or incomplete returns and explain why. Report any damage present on delivery so our team can review it with your request.",
        ],
      ]}
    />
  );
}
