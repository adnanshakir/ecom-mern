import Image from "next/image";
import { cn } from "@/lib/utils";

export function BrandLogo({ className }) {
  return (
    <Image
      src="/fibio.webp"
      alt=""
      width={80}
      height={80}
      className={cn("size-12 shrink-0 rounded-[24%] object-contain", className)}
    />
  );
}
