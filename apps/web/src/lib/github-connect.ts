import "server-only";
/**
 * Connect GitHub for the signed-in person (the New course box, the adapt form, and the workspace page's own check):
 * find the Alembic App's installation on their own account and record it, or say where to install it. Shared by the
 * actions; never a server action itself (it takes the user).
 *
 * A teacher may have installed the App directly on GitHub, never through Alembic's install round-trip (G9 critic 2):
 * GitHub then never calls /api/github/installed, and its install page only shows the App's settings. So before
 * anyone is sent there, GitHub is asked, as the App, for the installation on the person's own account, matched by
 * their immutable GitHub id from the sign-in identity (never the login alone, never user_metadata). Found → recorded
 * here (the same record the install callback writes) and no trip to GitHub at all.
 */
import type { User } from "@supabase/supabase-js";
import { findInstallationForAccount, installationState } from "@alembic/github-bridge";
import { githubUserIdOf } from "@/lib/github-installation-owner";
import { githubConfig } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";

export type Connected =
  | { kind: "connected" }
  | { kind: "install"; url: string }
  /** The App is on their account but paused there: only they can resume it on GitHub. */
  | { kind: "paused" }
  | { kind: "not-yours" | "failed" | "unconfigured" };

/** "Not installed" answers, kept briefly so a workspace page shown again doesn't ask GitHub each time. */
const NOT_FOUND_MS = 30_000;
const notFound = new Map<string, number>();

/** Forget the kept answers (tests). */
export function forgetConnectLookups(): void {
  notFound.clear();
}

/**
 * `cached`: a page drawing itself may use a recent "not installed" answer; a press of a button always asks GitHub
 * afresh (the person may have just installed it).
 */
export async function connectGithub(user: User, opts: { cached?: boolean; now?: number } = {}): Promise<Connected> {
  const cfg = githubConfig();
  const admin = createServiceClient();
  if (!cfg || !admin) return { kind: "unconfigured" };
  const install = `https://github.com/apps/${cfg.appSlug}/installations/new`;
  const ghId = githubUserIdOf(user);
  // No GitHub sign-in identity: nothing to match an installation against (the install callback would refuse it too).
  if (!ghId) return { kind: "failed" };
  const now = opts.now ?? Date.now();
  if (opts.cached && (notFound.get(ghId) ?? 0) > now) return { kind: "install", url: install };

  // The logins to try first (cheap); the account id decides. A stale or renamed login falls through to the id.
  const gh = (user.identities ?? []).find((i) => i.provider === "github");
  const data = (gh?.identity_data ?? {}) as Record<string, unknown>;
  const { data: profile } = await admin.from("profiles").select("github_username").eq("id", user.id).maybeSingle();
  const logins = [data["user_name"], data["preferred_username"], profile?.github_username].filter((l): l is string => typeof l === "string" && l.length > 0);

  let found: Awaited<ReturnType<typeof findInstallationForAccount>>;
  try {
    found = await findInstallationForAccount({ appId: cfg.appId, privateKey: cfg.privateKey, accountId: Number(ghId), logins });
  } catch {
    return { kind: "failed" };
  }
  const i = found.installation;
  if (!i) {
    if (found.refused) console.warn("connectGithub: refused an installation of another account under the person's login");
    if (notFound.size > 5000) notFound.clear();
    notFound.set(ghId, now + NOT_FOUND_MS);
    return { kind: "install", url: install };
  }
  notFound.delete(ghId);
  if (i.suspended) return { kind: "paused" };
  // The service client: only the server records an installation (migration 0016), and only one GitHub says is theirs.
  await admin.from("profiles").update({ github_installation_id: i.id, github_username: i.account.login }).eq("id", user.id);
  return { kind: "connected" };
}

/**
 * Whether this person's GitHub is connected, for drawing the workspace: a recorded installation counts (one GitHub
 * no longer has is found when it is used); otherwise one installed directly on GitHub is found and recorded now.
 */
export async function githubConnected(user: User, recordedInstallationId: number | null | undefined): Promise<boolean> {
  if (recordedInstallationId) return true;
  return (await connectGithub(user, { cached: true })).kind === "connected";
}

/** What the workspace's "Check" found (its notice): working, paused, gone, not connected, or couldn't tell. */
export type GithubCheck = "github-ok" | "paused" | "gone" | "connect" | "check-failed" | "not-yours" | "unconfigured";

/**
 * The workspace's "Check" (G9 critic 3): the recorded installation is asked about afresh. Gone from GitHub: forgotten,
 * and a new one on the person's account is found and recorded if there is one; paused: said so. Nothing recorded:
 * looked for on the person's account, as connecting does.
 */
export async function checkGithub(user: User): Promise<GithubCheck> {
  const cfg = githubConfig();
  const admin = createServiceClient();
  if (!cfg || !admin) return "unconfigured";
  const { data: profile } = await admin.from("profiles").select("github_installation_id").eq("id", user.id).maybeSingle();
  const recorded = profile?.github_installation_id as number | null | undefined;
  if (recorded) {
    let state: Awaited<ReturnType<typeof installationState>>;
    try {
      state = await installationState({ appId: cfg.appId, privateKey: cfg.privateKey, installationId: recorded });
    } catch {
      return "check-failed";
    }
    if (state === "active") return "github-ok";
    if (state === "suspended") return "paused";
    // Gone: forgotten (as courseMaker does), then one installed since is looked for.
    await admin.from("profiles").update({ github_installation_id: null }).eq("id", user.id).eq("github_installation_id", recorded);
  }
  const c = await connectGithub(user);
  if (c.kind === "connected") return "github-ok";
  if (c.kind === "install") return recorded ? "gone" : "connect";
  if (c.kind === "failed") return "check-failed";
  return c.kind;
}

// The waiting adaptation's cookie lives in a module without "server-only", so sign-out (and its test) can clear it.
export { PENDING_ADAPT_COOKIE, pendingAdapt } from "@/lib/pending-adapt";
