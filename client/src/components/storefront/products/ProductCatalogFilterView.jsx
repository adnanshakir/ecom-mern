"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SlidersHorizontal, ChevronDown, X, PackageX, RotateCcw, Check } from "lucide-react";
import { buildChildrenMap } from "@/lib/categoryTree";
import {
  catalogPageSize,
  categoryPath,
  maxCatalogPage,
  readPriceFilter,
} from "@/lib/storefrontQuery";
import { ProductCard } from "@/components/storefront/products/ProductCard";
import { Breadcrumbs } from "@/components/storefront/layout/Breadcrumbs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function ProductCatalogFilterView({
  path,
  category,
  categories,
  listing,
  query,
  search = "",
  breadcrumbs,
}) {
  const router = useRouter();
  const { page, minPrice, maxPrice, sort } = query;
  const { data: products, pagination } = listing;
  const [tempMinPrice, setTempMinPrice] = useState(minPrice);
  const [tempMaxPrice, setTempMaxPrice] = useState(maxPrice);

  function filterUrl(destination, filters = query, targetPage = 1) {
    const params = new URLSearchParams();
    if (destination === "/search" && search) params.set("q", search);
    if (filters.minPrice) params.set("minPrice", filters.minPrice);
    if (filters.maxPrice) params.set("maxPrice", filters.maxPrice);
    if (filters.sort === "featured") params.set("sort", "featured");
    if (targetPage > 1) params.set("page", String(targetPage));
    return params.size ? `${destination}?${params}` : destination;
  }

  function updatePrice(min, max) {
    router.push(
      filterUrl(path, { ...query, minPrice: readPriceFilter(min), maxPrice: readPriceFilter(max) })
    );
  }

  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  // Section Collapse States
  const [categoriesSectionOpen, setCategoriesSectionOpen] = useState(true);
  const [priceSectionOpen, setPriceSectionOpen] = useState(true);
  const [expandedParents, setExpandedParents] = useState({});

  const totalCount = pagination.total;
  const firstItem = (page - 1) * catalogPageSize + 1;
  const lastItem = firstItem + products.length - 1;
  const progressPercent = totalCount ? Math.min(100, Math.round((lastItem / totalCount) * 100)) : 0;
  const hasNextPage = page < Math.min(pagination.pages, maxCatalogPage);

  const toggleParent = (catId) => {
    setExpandedParents((prev) => ({
      ...prev,
      [catId]: prev[catId] === undefined ? false : !prev[catId],
    }));
  };

  const handleResetFilters = () => router.push("/category/all");
  const childrenMap = buildChildrenMap(categories);
  const topCategories = childrenMap.get(null) || [];
  const hasActiveFilters = Boolean(category || minPrice || maxPrice || sort !== "newest");

  // Sidebar Filter Content helper (Render function to preserve input focus)
  const renderFilterSidebar = () => (
    <div className="space-y-6 text-xs">
      {/* Active Filters / Reset */}
      {hasActiveFilters && (
        <div className="flex items-center justify-between border-b border-border/60 pb-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Active Filters
          </span>
          <button
            type="button"
            onClick={handleResetFilters}
            className="flex items-center gap-1 text-xs font-semibold text-destructive hover:underline"
          >
            <RotateCcw className="size-3" /> Reset All
          </button>
        </div>
      )}

      {/* Categories Collapsable Section */}
      <div className="space-y-3 border-b border-border/60 pb-4">
        <button
          type="button"
          onClick={() => setCategoriesSectionOpen((prev) => !prev)}
          className="flex w-full items-center justify-between text-xs font-bold uppercase tracking-wider text-foreground hover:text-[#033936] transition-colors"
        >
          <span>Categories</span>
          <ChevronDown
            className={`size-4 transition-transform duration-200 ${
              !categoriesSectionOpen ? "-rotate-90" : ""
            }`}
          />
        </button>

        {categoriesSectionOpen && (
          <div className="space-y-1 pt-1">
            <Link
              href={filterUrl(categoryPath())}
              prefetch={false}
              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left font-medium transition-colors ${
                !category
                  ? "bg-[#033936] text-white"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <span>All Categories</span>
              {!category && <Check className="size-3.5" />}
            </Link>

            {(() => {
              const renderCategoryNode = (cat, depth = 0, visited = new Set()) => {
                if (!cat?._id || visited.has(cat._id)) return null;
                const nextVisited = new Set(visited);
                nextVisited.add(cat._id);

                const subcats = childrenMap.get(cat._id) || [];
                const isSelected = category?._id === cat._id;
                const isExpanded = expandedParents[cat._id] !== false;

                return (
                  <div key={cat._id} className="space-y-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <Link
                        href={filterUrl(categoryPath(cat))}
                        prefetch={false}
                        className={`flex flex-1 items-center justify-between rounded-md px-2.5 text-left transition-colors ${
                          depth === 0 ? "py-1.5 font-medium" : "py-1 text-xs"
                        } ${
                          isSelected
                            ? depth === 0
                              ? "bg-[#033936] text-white"
                              : "font-bold text-[#033936] bg-[#033936]/10"
                            : depth === 0
                              ? "text-muted-foreground hover:bg-accent hover:text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span className="truncate">{cat.name}</span>
                        {subcats.length > 0 && (
                          <span className="text-[10px] opacity-75">({subcats.length})</span>
                        )}
                      </Link>

                      {subcats.length > 0 && (
                        <button
                          type="button"
                          onClick={() => toggleParent(cat._id)}
                          className="p-1.5 text-muted-foreground hover:text-foreground transition-transform"
                        >
                          <ChevronDown
                            className={`size-3.5 transition-transform duration-200 ${
                              !isExpanded ? "-rotate-90" : ""
                            }`}
                          />
                        </button>
                      )}
                    </div>

                    {subcats.length > 0 && isExpanded && (
                      <div className="ml-3 pl-2 border-l border-border/60 space-y-0.5 pt-0.5">
                        {subcats.map((sub) => renderCategoryNode(sub, depth + 1, nextVisited))}
                      </div>
                    )}
                  </div>
                );
              };

              return topCategories.map((cat) => renderCategoryNode(cat));
            })()}
          </div>
        )}
      </div>

      {/* Price Filter Collapsable Section with Done/Apply Button */}
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setPriceSectionOpen((prev) => !prev)}
          className="flex w-full items-center justify-between text-xs font-bold uppercase tracking-wider text-foreground hover:text-[#033936] transition-colors"
        >
          <span>Price Filter</span>
          <ChevronDown
            className={`size-4 transition-transform duration-200 ${
              !priceSectionOpen ? "-rotate-90" : ""
            }`}
          />
        </button>

        {priceSectionOpen && (
          <div className="space-y-3 pt-1">
            {/* Min & Max Inputs (Updates temp state without live API calls) */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground font-semibold">
                  ₹
                </span>
                <Input
                  type="number"
                  placeholder="Min"
                  value={tempMinPrice}
                  onChange={(e) => setTempMinPrice(e.target.value)}
                  className="pl-6 text-xs h-8"
                />
              </div>
              <span className="text-xs text-muted-foreground font-bold">-</span>
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground font-semibold">
                  ₹
                </span>
                <Input
                  type="number"
                  placeholder="Max"
                  value={tempMaxPrice}
                  onChange={(e) => setTempMaxPrice(e.target.value)}
                  className="pl-6 text-xs h-8"
                />
              </div>
            </div>

            {/* Slider updating temp state */}
            <div className="space-y-1.5 pt-1">
              <input
                type="range"
                min="0"
                max="10000"
                step="50"
                value={tempMaxPrice || 10000}
                onChange={(e) => setTempMaxPrice(e.target.value)}
                className="w-full h-1.5 bg-muted rounded-lg appearance-none cursor-pointer accent-[#033936]"
              />
              <div className="flex justify-between text-[11px] font-semibold text-muted-foreground">
                <span>₹{tempMinPrice || 0}</span>
                <span>₹{tempMaxPrice ? Number(tempMaxPrice).toLocaleString() : "10,000+"}</span>
              </div>
            </div>

            {/* Done / Apply Submit Button */}
            <Button
              type="button"
              size="sm"
              onClick={() => updatePrice(tempMinPrice, tempMaxPrice)}
              className="w-full bg-[#033936] text-white hover:bg-[#022826] text-xs h-8 rounded-md font-semibold"
            >
              Apply Filter
            </Button>

            {/* Quick Presets */}
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => updatePrice("", "500")}
                className="rounded-md border border-border bg-transparent px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#033936] hover:text-foreground"
              >
                Under ₹500
              </button>
              <button
                type="button"
                onClick={() => updatePrice("500", "2000")}
                className="rounded-md border border-border bg-transparent px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#033936] hover:text-foreground"
              >
                ₹500 - ₹2,000
              </button>
              <button
                type="button"
                onClick={() => updatePrice("2000", "5000")}
                className="rounded-md border border-border bg-transparent px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#033936] hover:text-foreground"
              >
                ₹2,000 - ₹5,000
              </button>
              <button
                type="button"
                onClick={() => updatePrice("5000", "")}
                className="rounded-md border border-border bg-transparent px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#033936] hover:text-foreground"
              >
                Above ₹5,000
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const pageTitle =
    category?.name || (search ? `Results for “${search}”` : "All Wholesale Products");

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      {/* Breadcrumbs */}
      <Breadcrumbs items={breadcrumbs} />

      {/* Main Area Layout: Left Sidebar + Right Gallery Grid */}
      <div className="flex flex-col lg:flex-row gap-8">
        {/* Left Desktop Sidebar */}
        <aside className="hidden lg:block w-64 xl:w-72 shrink-0 space-y-6">
          <div className="space-y-6 pr-2">{renderFilterSidebar()}</div>
        </aside>

        {/* Right Content Column */}
        <section className="min-w-0 flex-1 space-y-6" aria-labelledby="catalog-title">
          {/* Header Row: Title, Mobile Filter Toggle & Simplified Sort Dropdown */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b pb-4">
            <div>
              <h1
                id="catalog-title"
                className="text-2xl font-black tracking-tight text-foreground sm:text-3xl"
              >
                {pageTitle}
              </h1>
              {category?.description && (
                <p className="mt-1 text-sm text-muted-foreground">{category.description}</p>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                Showing {products.length} of {totalCount} products
              </p>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-3">
              {/* Mobile Filter Button */}
              <Dialog open={mobileFilterOpen} onOpenChange={setMobileFilterOpen}>
                <DialogTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="lg:hidden flex items-center gap-1.5"
                  >
                    <SlidersHorizontal className="size-4" />
                    <span>Filters</span>
                    {hasActiveFilters && <span className="flex size-2 rounded-full bg-[#033936]" />}
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-xs max-h-[85vh] overflow-y-auto p-5">
                  <DialogHeader className="mb-2 text-left">
                    <DialogTitle>Filters</DialogTitle>
                  </DialogHeader>
                  {renderFilterSidebar()}
                </DialogContent>
              </Dialog>

              {/* Simplified Sort Dropdown */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground shrink-0">
                  Sort By:
                </span>
                <Select
                  value={sort}
                  onValueChange={(value) => router.push(filterUrl(path, { ...query, sort: value }))}
                >
                  <SelectTrigger className="w-44 text-xs h-9">
                    <SelectValue>
                      {sort === "featured" ? "Featured Products" : "Newest First"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest First</SelectItem>
                    <SelectItem value="featured">Featured Products</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* Active Filter Pills Bar */}
          {hasActiveFilters && (
            <div className="flex flex-wrap items-center gap-2 bg-muted/30 p-2.5 rounded-lg border text-xs">
              <span className="font-semibold text-muted-foreground">Active:</span>

              {category && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#033936] px-3 py-1 text-white text-[11px] font-medium">
                  Category: {category.name}
                  <button
                    type="button"
                    aria-label="Clear category"
                    onClick={() => router.push(filterUrl(categoryPath()))}
                  >
                    <X className="size-3 hover:opacity-75" />
                  </button>
                </span>
              )}

              {(minPrice || maxPrice) && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#033936] px-3 py-1 text-white text-[11px] font-medium">
                  Price: ₹{minPrice || 0} - ₹{maxPrice || "Max"}
                  <button type="button" onClick={() => updatePrice("", "")}>
                    <X className="size-3 hover:opacity-75" />
                  </button>
                </span>
              )}

              {sort !== "newest" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#033936] px-3 py-1 text-white text-[11px] font-medium">
                  Sort: Featured Products
                  <button
                    type="button"
                    onClick={() => router.push(filterUrl(path, { ...query, sort: "newest" }))}
                  >
                    <X className="size-3 hover:opacity-75" />
                  </button>
                </span>
              )}

              <button
                type="button"
                onClick={handleResetFilters}
                className="ml-auto text-[11px] font-semibold text-destructive hover:underline"
              >
                Clear All
              </button>
            </div>
          )}

          {/* Product Gallery Grid */}
          {products.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed py-20 text-center text-muted-foreground">
              <PackageX className="mb-3 size-12 text-muted-foreground/50" />
              <h2 className="text-base font-bold text-foreground">No products found</h2>
              <p className="mt-1 text-xs text-muted-foreground max-w-sm">
                {category
                  ? `No items found under "${category.name}". Try exploring other categories or clearing your filters.`
                  : "No items match your current filter criteria. Try adjusting your search term or price filters."}
              </p>
              {hasActiveFilters && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleResetFilters}
                  className="mt-4 rounded-full border-[#033936] text-[#033936]"
                >
                  Reset Filters
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-10">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
                {products.map((product) => (
                  <ProductCard key={product._id} product={product} showCartOnHover heading="h2" />
                ))}
              </div>

              <div className="flex flex-col items-center justify-center gap-3 pt-6 border-t">
                <p className="text-xs font-medium text-muted-foreground tracking-wide">
                  Showing {firstItem}–{lastItem} of {totalCount} total
                </p>

                {/* Thin Red Progress Line */}
                <div className="w-72 max-w-full h-0.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-red-600 transition-all duration-300 rounded-full"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>

                {(page > 1 || hasNextPage) && (
                  <nav
                    aria-label="Catalog pagination"
                    className="flex flex-wrap items-center justify-center gap-4 text-sm"
                  >
                    {page > 1 && (
                      <Link
                        href={filterUrl(path, query, page - 1)}
                        className="font-semibold text-primary underline"
                      >
                        Previous page
                      </Link>
                    )}
                    <span aria-current="page">Page {page}</span>
                    {hasNextPage && (
                      <Link
                        href={filterUrl(path, query, page + 1)}
                        className="font-semibold text-primary underline"
                      >
                        Next page
                      </Link>
                    )}
                  </nav>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
