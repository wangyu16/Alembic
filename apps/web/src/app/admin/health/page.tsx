import Link from "next/link";
import { backupsExpectedFromEnv, evaluateSignals, signalLabel, worst, type RawSignals, type SignalState } from "@alembic/notify";
import { requireAdmin } from "@/lib/admin";
import { checkTemplates } from "@/lib/setup-problems";

export const dynamic = "force-dynamic";

const STATE_WORDS: Record<SignalState, string> = { green: "Fine", amber: "Watch", red: "Problem" };
const BADGE: Record<SignalState, string> = { green: "badge badge-ok", amber: "badge badge-warn", red: "badge badge-danger" };

interface Episode { signal: string; opened_at: string; closed_at: string | null; open_value: string | null }

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";

/** The operator's health page (C9, monitoring-v3 §5): each signal, its value, its state, and since when it's been a problem. */
export default async function AdminHealthPage() {
  const { service } = await requireAdmin();
  if (!service) return <main className="p-6">The service key isn’t configured.</main>;
  // The template repositories, checked afresh (at most once a minute), so a fix shows here at once (G9 critic 3).
  await checkTemplates().catch(() => null);

  const [{ data: raw, error }, { data: open }, { data: recent }] = await Promise.all([
    service.rpc("monitor_signals"),
    service.from("monitor_alerts").select("signal, opened_at, closed_at, open_value").is("closed_at", null),
    service.from("monitor_alerts").select("signal, opened_at, closed_at, open_value").not("closed_at", "is", null)
      .gt("closed_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).order("opened_at", { ascending: false }).limit(20),
  ]);
  const readings = raw && !error ? evaluateSignals(raw as RawSignals, { backupsExpected: backupsExpectedFromEnv(process.env) }) : null;
  const since = new Map(((open as Episode[] | null) ?? []).map((e) => [e.signal, e.opened_at] as const));
  // Open episodes of signals that aren't a reading here (the health check itself, C9.13): shown as problems too.
  const others = ((open as Episode[] | null) ?? []).filter((e) => !readings?.some((r) => r.signal === e.signal));
  const overall = readings ? worst([...readings.map((r) => r.state), ...(others.length ? ["red" as const] : [])]) : "red";

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12">
      <header>
        <p className="text-sm"><Link href="/admin" className="link">← Admin</Link></p>
        <h1 className="mt-2 font-serif text-3xl tracking-tight text-ink">Health</h1>
        <p className="mt-1 text-muted">
          Checked every two minutes. When something turns to Problem, the operators get one email, and one more when it is fine again.
        </p>
      </header>

      {readings ? (
        <p className={overall === "red" ? "notice notice-danger" : overall === "amber" ? "notice notice-warn" : "notice notice-ok"} role="status">
          {overall === "red" ? "Something needs attention." : overall === "amber" ? "Everything works; something is worth watching." : "Everything is fine."}
        </p>
      ) : (
        <p className="notice notice-danger" role="status">The health numbers couldn’t be read from the database.</p>
      )}

      {readings ? (
        <section>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr><th scope="col">What</th><th scope="col">Now</th><th scope="col">State</th><th scope="col">Problem since</th></tr>
              </thead>
              <tbody>
                {readings.map((r) => (
                  <tr key={r.signal} data-signal={r.signal}>
                    <td>
                      <div className="text-ink">{r.label}</div>
                      <div className="text-xs text-faint">{r.rule}</div>
                    </td>
                    <td className="text-muted">{r.value}</td>
                    <td><span className={BADGE[r.state]}>{STATE_WORDS[r.state]}</span></td>
                    <td className="text-muted">{since.has(r.signal) ? when(since.get(r.signal)!) : "—"}</td>
                  </tr>
                ))}
                {others.map((e) => (
                  <tr key={e.signal} data-signal={e.signal}>
                    <td><div className="text-ink">{signalLabel(e.signal)}</div></td>
                    <td className="text-muted">{e.open_value ?? ""}</td>
                    <td><span className={BADGE.red}>{STATE_WORDS.red}</span></td>
                    <td className="text-muted">{when(e.opened_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {((recent as Episode[] | null) ?? []).length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted">Problems in the last 7 days, now fine ({(recent as Episode[]).length})</summary>
          <ul className="mt-2 divide-y divide-[var(--edge-soft)] text-sm text-muted">
            {(recent as Episode[]).map((e, i) => (
              <li key={i} className="py-1.5">
                {signalLabel(e.signal)}: {when(e.opened_at)} to {when(e.closed_at!)}{e.open_value ? ` (${e.open_value})` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <section>
        <h2 className="font-serif text-xl text-ink">When the whole site is down</h2>
        <p className="mt-1 text-sm text-muted">
          If the server’s network fails, nothing here can send an email. An uptime checker outside the server should
          open this address every few minutes and alert you when it doesn’t answer 200: <code>/api/health</code>
        </p>
      </section>
    </main>
  );
}
