"use client";

import { usePathname } from "next/navigation";
import { DeliveryQuote } from "../cart/DeliveryQuote";
import { Navbar } from "./Navbar";
import { CategoryNav } from "./CategoryNav";
import { StorefrontFooter } from "./StorefrontFooter";
import { ScrollToTop } from "./ScrollToTop";

export function StorefrontChrome({ children }) {
  const pathname = usePathname();
  const checkout = pathname === "/checkout";

  return (
    <>
      {pathname === "/cart" && <DeliveryQuote />}
      {!checkout && <Navbar />}
      {pathname === "/" && <CategoryNav />}
      <main className="flex-1">{children}</main>
      {!checkout && <StorefrontFooter />}
      {!checkout && <ScrollToTop />}
    </>
  );
}
