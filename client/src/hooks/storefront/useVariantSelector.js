"use client";

import { useMemo, useState } from "react";
import {
  getVariantIndex,
  isPurchasable,
  primaryImage,
  variantPrice,
} from "@/lib/productVariants.mjs";

export function useVariantSelector(product, initialVariantId) {
  const index = useMemo(
    () => getVariantIndex(product.variants, product.optionTypes),
    [product.variants, product.optionTypes]
  );
  const { groups, variants, find, visualGroup } = index;
  const initial =
    variants.find(({ variant }) => variant._id === initialVariantId) ??
    variants.find(({ variant }) => isPurchasable(variant)) ??
    variants[0];
  const [userOptions, setUserOptions] = useState({});
  const selectedOptions = { ...initial?.options, ...userOptions };
  const selectedVariant = groups.length ? find(selectedOptions)?.variant : initial?.variant;
  const options = groups.map(({ name, key, values }) => ({
    name,
    key,
    visual: key === visualGroup,
    choices: [...values].map(([value, candidates]) => {
      const exact = find({ ...selectedOptions, [key]: value })?.variant;
      const available = candidates.filter(({ variant }) => isPurchasable(variant));
      const representative =
        (isPurchasable(exact) && exact) || available[0]?.variant || exact || candidates[0]?.variant;
      const prices = (available.length ? available : candidates)
        .map(({ variant }) => variantPrice(variant).price)
        .filter(Number.isFinite);
      const exactPrice = exact && (isPurchasable(exact) || !available.length);
      const { price, mrp } = variantPrice(exactPrice ? exact : representative);
      const min = prices.length ? Math.min(...prices) : null;
      const max = prices.length ? Math.max(...prices) : null;
      return {
        value,
        image: primaryImage((exact ?? representative)?.images) || primaryImage(product.images),
        price: exactPrice || candidates.length === 1 ? price : min,
        maxPrice: exactPrice || candidates.length === 1 ? null : max,
        mrp: exactPrice || candidates.length === 1 ? mrp : null,
        status: !exact
          ? available.length
            ? "Unavailable with selection"
            : "Unavailable"
          : isPurchasable(exact)
            ? ""
            : "Out of stock",
      };
    }),
  }));
  const setOption = (key, value) => setUserOptions({ ...selectedOptions, [key]: value });
  const galleryVariant =
    selectedVariant ??
    groups.find(({ key }) => key === visualGroup)?.values.get(selectedOptions[visualGroup])?.[0]
      ?.variant;

  return { options, selectedOptions, setOption, selectedVariant, galleryVariant };
}
