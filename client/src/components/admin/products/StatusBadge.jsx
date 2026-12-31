import { cn } from "@/lib/utils";

const STATUS_STYLES = {
  draft: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  active: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  archived: "bg-red-500/10 text-red-700 dark:text-red-300",
};

export function StatusBadge({ status, className }) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-xs font-medium capitalize",
        STATUS_STYLES[status] || "bg-muted text-muted-foreground",
        className
      )}
    >
      {status}
    </span>
  );
}
