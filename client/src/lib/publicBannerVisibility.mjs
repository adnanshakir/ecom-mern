function normalizeImage(image) {
  const url = image?.url || "";
  return {
    ...image,
    url:
      typeof url === "string" && !url.startsWith("http")
        ? url.replace(/\.(png|webp)$/i, ".webp")
        : url,
  };
}

export function normalizePublicBanners(loaded) {
  const result = {};
  for (const key of ["hero", "budget", "bottom"]) {
    const slot = loaded?.[key];
    if (!slot || slot.isActive === false) {
      result[key] = {
        key,
        isActive: false,
        ...(key === "bottom" ? {} : { slides: [] }),
      };
    } else if (key === "bottom") {
      result[key] = { ...slot, image: normalizeImage(slot.image) };
    } else {
      const slides = Array.isArray(slot.slides) ? slot.slides : [];
      result[key] = {
        ...slot,
        slides: slides
          .filter((slide) => slide.isActive !== false)
          .map((slide) => ({ ...slide, image: normalizeImage(slide.image) })),
      };
    }
  }
  return result;
}
