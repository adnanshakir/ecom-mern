import { ImageIcon } from "lucide-react";
import { useId } from "react";
import { formatPrice } from "@/lib/formatCurrency";
import { cn } from "@/lib/utils";
import { StorefrontImage } from "@/components/storefront/layout/StorefrontImage";

export function VariantSelector({ options, selectedOptions, setOption }) {
  const id = useId();

  return options.map(({ name, key, visual, choices }) => (
    <fieldset key={key} className="min-w-0">
      <legend className="mb-1.5 text-sm text-muted-foreground">
        {key === "color" ? (name.trim().toLowerCase() === "color" ? "Color" : "Colour") : name}
        {selectedOptions[key] && (
          <span className="ml-2 font-semibold text-foreground"> {selectedOptions[key]}</span>
        )}
      </legend>
      <div className={cn("flex gap-2 p-1", visual ? "overflow-x-auto" : "flex-wrap")}>
        {choices.map(({ value, image, price, maxPrice, mrp, status }, index) => (
          <label
            key={value}
            className={cn(
              "relative flex min-h-11 min-w-11 cursor-pointer flex-col justify-center rounded-lg border border-border bg-background text-sm outline-none hover:bg-muted/50 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
              visual ? "w-29 shrink-0 gap-1 p-2" : "px-3 py-1"
            )}
          >
            <input
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              type="radio"
              name={`${id}-${key}`}
              aria-label={value}
              aria-describedby={`${id}-${key}-${index}`}
              checked={selectedOptions[key] === value}
              onChange={() => setOption(key, value)}
            />
            {visual && (
              <span className="relative grid h-16 place-items-center overflow-hidden rounded-md bg-muted">
                {image ? (
                  <StorefrontImage
                    src={image}
                    alt=""
                    fill
                    sizes="108px"
                    className="object-contain"
                  />
                ) : (
                  <ImageIcon className="size-5 text-muted-foreground" aria-hidden="true" />
                )}
              </span>
            )}
            <span className="font-medium wrap-anywhere">{value}</span>
            <span id={`${id}-${key}-${index}`} className="grid text-xs tabular-nums">
              {visual && price !== null && (
                <span>
                  {formatPrice(price)}
                  {maxPrice > price && <> – {formatPrice(maxPrice)}</>}
                </span>
              )}
              {visual && mrp !== null && (
                <s className="text-muted-foreground">{formatPrice(mrp)}</s>
              )}
              {status && <span className="text-muted-foreground">{status}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  ));
}
