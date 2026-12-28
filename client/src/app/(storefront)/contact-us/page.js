import { ContactUsView } from "@/components/storefront/contact/ContactUsView";
import { pageMetadata, publicPages } from "@/lib/seo";

export const metadata = pageMetadata({ path: "/contact-us", ...publicPages["/contact-us"] });

export default function ContactUsPage() {
  return <ContactUsView />;
}
