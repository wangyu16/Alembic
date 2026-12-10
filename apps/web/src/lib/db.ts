import "server-only";
import postgres from "postgres";
import type { SqlClient } from "@alembic/package-ops";

/**
 * A direct Postgres connection for the v3 write path (service-level SQL the
 * REST API can't express: enqueueSync, doc_versions). Present only where
 * DATABASE_URL is set (the testing VM); elsewhere v3 features stay off.
 */
let sql: ReturnType<typeof postgres> | null = null;

export function directDb(): SqlClient | null {
  const url = process.env["DATABASE_URL"];
  if (!url) return null;
  sql ??= postgres(url, { ssl: "require", max: 3, idle_timeout: 30, prepare: false, onnotice: () => {} });
  const s = sql;
  return { query: async <T,>(text: string, params?: unknown[]) => ({ rows: (await s.unsafe(text, (params ?? []) as never[])) as unknown as T[] }) };
}

/** v3 courses are switched on per deployment (the testing VM sets it). */
export const v3Enabled = (): boolean => process.env["ALEMBIC_V3_COURSES"] === "1" && directDb() !== null;

/**
 * Conversations with the assistant (assistant-sessions-v3 phase 3, the panel) are switched on per deployment, like v3
 * courses: off, the assistant is the one-shot request form as before and the conversation endpoints refuse, so a
 * deployment without the sandbox's relay (phase 2) is unchanged. The testing VM sets ALEMBIC_ASSISTANT_CONVERSATIONS=1.
 */
export const assistantConversationsEnabled = (): boolean => process.env["ALEMBIC_ASSISTANT_CONVERSATIONS"] === "1" && v3Enabled();

/**
 * This semester's forms (course-map-v3 §5: announcements, schedule, assignments, office hours and links edited as forms
 * over their pages) are switched on per deployment (2026-12-10, after the live re-check found edits lost under
 * concurrency): off, those pages open in the page editor exactly as before the forms (their starters stay plain
 * Markdown in the forms' shapes, which the editor shows as text). The testing VM sets ALEMBIC_TERM_FORMS=1.
 */
export const termFormsEnabled = (): boolean => process.env["ALEMBIC_TERM_FORMS"] === "1" && v3Enabled();
