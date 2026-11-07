import "server-only";
/**
 * Connect GitHub for the signed-in person (the New course box and, since blind round A H1, the adapt form): find the
 * Alembic App's installation on their own account and record it, or say where to install it. Shared by the actions;
 * never a server action itself (it takes the user).
 */
import type { User } from "@supabase/supabase-js";
import { findUserInstallation } from "@alembic/github-bridge";
import { githubUserIdOf, installationOwnership } from "@/lib/github-installation-owner";
import { githubConfig } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";

export type Connected = { kind: "connected" } | { kind: "install"; url: string } | { kind: "not-yours" | "failed" | "unconfigured" };

export async function connectGithub(user: User): Promise<Connected> {
  const cfg = githubConfig();
  const admin = createServiceClient();
  if (!cfg || !admin) return { kind: "unconfigured" };
  const gh = (user.identities ?? []).find((i) => i.provider === "github");
  const login = typeof gh?.identity_data?.["user_name"] === "string" ? (gh.identity_data["user_name"] as string) : null;
  const install = `https://github.com/apps/${cfg.appSlug}/installations/new`;
  if (!login) return { kind: "install", url: install };
  let found: Awaited<ReturnType<typeof findUserInstallation>> = null;
  try {
    found = await findUserInstallation({ appId: cfg.appId, privateKey: cfg.privateKey, login });
  } catch {
    return { kind: "failed" };
  }
  if (!found) return { kind: "install", url: install };
  if (installationOwnership(found.account, githubUserIdOf(user)) !== "own") return { kind: "not-yours" };
  await admin.from("profiles").update({ github_installation_id: found.id, github_username: found.account.login }).eq("id", user.id);
  return { kind: "connected" };
}

/** The adaptation waiting while the person connects GitHub (blind round A H1): which course, and the title they typed. */
export const PENDING_ADAPT_COOKIE = "alembic-adapt";

/** The waiting adaptation, only for the person who started it (audit round 3 LOW: one browser, two people). */
export function pendingAdapt(raw: string | undefined, userId: string): { id: string; title: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { id?: unknown; title?: unknown; uid?: unknown };
    if (v.uid !== userId) return null;
    return typeof v.id === "string" && /^pkg-[a-z0-9-]{1,60}$/.test(v.id) ? { id: v.id, title: typeof v.title === "string" ? v.title.slice(0, 200) : "" } : null;
  } catch { return null; }
}
