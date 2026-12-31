"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { getPublicBanners } from "@/services/storefront/publicBanners";
import { normalizePublicBanners } from "@/lib/publicBannerVisibility.mjs";

const BannersContext = createContext(null);

export function BannersProvider({ initialBanners, children }) {
  const [banners, setBanners] = useState(() => normalizePublicBanners(null));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (initialBanners) return;
    let isMounted = true;

    async function fetchBanners() {
      try {
        const { data } = await getPublicBanners();
        if (isMounted && data?.data) {
          setBanners(normalizePublicBanners(data.data));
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
    <BannersContext.Provider
      value={{
        banners: initialBanners
          ? normalizePublicBanners(initialBanners)
          : banners,
        loading: !initialBanners && loading,
        error: initialBanners ? null : error,
      }}
    >
      {children}
    </BannersContext.Provider>
  );
}

export function usePublicBanners() {
  return useContext(BannersContext);
}
