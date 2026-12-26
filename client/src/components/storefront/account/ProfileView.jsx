"use client";

import { useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import Link from "next/link";
import { useCustomerLogout } from "@/hooks/storefront/useCustomerLogout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { restoreCustomerSession } from "@/redux/slices/customerAuthSlice";
import { ProfileHeader } from "./ProfileHeader";
import { EditProfileDialog } from "./EditProfileDialog";
import { VerifyAccountEmailDialog } from "./VerifyAccountEmailDialog";
import { SavedAddresses } from "./SavedAddresses";

export function ProfileView() {
  const dispatch = useDispatch();
  const logout = useCustomerLogout();
  const { user, authReady, status } = useSelector((state) => state.customerAuth);
  const [editing, setEditing] = useState(false);
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [emailRefresh, setEmailRefresh] = useState(null);
  const displayName = user?.name || "My Account";

  async function refreshEmailSession(ownerId, email) {
    setEmailRefresh({ ownerId, email, pending: true });
    const result = await dispatch(restoreCustomerSession());
    const refreshed =
      restoreCustomerSession.fulfilled.match(result) &&
      result.payload?.id === ownerId &&
      result.payload.accountEmail?.toLowerCase() === email.toLowerCase();
    setEmailRefresh(refreshed ? null : { ownerId, email, pending: false });
  }

  return (
    <section className="mx-auto grid max-w-4xl gap-5 px-4 py-8 sm:px-6">
      {emailRefresh && !emailRefresh.pending && (!user || user.id === emailRefresh.ownerId) && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 text-sm">
          <p role="status">Email verified. Your account details could not be refreshed.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => refreshEmailSession(emailRefresh.ownerId, emailRefresh.email)}
          >
            Refresh account details
          </Button>
        </div>
      )}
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
            {user.canVerifyAccountEmail && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-sm">
                <div className="min-w-0">
                  <p className="text-muted-foreground">Verified account email</p>
                  <p className="break-words">{user.accountEmail || "Not added yet"}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={emailRefresh?.ownerId === user.id}
                  onClick={() => setVerifyingEmail(true)}
                >
                  {user.accountEmail ? "Change account email" : "Add account email"}
                </Button>
              </div>
            )}
          </section>
          <section className="rounded-xl border bg-card p-5">
            <SavedAddresses key={user.id} user={user} />
          </section>
          {editing && (
            <EditProfileDialog key={user.id} user={user} onClose={() => setEditing(false)} />
          )}
          {verifyingEmail && user.canVerifyAccountEmail && (
            <VerifyAccountEmailDialog
              key={user.id}
              hasAccountEmail={Boolean(user.accountEmail)}
              onClose={() => setVerifyingEmail(false)}
              onVerified={(email) => {
                setVerifyingEmail(false);
                void refreshEmailSession(user.id, email);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
