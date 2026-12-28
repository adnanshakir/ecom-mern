import { notFound } from "next/navigation";
import { Suspense } from "react";
import { breadcrumbJsonLd, productJsonLd, productMetadata } from "@/lib/seo";
import { getCatalogPage, getInitialReviews, getProduct } from "@/lib/serverCatalog";
import { categoryPath, productPath } from "@/lib/storefrontQuery";
import { JsonLd } from "@/components/storefront/layout/JsonLd";
import { ProductPageClient } from "@/components/storefront/products/ProductPageClient";
import { ProductDetails } from "@/components/storefront/products/ProductDetails";
import { ProductReviewSection } from "@/components/storefront/products/ProductReviewSection";
import { RelatedProducts } from "@/components/storefront/products/RelatedProducts";

async function requireProduct(slug) {
  const product = await getProduct(slug);
  if (!product) notFound();
  return product;
}

export async function generateMetadata({ params }) {
  const { slug } = await params;
  return productMetadata(await requireProduct(slug));
}

async function ReviewsAndProductSchema({ product }) {
  const reviews = await getInitialReviews(product._id);
  return (
    <>
      <JsonLd data={productJsonLd(product, reviews)} />
      <ProductReviewSection productId={product._id} initialData={reviews} />
    </>
  );
}

async function ProductRecommendations({ product }) {
  const categoryId = product.category?.isActive !== false ? product.category?._id : null;
  const query = new URLSearchParams({ limit: 16, ...(categoryId && { category: categoryId }) });
  const listing = await getCatalogPage(query.toString()).catch(() => null);
  return (
    <RelatedProducts categoryId={categoryId} excludeProductId={product._id} initialData={listing} />
  );
}

export default async function ProductPage({ params, searchParams }) {
  const [{ slug }, { variant }] = await Promise.all([params, searchParams]);
  const product = await requireProduct(slug);
  const selectedVariant = product.variants.find((item) => item._id === variant);
  const category = product.category?.isActive !== false ? product.category : null;
  const breadcrumbs = [
    { label: "Home", href: "/" },
    category?.name
      ? { label: category.name, href: categoryPath(category) }
      : { label: "Categories", href: "/category" },
    { label: product.name, href: productPath(product) },
  ];
  return (
    <>
      <JsonLd data={breadcrumbJsonLd(breadcrumbs)} />
      <ProductPageClient
        key={`${product._id}:${selectedVariant?._id || ""}`}
        product={product}
        initialVariantId={selectedVariant?._id}
        breadcrumbs={breadcrumbs}
        details={<ProductDetails product={product} />}
        reviews={
          <Suspense fallback={null}>
            <ReviewsAndProductSchema product={product} />
          </Suspense>
        }
        relatedProducts={
          <Suspense fallback={null}>
            <ProductRecommendations product={product} />
          </Suspense>
        }
      />
    </>
  );
}
