import { notFound } from "next/navigation";
import { ProductCatalogFilterView } from "@/components/storefront/products/ProductCatalogFilterView";
import { getCatalogPage, getCategories } from "@/lib/serverCatalog";
import { noIndex } from "@/lib/seo";
import { catalogPageSize, readCatalogQuery } from "@/lib/storefrontQuery";

export const metadata = { title: "Search Products", robots: noIndex };

export default async function SearchPage({ searchParams }) {
  const search = await searchParams;
  const query = readCatalogQuery(search);
  if (!query.validPage) notFound();
  const term = typeof search.q === "string" ? search.q.slice(0, 100) : "";
  const filters = new URLSearchParams({ page: query.page, limit: catalogPageSize });
  if (term) filters.set("search", term);
  if (query.minPrice) filters.set("minPrice", query.minPrice);
  if (query.maxPrice) filters.set("maxPrice", query.maxPrice);
  if (query.sort === "featured") filters.set("sort", query.sort);
  const [categories, listing] = await Promise.all([
    getCategories(),
    getCatalogPage(filters.toString()),
  ]);
  if (query.page > 1 && query.page > listing.pagination.pages) notFound();

  return (
    <ProductCatalogFilterView
      key={`${term}:${query.page}:${query.sort}:${query.minPrice}:${query.maxPrice}`}
      path="/search"
      categories={categories}
      listing={listing}
      query={query}
      search={term}
      breadcrumbs={[
        { label: "Home", href: "/" },
        { label: "Categories", href: "/category" },
        { label: term ? `Search: ${term}` : "Search" },
      ]}
    />
  );
}
