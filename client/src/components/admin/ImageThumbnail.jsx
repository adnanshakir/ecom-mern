"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";

export function ImageThumbnail({ src, name, className, imageClassName }) {
  const [failed, setFailed] = useState(null);
  return (
    <span
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded bg-muted text-xs font-medium text-muted-foreground",
        className
      )}
    >
      {src && src !== failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(src)}
          className={cn("size-full object-cover", imageClassName)}
        />
      ) : (
        name?.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}
