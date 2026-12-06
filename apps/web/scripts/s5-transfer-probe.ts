/**
 * S5 / E3 probe (TESTING ONLY): what GitHub does when a course's repositories move from one teacher's account to
 * another's (docs/specs/v3/transfer-succession-v3.md, "Probe plan"). Touches only throwaway repositories named
 * `s5-probe-…` that this script creates; refuses any other name. Never touches a course.
 *
 *   set -a; . ~/alembic-testing.env; set +a
 *   npx tsx apps/web/scripts/s5-transfer-probe.ts setup    [--from fishdream25] [--to manyu26]
 *   npx tsx apps/web/scripts/s5-transfer-probe.ts try-transfer        # B1: can the App's own token start a transfer?
 *   … the owner transfers the two repos on GitHub and accepts them as the receiver (spec "Probe plan", steps) …
 *   npx tsx apps/web/scripts/s5-transfer-probe.ts check               # B2, B3, B4 after the move
 *   npx tsx apps/web/scripts/s5-transfer-probe.ts cleanup             # deletes the two s5-probe repos
 *
 * Needs GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE (or GITHUB_APP_PRIVATE_KEY), GITHUB_TEMPLATE_OWNER,
 * GITHUB_PUBLIC_TEMPLATE, GITHUB_PRIVATE_TEMPLATE; DATABASE_URL_POOLER (the testing project) only for the webhook
 * check. Prints no secret. State (repo names, ids, installations) is kept in /tmp/s5-probe-state.json.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import {
  findUserInstallation,
  getInstallationToken,
  GitHubClient,
  installationTokenSource,
  mintAppJwt,
  type RepoCoords,
} from "@alembic/github-bridge";

const STATE = "/tmp/s5-probe-state.json";
const PREFIX = "s5-probe-";
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (n: string, d: string) => { const k = args.indexOf(`--${n}`); return k >= 0 && args[k + 1] ? args[k + 1]! : d; };

function env(n: string): string { const v = process.env[n]; if (!v) throw new Error(`${n} is not set (load ~/alembic-testing.env first)`); return v; }
const appId = () => env("GITHUB_APP_ID");
function privateKey(): string {
  const file = process.env["GITHUB_APP_PRIVATE_KEY_FILE"];
  if (file) return readFileSync(file, "utf8");
  return env("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n");
}

interface State {
  from: { login: string; installation: number };
  to: { login: string; installation: number };
  work: { name: string; id: number };
  site: { name: string; id: number; pagesUrl: string | null };
  createdAt: string;
}
const load = (): State => { if (!existsSync(STATE)) throw new Error(`no ${STATE}: run setup first`); return JSON.parse(readFileSync(STATE, "utf8")) as State; };
const guard = (name: string) => { if (!name.startsWith(PREFIX)) throw new Error(`refusing to touch ${name}: not an ${PREFIX} repository`); };

async function gh(token: string, method: string, path: string, body?: unknown, redirect: RequestRedirect = "follow") {
  const res = await fetch(`https://api.github.com${path}`, {
    method, redirect,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: unknown = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text, accepted: res.headers.get("x-accepted-github-permissions"), location: res.headers.get("location") };
}
async function asApp(method: string, path: string) {
  return gh(mintAppJwt(appId(), privateKey()), method, path);
}
/** An installation token; `repos` scopes it (as clientForCourse does). Returns the error text instead of throwing. */
async function tokenFor(installation: number, repos?: string[]): Promise<{ token: string } | { error: string }> {
  try { return { token: (await getInstallationToken({ appId: appId(), privateKey: privateKey(), installationId: installation, ...(repos ? { repositories: repos } : {}) })).token }; }
  catch (e) { return { error: `${(e as Error).message}: ${String((e as { detail?: unknown }).detail ?? "").slice(0, 200)}` }; }
}
async function installationRepoIds(installation: number): Promise<Set<number> | string> {
  const t = await tokenFor(installation); if ("error" in t) return t.error;
  const ids = new Set<number>();
  for (let page = 1; page <= 20; page++) {
    const r = await gh(t.token, "GET", `/installation/repositories?per_page=100&page=${page}`);
    if (r.status !== 200) return `HTTP ${r.status}`;
    const repos = (r.json as { repositories: Array<{ id: number }> }).repositories;
    for (const x of repos) ids.add(x.id);
    if (repos.length < 100) break;
  }
  return ids;
}
async function installationOf(login: string) {
  const i = await findUserInstallation({ appId: appId(), privateKey: privateKey(), login });
  if (!i) throw new Error(`the App is not installed on ${login}`);
  const d = (await asApp("GET", `/app/installations/${i.id}`)).json as { repository_selection?: string; permissions?: Record<string, string>; events?: string[] };
  return { id: i.id, selection: d.repository_selection, permissions: d.permissions, events: d.events };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function httpStatus(url: string): Promise<string> {
  try { const r = await fetch(url, { redirect: "manual" }); return `${r.status}${r.headers.get("location") ? ` → ${r.headers.get("location")}` : ""}`; }
  catch (e) { return `error ${(e as Error).message}`; }
}

async function setup() {
  const fromLogin = flag("from", "fishdream25"), toLogin = flag("to", "manyu26");
  if (existsSync(STATE)) throw new Error(`${STATE} exists: run cleanup first (or delete it if the repos are gone)`);
  const app = (await asApp("GET", "/app")).json as { slug?: string; events?: string[] };
  console.log(`App ${app.slug}: webhook events subscribed: ${(app.events ?? []).join(", ") || "(none)"}`);
  const from = await installationOf(fromLogin), to = await installationOf(toLogin);
  for (const [l, i] of [[fromLogin, from], [toLogin, to]] as const) console.log(`${l}: installation ${i.id}, repository access "${i.selection}", administration=${i.permissions?.["administration"]}, pages=${i.permissions?.["pages"]}`);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const workName = `${PREFIX}${stamp}-work`, siteName = `${PREFIX}${stamp}-site`;
  const client = new GitHubClient(installationTokenSource({ appId: appId(), privateKey: privateKey(), installationId: from.id }));
  await client.generateFromTemplate({ templateOwner: env("GITHUB_TEMPLATE_OWNER"), templateRepo: env("GITHUB_PRIVATE_TEMPLATE"), owner: fromLogin, name: workName, private: true, description: "S5 transfer probe (throwaway)" });
  await client.generateFromTemplate({ templateOwner: env("GITHUB_TEMPLATE_OWNER"), templateRepo: env("GITHUB_PUBLIC_TEMPLATE"), owner: fromLogin, name: siteName, private: false, description: "S5 transfer probe (throwaway)" });
  const site: RepoCoords = { owner: fromLogin, repo: siteName };
  for (let i = 0; i < 30; i++) { try { await client.getBranchHead(site); break; } catch { await sleep(2000); } }
  const branch = await client.getDefaultBranch(site);
  const pages = await client.enablePages(site, branch);
  const t = await tokenFor(from.id, [workName, siteName]); if ("error" in t) throw new Error(t.error);
  const id = async (n: string) => ((await gh(t.token, "GET", `/repos/${fromLogin}/${n}`)).json as { id: number }).id;
  const state: State = {
    from: { login: fromLogin, installation: from.id }, to: { login: toLogin, installation: to.id },
    work: { name: workName, id: await id(workName) }, site: { name: siteName, id: await id(siteName), pagesUrl: pages.url },
    createdAt: new Date().toISOString(),
  };
  writeFileSync(STATE, JSON.stringify(state, null, 2));
  console.log(`made https://github.com/${fromLogin}/${workName} (private) and https://github.com/${fromLogin}/${siteName} (public, Pages ${pages.url})`);
  console.log("wait ~2 minutes for the Pages site to build, then run try-transfer.");
}

async function tryTransfer() {
  const s = load(); guard(s.site.name);
  console.log(`Pages before the move: ${s.site.pagesUrl} → ${s.site.pagesUrl ? await httpStatus(s.site.pagesUrl) : "-"}`);
  const t = await tokenFor(s.from.installation, [s.site.name]); if ("error" in t) throw new Error(t.error);
  const r = await gh(t.token, "POST", `/repos/${s.from.login}/${s.site.name}/transfer`, { new_owner: s.to.login });
  console.log(`B1 transfer with the App's installation token: HTTP ${r.status}; x-accepted-github-permissions: ${r.accepted ?? "-"}`);
  console.log(`   ${r.text.slice(0, 300)}`);
  if (r.status === 202) console.log("   → the App CAN start a transfer. Only the receiver's acceptance remains for the site repo (spec step B-2b).");
  else console.log("   → the App cannot start a transfer; the owner starts both on GitHub (spec step B-2a).");
}

async function check() {
  const s = load(); guard(s.work.name); guard(s.site.name);
  const names = [s.work.name, s.site.name];
  // B2: which installation reaches each repository now
  for (const [who, inst] of [["giver", s.from.installation], ["receiver", s.to.installation]] as const) {
    const ids = await installationRepoIds(inst);
    if (typeof ids === "string") { console.log(`B2 ${who} installation ${inst}: could not list (${ids})`); continue; }
    console.log(`B2 ${who} installation ${inst} lists: work=${ids.has(s.work.id)} site=${ids.has(s.site.id)}`);
  }
  const fromScoped = await tokenFor(s.from.installation, names);
  console.log(`B2 giver token scoped to the two repos: ${"error" in fromScoped ? `refused (${fromScoped.error})` : "minted (repos still reachable through the giver!)"}`);
  const toScoped = await tokenFor(s.to.installation, names);
  console.log(`B2 receiver token scoped to the two repos: ${"error" in toScoped ? `refused (${toScoped.error})` : "minted"}`);
  if ("error" in toScoped) { console.log("   → the move is not finished (or the receiver's App needs the repos added). Stop here."); return; }
  const tok = toScoped.token;
  for (const n of names) {
    const r = await gh(tok, "GET", `/repos/${s.to.login}/${n}`);
    const j = r.json as { id?: number; full_name?: string; owner?: { login?: string } } | null;
    console.log(`B2 ${n}: HTTP ${r.status}, id ${j?.id} (same as before: ${j?.id === (n === s.work.name ? s.work.id : s.site.id)}), owner ${j?.owner?.login}`);
    const old = await gh(tok, "GET", `/repos/${s.from.login}/${n}`, undefined, "manual");
    console.log(`   old address ${s.from.login}/${n} through the API: HTTP ${old.status}${old.location ? ` → ${old.location}` : ""}`);
    const c = await gh(tok, "GET", `/repos/${s.to.login}/${n}/collaborators`);
    console.log(`   collaborators: HTTP ${c.status} ${c.status === 200 ? (c.json as Array<{ login: string; role_name?: string }>).map((x) => `${x.login}(${x.role_name})`).join(", ") : c.text.slice(0, 120)}`);
  }
  // B3: GitHub Pages after the move
  const p = await gh(tok, "GET", `/repos/${s.to.login}/${s.site.name}/pages`);
  const pj = p.json as { html_url?: string; status?: string; build_type?: string; source?: unknown } | null;
  console.log(`B3 Pages settings on the moved site repo: HTTP ${p.status} url=${pj?.html_url} status=${pj?.status} build_type=${pj?.build_type} source=${JSON.stringify(pj?.source)}`);
  const b = await gh(tok, "GET", `/repos/${s.to.login}/${s.site.name}/pages/builds/latest`);
  const bj = b.json as { status?: string; created_at?: string } | null;
  console.log(`B3 latest Pages build: HTTP ${b.status} ${bj?.status} at ${bj?.created_at} (moved at about the acceptance time)`);
  console.log(`B3 old site address ${s.site.pagesUrl}: ${s.site.pagesUrl ? await httpStatus(s.site.pagesUrl) : "-"}`);
  if (pj?.html_url) console.log(`B3 new site address ${pj.html_url}: ${await httpStatus(pj.html_url)}`);
  // B4: a push after the move, then what the webhook recorded
  const client = new GitHubClient(tok);
  const pushed = await client.createCommitOnBranch({ coords: { owner: s.to.login, repo: s.work.name }, message: "S5 probe: a change after the move", files: [{ path: "s5-probe.txt", content: `moved ${new Date().toISOString()}\n` }] });
  console.log(`B4 pushed ${pushed.commitSha.slice(0, 7)} to ${s.to.login}/${s.work.name} through the receiver's installation`);
  const url = process.env["DATABASE_URL_POOLER"] ?? "";
  if (!url.includes("whbhiqnzknxnaxlulqga")) { console.log("B4 DATABASE_URL_POOLER is not the testing project: skipping the webhook check"); return; }
  await sleep(20_000);
  const sql = postgres(url, { ssl: "require", max: 1, prepare: false, onnotice: () => {} });
  try {
    const rows = await sql`select event, installation_id, repo_id, repo_full_name, ref, received_at from public.github_events
                            where repo_full_name ilike ${"%/" + PREFIX + "%"} or repo_id in (${s.work.id}, ${s.site.id})
                            order by received_at desc limit 20`;
    console.log(`B4 webhook deliveries recorded for the probe repos (${rows.length}):`);
    for (const r of rows) console.log(`   ${r.received_at} ${r.event} inst=${r.installation_id} repo_id=${r.repo_id} ${r.repo_full_name} ${r.ref ?? ""}`);
  } finally { await sql.end(); }
}

async function cleanup() {
  const s = load();
  for (const n of [s.work.name, s.site.name]) {
    guard(n);
    let done = false;
    for (const [login, inst] of [[s.to.login, s.to.installation], [s.from.login, s.from.installation]] as const) {
      const t = await tokenFor(inst, [n]); if ("error" in t) continue;
      const r = await gh(t.token, "DELETE", `/repos/${login}/${n}`);
      if (r.status === 204) { console.log(`deleted ${login}/${n}`); done = true; break; }
    }
    if (!done) console.log(`could not delete ${n}: delete it by hand on GitHub (Settings → Danger zone)`);
  }
  renameSync(STATE, `${STATE}.done`);
}

const run: Record<string, () => Promise<void>> = { setup, "try-transfer": tryTransfer, check, cleanup };
const f = cmd ? run[cmd] : undefined;
if (!f) { console.error("usage: s5-transfer-probe.ts setup|try-transfer|check|cleanup"); process.exit(2); }
f().catch((e: unknown) => { console.error(`failed: ${(e as Error).message}`); process.exit(1); });
