import { Button } from "@/components/ui/button";

export function ShippingPagination({ page, onPage, hasMore }) {
  if (page === 1 && !hasMore) return null;
  return (
    <nav className="flex flex-wrap items-center gap-2" aria-label="Pagination">
      <Button size="sm" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span className="text-muted-foreground">Page {page}</span>
      <Button size="sm" variant="outline" disabled={!hasMore} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </nav>
  );
}
