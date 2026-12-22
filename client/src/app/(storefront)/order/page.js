import { redirect } from "next/navigation";
export default async function Page({ searchParams }) {
  const { orderId } = await searchParams;
  redirect(
    /^[a-f0-9]{24}$/i.test(typeof orderId === "string" ? orderId : "")
      ? "/account/orders/" + orderId
      : "/account/orders"
  );
}
