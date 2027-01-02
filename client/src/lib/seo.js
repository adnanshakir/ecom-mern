import { cleanText } from "./cleanText.mjs";
export { cleanText } from "./cleanText.mjs";
import { serverEnvironment } from "./serverEnvironment.mjs";
import { canIndex, siteOrigin } from "./siteConfig.mjs";
import { categoryPath, productPath } from "./storefrontQuery.js";

const storeName = "Fibio Wholesale";
const storeTitle = `Wholesale Products Online | ${storeName}`;
const storeDescription =
  "Browse Fibio Wholesale’s online catalog by category, compare product options and prices, or contact us for a bulk order enquiry.";
const schema = "https://schema.org";
const storeId = `${siteOrigin}/#store`;
const websiteId = `${siteOrigin}/#website`;

export const noIndex = { index: false, follow: true };
const indexable = { index: true, follow: true, "max-image-preview": "large" };

export function absoluteUrl(path) {
  return new URL(path, siteOrigin).href;
}

export function pageMetadata({ path, title, description, image, imageAlt, index = true }) {
  const url = absoluteUrl(path);
  const socialTitle = title ? `${title} | ${storeName}` : storeTitle;
  const summary = description || storeDescription;
  const images = [{ url: image || absoluteUrl("/banner-1.webp"), alt: imageAlt || storeName }];
  return {
    title: title || { absolute: storeTitle },
    description: summary,
    alternates: { canonical: url },
    robots: canIndex && index ? indexable : noIndex,
    openGraph: {
      type: "website",
      locale: "en_IN",
      siteName: storeName,
      title: socialTitle,
      description: summary,
      url,
      images,
    },
    twitter: { card: "summary_large_image", title: socialTitle, description: summary, images },
  };
}

function verification() {
  const google = serverEnvironment.googleVerification;
  const bing = serverEnvironment.bingVerification;
  return {
    ...(google && { google }),
    ...(bing && { other: { "msvalidate.01": bing } }),
  };
}

export const rootMetadata = {
  metadataBase: new URL(siteOrigin),
  title: { default: storeTitle, template: `%s | ${storeName}` },
  description: storeDescription,
  robots: canIndex ? indexable : noIndex,
  icons: { icon: { url: "/fibio.webp", type: "image/webp" } },
  ...(canIndex && { verification: verification() }),
};

export const publicPages = {
  "/": {},
  "/category": {
    title: "Product Categories",
    description:
      "Explore Fibio Wholesale’s product categories and browse the wholesale catalog by product type.",
  },
  "/category/all": {
    title: "All Wholesale Products",
    description:
      "Browse the Fibio Wholesale catalog, compare product options and prices, and find items by category.",
  },
  "/privacy-policy": {
    title: "Privacy Policy",
    description:
      "Learn how Fibio uses your information when you shop, how we share it and how to manage your preferences.",
  },
  "/terms-and-conditions": {
    title: "Terms & Conditions",
    description:
      "Read the terms for orders, GST-inclusive pricing, delivery, returns and product warranties at Fibio.",
  },
  "/about": {
    title: "About Fibio Wholesale",
    description:
      "Learn about the Fibio Wholesale storefront, browse the catalog, or get in touch about a bulk order.",
  },
  "/shipping-policy": {
    title: "Shipping & Delivery",
    description:
      "We deliver across India in an estimated 5–7 days. We currently ship within India only.",
  },
  "/return-policy": {
    title: "Returns",
    description:
      "All products qualify for a return request for any reason, including a change of mind. We offer refunds only, with no replacements or exchanges.",
  },
  "/cancellation-refund-policy": {
    title: "Cancellations & Refunds",
    description:
      "You can request cancellation of your entire order at any time before delivery. Once delivered, the two-day return window applies.",
  },
  "/contact-us": {
    title: "Contact Us",
    description:
      "Contact Fibio Wholesale for help with orders, product questions, and wholesale enquiries.",
  },
};

function imageUrls(images = []) {
  return [
    ...new Set(
      images.flatMap((image) => {
        const src = typeof image === "string" ? image : image?.url;
        if (!src) return [];
        try {
          const url = new URL(src, siteOrigin);
          return ["https:", "http:"].includes(url.protocol) ? [url.href] : [];
        } catch {
          return [];
        }
      })
    ),
  ];
}

export function productMetadata(product) {
  const { name, brand, category, seo, description } = product;
  const title = cleanText(seo?.metaTitle).replace(/\s*[|–-]\s*Fibio Wholesale$/i, "");
  const distinctBrand = brand?.name && !name.toLowerCase().includes(brand.name.toLowerCase());
  return pageMetadata({
    path: productPath(product),
    title: title || (distinctBrand ? `${name} by ${brand.name}` : name),
    description:
      cleanText(seo?.metaDescription) ||
      cleanText(description)
        .match(/^.{1,155}(?:\s|$)/)?.[0]
        .trim() ||
      cleanText(description).slice(0, 155) ||
      `View ${name}${category?.name ? ` in ${category.name}` : ""} at Fibio Wholesale. Check product details, pricing and available options.`,
    image: imageUrls(product.images)[0] || imageUrls(product.variants[0]?.images)[0],
    imageAlt: product.images?.[0]?.altText || name,
  });
}

export function categoryBreadcrumbs(category, categories) {
  const trail = [
    { label: "Home", href: "/" },
    { label: "Categories", href: "/category" },
  ];
  const byId = new Map(categories.map((item) => [item._id, item]));
  const visited = new Set();
  const parents = [];
  for (
    let current = category;
    current && !visited.has(current._id);
    current = byId.get(current.parent?._id)
  ) {
    visited.add(current._id);
    parents.unshift({ label: current.name, href: categoryPath(current) });
  }
  return [...trail, ...parents];
}

export function breadcrumbJsonLd(items) {
  return {
    "@context": schema,
    "@type": "BreadcrumbList",
    itemListElement: items.map(({ label, href }, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: label,
      item: absoluteUrl(href),
    })),
  };
}

export function siteJsonLd() {
  const url = absoluteUrl("/");
  return {
    "@context": schema,
    "@graph": [
      {
        "@type": "OnlineStore",
        "@id": storeId,
        name: storeName,
        url,
        logo: absoluteUrl("/fibio.webp"),
      },
      { "@type": "WebSite", "@id": websiteId, name: storeName, url, publisher: { "@id": storeId } },
    ],
  };
}

const variantProperties = new Map([
  ["colour", "color"],
  ["color", "color"],
  ["size", "size"],
  ["material", "material"],
  ["pattern", "pattern"],
]);

function reviewMarkup(initialReviews) {
  const { averageRating, totalReviews } = initialReviews?.summary ?? {};
  if (
    !Number.isInteger(totalReviews) ||
    totalReviews < 1 ||
    !(averageRating >= 1 && averageRating <= 5)
  ) {
    return {};
  }

  // The first public review is visible before the visitor expands the list.
  const review = initialReviews.reviews
    .slice(0, 1)
    .filter(
      (item) =>
        item.customerName &&
        item.customerName !== "Customer" &&
        item.rating >= 1 &&
        item.rating <= 5
    )
    .map((item) => ({
      "@type": "Review",
      author: { "@type": "Person", name: item.customerName },
      reviewRating: { "@type": "Rating", ratingValue: item.rating, bestRating: 5, worstRating: 1 },
      ...(item.title && { name: item.title }),
      ...(item.body && { reviewBody: item.body }),
      ...(item.createdAt && { datePublished: item.createdAt }),
    }));
  return {
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: averageRating,
      reviewCount: totalReviews,
    },
    ...(review.length && { review }),
  };
}

export function productJsonLd(product, initialReviews) {
  const url = absoluteUrl(productPath(product));
  const images = imageUrls(product.images);
  const description = cleanText(product.description);
  const common = {
    name: product.name,
    ...(description && { description }),
    ...(images.length && { image: images }),
    ...(product.brand?.name && { brand: { "@type": "Brand", name: product.brand.name } }),
    ...(product.category?.name && { category: product.category.name }),
  };
  const variants = product.variants;
  const optionValues = new Map();
  for (const variant of variants) {
    for (const { name, value } of variant.options || []) {
      if (!name || !value) continue;
      const property = variantProperties.get(name.toLowerCase());
      const axis = property ? `${schema}/${property}` : name;
      if (!optionValues.has(axis)) optionValues.set(axis, new Set());
      optionValues.get(axis).add(value);
    }
  }
  const variesBy = [...optionValues].filter(([, values]) => values.size > 1).map(([axis]) => axis);
  const grouped = variants.length > 1;

  function variantMarkup(variant) {
    const variantUrl = grouped ? `${url}?variant=${encodeURIComponent(variant._id)}` : url;
    const variantImages = imageUrls(variant.images);
    const options = (variant.options || []).filter((option) => option.name && option.value);
    const properties = {};
    const extra = [];
    for (const { name, value } of options) {
      const key = variantProperties.get(name.toLowerCase());
      if (key) properties[key] = value;
      else extra.push({ "@type": "PropertyValue", name, value });
    }
    const price = variant.salePrice || variant.price;
    return {
      "@type": "Product",
      ...common,
      ...properties,
      ...(extra.length && { additionalProperty: extra }),
      name:
        grouped && options.length
          ? `${product.name} – ${options.map(({ value }) => value).join(", ")}`
          : product.name,
      url: variantUrl,
      ...(variantImages.length && { image: variantImages }),
      ...(variant.sku && { sku: variant.sku }),
      ...(Number.isFinite(price) &&
        price >= 0 && {
          offers: {
            "@type": "Offer",
            url: variantUrl,
            price,
            priceCurrency: "INR",
            availability: `${schema}/${variant.stock > 0 ? "InStock" : "OutOfStock"}`,
            seller: { "@type": "OnlineStore", "@id": storeId, name: storeName },
          },
        }),
    };
  }

  const markup = grouped
    ? {
        "@type": "ProductGroup",
        ...common,
        url,
        productGroupID: product._id,
        ...(variesBy.length && { variesBy }),
        hasVariant: variants.map(variantMarkup),
      }
    : variants.length
      ? variantMarkup(variants[0])
      : { "@type": "Product", ...common, url };

  return {
    "@context": schema,
    "@id": `${url}#product`,
    ...markup,
    ...reviewMarkup(initialReviews),
  };
}
