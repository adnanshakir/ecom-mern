import publicApi from "@/services/storefront/publicApi";

export const getPublicProducts = (params) => publicApi.get("/public/products", { params });

export const getPublicProductBySlug = (slug) =>
  publicApi.get(`/public/products/${encodeURIComponent(slug)}`);

export const getPublicCategories = (params) => publicApi.get("/public/categories", { params });

export const getSearchSuggestions = (q) =>
  publicApi.get("/public/search/suggestions", { params: { q } });
