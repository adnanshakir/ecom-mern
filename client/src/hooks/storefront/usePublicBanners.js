"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { getPublicBanners } from "@/services/storefront/publicBanners";

const FALLBACK_BANNERS = {
  hero: {
    key: "hero",
    slides: [
      {
        image: { url: "/banner-1.webp", fileId: "" },
        href: "/category/all",
        order: 1,
        isActive: true,
      },
      {
        image: { url: "/banner-2.webp", fileId: "" },
        href: "/category/all",
        order: 2,
        isActive: true,
      },
      {
        image: { url: "/banner-3.webp", fileId: "" },
        href: "/category/all",
        order: 3,
        isActive: true,
      },
    ],
  },
  budget: {
    key: "budget",
    slides: [
      {
        image: { url: "/99.webp", fileId: "" },
        href: "/category/all?maxPrice=99",
        order: 1,
        isActive: true,
      },
      {
        image: { url: "/149.webp", fileId: "" },
        href: "/category/all?maxPrice=149",
        order: 2,
        isActive: true,
      },
      {
        image: { url: "/199.webp", fileId: "" },
        href: "/category/all?maxPrice=199",
        order: 3,
        isActive: true,
      },
      {
        image: { url: "/499.webp", fileId: "" },
        href: "/category/all?maxPrice=499",
        order: 4,
        isActive: true,
      },
    ],
  },
  bottom: {
    key: "bottom",
    title: "Buying in Bulk?",
    subtitle:
      "Get special tier discounts, customized tax invoices, and personalized quotations for large wholesale orders.",
    image: { url: "/bottom-banner.webp", fileId: "" },
    href: "/contact-us",
    ctaText: "Request a Quote",
    isActive: true,
  },
};

const BannersContext = createContext(null);

function mergeBanners(loaded) {
  if (!loaded) return FALLBACK_BANNERS;
  const normalize = (image) => {
    const url = image?.url || "";
    return {
      ...image,
      url:
        typeof url === "string" && !url.startsWith("http")
          ? url.replace(/\.(png|webp)$/i, ".webp")
          : url,
    };
  };
  const merged = { ...FALLBACK_BANNERS, ...loaded };
  for (const key of ["hero", "budget"]) {
    if (merged[key]?.slides) {
      merged[key] = {
        ...merged[key],
        slides: merged[key].slides.map((slide) => ({ ...slide, image: normalize(slide.image) })),
      };
    }
  }
  if (merged.bottom?.image)
    merged.bottom = { ...merged.bottom, image: normalize(merged.bottom.image) };
  return merged;
}

export function BannersProvider({ initialBanners, children }) {
  const [banners, setBanners] = useState(() => mergeBanners(initialBanners));
  const [loading, setLoading] = useState(!initialBanners);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (initialBanners) return;
    let isMounted = true;

    async function fetchBanners() {
      try {
        const { data } = await getPublicBanners();
        if (isMounted && data?.data) {
          setBanners(mergeBanners(data.data));
        }
      } catch (err) {
        if (isMounted) setError(err.message || "Failed to load banners");
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    fetchBanners();
    return () => {
      isMounted = false;
    };
  }, [initialBanners]);

  return (
    <BannersContext.Provider value={{ banners, loading, error }}>
      {children}
    </BannersContext.Provider>
  );
}

export function usePublicBanners() {
  return useContext(BannersContext);
}
