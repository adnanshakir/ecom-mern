import test from "node:test";
import assert from "node:assert/strict";
import { normalizePublicBanners } from "../src/lib/publicBannerVisibility.mjs";

test("disabled or missing slots never restore client-side demo banners", () => {
  for (const response of [
    null,
    {},
    { hero: { isActive: false, slides: [{ image: { url: "/banner.webp" } }] } },
  ]) {
    const banners = normalizePublicBanners(response);
    assert.deepEqual(banners.hero, {
      key: "hero",
      isActive: false,
      slides: [],
    });
    assert.deepEqual(banners.budget, {
      key: "budget",
      isActive: false,
      slides: [],
    });
    assert.deepEqual(banners.bottom, { key: "bottom", isActive: false });
  }
});

test("explicitly empty and all-disabled slides stay empty", () => {
  const banners = normalizePublicBanners({
    hero: { key: "hero", isActive: true, slides: [] },
    budget: { key: "budget", isActive: true, slides: [{ isActive: false }] },
    bottom: { key: "bottom", isActive: false, image: { url: "/demo.webp" } },
  });
  assert.deepEqual(banners.hero.slides, []);
  assert.deepEqual(banners.budget.slides, []);
  assert.equal(banners.bottom.image, undefined);
});

test("enabled custom content and server-supplied defaults still render normally", () => {
  const banners = normalizePublicBanners({
    hero: {
      key: "hero",
      slides: [
        { image: { url: "/banner-1.png" }, order: 1 },
        { isActive: false },
      ],
    },
    bottom: {
      key: "bottom",
      isActive: true,
      image: { url: "https://ik.imagekit.io/test/real.jpg" },
    },
  });
  assert.equal(banners.hero.slides.length, 1);
  assert.equal(banners.hero.slides[0].image.url, "/banner-1.webp");
  assert.equal(
    banners.bottom.image.url,
    "https://ik.imagekit.io/test/real.jpg",
  );
});
