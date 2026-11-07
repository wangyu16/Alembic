import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { PUSH_DEVICE_COOKIE, isPushEndpoint } from "@/lib/web-push";
import { PENDING_ADAPT_COOKIE } from "@/lib/github-connect";

/** This browser's notifications device, from the cookie the settings switch set. */
function pushDevice(request: Request): string | null {
  const m = new RegExp(`(?:^|;\\s*)${PUSH_DEVICE_COOKIE}=([^;]*)`).exec(request.headers.get("cookie") ?? "");
  if (!m) return null;
  try { const v = decodeURIComponent(m[1]!); return isPushEndpoint(v) ? v : null; } catch { return null; }
}

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  // Signing out here turns this device's notifications off (web-push-v3.md); sign-out never fails over it.
  const device = pushDevice(request);
  if (device) {
    try { await supabase.from("push_subscriptions").delete().eq("endpoint", device); } catch { /* signed out anyway */ }
  }
  await supabase.auth.signOut();
  // The public origin, not request.url (a self-hosted server sees its bind address there).
  const res = NextResponse.redirect(new URL("/", requestOrigin(request)), { status: 302 });
  if (device) res.cookies.delete(PUSH_DEVICE_COOKIE);
  // An adaptation waiting for GitHub belongs to the person signing out (audit round 3 LOW).
  res.cookies.delete(PENDING_ADAPT_COOKIE);
  return res;
}
