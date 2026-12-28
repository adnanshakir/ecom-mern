import { cache } from "react";
import { getServerApiBaseUrl } from "./serverApiUrl";

export async function fetchCatalog(path, revalidate = 0, allowMissing = false) {
  const response = await fetch(`${getServerApiBaseUrl()}/public${path}`, {
    signal: AbortSignal.timeout(8000),
    ...(revalidate ? { next: { revalidate } } : { cache: "no-store" }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`Public catalog returned HTTP ${response.status}`);

  const result = await response.json();
  if (result?.success !== true || result.data == null) {
    throw new Error("Invalid public catalog response");
  }
  return result;
}

export const getProduct = cache(async (slug) => {
  const result = await fetchCatalog(`/products/${encodeURIComponent(slug)}`, 0, true);
  if (result && (!result.data.slug || !Array.isArray(result.data.variants))) {
    throw new Error("Invalid product response");
  }
  return result?.data ?? null;
});

export const getCategories = cache(async () => {
  const { data } = await fetchCatalog("/categories?flat=true", 300);
  if (!Array.isArray(data)) throw new Error("Invalid category response");
  return data;
});

export const getCatalogPage = cache(async (query) => {
  const result = await fetchCatalog(`/products?${query}`);
  if (
    !Array.isArray(result.data) ||
    !Number.isInteger(result.pagination?.total) ||
    !Number.isInteger(result.pagination?.pages)
  ) {
    throw new Error("Invalid product listing response");
  }
  return result;
});

export async function getInitialReviews(productId) {
  const path = `/products/${encodeURIComponent(productId)}/reviews`;
  try {
    const [list, summary] = await Promise.all([
      fetchCatalog(path, 60),
      fetchCatalog(`${path}/summary`, 60),
    ]);
    if (!Array.isArray(list.data) || !list.pagination || !summary.data.distribution) return null;
    return { reviews: list.data, pagination: list.pagination, summary: summary.data };
  } catch {
    return null;
  }
}
