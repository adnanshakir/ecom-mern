import Link from "next/link";
import { LogOut, Package, ShieldCheck, User } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ProfileHeader({ displayName, phone, onLogout }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5">
      <div className="flex min-w-0 items-center gap-3">
        <User aria-hidden className="size-6 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <h1 className="break-words text-xl font-semibold">{displayName}</h1>
          {phone && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ShieldCheck aria-label="Verified phone" className="size-4" />
              {phone}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link href="/account/orders">
            <Package /> My orders
          </Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/account/delete">Delete account</Link>
        </Button>
        <Button variant="destructive" onClick={onLogout}>
          <LogOut /> Log out
        </Button>
      </div>
    </header>
  );
}
