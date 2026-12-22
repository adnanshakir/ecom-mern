import { OrderDetail } from "@/components/storefront/account/OrderDetail";
export const metadata = { title: "Order details", robots: { index: false, follow: false } };

export default async function Page({ params }) {
  return <OrderDetail id={(await params).id} />;
}
