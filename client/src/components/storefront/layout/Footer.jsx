import { Clock, MapPin, Phone, MessageCircle, Mail } from "lucide-react";
import { company, office, hours, channels } from "@/lib/business";
import Link from "next/link";
import { BrandLogo } from "@/components/layout/BrandLogo";

const icons = [Phone, MessageCircle, Mail];
const FOOTER_SECTIONS = [
  {
    title: "Shop",
    links: [
      { label: "All Products", href: "/category/all" },
      { label: "Categories", href: "/category" },
    ],
  },
  {
    title: "Support",
    links: [
      { label: "Contact Us", href: "/contact-us" },
      { label: "Track Your Order", href: "/account/orders" },
      { label: "FAQ", href: "/#faq" },
    ],
  },
  {
    title: "Policies",
    links: [
      { label: "Shipping & Delivery", href: "/shipping-policy" },
      { label: "Returns", href: "/return-policy" },
      { label: "Cancellations & Refunds", href: "/cancellation-refund-policy" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About Us", href: "/about" },
      { label: "Privacy Policy", href: "/privacy-policy" },
      { label: "Terms & Conditions", href: "/terms-and-conditions" },
    ],
  },
];

export function Footer() {
  return (
    <footer className="border-t bg-muted/30">
      <div className="mx-auto grid max-w-400 gap-8 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-[1.6fr_1fr_1fr_1.2fr_1fr] lg:px-8">
        <div>
          <Link
            href="/"
            aria-label="Fibio Wholesale home"
            className="inline-flex items-center gap-2"
          >
            <BrandLogo className="size-14" />
            <span>
              <span className="text-lg font-bold">Fibio</span>
              <span className="ml-1.5 text-xs text-muted-foreground">Wholesale</span>
            </span>
          </Link>
          <p className="mt-2 text-sm text-muted-foreground">Quality products, wholesale prices.</p>
          <div className="mt-4 grid gap-2 text-sm">
            {channels.map(([label, value, href], i) => {
              const Icon = icons[i];
              return (
                <a className="flex items-center gap-2 hover:underline" key={label} href={href}>
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {value}
                </a>
              );
            })}
            <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
              <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
              {hours}
            </p>
          </div>
        </div>

        {FOOTER_SECTIONS.map((section) => (
          <div key={section.title}>
            <p className="text-sm font-medium">{section.title}</p>
            <ul className="mt-3 grid gap-2">
              {section.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-sm text-muted-foreground hover:text-foreground"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mx-auto flex max-w-400 items-start gap-3 px-4 pb-6 text-xs leading-5 text-muted-foreground sm:px-6 lg:px-8">
        <MapPin aria-hidden className="mt-1 size-4 shrink-0" />
        <div>
          Fibio is a brand of <strong>{company}</strong>.
          <address className="not-italic">Registered office · {office}</address>
        </div>
      </div>
      <div className="border-t px-4 py-4 text-center text-xs text-muted-foreground sm:px-6 lg:px-8">
        © {new Date().getFullYear()} Fibio. All rights reserved.
        <Link href="/admin/login" className="ml-3 hover:text-foreground">
          Seller Login
        </Link>
      </div>
    </footer>
  );
}
