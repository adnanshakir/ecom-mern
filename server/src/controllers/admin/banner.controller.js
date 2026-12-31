import { logger } from "../../config/logger.js";
import { Banner } from "../../models/admin/banner.model.js";

export const DEFAULT_BANNERS = {
  hero: {
    key: "hero",
    slides: [
      {
        name: "",
        image: { url: "/banner-1.webp", fileId: "" },
        href: "/category/all",
        order: 1,
        isActive: true,
      },
      {
        name: "",
        image: { url: "/banner-2.webp", fileId: "" },
        href: "/category/all",
        order: 2,
        isActive: true,
      },
      {
        name: "",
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
        name: "",
        image: { url: "/99.webp", fileId: "" },
        href: "/category/all?maxPrice=99",
        order: 1,
        isActive: true,
      },
      {
        name: "",
        image: { url: "/149.webp", fileId: "" },
        href: "/category/all?maxPrice=149",
        order: 2,
        isActive: true,
      },
      {
        name: "",
        image: { url: "/199.webp", fileId: "" },
        href: "/category/all?maxPrice=199",
        order: 3,
        isActive: true,
      },
      {
        name: "",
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

/**
 * Merges DB banners with DEFAULT_BANNERS.
 * Defaults apply only to unconfigured slots. Public results retain an explicit
 * disabled marker rather than dropping a saved row and resurrecting its defaults.
 * @returns {Object} banner map keyed by slot name (hero, bottom, budget)
 */
export const mergeBannersWithDefaults = async ({ publicOnly = false } = {}) => {
  const dbBanners = await Banner.find({}).lean();
  const bannerMap = {};

  dbBanners.forEach((b) => {
    bannerMap[b.key] = b;
  });

  const keys = ["hero", "budget", "bottom"];
  const result = {};

  keys.forEach((key) => {
    if (bannerMap[key]) {
      const isActive = bannerMap[key].isActive !== false;
      if (publicOnly && !isActive) {
        result[key] = {
          key,
          isActive: false,
          ...(key === "bottom" ? {} : { slides: [] }),
        };
        return;
      }
      if (key === "hero" || key === "budget") {
        // An explicitly empty collection must remain empty.
        let slides = Array.isArray(bannerMap[key].slides)
          ? bannerMap[key].slides
          : [];

        slides = slides.map((s) => {
          const u = s.image?.url || "";
          if (
            typeof u === "string" &&
            (u.startsWith("/") || !u.startsWith("http"))
          ) {
            return {
              ...s,
              image: { ...s.image, url: u.replace(/\.(png|webp)$/i, ".webp") },
            };
          }
          return s;
        });

        // Admins retain disabled slides so they can re-enable them.
        if (publicOnly) {
          slides = slides.filter((s) => s.isActive !== false);
        }

        result[key] = {
          key,
          isActive,
          slides: [...slides].sort((a, b) => (a.order || 0) - (b.order || 0)),
        };
      } else {
        let bottomImg = bannerMap[key]?.image?.url
          ? bannerMap[key].image
          : DEFAULT_BANNERS[key].image;
        if (
          typeof bottomImg?.url === "string" &&
          (bottomImg.url.startsWith("/") || !bottomImg.url.startsWith("http"))
        ) {
          bottomImg = {
            ...bottomImg,
            url: bottomImg.url.replace(/\.(png|webp)$/i, ".webp"),
          };
        }

        result[key] = {
          ...DEFAULT_BANNERS[key],
          ...bannerMap[key],
          image: bottomImg,
        };
      }
    } else {
      result[key] = { ...DEFAULT_BANNERS[key], isActive: true };
    }
  });

  return result;
};

/**
 * @desc Get all storefront banners (merged with defaults)
 * @route GET /api/banners
 * @access Private (super_admin, admin, staff)
 */
export const getAllBanners = async (req, res) => {
  try {
    const result = await mergeBannersWithDefaults();

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch banners",
    });
  }
};

/**
 * @desc Update single banner by key (hero, budget, or bottom)
 * @route PUT /api/banners/:key
 * @access Private (super_admin, admin only)
 */
export const updateBannerByKey = async (req, res) => {
  try {
    const { key } = req.params;
    const allowedKeys = ["hero", "budget", "bottom"];

    if (!allowedKeys.includes(key)) {
      return res.status(400).json({
        success: false,
        message: `Invalid banner key: ${key}`,
      });
    }

    const links =
      key === "bottom"
        ? [req.body.href]
        : Array.isArray(req.body.slides)
          ? req.body.slides.map((s) => s?.href)
          : [];
    if (
      links.some((href) => {
        if (!href) return false;
        try {
          if (typeof href !== "string" || /[\\\s]/.test(href)) return true;
          if (href.startsWith("/") && !href.startsWith("//")) return false;
          const url = new URL(href);
          return (
            !["https:", "http:"].includes(url.protocol) ||
            Boolean(url.username || url.password)
          );
        } catch {
          return true;
        }
      })
    )
      return res.status(400).json({
        success: false,
        message:
          "Enter a storefront path or a valid HTTP or HTTPS destination.",
      });
    let banner;
    if (key === "hero" || key === "budget") {
      const { slides, isActive } = req.body;
      if (isActive !== undefined && typeof isActive !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "isActive must be a boolean",
        });
      }
      if (!Array.isArray(slides)) {
        return res.status(400).json({
          success: false,
          message: `${key} banner requires a slides array`,
        });
      }
      if (key === "hero" && slides.length > 5) {
        return res.status(400).json({
          success: false,
          message: "Top banner can hold a maximum of 5 banners",
        });
      }

      const formattedSlides = slides.map((s, idx) => {
        let url = s.image?.url || "";
        if (
          typeof url === "string" &&
          (url.startsWith("/") || !url.startsWith("http"))
        ) {
          url = url.replace(/\.(png|webp)$/i, ".webp");
        }
        return {
          _id: s._id,
          name: s.name || "",
          image: {
            url,
            fileId: s.image?.fileId || "",
          },
          href: s.href || "",
          order: Number(s.order) || idx + 1,
          isActive: s.isActive ?? true,
        };
      });

      banner = await Banner.findOneAndUpdate(
        { key },
        {
          $set: {
            key,
            slides: formattedSlides,
            ...(isActive === undefined ? {} : { isActive }),
          },
        },
        { returnDocument: "after", upsert: true, runValidators: true },
      );
    } else {
      const { title, subtitle, image, href, ctaText, isActive } = req.body;

      const updateData = {};
      if (title !== undefined) updateData.title = title;
      if (subtitle !== undefined) updateData.subtitle = subtitle;
      if (image !== undefined) {
        let imgObj = { ...image };
        if (
          typeof imgObj.url === "string" &&
          (imgObj.url.startsWith("/") || !imgObj.url.startsWith("http"))
        ) {
          imgObj.url = imgObj.url.replace(/\.(png|webp)$/i, ".webp");
        }
        updateData.image = imgObj;
      }
      if (href !== undefined) updateData.href = href;
      if (ctaText !== undefined) updateData.ctaText = ctaText;
      if (isActive !== undefined) updateData.isActive = isActive;

      banner = await Banner.findOneAndUpdate(
        { key: "bottom" },
        { $set: updateData },
        { returnDocument: "after", upsert: true, runValidators: true },
      );
    }

    logger.info("banner.updated", { placement: key });
    return res.status(200).json({
      success: true,
      message: "Banner updated successfully",
      data: banner,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update banner",
    });
  }
};
