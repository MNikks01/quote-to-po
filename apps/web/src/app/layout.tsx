import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Quote to PO", template: "%s · Quote to PO" },
  description: "Supplier quotes from email and WhatsApp, compared side by side, turned into POs with delivery follow-ups.",
};

const nav = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-4 text-sm">
            <Link href="/" className="font-semibold">
              Quote to PO
            </Link>
            <Link href="/" className={nav}>
              RFQs
            </Link>
            <Link href="/inbox" className={nav}>
              Inbox
            </Link>
            <Link href="/pos" className={nav}>
              Purchase orders
            </Link>
            <Link href="/follow-ups" className={nav}>
              Follow-ups
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
