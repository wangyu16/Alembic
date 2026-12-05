"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { addNoteSource, removeSource, sourceDeps, writePointer } from "@/lib/sources";

export interface SourceActionState {
  ok?: boolean;
  error?: string;
}

async function signedIn() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "");

/** Add a link or describe a book (nothing is stored but the record and the course's copy of it). */
export async function addNoteSourceAction(_prev: SourceActionState, f: FormData): Promise<SourceActionState> {
  const { user } = await signedIn();
  if (!user) return { error: "Sign in again, then add it." };
  const sql = directDb();
  if (!sql) return { error: "Sources can't be added here yet." };
  const packageId = str(f, "packageId");
  const kind = str(f, "kind") === "link" ? "link" : "book-description";
  const out = await addNoteSource({ sql }, { packageId, actorId: user.id, kind, title: str(f, "title"), address: str(f, "address"), rightsNote: str(f, "rightsNote") });
  if (!out.ok) return { error: out.message };
  revalidatePath(`/workspace/${packageId}/sources`);
  return { ok: true };
}

/**
 * Change who may use a source (its uploader only; the database checks): shared with the course, and whether the
 * assistant may read it. Sharing needs the uploader's word that the licence allows it.
 */
export async function setSourceFlagsAction(_prev: SourceActionState, f: FormData): Promise<SourceActionState> {
  const { supabase, user } = await signedIn();
  if (!user) return { error: "Sign in again, then change it." };
  const packageId = str(f, "packageId");
  const id = str(f, "id");
  const { error } = await supabase.rpc("source_set_flags", {
    p_id: id, p_ai_allowed: f.get("aiAllowed") === "on", p_shared: f.get("shared") === "on", p_attest: f.get("attest") === "on",
  });
  if (error) {
    if (error.code === "22023") return { error: "To share it, first confirm that its licence allows sharing it with the course." };
    if (error.code === "42501") return { error: "Only the person who added this source can change it." };
    return { error: "Couldn't save that right now. Try again." };
  }
  const sql = directDb();
  if (sql) await writePointer(sql, packageId, id).catch(() => null);
  revalidatePath(`/workspace/${packageId}/sources`);
  return { ok: true };
}

/** Remove a source (its uploader, or the owner): the file itself is deleted from the store. */
export async function removeSourceAction(_prev: SourceActionState, f: FormData): Promise<SourceActionState> {
  const { user } = await signedIn();
  if (!user) return { error: "Sign in again, then remove it." };
  const packageId = str(f, "packageId");
  const sql = directDb();
  if (!sql) return { error: "Sources can't be changed here yet." };
  // A link or a book needs no store; a file does (removeSource deletes it first).
  const deps = sourceDeps() ?? { sql, store: { delete: async () => { throw new Error("no store"); } } as never };
  const out = await removeSource(deps, { packageId, actorId: user.id, sourceId: str(f, "id") });
  if (!out.ok) return { error: out.message };
  revalidatePath(`/workspace/${packageId}/sources`);
  return { ok: true };
}
