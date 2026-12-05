"use server";

import { cookies } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PUSH_DEVICE_COOKIE, isPushEndpoint, parsePushDevice } from "@/lib/web-push";

export type PushResult = { ok: true } | { ok: false; message: string };

async function signedIn() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user ? supabase : null;
}

/** Whether this device's notifications are on for the signed-in person. */
export async function pushDeviceOnAction(endpoint: string): Promise<boolean> {
  if (!isPushEndpoint(String(endpoint))) return false;
  const supabase = await signedIn();
  if (!supabase) return false;
  const { data } = await supabase.from("push_subscriptions").select("id").eq("endpoint", endpoint).maybeSingle();
  return Boolean(data);
}

/** Turn notifications on for this device. */
export async function savePushDeviceAction(device: unknown): Promise<PushResult> {
  const d = parsePushDevice(device);
  if (!d) return { ok: false, message: "This browser gave Alembic something it can't use. Please try again." };
  const supabase = await signedIn();
  if (!supabase) return { ok: false, message: "Please sign in again first." };
  const { error } = await supabase.rpc("push_subscribe", { p_endpoint: d.endpoint, p_p256dh: d.p256dh, p_auth: d.auth, p_time_zone: d.timeZone });
  if (error) {
    return { ok: false, message: error.code === "23514" ? error.message : "Couldn't turn it on. Please try again." };
  }
  // Signing out on this device turns its notifications off (see /auth/signout).
  (await cookies()).set(PUSH_DEVICE_COOKIE, d.endpoint, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86_400,
  });
  return { ok: true };
}

/** Turn notifications off for this device. */
export async function removePushDeviceAction(endpoint: string): Promise<PushResult> {
  const supabase = await signedIn();
  if (!supabase) return { ok: false, message: "Please sign in again first." };
  if (isPushEndpoint(String(endpoint))) {
    const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
    if (error) return { ok: false, message: "Couldn't turn it off. Please try again." };
  }
  (await cookies()).delete(PUSH_DEVICE_COOKIE);
  return { ok: true };
}
