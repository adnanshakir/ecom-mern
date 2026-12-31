import { ProfileView } from "@/components/storefront/account/ProfileView";

export const metadata = {
  title: "Account Profile | Fibio Wholesale",
  description:
    "View and manage your account details, business information, address book, and preferences.",
  robots: { index: false, follow: false },
};

export default function AccountProfilePage() {
  return <ProfileView />;
}
