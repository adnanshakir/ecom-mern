"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import TickerBar from "./TickerBar";
import { usePathname } from "next/navigation";
import { DeliveryQuote } from "../cart/DeliveryQuote";
import { Navbar } from "./Navbar";
import { CategoryNav } from "./CategoryNav";
import { StorefrontFooter } from "./StorefrontFooter";
import { ScrollToTop } from "./ScrollToTop";

export function StorefrontChrome({ children }) {
  const pathname = usePathname();
  if (pathname === "/sign-in" || pathname === "/sign-up")
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex items-center justify-between gap-4 px-5 py-5 sm:px-10 sm:py-6">
          <Link
            href="/"
            aria-label="Fibio home"
            className="text-xl font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            Fibio<span className="ml-1.5 text-xs font-normal text-muted-foreground">Wholesale</span>
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center gap-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back to shopping
          </Link>
        </header>
        <main className="flex flex-1 items-start justify-center sm:pt-[6dvh]">{children}</main>
      </div>
    );
  const checkout = pathname === "/checkout";

  return (
    <>
      <TickerBar />
      {pathname === "/cart" && <DeliveryQuote />}
      {!checkout && <Navbar />}
      {pathname === "/" && <CategoryNav />}
      <main className="flex-1">{children}</main>
      {!checkout && <StorefrontFooter />}
      {!checkout && <ScrollToTop />}
    </>
  );
}
