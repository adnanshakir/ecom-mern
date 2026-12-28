import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { ProductCatalogFilterView } from "@/components/storefront/products/ProductCatalogFilterView";
import { JsonLd } from "@/components/storefront/layout/JsonLd";
import {
  breadcrumbJsonLd,
  categoryBreadcrumbs,
  cleanText,
  pageMetadata,
  publicPages,
} from "@/lib/seo";
import { getCatalogPage, getCategories } from "@/lib/serverCatalog";
import {
  catalogPageSize,
  categoryPath,
  paginationPath,
  readCatalogQuery,
} from "@/lib/storefrontQuery";

const getCategoryListing = cache(async (slug, search) => {
  const query = readCatalogQuery(search);
  if (!query.validPage) notFound();

  const categories = await getCategories();
  const category = categories.find((item) => item.slug === slug || item._id === slug);
  if (!category && slug !== "all") notFound();

  const path = categoryPath(slug === "all" ? null : category);
  if (slug !== "all" && category.slug && category.slug !== slug) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) {
      for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
    }
    permanentRedirect(params.size ? `${path}?${params}` : path);
  }

  const filters = new URLSearchParams({ page: query.page, limit: catalogPageSize });
  if (path !== "/category/all") filters.set("category", slug);
  if (query.minPrice) filters.set("minPrice", query.minPrice);
  if (query.maxPrice) filters.set("maxPrice", query.maxPrice);
  if (query.sort === "featured") filters.set("sort", query.sort);
  const listing = await getCatalogPage(filters.toString());
  if (query.page > 1 && query.page > listing.pagination.pages) notFound();

  return { category: path === "/category/all" ? null : category, categories, listing, path, query };
});

export async function generateMetadata({ params, searchParams }) {
  const [{ slug }, search] = await Promise.all([params, searchParams]);
  const { category, path, query } = await getCategoryListing(slug, search);
  const defaults = publicPages["/category/all"];
  const title = category?.name || defaults.title;
  const description = category
    ? cleanText(category.description) ||
      `Browse ${category.name} at Fibio Wholesale and compare products, prices and options in this category.`
    : defaults.description;

  return pageMetadata({
    path: query.filtered ? path : paginationPath(path, query.page),
    title: query.page > 1 ? `${title} – Page ${query.page}` : title,
    description: query.page > 1 ? `Page ${query.page}. ${description}` : description,
    image: category?.image?.url,
    imageAlt: category?.name,
    index: !query.filtered,
  });
}

export default async function CategoryPage({ params, searchParams }) {
  const [{ slug }, search] = await Promise.all([params, searchParams]);
  const { category, categories, listing, path, query } = await getCategoryListing(slug, search);
  const breadcrumbs = categoryBreadcrumbs(category, categories);
  if (!category) breadcrumbs.push({ label: publicPages[path].title, href: path });
  if (query.page > 1) {
    breadcrumbs.push({ label: `Page ${query.page}`, href: paginationPath(path, query.page) });
  }
  return (
    <>
      {!query.filtered && <JsonLd data={breadcrumbJsonLd(breadcrumbs)} />}
      <ProductCatalogFilterView
        key={`${path}:${query.page}:${query.sort}:${query.minPrice}:${query.maxPrice}`}
        path={path}
        category={category}
        categories={categories}
        listing={listing}
        query={query}
        breadcrumbs={breadcrumbs}
      />
    </>
  );
}
