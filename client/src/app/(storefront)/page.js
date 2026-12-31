import { PageContainer } from "@/components/layout/PageContainer";
import { HeroBanner } from "@/components/storefront/home/HeroBanner";
import { PopularProductsSection } from "@/components/storefront/home/PopularProductsSection";
import { ShopByCategory } from "@/components/storefront/home/ShopByCategory";
import { ShopByBudget } from "@/components/storefront/home/ShopByBudget";
import { BrandLogos } from "@/components/storefront/home/BrandLogos";
import { BottomBanner } from "@/components/storefront/home/BottomBanner";
import { TrustFeaturesBar } from "@/components/storefront/home/TrustFeaturesBar";
import { FaqSection } from "@/components/storefront/home/FaqSection";
import { RecentlyViewedProducts } from "@/components/storefront/products/RecentlyViewedProducts";
import { ExploreProducts } from "@/components/storefront/products/ExploreProducts";
import { JsonLd } from "@/components/storefront/layout/JsonLd";
import { BannersProvider } from "@/hooks/storefront/usePublicBanners";
import { pageMetadata, siteJsonLd } from "@/lib/seo";
import {
  fetchCatalog,
  getCatalogPage,
  getCategories,
} from "@/lib/serverCatalog";
import { connection } from "next/server";

export const metadata = pageMetadata({ path: "/" });

export default async function Home() {
  await connection();
  const [banners, categories, products] = await Promise.all([
    fetchCatalog("/banners")
      .then((result) => result.data)
      .catch(() => null),
    getCategories().catch(() => null),
    getCatalogPage("limit=30").catch(() => null),
  ]);
  const popular = products && { ...products, data: products.data.slice(0, 12) };
  return (
    <BannersProvider initialBanners={banners}>
      <JsonLd data={siteJsonLd()} />
      <div className="space-y-4 sm:space-y-5 pb-12">
        <h1 className="sr-only">Fibio Wholesale</h1>
        <HeroBanner />
        <PageContainer className="space-y-10">
          <ShopByBudget />
          <PopularProductsSection
            initialCategories={categories}
            initialProducts={popular}
          />
          <RecentlyViewedProducts />
          <ShopByCategory initialCategories={categories} />
          <ExploreProducts initialData={products} skip={10} />
          <BrandLogos />
          <BottomBanner />
          <TrustFeaturesBar />
          <FaqSection />
        </PageContainer>
      </div>
    </BannersProvider>
  );
}
