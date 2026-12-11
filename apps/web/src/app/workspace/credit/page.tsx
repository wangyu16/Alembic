import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TOPUP_AMOUNTS_CENTS } from "@/lib/stripe-topups";
import { LocalDate, LocalTime } from "@/lib/local-time";
import { creditActivity, entrySign, formatCredits as fmt, summarizeCredit, taskWords, type CreditEntryRow, type HeldTask } from "@/lib/credit-summary";
import { clampJobMinutes, CONVERSATION_SETTLE_SECONDS, SETTLE_AFTER_MINUTES } from "@alembic/package-ops";
import { directDb } from "@/lib/db";
import { heldTasks } from "@/lib/credit-tasks";
import { buyCreditAction } from "./actions";
import { SubmitButton } from "../submit-button";

export const dynamic = "force-dynamic";

const ENTRY: Record<string, string> = {
  grant: "Given to you by the Alembic team",
  "top-up": "Bought",
  hold: "Set aside for a task",
  capture: "Used by a task",
  overrun: "A task went over its estimate",
  release: "Returned from a task",
  refund: "Returned (a task failed)",
  reversal: "Taken back (a payment was refunded or disputed)",
  expiry: "Expired",
  "debt-paid": "Balance owed cleared",
  "transfer-in": "Returned from a course allowance",
  "transfer-out": "Moved to a course allowance",
};

/** Every entry of the account, a page at a time (the API returns at most 1,000 rows per request). */
type EntryRow = CreditEntryRow & { created_at: string };

async function allEntries(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, accountId: string): Promise<EntryRow[]> {
  const out: EntryRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("ledger_entries")
      .select("kind, amount, job_id, created_at")
      .eq("account_id", accountId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error("credit history unavailable");
    out.push(...((data as EntryRow[] | null) ?? []));
    if (!data || data.length < 1000) return out;
  }
}

/** Rows of activity shown at first, and added by each "Show older". */
const ACTIVITY_PAGE = 20;

export default async function CreditPage({ searchParams }: { searchParams: Promise<{ buy?: string; show?: string }> }) {
  const { buy, show } = await searchParams;
  const shown = Math.min(Math.max(ACTIVITY_PAGE, Math.floor(Number(show) || 0)), 5000);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin?next=/workspace/credit");

  const { data: account } = await supabase.from("ledger_accounts").select("id, debt").eq("kind", "user").eq("user_id", user.id).maybeSingle();
  const now = new Date();
  const [{ data: lots }, { data: price }, history, { data: minutesSet }] = await Promise.all([
    account
      ? supabase.from("credit_lots").select("credit_kind, remaining, expires_at").eq("account_id", account.id).gt("remaining", 0)
      : Promise.resolve({ data: [] as Array<{ credit_kind: string; remaining: number; expires_at: string | null }> }),
    supabase.from("credit_prices").select("usd_per_credit").lte("valid_from", now.toISOString()).order("valid_from", { ascending: false }).limit(1).maybeSingle(),
    account ? allEntries(supabase, account.id) : Promise.resolve([] as EntryRow[]),
    // The longest single assistant job (Admin → Credit, 0110): said beside "stop it at any time".
    supabase.rpc("max_job_minutes"),
  ]);
  const jobMinutes = clampJobMinutes(Number(minutesSet));
  const live = (lots ?? []).filter((l) => !l.expires_at || new Date(l.expires_at) > now);
  const granted = live.filter((l) => l.credit_kind === "granted").reduce((n, l) => n + Number(l.remaining), 0);
  const paid = live.filter((l) => l.credit_kind !== "granted").reduce((n, l) => n + Number(l.remaining), 0);
  const debt = Number(account?.debt ?? 0);
  const balance = granted + paid - debt;
  // Lots past their date that the hourly sweep hasn't recorded yet: already out of the balance.
  const pendingExpiry = (lots ?? []).filter((l) => l.expires_at && new Date(l.expires_at) <= now).reduce((n, l) => n + Number(l.remaining), 0);
  const sum = summarizeCredit(history, pendingExpiry);
  // A task's entries as one row (blind read 2): what it set aside, used and gave back.
  const activity = creditActivity(history);
  // Tasks still holding credit that have in fact finished (G9 critic 4): their unused part comes back a fixed time after
  // (a conversation's a minute after it ended). Read on the server: the job's ledger id isn't readable by members
  // (0072), so the person's own client could never read it (blind check 2026-12-08, §22: every task read "still running").
  // Every task row shown (§22.5: each names its course and kind, a finished conversation its end time), the running first.
  const holding = [...activity.slice(0, shown).flatMap((r) => (r.type === "task" && r.running ? [r.jobId] : [])),
    ...activity.slice(0, shown).flatMap((r) => (r.type === "task" && !r.running ? [r.jobId] : []))].slice(0, 100);
  const dbc = holding.length && account ? directDb() : null;
  const held: Map<string, HeldTask> = dbc && account ? await heldTasks(dbc, account.id, holding).catch(() => new Map<string, HeldTask>()) : new Map<string, HeldTask>();
  const settleRule = { minutes: SETTLE_AFTER_MINUTES, conversationSeconds: CONVERSATION_SETTLE_SECONDS };
  const rows: Array<{ label: string; value: number; sign: "+" | "−" | ""; always?: boolean }> = [
    { label: "Given to you by the Alembic team", value: sum.given, sign: "+", always: true },
    { label: "Bought", value: sum.bought, sign: "+" },
    { label: "Came back from a course allowance", value: sum.fromAllowances, sign: "+" },
    { label: "Moved to a course allowance", value: sum.toAllowances, sign: "−" },
    { label: "Used by the assistant", value: sum.used, sign: "−", always: true },
    { label: "Returned because a task failed", value: sum.returned, sign: "+" },
    { label: "Set aside for tasks (until each one's unused part comes back)", value: sum.setAside, sign: "−" },
    { label: "Expired", value: sum.expired, sign: "−" },
    { label: "Taken back (a payment was refunded or disputed)", value: sum.takenBack, sign: "−" },
  ];
  const soonest = live.filter((l) => l.credit_kind === "granted" && l.expires_at).map((l) => l.expires_at!).sort()[0];
  const canBuy = Boolean(process.env["STRIPE_SECRET_KEY"]) && price !== null;
  const usdPerCredit = price ? Number(price.usd_per_credit) : null;

  return (
    <main className="mx-auto max-w-2xl p-6">
      <p className="text-sm"><Link href="/workspace">← Your courses</Link></p>
      <h1 className="page-title mt-2">AI credit</h1>
      {buy === "done" ? <p className="notice notice-ok mt-3" role="status">Thank you. Your credit appears here as soon as the payment is confirmed (usually within a minute).</p> : null}
      {buy === "failed" ? <p className="mt-3 text-sm text-danger" role="alert">The payment page couldn’t be opened. Please try again.</p> : null}
      <p className="mt-4 text-4xl font-semibold" data-testid="balance">{fmt(balance)}</p>
      <p className="text-sm text-muted">
        credits available
        {soonest ? (
          <>
            {" "}· {fmt(granted)} of it is given credit, which expires from <LocalDate at={soonest} />
          </>
        ) : null}
      </p>
      <dl className="mt-4 max-w-md divide-y rounded border text-sm" data-testid="credit-summary">
        {rows.filter((r) => r.always || r.value >= 0.005).map((r) => (
          <div key={r.label} className="flex justify-between gap-4 p-2">
            <dt>{r.label}</dt>
            <dd className="tabular-nums text-muted">{r.value >= 0.005 && r.sign ? `${r.sign} ` : ""}{fmt(r.value)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 p-2 font-medium">
          <dt>Available</dt>
          <dd className="tabular-nums">{fmt(balance)}</dd>
        </div>
      </dl>
      <p className="mt-3 max-w-prose text-sm text-muted">
        Credit pays for the course assistant. Whoever asks pays from their own credit, only for what it uses: a request
        sets aside up to the amount shown before it starts, what it doesn’t use comes back when it finishes, and you can
        stop it at any time. One request runs at most {jobMinutes} minutes; one still working then is stopped, and
        what it already saved stays.
      </p>
      {debt > 0 ? (
        <p className="notice notice-warn mt-3">
          You owe {fmt(debt)} credits (a refunded payment, or a task that cost more than set aside). New AI tasks wait until it is cleared; buying credit clears it first.
        </p>
      ) : null}

      <section className="mt-8">
        <h2 className="text-lg font-medium">Buy credit</h2>
        {canBuy ? (
          <form action={buyCreditAction} className="mt-2 flex flex-wrap gap-2">
            {TOPUP_AMOUNTS_CENTS.map((c) => (
              <SubmitButton key={c} name="cents" value={String(c)} className="rounded border px-3 py-1.5" pending="Opening checkout…">
                ${c / 100}{usdPerCredit ? ` · about ${fmt(c / 100 / usdPerCredit)} credits` : ""}
              </SubmitButton>
            ))}
          </form>
        ) : (
          <p className="mt-2 text-sm text-muted">Buying credit is planned for later. For now, the Alembic team grants credit to collaborators (for example through grant support, awards or workshops), and it appears here.{" "}
            <Link href="/contact" className="link">Ask for credit</Link></p>
        )}
        {canBuy ? <p className="mt-2 text-xs text-muted">Payments go through Stripe. The price is fixed when the payment page opens. Bought credit doesn’t expire.</p> : null}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium">Recent activity</h2>
        {activity.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nothing yet.</p>
        ) : (
          <>
            <ul className="mt-2 divide-y rounded border text-sm" data-testid="credit-activity">
              {activity.slice(0, shown).map((r) =>
                r.type === "task" ? (
                  <li key={r.jobId} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 p-2">
                    <span>
                      {(() => {
                        const w = taskWords(r.running, held.get(r.jobId), now, settleRule);
                        return w.finished ? <>{w.label}, <span data-testid="task-finished">{w.state}</span></>
                          : w.state ? `${w.label}, ${w.state}`
                          : w.endedAt ? <>{w.label}, ended <LocalTime at={w.endedAt} /></> : w.label;
                      })()}
                      <span className="block text-xs text-muted">
                        {r.setAside >= 0.005 ? <>Set aside {fmt(r.setAside)} · </> : null}used {fmt(r.used)}
                        {r.running && !held.get(r.jobId)?.endedAt ? " so far" : null}
                        {r.returned >= 0.005 ? <> · {fmt(r.returned)} returned</> : null}
                        {r.refunded >= 0.005 ? <> · {fmt(r.refunded)} returned because it failed</> : null}
                      </span>
                    </span>
                    <span className="tabular-nums text-muted">
                      {r.running && held.get(r.jobId)?.endedAt
                        ? <>{fmt(Math.max(0, r.setAside - r.used))} coming back</>
                        : r.running
                        ? <>{fmt(r.net)} set aside</>
                        : <>{r.net >= 0.005 ? "− " : ""}{fmt(r.net)}</>}
                      {" · "}<LocalTime at={r.startedAt} />
                    </span>
                  </li>
                ) : (
                  <li key={`${r.kind}-${r.at}-${r.amount}`} className="flex flex-wrap justify-between gap-x-4 p-2">
                    <span>{ENTRY[r.kind] ?? r.kind}</span>
                    <span className="tabular-nums text-muted">
                      {entrySign(r.kind) ? `${entrySign(r.kind)} ` : ""}{fmt(r.amount)} · <LocalTime at={r.at} />
                    </span>
                  </li>
                ),
              )}
            </ul>
            {activity.length > shown ? (
              <p className="mt-2 text-sm">
                <Link className="link-action" href={`/workspace/credit?show=${shown + ACTIVITY_PAGE}`} scroll={false}>
                  Show older ({activity.length - shown} more)
                </Link>
              </p>
            ) : null}
            <p className="mt-2 text-xs text-muted">
              A task sets aside up to the amount shown before it starts; what it doesn’t use comes back when it finishes.
            </p>
          </>
        )}
      </section>
    </main>
  );
}
