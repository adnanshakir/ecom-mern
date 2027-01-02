import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function AdminRowsSkeleton({ label = "Loading records", cards = false, count = 5 }) {
  return (
    <div
      role="status"
      className={cn("grid min-w-0 gap-2", cards && "sm:grid-cols-2 xl:grid-cols-3")}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className={cn(
            "surface grid min-w-0 gap-2 rounded-lg p-3",
            !cards && "grid-cols-[1fr_4rem_3.5rem] items-center sm:grid-cols-[2fr_1fr_1fr_4rem]"
          )}
        >
          {cards && <Skeleton className="aspect-[5/3] w-full" />}
          <Skeleton className="h-5 w-full max-w-52" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-5 w-14" />
          {!cards && <Skeleton className="hidden h-4 w-12 sm:block" />}
        </div>
      ))}
    </div>
  );
}

export function AdminEditorSkeleton() {
  return (
    <div role="status" className="grid gap-5">
      <span className="sr-only">Loading product editor</span>
      <Skeleton aria-hidden="true" className="h-7 w-52" />
      <div aria-hidden="true" className="grid gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(16rem,3fr)]">
        <div className="grid gap-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-28 w-full" />
          <AdminRowsSkeleton label="Loading variants" />
        </div>
        <div className="grid content-start gap-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    </div>
  );
}

export function AdminShellSkeleton({ label }) {
  return (
    <div role="status" className="flex min-h-screen bg-background">
      <span className="sr-only">{label}</span>
      <aside aria-hidden="true" className="hidden w-56 shrink-0 space-y-4 bg-muted/20 p-4 md:block">
        <Skeleton className="mb-7 h-9 w-28" />
        {Array.from({ length: 7 }, (_, index) => (
          <Skeleton className="h-8 w-full" key={index} />
        ))}
      </aside>
      <div aria-hidden="true" className="w-full space-y-4 p-4">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-5 w-36" />
        <AdminRowsSkeleton />
      </div>
    </div>
  );
}
