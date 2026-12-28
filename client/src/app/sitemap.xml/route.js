import { unstable_cache } from "next/cache";
import { absoluteUrl, publicPages } from "@/lib/seo";
import { fetchCatalog } from "@/lib/serverCatalog";
import { categoryPath, productPath } from "@/lib/storefrontQuery";
import { canIndex } from "@/lib/siteConfig.mjs";

export const dynamic = "force-dynamic";

const maxUrls = 50_000;

function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function sitemapProducts() {
  const products = [];
  let cursor = null;
  do {
    const suffix = cursor ? `?after=${encodeURIComponent(cursor)}` : "";
    const { data, nextCursor } = await fetchCatalog(`/sitemap/products${suffix}`);
    if (
      !Array.isArray(data) ||
      data.some(({ slug }) => typeof slug !== "string" || !slug) ||
      (nextCursor !== null &&
        (typeof nextCursor !== "string" ||
          !/^[a-f\d]{24}$/i.test(nextCursor) ||
          (cursor && nextCursor <= cursor) ||
          !data.length))
    ) {
      throw new Error("Invalid sitemap product batch");
    }
    products.push(...data);
    if (products.length > maxUrls) throw new Error("Product catalog needs segmented sitemaps");
    cursor = nextCursor;
  } while (cursor);
  return products;
}

const getCompleteSitemap = unstable_cache(
  async (siteOrigin) => {
    const [{ data: categories }, products] = await Promise.all([
      fetchCatalog("/categories?flat=true"),
      sitemapProducts(),
    ]);
    if (!Array.isArray(categories) || categories.some(({ _id, slug }) => !(_id || slug))) {
      throw new Error("Invalid sitemap category data");
    }

    const urls = new Map(Object.keys(publicPages).map((path) => [path, null]));
    for (const category of categories) {
      const path = categoryPath(category);
      if (
        category.isActive !== false &&
        path !== "/category/all" &&
        path !== "/category/allcategories"
      ) {
        urls.set(path, category.updatedAt);
      }
    }
    for (const product of products) {
      const path = productPath(product);
      if (urls.has(path)) throw new Error("Duplicate product in sitemap batches");
      urls.set(path, product.updatedAt);
    }
    if (urls.size > maxUrls) throw new Error("Catalog needs segmented sitemaps");

    const entries = Array.from(urls, ([path, timestamp]) => {
      const date = timestamp ? new Date(timestamp) : null;
      const lastmod =
        date && Number.isFinite(date.getTime()) ? `<lastmod>${date.toISOString()}</lastmod>` : "";
      return `<url><loc>${escapeXml(new URL(path, siteOrigin).href)}</loc>${lastmod}</url>`;
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
    if (Buffer.byteLength(xml) > 52_428_800) throw new Error("Catalog needs segmented sitemaps");
    return xml;
  },
  ["public-sitemap-v1"],
  { revalidate: 300 }
);

export async function GET() {
  if (!canIndex) {
    return new Response("Sitemap unavailable", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    const xml = await getCompleteSitemap(absoluteUrl("/"));
    return new Response(xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    console.error("Could not generate storefront sitemap:", error.message);
    return new Response("Sitemap temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    });
  }
}
