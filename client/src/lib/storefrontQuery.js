export const catalogPageSize = 50;
export const maxCatalogPage = 1000;

export function readPriceFilter(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? value : "";
}

export function readCatalogQuery(params) {
  const page = params.page === undefined ? 1 : Number(params.page);
  const validPage =
    !Array.isArray(params.page) &&
    Number.isInteger(page) &&
    page >= 1 &&
    page <= maxCatalogPage &&
    (params.page === undefined || String(page) === params.page);
  return {
    page: validPage ? page : 1,
    validPage,
    minPrice: readPriceFilter(params.minPrice),
    maxPrice: readPriceFilter(params.maxPrice),
    sort: params.sort === "featured" ? "featured" : "newest",
    filtered: ["minPrice", "maxPrice", "sort", "search", "q", "category", "limit"].some((key) =>
      Object.hasOwn(params, key)
    ),
  };
}

export function categoryPath(category) {
  return `/category/${encodeURIComponent(category?.slug || category?._id || "all")}`;
}

export function productPath(product) {
  return `/product/${encodeURIComponent(product.slug)}`;
}

export function paginationPath(path, page) {
  return page > 1 ? `${path}?page=${page}` : path;
}
