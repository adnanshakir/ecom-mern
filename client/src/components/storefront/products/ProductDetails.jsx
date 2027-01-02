import { sanitizeDescription } from "@/lib/productDescription";
import { Minus, Plus } from "lucide-react";

function Detail({ label, children, expanded }) {
  return (
    <details
      open={expanded || undefined}
      className="group pt-2.5 border-t border-slate-200/80 dark:border-slate-800/80 mt-1"
    >
      <summary className="flex items-center justify-between py-1 list-none font-bold text-xs uppercase tracking-wider text-slate-800 dark:text-slate-200 hover:text-[#033936] dark:hover:text-emerald-400 cursor-pointer [&::-webkit-details-marker]:hidden">
        {label}
        <Plus aria-hidden="true" className="size-4 text-slate-500 group-open:hidden" />
        <Minus aria-hidden="true" className="hidden size-4 text-slate-500 group-open:block" />
      </summary>
      <div className="pt-2 pb-1 text-xs sm:text-sm text-muted-foreground leading-relaxed whitespace-pre-line wrap-anywhere">
        {children}
      </div>
    </details>
  );
}

export function ProductDetails({ product, expandDescription = false, preview = false }) {
  const highlights = (product.keyFeatures ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-•]\s+/, ""))
    .filter(Boolean);
  const safeDescription = sanitizeDescription(product.description || "");
  const description = (
    preview ? safeDescription.replace(/<\/?a\b[^>]*>/gi, "") : safeDescription
  ).replace(
    /<(\/?)[hH]([1-6])\b/g,
    (_, slash, level) => `<${slash}h${Math.min(Number(level) + 2, 6)}`
  );
  return (
    <>
      {description && (
        <Detail label="Description" expanded={expandDescription}>
          <div
            className="[&_h3]:text-base [&_h4]:text-sm [&_:is(h3,h4,h5,h6)]:font-bold [&_:is(h3,h4,h5,h6)]:text-foreground [&_:is(h3,h4,h5,h6)]:mt-2 [&_:is(h3,h4,h5,h6)]:mb-1 [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2 [&_strong]:font-semibold [&_strong]:text-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-primary/50 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:my-2"
            dangerouslySetInnerHTML={{ __html: description }}
          />
        </Detail>
      )}
      {highlights.length > 0 && (
        <Detail label="Key features">
          <ul className="list-disc pl-5">
            {highlights.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </Detail>
      )}
      {product.productDimensions && (
        <Detail label="Product Dimensions">{product.productDimensions}</Detail>
      )}
    </>
  );
}
