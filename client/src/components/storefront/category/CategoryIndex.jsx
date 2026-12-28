import Link from "next/link";
import { ArrowUpRight, Image as ImageIcon } from "lucide-react";
import { PageContainer } from "@/components/layout/PageContainer";
import { Breadcrumbs } from "@/components/storefront/layout/Breadcrumbs";
import { StorefrontImage } from "@/components/storefront/layout/StorefrontImage";
import { buildChildrenMap } from "@/lib/categoryTree";
import { categoryPath } from "@/lib/storefrontQuery";

export function CategoryIndex({ categories, breadcrumbs }) {
  const parentCategories = buildChildrenMap(categories).get(null) || [];

  return (
    <PageContainer className="space-y-8 py-8">
      {/* Breadcrumbs */}
      <Breadcrumbs items={breadcrumbs} />

      {/* Header */}
      <div className="border-b pb-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">
          Categories
        </h1>
        <p className="mt-2 text-sm text-muted-foreground max-w-2xl">
          Explore our product categories. Select any category to view all available products and
          bulk deals.
        </p>
      </div>

      {parentCategories.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">No categories found.</div>
      ) : (
        /* Categories Grid */
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 sm:gap-6">
          {parentCategories.map((category) => {
            const imageUrl = category.image?.url;

            return (
              <Link
                key={category._id}
                href={categoryPath(category)}
                className="group relative flex flex-col overflow-hidden rounded-2xl border bg-card shadow-xs transition-all duration-200 hover:border-[#033936] hover:shadow-md"
              >
                <div className="relative aspect-square w-full overflow-hidden bg-linear-to-br from-slate-100 to-slate-200 dark:from-slate-900 dark:to-slate-800 flex items-center justify-center">
                  {imageUrl ? (
                    <StorefrontImage
                      src={imageUrl}
                      alt=""
                      fill
                      sizes="(max-width: 639px) 50vw, (max-width: 1023px) 25vw, 17vw"
                      className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <CategoryPlaceholder />
                  )}

                  <div className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-background/80 text-foreground shadow-xs opacity-0 transition-opacity group-hover:opacity-100">
                    <ArrowUpRight className="size-4" />
                  </div>
                </div>

                <div className="flex flex-1 items-center justify-center p-3 text-center">
                  <h2 className="line-clamp-2 text-xs font-bold text-foreground sm:text-sm group-hover:text-[#033936] dark:group-hover:text-emerald-400">
                    {category.name}
                  </h2>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </PageContainer>
  );
}

function CategoryPlaceholder() {
  return (
    <div className="relative flex size-full flex-col items-center justify-center bg-linear-to-br from-[#033936]/15 via-[#033936]/5 to-slate-200 p-4 text-center dark:from-[#033936]/40 dark:to-slate-900">
      <ImageIcon size={40} className="text-muted-foreground/60" />
    </div>
  );
}
