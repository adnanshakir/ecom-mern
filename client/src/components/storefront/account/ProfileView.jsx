"use client";

import { useState } from "react";
import { useSelector } from "react-redux";
import Link from "next/link";
import { useCustomerLogout } from "@/hooks/storefront/useCustomerLogout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileHeader } from "./ProfileHeader";
import { EditProfileDialog } from "./EditProfileDialog";
import { VerifyAccountEmailDialog } from "./VerifyAccountEmailDialog";
import { SavedAddresses } from "./SavedAddresses";

export function ProfileView() {
  const logout = useCustomerLogout();
  const { user, authReady, status } = useSelector((state) => state.customerAuth);
  const [editing, setEditing] = useState(false);
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const displayName = user?.name || "My Account";

  return (
    <section className="mx-auto grid max-w-4xl gap-5 px-4 py-8 sm:px-6">
      {!authReady || ["loading", "signingOut"].includes(status) ? (
        <>
          <Skeleton className="h-24" />
          <Skeleton className="h-44" />
        </>
      ) : !user ? (
        <Button asChild className="w-fit">
          <Link href="/sign-in?from=/account/profile">Sign in to view your account</Link>
        </Button>
      ) : (
        <>
          <ProfileHeader displayName={displayName} phone={user.phoneNumber} onLogout={logout} />
          <section className="rounded-xl border bg-card p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Personal information</h2>
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                Edit profile
              </Button>
            </div>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              {[
                ["Full name", user.name],
                ["Mobile number", user.phoneNumber],
                ["Contact email", user.email],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="break-words">{value || "Not added yet"}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-sm">
              <div className="min-w-0">
                <p className="text-muted-foreground">Verified account email</p>
                <p className="break-words">{user.accountEmail || "Not added yet"}</p>
              </div>
              <Button type="button" variant="outline" onClick={() => setVerifyingEmail(true)}>
                {user.accountEmail ? "Change account email" : "Add account email"}
              </Button>
            </div>
          </section>
          <section className="rounded-xl border bg-card p-5">
            <SavedAddresses key={user.id} user={user} />
          </section>
          {editing && (
            <EditProfileDialog key={user.id} user={user} onClose={() => setEditing(false)} />
          )}
          {verifyingEmail && (
            <VerifyAccountEmailDialog
              key={user.id}
              hasAccountEmail={Boolean(user.accountEmail)}
              onClose={() => setVerifyingEmail(false)}
            />
          )}
        </>
      )}
    </section>
  );
}
