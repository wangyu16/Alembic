import type { Metadata } from "next";
import { headers } from "next/headers";
import { OfflineApp } from "./offline-app";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Offline · Alembic", robots: { index: false } };

/**
 * The offline page (Door F stage 2, offline-v3.md). Kept by Alembic's helper (the service worker) and shown in place
 * of a workspace page when the network fails. It holds nothing about the person or a course: everything it shows is
 * read in the browser from what this device keeps. Its script policy and nonce come with it (middleware).
 */
export default async function OfflinePage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <OfflineApp {...(nonce ? { nonce } : {})} />;
}
