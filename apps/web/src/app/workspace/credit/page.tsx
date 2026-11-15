import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TOPUP_AMOUNTS_CENTS } from "@/lib/stripe-topups";
import { LocalDate, LocalTime } from "@/lib/local-time";
import { entrySign, formatCredits as fmt, summarizeCredit, type CreditEntryRow } from "@/lib/credit-summary";
import { buyCreditAction } from "./actions";

export const dynamic = "force-dynamic";

const ENTRY: Record<string, string> = {
  grant: "Credit given to you",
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
async function allEntries(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, accountId: string): Promise<CreditEntryRow[]> {
  const out: CreditEntryRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("ledger_entries")
      .select("kind, amount, job_id")
      .eq("account_id", accountId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error("credit history unavailable");
    out.push(...((data as CreditEntryRow[] | null) ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export default async function CreditPage({ searchParams }: { searchParams: Promise<{ buy?: string }> }) {
  const { buy } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin?next=/workspace/credit");

  const { data: account } = await supabase.from("ledger_accounts").select("id, debt").eq("kind", "user").eq("user_id", user.id).maybeSingle();
  const now = new Date();
  const [{ data: lots }, { data: entries }, { data: price }, history] = await Promise.all([
    account
      ? supabase.from("credit_lots").select("credit_kind, remaining, expires_at").eq("account_id", account.id).gt("remaining", 0)
      : Promise.resolve({ data: [] as Array<{ credit_kind: string; remaining: number; expires_at: string | null }> }),
    account
      ? supabase.from("ledger_entries").select("kind, amount, created_at").eq("account_id", account.id).order("created_at", { ascending: false }).limit(20)
      : Promise.resolve({ data: [] as Array<{ kind: string; amount: number; created_at: string }> }),
    supabase.from("credit_prices").select("usd_per_credit").lte("valid_from", now.toISOString()).order("valid_from", { ascending: false }).limit(1).maybeSingle(),
    account ? allEntries(supabase, account.id) : Promise.resolve([] as CreditEntryRow[]),
  ]);
  const live = (lots ?? []).filter((l) => !l.expires_at || new Date(l.expires_at) > now);
  const granted = live.filter((l) => l.credit_kind === "granted").reduce((n, l) => n + Number(l.remaining), 0);
  const paid = live.filter((l) => l.credit_kind !== "granted").reduce((n, l) => n + Number(l.remaining), 0);
  const debt = Number(account?.debt ?? 0);
  const balance = granted + paid - debt;
  // Lots past their date that the hourly sweep hasn't recorded yet: already out of the balance.
  const pendingExpiry = (lots ?? []).filter((l) => l.expires_at && new Date(l.expires_at) <= now).reduce((n, l) => n + Number(l.remaining), 0);
  const sum = summarizeCredit(history, pendingExpiry);
  const rows: Array<{ label: string; value: number; sign: "+" | "−" | ""; always?: boolean }> = [
    { label: "Given to you by the Alembic team", value: sum.given, sign: "+", always: true },
    { label: "Bought", value: sum.bought, sign: "+" },
    { label: "Came back from a course allowance", value: sum.fromAllowances, sign: "+" },
    { label: "Moved to a course allowance", value: sum.toAllowances, sign: "−" },
    { label: "Used by the assistant", value: sum.used, sign: "−", always: true },
    { label: "Returned because a task failed", value: sum.returned, sign: "+" },
    { label: "Set aside for tasks still running", value: sum.setAside, sign: "−" },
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
        Credit pays for the course assistant. Whoever asks pays from their own credit: a request sets aside at most the
        amount its size shows, and what it doesn’t use comes back when it finishes.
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
              <button key={c} type="submit" name="cents" value={c} className="rounded border px-3 py-1.5">
                ${c / 100}{usdPerCredit ? ` · about ${fmt(c / 100 / usdPerCredit)} credits` : ""}
              </button>
            ))}
          </form>
        ) : (
          <p className="mt-2 text-sm text-muted">Buying credit isn’t available yet. Credit given by the Alembic team appears here.</p>
        )}
        {canBuy ? <p className="mt-2 text-xs text-muted">Payments go through Stripe. The price is fixed when the payment page opens. Bought credit doesn’t expire.</p> : null}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium">Recent activity</h2>
        {(entries ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nothing yet.</p>
        ) : (
          <ul className="mt-2 divide-y rounded border text-sm">
            {(entries ?? []).map((e, i) => (
              <li key={i} className="flex justify-between p-2">
                <span>{ENTRY[e.kind] ?? e.kind}</span>
                <span className="tabular-nums text-muted">
                  {entrySign(e.kind) ? `${entrySign(e.kind)} ` : ""}{fmt(Number(e.amount))} · <LocalTime at={e.created_at} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
