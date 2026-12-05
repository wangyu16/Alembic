import { LocalTime } from "@/lib/local-time";
import Link from "next/link";
import type { InvocationRow } from "@alembic/research-events";
import { requireAdmin } from "@/lib/admin";
import { gatewayUsageGroups, groupsFromInvocations, summarizeUsageGroups, usageKindLabel, type UsageGroup } from "@/lib/admin-usage";
import { directDb, v3Enabled } from "@/lib/db";
import { listListedCourses } from "@/lib/listed-courses";
import { createPublicClient } from "@/lib/supabase/public";
import { formatCredits } from "@/lib/credit-summary";
import { discoveryQueueHealth } from "@/lib/discovery-flush";
import { Reports, type ReportItem } from "./admin-client";

export const dynamic = "force-dynamic";

async function count(
  service: NonNullable<Awaited<ReturnType<typeof requireAdmin>>["service"]>,
  table: string,
): Promise<number> {
  const { count } = await service.from(table).select("*", { count: "exact", head: true });
  return count ?? 0;
}

/**
 * Courses listed on Discover, counted through the same public read as
 * Discover, the feed and the sitemaps (discovery_courses under its read
 * policy, listed-courses.ts): old listings and v3 courses alike. Counting
 * portal_registrations missed every v3 course (they have no consent row,
 * 0096). Falls back to that count only where the public client is missing.
 */
async function listedOnDiscover(
  service: NonNullable<Awaited<ReturnType<typeof requireAdmin>>["service"]>,
): Promise<number | string> {
  const pub = createPublicClient();
  if (!pub) return count(service, "portal_registrations");
  try {
    return (await listListedCourses(pub, { offset: 0, limit: 1 })).total;
  } catch {
    return "—";
  }
}

export default async function AdminPage() {
  const { service } = await requireAdmin();

  if (!service) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
        <h1 className="font-serif text-3xl tracking-tight text-ink">Admin</h1>
        <p className="mt-2 text-muted">
          The admin module needs the service key. Set <code>SUPABASE_SECRET_KEY</code> in the deployment.
        </p>
      </main>
    );
  }

  const [packages, listed, events, queue] = await Promise.all([
    count(service, "packages"),
    listedOnDiscover(service),
    count(service, "research_events"),
    discoveryQueueHealth(service),
  ]);

  const { data: errorRows } = await service
    .from("research_events")
    .select("type, package_id, detail, occurred_at")
    .eq("type", "error.surfaced")
    .order("occurred_at", { ascending: false })
    .limit(15);

  // Handle lookup for the AI-usage table (user id → GitHub handle).
  const { data: profileRows } = await service
    .from("profiles")
    .select("id, github_username")
    .order("created_at", { ascending: false })
    .limit(100);
  const handleOf = new Map(
    ((profileRows as { id: string; github_username: string | null }[] | null) ?? []).map(
      (p) => [p.id, p.github_username ?? ""] as const,
    ),
  );

  const { data: reportRows } = await service
    .from("portal_reports")
    .select("id, package_id, reason, created_at")
    .eq("status", "open")
    .order("created_at", { ascending: false });
  const reports = ((reportRows as ReportItem[] | null) ?? []);

  // AI usage (M36): token aggregates only — never prompts/outputs. The old
  // assistant's calls (ai_invocations) plus, where v3 is on, every call the
  // v3 gateway forwarded (gateway_usage, the same calls the ledger charges).
  const { data: usageRows } = await service
    .from("ai_invocations")
    .select("user_id, kind, input_tokens, output_tokens");
  const groups: UsageGroup[] = groupsFromInvocations((usageRows as InvocationRow[] | null) ?? []);
  let v3UsageFailed = false;
  const db = v3Enabled() ? directDb() : null;
  if (db) {
    try {
      groups.push(...(await gatewayUsageGroups(db)));
    } catch {
      v3UsageFailed = true;
    }
  }
  const usage = summarizeUsageGroups(groups);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="font-serif text-3xl tracking-tight text-ink">Admin &amp; operations</h1>
          <p className="mt-1 text-muted">Health, AI credit, people, messages, the research export and reports.</p>
        </div>
<span className="flex gap-1">
          <Link href="/admin/messages" className="btn btn-ghost btn-sm">
            Messages →
          </Link>
          <Link href="/admin/credit" className="btn btn-ghost btn-sm">
            AI credit →
          </Link>
          <Link href="/admin/users" className="btn btn-ghost btn-sm">
            Users →
          </Link>
          <Link href="/admin/health" className="btn btn-ghost btn-sm">
            Health →
          </Link>
        </span>
      </header>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "Courses", value: packages },
          { label: "Listed on Discover", value: listed },
          { label: "Research events", value: events },
        ].map((s) => (
          <div key={s.label} className="panel p-4">
            <div className="text-2xl font-semibold text-ink">{s.value}</div>
            <div className="text-xs text-muted">{s.label}</div>
          </div>
        ))}
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink">Discover search updates</h2>
        <p className="mt-1 text-sm text-muted">
          {queue === null
            ? "Unavailable (needs migration 0030_loop_r3c_3)."
            : queue.pending === 0
              ? "Nothing waiting."
              : `${queue.pending} course${queue.pending === 1 ? "" : "s"} waiting` +
                (queue.overdue > 0 ? ` — ${queue.overdue} for over an hour (is the scheduled drain enabled?)` : "") +
                (queue.failing > 0 ? ` — ${queue.failing} failing, retried with back-off` : "") +
                "."}
        </p>
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink">Research export</h2>
        <p className="mt-1 text-sm text-muted">
          De-identified — pseudonymous participants, no GitHub identities or content.
        </p>
        <div className="mt-2 flex gap-3">
          <a href="/admin/export?format=csv" className="btn btn-ghost btn-sm">Download CSV</a>
          <a href="/admin/export?format=json" className="btn btn-ghost btn-sm">Download JSON</a>
        </div>
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink">AI usage</h2>
        <p className="mt-1 text-sm text-muted">
          {usage.totalCalls.toLocaleString("en-US")} calls · {usage.totalTokens.toLocaleString("en-US")} tokens
          ({usage.totalInputTokens.toLocaleString("en-US")} in / {usage.totalOutputTokens.toLocaleString("en-US")} out)
          {usage.totalCredits > 0 ? ` · ${formatCredits(usage.totalCredits)} credits used` : ""}.
          {v3UsageFailed ? " The new assistant’s calls couldn’t be read just now, so they are missing from these numbers." : ""}
        </p>
        {usage.totalCredits > 0 ? (
          <p className="mt-1 text-xs text-faint">
            Credits used: what the assistant’s calls cost, as counted when each call was made. People’s AI credit pages
            show the same calls as “used” (the totals can differ by a little rounding). What a task sets aside when it
            starts and gets back at the end isn’t counted here.
          </p>
        ) : null}
        <div className="mt-2 grid gap-4 sm:grid-cols-2">
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-faint">By task</div>
            <ul className="mt-1 text-sm text-muted">
              {usage.byKind.slice(0, 8).map((k) => (
                <li key={k.kind} className="flex justify-between gap-2">
                  <span className="truncate">{usageKindLabel(k.kind)}</span>
                  <span className="shrink-0 text-faint">{k.tokens.toLocaleString()} tokens{k.credits > 0 ? ` · ${formatCredits(k.credits)} credits` : ""}</span>
                </li>
              ))}
              {usage.byKind.length === 0 && <li className="text-faint">No AI usage yet.</li>}
            </ul>
          </div>
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-faint">Top participants</div>
            <ul className="mt-1 text-sm text-muted">
              {usage.byUser.slice(0, 8).map((u) => (
                <li key={u.userId ?? "try"} className="flex justify-between gap-2">
                  <span className="truncate">{u.userId === null ? "Try-mode visitors" : handleOf.get(u.userId) || u.userId.slice(0, 8)}</span>
                  <span className="shrink-0 text-faint">{u.tokens.toLocaleString()} tokens{u.credits > 0 ? ` · ${formatCredits(u.credits)} credits` : ""}</span>
                </li>
              ))}
              {usage.byUser.length === 0 && <li className="text-faint">—</li>}
            </ul>
          </div>
        </div>
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink">Recent errors</h2>
        {(errorRows as { package_id: string | null; detail: Record<string, unknown>; occurred_at: string }[] | null)?.length ? (
          <ul className="mt-2 divide-y divide-[var(--edge-soft)] text-xs text-muted">
            {(errorRows as { package_id: string | null; detail: Record<string, unknown>; occurred_at: string }[]).map((e, i) => (
              <li key={i} className="py-1.5">
                <span className="text-faint"><LocalTime at={e.occurred_at} /></span> ·{" "}
                {e.package_id ?? "—"} · {JSON.stringify(e.detail)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">No errors logged. ✓</p>
        )}
      </section>

      <section>
        <h2 className="font-serif text-xl text-ink">Reports</h2>
        <div className="mt-2"><Reports reports={reports} /></div>
      </section>
    </main>
  );
}
