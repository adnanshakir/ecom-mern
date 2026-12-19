import { generateProductMetadata, generateProductJsonLd } from "@/lib/seo";
import { ProductPageClient } from "@/components/storefront/products/ProductPageClient";
import { getServerApiBaseUrl } from "@/lib/serverApiUrl";

async function getProduct(slug) {
  if (!slug) return null;
  try {
    const apiUrl = getServerApiBaseUrl();

    const res = await fetch(`${apiUrl}/public/products/${encodeURIComponent(slug)}`, {
      next: { revalidate: 60 },
    });

    if (!res.ok) return null;
    const data = await res.json();
    return data?.data || null;
  } catch (err) {
    return null;
  }
}

export async function generateMetadata({ params }) {
  try {
    const resolvedParams = await params;
    const slug = typeof resolvedParams === "object" ? resolvedParams?.slug || "" : "";
    const product = await getProduct(slug);

    return generateProductMetadata(product, slug);
  } catch (err) {
    return generateProductMetadata(null, "");
  }
}

export default async function ProductPage({ params }) {
  let slug;
  let product;
  let jsonLdScript;
  try {
    const resolvedParams = await params;
    slug = typeof resolvedParams === "object" ? resolvedParams?.slug || "" : "";
    product = await getProduct(slug);
    const jsonLd = generateProductJsonLd(product);

    jsonLdScript = jsonLd ? JSON.stringify(jsonLd).replace(/</g, "\\u003c") : null;
  } catch {
    return <ProductPageClient slug="" initialProduct={null} />;
  }

  return (
    <>
      {jsonLdScript && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript }} />
      )}
      <ProductPageClient slug={slug} initialProduct={product} />
    </>
  );
}
