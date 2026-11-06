import type { Metadata } from "next";
import { Geist, Geist_Mono, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { SiteHeader } from "@/components/site-header";
import { HideInStudio } from "@/components/hide-in-studio";
import { v3Enabled } from "@/lib/db";
import { getRenderTheme } from "@/lib/theme";
import { headers } from "next/headers";
import { OFFLINE_SHELL_HEADER } from "@/lib/csp";
import { OfflineGate } from "@/components/offline-gate";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Serif display, pairing with Geist on a contrast axis; nods to the
// dark-elegant rendered theme (which uses Source Serif 4 for body).
const serif = Source_Serif_4({
  variable: "--font-serif",
  subsets: ["latin"],
  weight: ["400", "600"],
});

export const metadata: Metadata = {
  title: "Alembic",
  description:
    "An open educational resource ecosystem for STEM — raw course materials in, refined reusable OER out.",
};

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
      className={`${geistSans.variable} ${geistMono.variable} ${serif.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <OfflineGate />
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
