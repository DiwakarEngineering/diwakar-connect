import type { ReactNode } from "react";
import Link from "next/link";
import { BrandLockup } from "@/components/brand-mark";
import { COMPANY_NAME } from "@/lib/constants";

/** Effective date shown on the privacy policy and the account deletion page. */
export const LEGAL_UPDATED = "26 December 2026";

/**
 * Contact address for privacy and deletion requests. Set SUPPORT_EMAIL as a
 * runtime variable on the Worker; without it the pages point people to HR.
 */
export function supportEmail(): string | null {
  const v = (process.env.SUPPORT_EMAIL ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** "email privacy@… " or "contact your HR team", for use inside a sentence. */
export function ContactLine({ subject, capital = false }: { subject?: string; capital?: boolean }) {
  const email = supportEmail();
  if (!email) return <>{capital ? "Contact" : "contact"} your HR team or a Diwakar Connect administrator</>;
  const href = `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
  return (
    <>
      {capital ? "Email" : "email"}{" "}
      <a href={href} className="font-medium text-brand-700 underline underline-offset-2">
        {email}
      </a>
    </>
  );
}

/** Public, readable page layout for the privacy policy and similar documents. */
export function LegalPage({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-[#FFF9F3]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link href="/" aria-label="Diwakar Connect home">
            <BrandLockup />
          </Link>
          <nav className="flex gap-4 text-sm text-ink-600">
            <Link href="/privacy" className="hover:text-brand-700">
              Privacy
            </Link>
            <Link href="/delete-account" className="hover:text-brand-700">
              Delete account
            </Link>
          </nav>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <article className="rounded-2xl border border-line bg-white p-6 shadow-card sm:p-10">
          <h1 className="text-2xl font-semibold text-ink-900 sm:text-3xl">{title}</h1>
          <p className="mt-2 text-sm text-ink-500">Last updated {LEGAL_UPDATED}</p>
          <div className="mt-5 text-[15px] leading-relaxed text-ink-700">{intro}</div>
          <div className="legal mt-8 space-y-8 text-[15px] leading-relaxed text-ink-700">{children}</div>
        </article>
        <p className="mt-6 text-center text-xs text-ink-500">
          © {new Date().getFullYear()} {COMPANY_NAME} · Diwakar Connect
        </p>
      </main>
    </div>
  );
}

export function LegalSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-6">
      <h2 id={`${id}-title`} className="text-lg font-semibold text-ink-900">
        {title}
      </h2>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

export function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 marker:text-brand-500">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
