import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { HideInStudio } from "@/components/hide-in-studio";
import { v3Enabled } from "@/lib/db";
import { getRenderTheme } from "@/lib/theme";
import { headers } from "next/headers";
import { OFFLINE_SHELL_HEADER } from "@/lib/csp";
import { OfflineGate } from "@/components/offline-gate";
import { AppHelpers } from "@/components/app-helpers";

// The site's fonts are part of the build (owner, 2026-12-03): no network fetch at build time. Files and SIL OFL
// licences are in ./fonts. They are the files Google Fonts served before (google/fonts `ofl/geist`, `ofl/geistmono`,
// `ofl/sourceserif4`, same font versions), so pages look the same. Pages name them only through the CSS variables
// (next/font/local names each family after its constant here).
// Geist and Geist Mono: the variable fonts (weights 100-900), whole character set, woff2.
// Source Serif 4: optical size fixed at 14 (as Google serves it) and weight limited to 400-600, cut to Google's
// latin + latin-ext ranges (fontTools: `varLib.instancer SourceSerif4[opsz,wght].ttf opsz=14 wght=400:600`, then
// `pyftsubset --unicodes=<latin,latin-ext,U+0300-0301,U+0303,U+0309,U+0323> --layout-features='*' --flavor=woff2`).
const geistSans = localFont({
  src: "./fonts/Geist-Variable.woff2",
  weight: "100 900",
  variable: "--font-geist-sans",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  weight: "100 900",
  variable: "--font-geist-mono",
});

// Serif display, pairing with Geist on a contrast axis; nods to the
// dark-elegant rendered theme (which uses Source Serif 4 for body).
// Two faces (400, 600) on the one variable file, as before: other weights resolve to these two.
const sourceSerif4 = localFont({
  src: [
    { path: "./fonts/SourceSerif4-Variable-latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/SourceSerif4-Variable-latin.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-serif",
  adjustFontFallback: "Times New Roman",
});

export const metadata: Metadata = {
  title: "Alembic",
  description:
    "An open educational resource ecosystem for STEM — raw course materials in, refined reusable OER out.",
  // The installed app (Door F, offline-v3.md "The installed app"): the Home Screen icon and name on an iPhone or iPad.
  // Listing `icons` here replaces Next's automatic link for app/icon.svg, so the favicon is named too: the drop as
  // SVG for browsers that take it, favicon.ico (16/32/48) for the rest.
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: { capable: true, title: "Alembic", statusBarStyle: "default" },
};

/** The installed app's title bar follows the theme chosen (the dark canvas, or the light one). */
export async function generateViewport(): Promise<Viewport> {
  const theme = await getRenderTheme();
  return { themeColor: theme === "light" ? "#fbfbfd" : "#0c0e16" };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Read the theme cookie server-side so the chosen theme is applied on first
  // paint (no flash) and matches server-rendered markdown output.
  const theme = await getRenderTheme();
  // The offline page is kept on the device: it carries nothing about the person, so no site header (Door F stage 2).
  const offlineShell = (await headers()).get(OFFLINE_SHELL_HEADER) === "1";
  return (
    <html
      lang="en"
      data-theme={theme}
      className={`${geistSans.variable} ${geistMono.variable} ${sourceSerif4.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <OfflineGate />
        <AppHelpers />
        {offlineShell ? null : (
          <HideInStudio enabled={v3Enabled()}>
            <SiteHeader />
          </HideInStudio>
        )}
        {children}
      </body>
    </html>
  );
}
