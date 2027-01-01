import { company } from "@/lib/business";
import { Smartphone, Boxes } from "lucide-react";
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
      <div className="mx-auto max-w-4xl">
        <header className="rounded-3xl bg-[#ddf1eb] p-7 text-[#033936] sm:p-12">
          <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">About Fibio</h1>
          <p className="mt-5 max-w-xl leading-7">
            Fibio is a brand of {company}. We sell phone covers and everyday accessories to
            individual shoppers and retailers across India.
          </p>
        </header>
        <div className="grid gap-8 py-9 sm:grid-cols-2">
          <section>
            <Smartphone aria-hidden />
            <h2 className="my-3 text-xl font-semibold">Find the right fit</h2>
            <p className="leading-7 text-muted-foreground">
              Our aim is to make choosing accessories straightforward. Start with your phone model,
              compare designs and check the selected variant before you order.
            </p>
          </section>
          <section>
            <Boxes aria-hidden />
            <h2 className="my-3 text-xl font-semibold">Stock your shop</h2>
            <p className="leading-7 text-muted-foreground">
              Buying for a store? Send us the models, colours and quantities you need. Our team can
              help you check availability before you place a prepaid order.
            </p>
          </section>
        </div>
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
