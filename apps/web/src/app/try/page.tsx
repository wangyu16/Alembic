import type { Metadata } from "next";
import { PARTS, UNIT_WORD } from "@/lib/try/guides";
import { TryApp } from "./try-app";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Try Alembic — a sample chapter on your topic" };
export const dynamic = "force-dynamic";

export default async function TryPage() {
  // Signed in already: the last step offers the workspace, not signing in (G9 critic 2).
  let signedIn = false;
  try {
    const { data } = await (await createSupabaseServerClient()).auth.getUser();
    signedIn = Boolean(data.user);
  } catch {
    signedIn = false;
  }
  // The parts, their labels and order come from the course type's definition (via lib/try/guides).
  return <TryApp unit={UNIT_WORD} signedIn={signedIn} parts={PARTS.map((p) => ({ id: p.id, title: p.title, purpose: p.purpose }))} />;
}
