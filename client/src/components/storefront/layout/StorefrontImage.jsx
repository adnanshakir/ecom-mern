"use client";

import Image from "next/image";

function imageKitLoader({ src, width, quality }) {
  const url = new URL(src);
  url.searchParams.set("tr", `w-${width},q-${quality ?? 75}`);
  return url.href;
}

export function StorefrontImage({ src, alt, ...props }) {
  const local = src.startsWith("/") && !src.startsWith("//");
  const resizeAtSource =
    src.startsWith("https://ik.imagekit.io/") &&
    !src.includes("/tr:") &&
    !new URL(src).searchParams.has("tr");
  return (
    <Image
      {...props}
      src={src}
      alt={alt}
      unoptimized={!local && !resizeAtSource}
      loader={resizeAtSource ? imageKitLoader : undefined}
    />
  );
}
