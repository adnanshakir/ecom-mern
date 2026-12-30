"use client";
import { useState } from "react";

export function ImageThumbnail({ src, name }) {
  const [failed, setFailed] = useState(null);
  return (
    <span className="inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded bg-muted text-xs font-medium text-muted-foreground">
      {src && src !== failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(src)}
          className="size-full object-cover"
        />
      ) : (
        name?.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}
