import { NextResponse } from "next/server";
import { THIS_BUILD } from "@/lib/app-install/update";

export const dynamic = "force-dynamic";

/**
 * Which version of Alembic the site runs (Door F, offline-v3.md "Updating the app"): an open page, or the installed
 * app, compares it with its own and offers "A new version is ready". Nothing about the person; never kept.
 */
export function GET() {
  return NextResponse.json({ build: THIS_BUILD }, { headers: { "cache-control": "no-store" } });
}
