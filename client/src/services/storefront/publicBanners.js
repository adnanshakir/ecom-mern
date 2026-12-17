import publicApi from "@/services/storefront/publicApi";

export function getPublicBanners() {
  return publicApi.get("/public/banners");
}
