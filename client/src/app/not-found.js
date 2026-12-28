import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto w-full max-w-2xl space-y-4 px-6 py-20">
      <h1 className="text-3xl font-extrabold tracking-tight">Page not found</h1>
      <p className="text-muted-foreground">
        This page may have moved or the product may no longer be available.
      </p>
      <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
        <Link className="underline" href="/">
          Return to the homepage
        </Link>
        <Link className="underline" href="/category">
          Browse categories
        </Link>
      </div>
    </main>
  );
}
