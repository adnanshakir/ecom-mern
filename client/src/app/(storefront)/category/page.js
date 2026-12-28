import { breadcrumbJsonLd, pageMetadata, publicPages } from "@/lib/seo";
import { getCategories } from "@/lib/serverCatalog";
import { CategoryIndex } from "@/components/storefront/category/CategoryIndex";
import { JsonLd } from "@/components/storefront/layout/JsonLd";
import { connection } from "next/server";

export const metadata = pageMetadata({ path: "/category", ...publicPages["/category"] });

export default async function CategoryIndexPage() {
  await connection();
  const categories = await getCategories();
  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: "Categories", href: "/category" },
  ];
  return (
    <>
      <JsonLd data={breadcrumbJsonLd(breadcrumbs)} />
      <CategoryIndex categories={categories} breadcrumbs={breadcrumbs} />
    </>
  );
}
