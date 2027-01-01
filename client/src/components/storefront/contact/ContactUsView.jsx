import Link from "next/link";
import { Clock, Mail, MapPin, MessageCircle, Phone, ArrowUpRight } from "lucide-react";
import { company, office, hours, channels } from "@/lib/business";

const icons = [Phone, MessageCircle, Mail];
export function ContactUsView() {
  return (
    <article className="mx-auto max-w-5xl px-4 py-10 sm:px-8 sm:py-16">
      <header className="rounded-3xl bg-[#ddf1eb] p-6 text-[#033936] sm:p-10">
        <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">Contact Fibio</h1>
        <p className="mt-4 max-w-xl leading-7">
          Need help choosing a phone cover, placing a bulk order or following up on a delivery? Talk
          to our support team.
        </p>
        <p className="mt-5 flex items-center gap-2 text-sm font-semibold">
          <Clock aria-hidden className="size-5 shrink-0" />
          {hours}
        </p>
      </header>
      <div className="my-6 grid gap-3 md:grid-cols-3">
        {channels.map(([label, value, href], i) => {
          const Icon = icons[i];
          return (
            <a
              key={label}
              href={href}
              className="group rounded-2xl border p-5 transition-colors hover:bg-muted"
            >
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Icon aria-hidden className="size-5" />
                {label}
                <ArrowUpRight aria-hidden className="ml-auto size-4" />
              </span>
              <span className="mt-3 block font-semibold group-hover:underline">{value}</span>
            </a>
          );
        })}
      </div>
      <div className="grid gap-8 py-5 text-sm leading-6 sm:grid-cols-2">
        <section>
          <h2 className="mb-2 text-lg font-semibold">Order help & complaints</h2>
          <p>
            Include the order number from{" "}
            <Link className="underline" href="/account/orders">
              My Orders
            </Link>{" "}
            and a short description of the issue. Never share an OTP, PIN or card security code.
          </p>
        </section>
        <section>
          <h2 className="mb-2 flex items-center gap-2 text-lg font-semibold">
            <MapPin aria-hidden className="size-5" />
            Registered office
          </h2>
          <address className="not-italic">
            {company}
            <br />
            {office}
          </address>
          <p className="mt-2 text-muted-foreground">
            For returns, ask support for shipping instructions before sending a parcel.
          </p>
        </section>
      </div>
    </article>
  );
}
