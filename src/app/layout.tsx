import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { connection } from "next/server";
import { ServiceWorkerRegistration } from "@/components/providers/service-worker";
import { ToastProvider } from "@/components/ui/toast";
import { getPublicEnv, isDemoMode, PUBLIC_ENV_META } from "@/lib/env";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Diwakar Connect", template: "%s · Diwakar Connect" },
  description: "Chat, teams and calls for Diwakar Solar employees.",
  robots: { index: false, follow: false },
  applicationName: "Diwakar Connect",
  appleWebApp: { capable: true, title: "Diwakar Connect", statusBarStyle: "default" },
  icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml" }, { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" }], apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: "#F06A1A",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Render per request so runtime-only NEXT_PUBLIC_* values (e.g. Cloudflare
  // Worker variables) reach the browser via the meta tag below.
  await connection();
  const publicEnv = getPublicEnv();
  return (
    <html lang="en" className={inter.variable}>
      <head>
        {/* Public values only (URL, publishable/anon key, site URL). */}
        {publicEnv && <meta name={PUBLIC_ENV_META} content={JSON.stringify(publicEnv)} />}
        {/* Open the connection to the database API while the page's scripts are still loading. */}
        {publicEnv && !isDemoMode() && <link rel="preconnect" href={new URL(publicEnv.supabaseUrl).origin} crossOrigin="anonymous" />}
      </head>
      <body className="min-h-dvh font-sans">
        <a
          href="#main"
          className="sr-only z-[100] rounded-lg bg-white px-3 py-2 text-sm font-medium text-ink-900 shadow-pop focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
        >
          Skip to main content
        </a>
        <ToastProvider>{children}</ToastProvider>
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
