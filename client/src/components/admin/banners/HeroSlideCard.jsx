"use client";

import { useState } from "react";
import { ArrowUp, ArrowDown, GripVertical, Trash2, Tag } from "lucide-react";
import { BannerDestination } from "./BannerDestination";
import { ImageUploader } from "@/components/admin/products/ImageUploader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

export function HeroSlideCard({
  slide,
  index,
  totalSlides,
  budget = false,
  canWrite,
  dragEnabled,
  onChange,
  onMove,
  onDelete,
}) {
  const [mobile, setMobile] = useState(false);
  return (
    <div
      data-banner-index={index}
      className="rounded-xl border bg-card p-4 sm:p-5 shadow-xs space-y-4 transition-all"
    >
      {/* Slide Header */}
      <div className="flex items-center justify-between gap-2 border-b pb-3">
        <div className="flex min-w-0 items-center gap-2">
          {dragEnabled && (
            <span
              title="Drag to reorder"
              onPointerDown={(event) => {
                if (event.button === 0) {
                  event.currentTarget.setPointerCapture(event.pointerId);
                }
              }}
              onPointerUp={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const target = document
                  .elementFromPoint(event.clientX, event.clientY)
                  ?.closest("[data-banner-index]");
                if (
                  target &&
                  target.closest("[data-banner-list]") ===
                    event.currentTarget.closest("[data-banner-list]")
                ) {
                  onMove(index, Number(target.dataset.bannerIndex) - index);
                }
              }}
              className="shrink-0 cursor-grab touch-none p-1 text-muted-foreground active:cursor-grabbing"
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </span>
          )}
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
            {index + 1}
          </span>
          <span className="text-sm font-semibold truncate max-w-[220px] sm:max-w-[350px]">
            Banner Slide #{index + 1} {slide.name ? `- ${slide.name}` : ""}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              onClick={() => onMove(index, -1)}
              disabled={!canWrite || index === 0}
              title="Move up"
              aria-label="Move up"
            >
              <ArrowUp className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              onClick={() => onMove(index, 1)}
              disabled={!canWrite || index === totalSlides - 1}
              title="Move down"
              aria-label="Move down"
            >
              <ArrowDown className="size-4" />
            </Button>
          </div>

          <div className="flex items-center gap-2 border-l pl-3">
            <span className="text-xs text-muted-foreground hidden sm:inline">Active</span>
            <Switch
              aria-label="Enable banner"
              checked={slide.isActive !== false}
              onCheckedChange={(checked) => onChange(index, "isActive", checked)}
              disabled={!canWrite}
            />
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onDelete(index)}
            disabled={!canWrite || totalSlides <= 1}
            title="Delete slide"
            aria-label="Delete slide"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-pressed={mobile}
          onClick={() => setMobile(!mobile)}
        >
          {mobile ? "Mobile preview" : "Desktop preview"}
        </Button>
        <span className="text-xs text-muted-foreground">
          {budget
            ? mobile
              ? "800 x 600"
              : "920 x 800"
            : mobile
              ? "880 x 400 (2.2:1)"
              : "1536 x 480 (3.2:1)"}
        </span>
      </div>
      <p className="truncate text-sm text-muted-foreground">{slide.href || "No destination"}</p>
      {slide.image?.url && (
        <div
          className={
            budget
              ? mobile
                ? "max-w-48 aspect-[4/3]"
                : "max-w-60 aspect-[1.15/1]"
              : mobile
                ? "aspect-[2.2/1] max-w-64 overflow-hidden"
                : "aspect-[3.2/1] max-w-lg overflow-hidden"
          }
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={slide.image.url}
            alt={slide.name || "Banner preview"}
            className="size-full object-cover"
          />
        </div>
      )}
      {canWrite && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Edit banner</summary>
          {/* Main Slide Content - Clean layout without extra nested boxes */}
          <div className="grid gap-6 md:grid-cols-12 items-start">
            <div className="md:col-span-6">
              <ImageUploader
                value={slide.image}
                onChange={(img) => onChange(index, "image", img)}
                maxImages={1}
                singleImage
                clean
                label={`Banner Image #${index + 1}`}
              />
            </div>

            <div className="md:col-span-6 space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Tag className="size-3.5 text-primary" />
                  Banner Name
                </label>
                <Input
                  aria-label="Banner name"
                  value={slide.name || ""}
                  onChange={(e) => onChange(index, "name", e.target.value)}
                  placeholder="e.g. Festive Offer, Hero Slide 1, Under 99 Store"
                  disabled={!canWrite}
                />
                <p className="text-[11px] text-muted-foreground">
                  Internal name identifier for this banner card.
                </p>
              </div>

              <BannerDestination
                disabled={!canWrite}
                value={slide.href}
                onChange={(value) => onChange(index, "href", value)}
              />
            </div>
          </div>
        </details>
      )}
    </div>
  );
}
