import Link from "next/link";
import { PageContainer } from "@/components/layout/PageContainer";
import { Breadcrumbs } from "@/components/storefront/layout/Breadcrumbs";
import { JsonLd } from "@/components/storefront/layout/JsonLd";
import { breadcrumbJsonLd, pageMetadata, publicPages } from "@/lib/seo";

export const metadata = pageMetadata({ path: "/about", ...publicPages["/about"] });

export default function AboutPage() {
  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: "About Us", href: "/about" },
  ];
  return (
    <PageContainer className="space-y-8 py-8 sm:py-12">
      <JsonLd data={breadcrumbJsonLd(breadcrumbs)} />
      <Breadcrumbs items={breadcrumbs} />
      <div className="max-w-2xl space-y-4">
        <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
          About Fibio Wholesale
        </h1>
        <p className="text-muted-foreground">
          Fibio Wholesale is an online store for retailers and shoppers. Browse by category, compare
          product options and prices, and check delivery for your PIN code before ordering.
        </p>
        <p className="text-muted-foreground">
          For bulk order enquiries or help with an order, contact the Fibio Wholesale team.
        </p>
        <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
          <Link className="underline" href="/category">
            Browse categories
          </Link>
          <Link className="underline" href="/contact-us">
            Contact us
          </Link>
        </div>
      </div>
    </PageContainer>
  );
}
