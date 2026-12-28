"use client";

import { useState } from "react";

function deriveOptionTypes(variants) {
  const options = new Map();
  for (const variant of variants) {
    for (const { name, value } of variant.options || []) {
      if (!name || !value) continue;
      if (!options.has(name)) options.set(name, new Set());
      options.get(name).add(value);
    }
  }
  return Array.from(options, ([name, values]) => ({ name, values: [...values] }));
}

export function useVariantSelector(product, initialVariantId) {
  const variants = product.variants || [];
  const optionTypes = product.optionTypes?.length
    ? product.optionTypes
    : deriveOptionTypes(variants);
  const initialVariant =
    variants.find(({ _id }) => _id === initialVariantId) || variants[0] || null;
  const initialOptions = Object.fromEntries(
    (initialVariant?.options || []).map(({ name, value }) => [name, value])
  );
  const [userOptions, setUserOptions] = useState(null);
  const selectedOptions = userOptions || initialOptions;
  const selectedVariant =
    (userOptions &&
      optionTypes.length &&
      variants.find((variant) =>
        optionTypes.every(
          ({ name }) =>
            variant.options?.find((option) => option.name === name)?.value === selectedOptions[name]
        )
      )) ||
    initialVariant;

  const setOption = (name, value) => {
    setUserOptions((previous) => ({ ...(previous || initialOptions), [name]: value }));
  };

  return { optionTypes, selectedOptions, setOption, selectedVariant };
}
