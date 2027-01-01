"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Reusable hook to sync search, pagination, and filter state with URL search parameters.
 *
 * @param {string[]} defaultParamKeys - Filter keys to read from the URL
 * @param {number} defaultLimit   - Default pagination limit (default 20)
 */
export function useUrlFilters(defaultParamKeys = [], defaultLimit = 20) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const filters = useMemo(() => {
    const result = {
      page: Number(searchParams.get("page")) || 1,
      limit: Number(searchParams.get("limit")) || defaultLimit,
    };
    defaultParamKeys.forEach((key) => {
      result[key] = searchParams.get(key) || "";
    });
    return result;
  }, [searchParams, defaultParamKeys, defaultLimit]);

  // The address bar can change before React cleans up the previous request.
  const isCurrent = useCallback(() => {
    const live = new URL(window.location.href);
    return live.pathname === pathname && live.searchParams.toString() === searchParams.toString();
  }, [pathname, searchParams]);

  const updateParams = useCallback(
    (updates, { replace = false } = {}) => {
      const url = new URL(window.location.href);
      if (url.pathname !== pathname) return;
      const params = url.searchParams;
      const previous = params.toString();

      Object.entries(updates).forEach(([key, value]) => {
        if (value === "" || value === undefined || value === null) {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      });

      // Reset to page 1 whenever any filter besides page itself changes
      if (!("page" in updates)) {
        params.delete("page");
      }

      // Read and write the live URL so controls can compose before React renders again.
      if (params.toString() === previous) return;
      if (replace) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
    },
    [pathname]
  );

  const setFilter = useCallback((key, value) => updateParams({ [key]: value }), [updateParams]);
  const setPage = useCallback((page, options) => updateParams({ page }, options), [updateParams]);

  return { filters, isCurrent, setFilter, setPage, updateParams };
}
