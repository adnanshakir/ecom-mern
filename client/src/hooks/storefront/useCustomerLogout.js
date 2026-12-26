"use client";

import { useDispatch } from "react-redux";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { customerSignOut } from "@/redux/slices/customerAuthSlice";

export function useCustomerLogout() {
  const dispatch = useDispatch();
  const router = useRouter();
  return async () => {
    const result = await dispatch(customerSignOut());
    if (customerSignOut.fulfilled.match(result)) router.replace("/");
    else if (!result.meta.condition) toast.error(result.payload || "Could not log out. Try again.");
  };
}
