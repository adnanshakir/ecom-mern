import { email } from "@/lib/business";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Mail } from "lucide-react";
import { publicPages } from "@/lib/seo";

const policies = [
  "/shipping-policy",
  "/return-policy",
  "/cancellation-refund-policy",
  "/privacy-policy",
  "/terms-and-conditions",
];

export function PolicyPage({ path, icon: Icon, headline, sections }) {
  const { title, description } = publicPages[path];
  return (
    <article className="mx-auto max-w-4xl px-4 py-8 sm:px-8 sm:py-12">
      <nav aria-label="Store policies" className="mb-6 flex flex-wrap gap-2 text-sm">
        {policies.map((href) => (
          <Link
            key={href}
            href={href}
            aria-current={path === href ? "page" : undefined}
            className="rounded-full border px-4 py-2 hover:underline aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
          >
            {publicPages[href].title}
          </Link>
        ))}
      </nav>
      <header className="flex items-center gap-5 rounded-3xl bg-[#ddf1eb] p-6 text-[#033936] sm:p-9">
        <div>
          <h1 className="flex items-center gap-2 text-sm font-semibold">
            <Icon className="size-5" aria-hidden />
            {title}
          </h1>
          <p className="mt-4 text-3xl font-bold tracking-tight text-balance sm:text-4xl">
            {headline}
          </p>
          <p className="mt-3 max-w-xl leading-7">{description}</p>
        </div>
        {path === "/shipping-policy" && (
          <Image
            src="/delivery-illustration.svg"
            width={360}
            height={260}
            alt=""
            className="hidden w-1/3 sm:block"
          />
        )}
      </header>
      <div className="divide-y">
        {sections.map(([Symbol, label, body]) => (
          <section key={label} className="flex gap-4 py-6 sm:px-4">
            <div className="rounded-xl bg-muted p-2 h-fit">
              <Symbol className="size-5" aria-hidden />
            </div>
            <div>
              <h2 className="text-lg font-semibold">{label}</h2>
              <p className="mt-1 leading-7 text-muted-foreground">{body}</p>
            </div>
          </section>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-muted p-5 text-sm font-medium">
        <a
          className="flex items-center gap-2 underline underline-offset-4"
          href={"mailto:" + email}
        >
          <Mail className="size-4" aria-hidden />
          {email}
        </a>
        <Link href="/account/orders" className="flex items-center gap-2 hover:underline">
          My Orders <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>
    </article>
  );
}
