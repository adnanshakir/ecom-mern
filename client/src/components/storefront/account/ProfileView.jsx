"use client";

import { useState } from "react";
import { useSelector, useDispatch } from "react-redux";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { customerSignOut } from "@/redux/slices/customerAuthSlice";
import { useCustomerProfile } from "@/hooks/storefront/useCustomerProfile";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileHeader } from "./ProfileHeader";
import { EditProfileDialog } from "./EditProfileDialog";
import { SavedAddresses } from "./SavedAddresses";

export function ProfileView() {
  const dispatch = useDispatch();
  const router = useRouter();
  const { user, authReady, status } = useSelector((state) => state.customerAuth);
  const [editing, setEditing] = useState(false);
  const { selectAddress } = useCustomerProfile();
  const displayName = user?.name || "My Account";

  return (
    <section className="mx-auto grid max-w-4xl gap-5 px-4 py-8 sm:px-6">
      {!authReady || status === "loading" ? (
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
          <ProfileHeader
            displayName={displayName}
            phone={user.phoneNumber}
            onLogout={async () => {
              selectAddress(null);
              await dispatch(customerSignOut());
              router.push("/");
            }}
          />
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
                ["Email address", user.email],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="break-words">{value || "Not added yet"}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="rounded-xl border bg-card p-5">
            <SavedAddresses key={user.id} user={user} />
          </section>
          {editing && (
            <EditProfileDialog key={user.id} user={user} onClose={() => setEditing(false)} />
          )}
        </>
      )}
    </section>
  );
}
