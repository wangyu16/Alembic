import { LocalDate, LocalTime } from "@/lib/local-time";
import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { ADMIN_CREDIT_MESSAGES, NEW_WORKSHOP_COOKIE } from "./messages";
import { TRY_HOLD_CREDITS } from "@/lib/try/notice";
import { cookies } from "next/headers";
import { SubmitButton } from "@/app/workspace/submit-button";
import { addToCohortAction, createCohortAction, createWorkshopAction, endGrantAction, endWorkshopAction, fundDemoAction, grantCohortAction, grantUserAction, setJobCeilingAction, setJobMinutesAction, setPriceAction, setPrivateFileMbAction } from "./actions";
import { PRIVATE_FILE_DEFAULT_MB, PRIVATE_FILE_HARD_MAX_MB } from "@alembic/package-contract";
import { DEFAULT_JOB_CEILING, DEFAULT_JOB_MINUTES, MAX_JOB_MINUTES, MIN_JOB_CREDITS, MIN_JOB_MINUTES } from "@alembic/package-ops";

export const dynamic = "force-dynamic";

const input = "input";
const btn = "btn btn-primary btn-sm";

export default async function AdminCreditPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg: code } = await searchParams;
  const msg = code && code in ADMIN_CREDIT_MESSAGES ? ADMIN_CREDIT_MESSAGES[code as keyof typeof ADMIN_CREDIT_MESSAGES] : null;
  const { service, userId } = await requireAdmin();
  if (!service) return <main className="p-6">The service key isn’t configured.</main>;
  // A code just created, shown this once (the cookie expires in two minutes).
  const fresh = code === "workshop-created" ? (await cookies()).get(NEW_WORKSHOP_COOKIE)?.value?.split("|") : undefined;
  const { data: workshops } = await service.rpc("workshop_list", { p_actor: userId });
  const [{ data: ceiling }, { data: limit }, { data: fileMb }, { data: price }, { data: cohorts }, { data: grants }, { data: problems }, { data: ledgerProblems }] = await Promise.all([
    // One ceiling for every assistant job (0109); none set: the default. A row may set only the time (0110).
    service.from("credit_settings").select("max_job_credits, valid_from").not("max_job_credits", "is", null).order("valid_from", { ascending: false }).order("version", { ascending: false }).limit(1).maybeSingle(),
    // The longest single assistant job (0110); none set: the default.
    service.from("credit_settings").select("max_job_minutes, valid_from").not("max_job_minutes", "is", null).order("valid_from", { ascending: false }).order("version", { ascending: false }).limit(1).maybeSingle(),
    // The largest private file (0111); none set: the default.
    service.from("credit_settings").select("max_private_file_mb, valid_from").not("max_private_file_mb", "is", null).order("valid_from", { ascending: false }).order("version", { ascending: false }).limit(1).maybeSingle(),
    service.from("credit_prices").select("usd_per_credit, valid_from").order("valid_from", { ascending: false }).limit(1).maybeSingle(),
    service.from("cohorts").select("id, name, created_at").order("created_at", { ascending: false }),
    service.from("credit_grants").select("id, user_id, cohort_id, amount, expires_at, ended_at, note, created_at").order("created_at", { ascending: false }).limit(100),
    service.from("stripe_problems").select("event_id, reason, at").order("at", { ascending: false }).limit(20),
    // Month-end returns the ledger couldn't finish (e.g. a course without an owner); a row goes away once it is done.
    service.from("ledger_problems").select("key, reason, at").order("at", { ascending: false }).limit(20),
  ]);
  // Try mode's budget this month (UTC months, as the ledger's): none or used up means try mode rests (G9 C1).
  const thisMonth = new Date().toISOString().slice(0, 7);
  const { data: demoAcc } = await service.from("ledger_accounts").select("id").eq("kind", "demo-budget").eq("month", `${thisMonth}-01`).maybeSingle();
  const demoLeft = demoAcc ? Number((await service.rpc("ledger_balance", { p_account: demoAcc.id as string })).data ?? 0) : null;
  const cohortName = new Map((cohorts ?? []).map((c) => [c.id as string, c.name as string]));
  // Running: not ended and not past its date. Past its date or ended: listed apart, with no End (blind read 2).
  type Grant = { id: string; user_id: string | null; cohort_id: string | null; amount: number; expires_at: string | null; ended_at: string | null; note: string | null };
  const now = new Date();
  const allGrants = (grants ?? []) as Grant[];
  const running = allGrants.filter((g) => !g.ended_at && (!g.expires_at || new Date(g.expires_at) > now));
  const over = allGrants.filter((g) => !running.includes(g));
  const ids = [...new Set(allGrants.map((g) => g.user_id).filter((x): x is string => !!x))];
  const { data: people } = ids.length ? await service.from("profiles").select("id, github_username").in("id", ids) : { data: [] };
  const login = new Map(((people ?? []) as Array<{ id: string; github_username: string | null }>).map((p) => [p.id, p.github_username]));
  const who = (g: Grant) => (g.cohort_id ? `group “${cohortName.get(g.cohort_id) ?? "?"}”` : g.user_id && login.get(g.user_id) ? login.get(g.user_id)! : "one person");

  return (
    <main className="mx-auto max-w-3xl space-y-8 p-6">
      <p className="text-sm"><Link href="/admin">← Admin</Link></p>
      <h1 className="text-2xl font-semibold">AI credit</h1>
      {msg ? <p className="rounded border p-2 text-sm" role="status">{msg}</p> : null}

      <section>
        <h2 className="text-lg font-medium">Give credit to a person</h2>
        <form action={grantUserAction} className="mt-2 flex flex-wrap items-end gap-2 text-sm">
          <input name="login" required placeholder="GitHub name" className={input} />
          <input name="amount" required type="number" min="0.01" step="0.01" placeholder="credits" className={input} />
          <label className="flex flex-col">expires (optional)<input name="expires" type="date" className={input} /></label>
          <input name="note" placeholder="note (optional)" className={input} />
          <SubmitButton className={btn} pending="Giving…">Give</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Groups (e.g. a workshop)</h2>
        <form action={createCohortAction} className="mt-2 flex gap-2 text-sm">
          <input name="name" required placeholder="group name" className={input} />
          <SubmitButton className={btn} pending="Creating…">Create group</SubmitButton>
        </form>
        {(cohorts ?? []).length > 0 ? (
          <div className="mt-3 space-y-3">
            {(cohorts ?? []).map((c) => (
              <div key={c.id as string} className="rounded border p-3 text-sm">
                <p className="font-medium">{c.name as string}</p>
                <form action={addToCohortAction} className="mt-2 flex gap-2">
                  <input type="hidden" name="cohort" value={c.id as string} />
                  <input name="login" required placeholder="GitHub name" className={input} />
                  <SubmitButton className="underline" pending="Adding…">Add member</SubmitButton>
                </form>
                <form action={grantCohortAction} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="cohort" value={c.id as string} />
                  <input name="amount" required type="number" min="0.01" step="0.01" placeholder="credits each" className={input} />
                  <label className="flex flex-col">expires (optional)<input name="expires" type="date" className={input} /></label>
                  <input name="note" placeholder="note (optional)" className={input} />
                  <SubmitButton className="underline" pending="Giving…">Give each member (now and later joiners)</SubmitButton>
                </form>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section>
        <h2 className="text-lg font-medium">Try mode’s budget</h2>
        <p className="mt-1 text-sm" data-testid="demo-budget">
          {demoLeft === null ? "This month isn’t funded: try mode is resting and visitors get the ready-made sample chapter." : demoLeft < TRY_HOLD_CREDITS ? `${demoLeft.toFixed(2)} credit left this month: below the ${TRY_HOLD_CREDITS} credit a sample chapter holds while it is written, so try mode is resting.` : `${demoLeft.toFixed(2)} credit left this month (a sample chapter holds ${TRY_HOLD_CREDITS} credit while it is written, then is charged its cost).`}
        </p>
        <p className="mt-1 text-sm text-gray-600">Each month has its own budget; what is left expires at the month’s end.</p>
        <form action={fundDemoAction} className="mt-2 flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col">Month<input name="month" type="month" required defaultValue={thisMonth} min={thisMonth} className={input} /></label>
          <label className="flex flex-col">Credit<input name="amount" type="number" min="0.01" step="0.01" required className={`${input} w-24`} /></label>
          <SubmitButton className={btn} pending="Funding…">Fund</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Workshop codes (try mode)</h2>
        <p className="mt-1 text-sm text-gray-600">People who enter a code on the try page make sample chapters paid by the code’s own credit, without the per-network limit, so a whole room can try at once.</p>
        {fresh?.[1] ? (
          <p className="mt-2 rounded border border-green-600 bg-green-50 p-2 text-sm" data-testid="new-workshop-code">
            Code for {fresh[0]}: <b className="font-mono text-base">{fresh[1]}</b>
          </p>
        ) : null}
        <form action={createWorkshopAction} className="mt-2 flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col">Workshop<input name="name" required maxLength={120} className={input} /></label>
          <label className="flex flex-col">Credit<input name="amount" type="number" min="1" step="1" required className={`${input} w-24`} /></label>
          <label className="flex flex-col">Days valid<input name="days" type="number" min="1" max="90" defaultValue="2" required className={`${input} w-20`} /></label>
          <label className="flex flex-col">Per browser per day<input name="perBrowser" type="number" min="1" max="50" defaultValue="5" required className={`${input} w-20`} /></label>
          <SubmitButton className={btn} pending="Creating…">Create code</SubmitButton>
        </form>
        <ul className="mt-3 divide-y rounded border text-sm">
          {((workshops ?? []) as Array<{ id: string; name: string; expires_at: string; ended_at: string | null; runs: number; remaining: number }>).map((w) => {
            const live = !w.ended_at && new Date(w.expires_at) > new Date();
            return (
              <li key={w.id} className="flex items-center justify-between gap-2 p-2">
                <span>{w.name} · {Number(w.runs)} {Number(w.runs) === 1 ? "run" : "runs"} · {Number(w.remaining).toFixed(2)} credit left · {live ? <>until <LocalDate at={w.expires_at} /></> : "ended"}</span>
                {live ? <form action={endWorkshopAction}><input type="hidden" name="workshop" value={w.id} /><SubmitButton className="underline" pending="Ending…">End</SubmitButton></form> : null}
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-medium">Running grants</h2>
        {running.length === 0 ? <p className="mt-2 text-sm text-gray-600">None.</p> : (
          <ul className="mt-2 divide-y rounded border text-sm">
            {running.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-2 p-2">
                <span>
                  {Number(g.amount)} credits · {who(g)}
                  {g.expires_at ? <> · until <LocalDate at={g.expires_at} /></> : ""}
                  {g.note ? ` · ${g.note}` : ""}
                </span>
                <form action={endGrantAction}>
                  <input type="hidden" name="grant" value={g.id} />
                  <SubmitButton className="text-red-700 underline" pending="Ending…">End</SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        )}
        {over.length ? (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted">Ended or expired grants ({over.length})</summary>
            <ul className="mt-2 divide-y rounded border">
              {over.map((g) => (
                <li key={g.id} className="p-2 text-muted">
                  {Number(g.amount)} credits · {who(g)}
                  {g.ended_at ? <> · ended <LocalDate at={g.ended_at} /></> : g.expires_at ? <> · expired <LocalDate at={g.expires_at} /></> : ""}
                  {g.note ? ` · ${g.note}` : ""}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <section>
        <h2 className="text-lg font-medium">Largest single assistant job</h2>
        <p className="mt-1 text-sm" data-testid="job-ceiling">
          {ceiling ? <>{Number(ceiling.max_job_credits)} credits since <LocalDate at={ceiling.valid_from as string} /></> : <>{DEFAULT_JOB_CEILING} credits (the default; never set)</>}
        </p>
        <p className="mt-1 text-sm text-gray-600">Every assistant job (a request, a ready-made task, combining updates, a conversation) sets aside at most this much, or the person’s free credit when that is lower, and is charged only what it uses. People see “You pay only for what it uses, up to N credits; you can stop it at any time.” Jobs already running keep what they set aside.</p>
        <form action={setJobCeilingAction} className="mt-2 flex gap-2 text-sm">
          <input name="credits" required type="number" min={MIN_JOB_CREDITS} max="100000" step="1" placeholder="credits" className={input} />
          <SubmitButton className={btn} pending="Setting…">Set</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Longest single assistant job</h2>
        <p className="mt-1 text-sm" data-testid="job-minutes">
          {limit ? <>{Number(limit.max_job_minutes)} minutes since <LocalDate at={limit.valid_from as string} /></> : <>{DEFAULT_JOB_MINUTES} minutes (the default; never set)</>}
        </p>
        <p className="mt-1 text-sm text-gray-600">An assistant job (a request, a ready-made task, combining updates) that is still working after this long is stopped; what it already handed in is kept. A conversation keeps its own limits (it ends after 10 quiet minutes, or 2 hours at most), never longer than this. Jobs already running keep the limit they started with.</p>
        <form action={setJobMinutesAction} className="mt-2 flex gap-2 text-sm">
          <input name="minutes" required type="number" min={MIN_JOB_MINUTES} max={MAX_JOB_MINUTES} step="1" placeholder="minutes" aria-label="Minutes" className={input} />
          <SubmitButton className={btn} pending="Setting…">Set</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Largest private file</h2>
        <p className="mt-1 text-sm" data-testid="private-file-mb">
          {fileMb ? <>{Number(fileMb.max_private_file_mb)} MB since <LocalDate at={fileMb.valid_from as string} /></> : <>{PRIVATE_FILE_DEFAULT_MB} MB (the default; never set)</>}
        </p>
        <p className="mt-1 text-sm text-gray-600">The most one file added in a course’s Private tab may be (any kind: PDF, Word, Excel, data, archives …). Kept in the course’s private repository on its owner’s GitHub, never in Alembic’s database. At most {PRIVATE_FILE_HARD_MAX_MB} MB: GitHub refuses a file over 100 MB. Files already in courses stay as they are.</p>
        <form action={setPrivateFileMbAction} className="mt-2 flex gap-2 text-sm">
          <input name="mb" required type="number" min="1" max={PRIVATE_FILE_HARD_MAX_MB} step="1" placeholder="MB" aria-label="Largest private file in MB" className={input} />
          <SubmitButton className={btn} pending="Setting…">Set</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Price</h2>
        <p className="mt-1 text-sm">{price ? <>${Number(price.usd_per_credit)} per credit since <LocalDate at={price.valid_from as string} /></> : "No price set: buying credit is off."}</p>
        <form action={setPriceAction} className="mt-2 flex gap-2 text-sm">
          <input name="usd" required type="number" min="0.0001" step="0.0001" placeholder="US$ per credit" className={input} />
          <SubmitButton className={btn} pending="Setting…">Set new price</SubmitButton>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Payments that need a look</h2>
        {(problems ?? []).length === 0 ? <p className="mt-2 text-sm text-gray-600">None.</p> : (
          <ul className="mt-2 divide-y rounded border text-sm">
            {(problems ?? []).map((p) => (
              <li key={p.event_id as string} className="p-2">{p.event_id as string} · {p.reason as string} · <LocalTime at={p.at as string} /></li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg font-medium">Course allowances that need a look</h2>
        {(ledgerProblems ?? []).length === 0 ? <p className="mt-2 text-sm text-gray-600">None.</p> : (
          <ul className="mt-2 divide-y rounded border text-sm">
            {(ledgerProblems ?? []).map((p) => (
              <li key={p.key as string} className="p-2">{p.reason as string} · <LocalTime at={p.at as string} /></li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
