/**
 * The production guard (ops/production/guard.sh) and every production script's dry run, run for real in bash against
 * throwaway env files in a temp folder: no VM, no database, no network is touched (a dry run stops before building or
 * connecting). The guard file is copied with a made-up PRODUCTION_REF, as the owner will fill it in.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";

const REPO = resolve(__dirname, "../../..");
const REF = "abcdefghijklmnopqrst";
const TESTING_REF = "whbhiqnzknxnaxlulqga";
const SCRIPTS = ["apps/web/scripts/deploy-production.sh", "apps/worker/scripts/deploy-production.sh", "apps/gateway/scripts/deploy-production.sh",
  "apps/fetch-proxy/scripts/deploy-production.sh", "apps/backup/scripts/deploy-production.sh", "apps/backup/scripts/restore-drill.sh",
  "apps/backup/scripts/keep-now.sh", "ops/production/bootstrap-vm.sh"];
const TESTING_APPS = ["web", "worker", "gateway", "fetch-proxy"];
/** Extra arguments a script's dry run needs. */
const DRY_ARGS: Record<string, string[]> = { "apps/backup/scripts/keep-now.sh": ["--name", "old-production-final-2026-12-01"] };

/** An unsigned JWT with these claims (the guard only reads the payload). */
const jwt = (claims: Record<string, unknown>) =>
  [{ alg: "HS256", typ: "JWT" }, claims].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".") + ".c2ln";

// Each case runs bash (and ssh -G, node) for real: a few of them in one test take more than vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let recipient: string;

/** A good production env file; `over` replaces or removes (null) lines. */
function envText(over: Record<string, string | null> = {}): string {
  const base: Record<string, string> = {
    SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ iss: "supabase", ref: REF, role: "anon" }),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: "BPublicVapidKeyForTheBrowser",
    NEXT_PUBLIC_APP_URL: "https://alembic.orz.how",
    ALEMBIC_V3_COURSES: "1",
    ALEMBIC_CSP: "enforce",
    TRY_GATEWAY_URL: "http://gateway:4100",
    APP_URL: "https://alembic.orz.how",
    DATABASE_URL_POOLER: `postgresql://postgres.${REF}:sekrit-2@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    FETCH_PROXY_DATABASE_URL: `postgresql://alembic_fetch_proxy.${REF}:sekrit-3@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    BACKUP_DATABASE_URL: `postgresql://postgres.${REF}:sekrit-2@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    BACKUP_AGE_RECIPIENT: recipient,
    BACKUP_R2_ACCOUNT_ID: "acct123",
    BACKUP_S3_BUCKET: "alembic-backups",
    BACKUP_S3_ACCESS_KEY_ID: "backup-key-id",
    BACKUP_S3_SECRET_ACCESS_KEY: "sekrit-4",
    R2_ACCOUNT_ID: "acct123",
    R2_BUCKET: "alembic-sources",
    R2_ACCESS_KEY_ID: "sources-key-id",
    R2_SECRET_ACCESS_KEY: "sekrit-9",
    SUPABASE_SECRET_KEY: "sekrit-5",
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "alembic-publisher",
    GITHUB_TEMPLATE_OWNER: "orz-oer",
    GITHUB_PUBLIC_TEMPLATE: "tpl-public",
    GITHUB_PRIVATE_TEMPLATE: "tpl-private",
    ACTION_LINK_SECRET: "sekrit-6",
    RESEND_API_KEY: "sekrit-7",
    EMAIL_FROM: "alembic@orz.how",
    ANTHROPIC_API_KEY: "sekrit-8",
    CLOUDFLARE_TUNNEL_TOKEN: "eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoic2Vrcml0In0sekrit10",
    VM_HOST: "203.0.113.7",
    VM_USER: "ubuntu",
  };
  const merged: Record<string, string | null> = { ...base, ...over };
  return Object.entries(merged).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
}

/** Every migration version in the repo (the first four digits of each file), in order. */
const allVersions = () => [...new Set(readdirSync(join(REPO, "supabase/migrations")).filter((f) => /^\d{4}_.*\.sql$/.test(f)).map((f) => f.slice(0, 4)))].sort();

let n = 0;
/** Run one script's dry run (or a snippet with the guard) against an env file; returns { code, out }. */
function run(script: string, env: string, extra: { mode?: number; args?: string[]; vars?: Record<string, string> } = {}) {
  const file = join(root, `env-${++n}`);
  writeFileSync(file, env);
  chmodSync(file, extra.mode ?? 0o600);
  try {
    const out = execFileSync("bash", [join(root, script), ...(extra.args ?? ["--dry-run", ...(DRY_ARGS[script] ?? [])])], {
      env: { PATH: process.env["PATH"] ?? "", HOME: root, ALEMBIC_PRODUCTION_ENV: file, ALEMBIC_TESTING_ENV: join(root, "testing.env"),
        ALEMBIC_SSH_CONFIG: join(root, "ssh_config"), ALEMBIC_MIGRATIONS_RECORDED: join(root, "recorded"), ...extra.vars },
      encoding: "utf8", stdio: "pipe",
    });
    return { code: 0, out };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { code: x.status ?? 1, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
}

/** Source a guard file and run production_guard; its output (a refusal exits the shell). */
function sourced(guard: string, vars: Record<string, string>): string {
  try {
    return execFileSync("bash", ["-c", `. '${guard}'; production_guard; echo passed`], { encoding: "utf8", stdio: "pipe", env: { PATH: process.env["PATH"] ?? "", HOME: root, ...vars } });
  } catch (e) {
    return String((e as { stderr?: string }).stderr);
  }
}

beforeAll(async () => {
  recipient = await identityToRecipient(await generateIdentity());
  root = mkdtempSync(join(tmpdir(), "alembic-prod-guard-"));
  for (const s of [...SCRIPTS, "ops/production/guard.sh", "ops/testing/guard.sh", "ops/check-migrations.ts", ...TESTING_APPS.map((a) => `apps/${a}/scripts/deploy-testing.sh`)]) {
    mkdirSync(dirname(join(root, s)), { recursive: true });
    copyFileSync(join(REPO, s), join(root, s));
  }
  const guard = readFileSync(join(root, "ops/production/guard.sh"), "utf8");
  writeFileSync(join(root, "ops/production/guard.sh"), guard.replace(/^PRODUCTION_REF="[a-z]*"$/m, `PRODUCTION_REF="${REF}"`));
  // The migration check (migration_guard): the real checker and migrations; the recorded versions from a fixture file
  // (ALEMBIC_MIGRATIONS_RECORDED, tests only), every version recorded unless a test says otherwise.
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  symlinkSync(join(REPO, "apps/backup/src"), join(root, "apps/backup/src"));
  mkdirSync(join(root, "supabase"), { recursive: true });
  symlinkSync(join(REPO, "supabase/migrations"), join(root, "supabase/migrations"));
  writeFileSync(join(root, "recorded"), allVersions().join("\n") + "\n");
  writeFileSync(join(root, "alembic-production-app.pem"), "-----BEGIN RSA PRIVATE KEY-----\nsekrit-PEM\n-----END RSA PRIVATE KEY-----\n");
  writeFileSync(join(root, "testing.env"), [`SUPABASE_URL=https://${TESTING_REF}.supabase.co`, `VM_HOST="198.51.100.4"`, "R2_BUCKET=alembic-testing",
    "R2_ACCESS_KEY_ID=testing-r2-key-id", "R2_SECRET_ACCESS_KEY='testing-r2-secret'", "INSTABOX_API_KEY=ib_testing", "INSTABOX_SANDBOX_ID=sbx-testing",
    "GITHUB_APP_ID=999", "export RESEND_API_KEY=re_testing", 'SUPABASE_SECRET_KEY="sb_secret_testing"', ""].join("\n"));
  // An ssh config where an innocent-looking alias is the testing machine (ssh -G resolves it).
  writeFileSync(join(root, "ssh_config"), "Host prod-box\n  HostName 198.51.100.4\nHost real-prod\n  HostName 203.0.113.7\n");
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe("[S6] production guard: what it refuses", () => {
  const gw = "apps/gateway/scripts/deploy-production.sh";

  it("the guard in the repo names one production project (20 letters, never testing's); an unfilled guard refuses every production script", () => {
    const ref = /^PRODUCTION_REF="([a-z]*)"$/m.exec(readFileSync(join(REPO, "ops/production/guard.sh"), "utf8"))?.[1];
    expect(ref).toMatch(/^[a-z]{20}$/);
    expect(ref).not.toBe("whbhiqnzknxnaxlulqga");
    const root = mkdtempSync(join(tmpdir(), "guard-unfilled-"));
    mkdirSync(join(root, "ops/production"), { recursive: true });
    writeFileSync(join(root, "ops/production/guard.sh"), readFileSync(join(REPO, "ops/production/guard.sh"), "utf8").replace(/^PRODUCTION_REF="[a-z]*"$/m, 'PRODUCTION_REF=""'));
    expect(sourced(join(root, "ops/production/guard.sh"), {})).toMatch(/refusing: PRODUCTION_REF is not filled in/);
  });

  it("refuses PRODUCTION_REF set to the testing project", () => {
    const g = readFileSync(join(root, "ops/production/guard.sh"), "utf8");
    const alt = join(root, "guard-testing-ref.sh");
    writeFileSync(alt, g.replace(`PRODUCTION_REF="${REF}"`, `PRODUCTION_REF="${TESTING_REF}"`));
    const file = join(root, "env-t"); writeFileSync(file, envText()); chmodSync(file, 0o600);
    expect(sourced(alt, { ALEMBIC_PRODUCTION_ENV: file })).toMatch(/PRODUCTION_REF is the testing project/);
  });

  it("refuses a missing env file", () => {
    const r = (() => { try { execFileSync("bash", [join(root, gw), "--dry-run"], { env: { PATH: process.env["PATH"] ?? "", HOME: root, ALEMBIC_PRODUCTION_ENV: join(root, "nope.env") }, stdio: "pipe" }); return ""; } catch (e) { return String((e as { stderr?: Buffer }).stderr); } })();
    expect(r).toMatch(/refusing: .*nope\.env not found/);
  });

  const refusals: Array<[string, string, Record<string, string | null>, RegExp]> = [
    ["the testing ref anywhere in the file (even a comment)", "", { "# old": `https://${TESTING_REF}.supabase.co` }, /mentions the testing project/],
    ["the testing site anywhere in the file", "", { APP_URL: "https://alembic-test.orz.how" }, /mentions the testing site/],
    ["SUPABASE_URL of another project", "", { SUPABASE_URL: "https://zyxwvutsrqponmlkjihg.supabase.co" }, /SUPABASE_URL is not/],
    ["SUPABASE_URL that only contains the ref", "", { SUPABASE_URL: `https://evil.example/${REF}.supabase.co` }, /SUPABASE_URL is not/],
    ["NEXT_PUBLIC_SUPABASE_URL of another project", "", { NEXT_PUBLIC_SUPABASE_URL: "https://zyxwvutsrqponmlkjihg.supabase.co" }, /NEXT_PUBLIC_SUPABASE_URL is not/],
    ["no SUPABASE_URL", "", { SUPABASE_URL: null }, /SUPABASE_URL is not/],
    ["no DATABASE_URL_POOLER", "", { DATABASE_URL_POOLER: null }, /DATABASE_URL_POOLER is not set/],
    ["a database address of another project", "", { DATABASE_URL_POOLER: "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler:5432/postgres" }, /DATABASE_URL_POOLER is not the production/],
    ["a backup address of another project", "", { BACKUP_DATABASE_URL: "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler:5432/postgres" }, /BACKUP_DATABASE_URL is not the production/],
    ["no VM_HOST", "", { VM_HOST: null }, /VM_HOST and VM_USER/],
    ["the testing VM's host (from the testing env file's VM_HOST line)", "", { VM_HOST: "198.51.100.4" }, /VM_HOST is the testing VM/],
    ["the testing SSH key", "", { PROD_SSH_KEY: "$HOME/.ssh/alembic_testing_ed25519" }, /PROD_SSH_KEY is the testing key/],
    ["an http app address", "", { NEXT_PUBLIC_APP_URL: "http://alembic.orz.how" }, /NEXT_PUBLIC_APP_URL is not an https/],
    // M1: the env file may not set the guard's own variables (nor define anything but NAME=value lines).
    ["an env file that turns a dry run into a real run (DRY_RUN)", "", { DRY_RUN: "0" }, /sets DRY_RUN, which only the guard sets/],
    ["an env file that moves the testing comparison away (ALEMBIC_TESTING_ENV)", "", { ALEMBIC_TESTING_ENV: "/dev/null", VM_HOST: "198.51.100.4" }, /sets ALEMBIC_TESTING_ENV/],
    ["an env file that sets TESTING_SSH_KEY", "", { TESTING_SSH_KEY: "/nowhere", PROD_SSH_KEY: "$HOME/.ssh/alembic_testing_ed25519" }, /sets TESTING_SSH_KEY/],
    ["an env file that sets TESTING_REF", "", { TESTING_REF: "zyxwvutsrqponmlkjihg" }, /sets TESTING_REF/],
    ["an env file that sets PRODUCTION_REF", "", { "export PRODUCTION_REF": REF }, /sets PRODUCTION_REF/],
    ["an env file that sets TESTING_HOST_NAME", "", { TESTING_HOST_NAME: "elsewhere.example" }, /sets TESTING_HOST_NAME/],
    ["an env file that redefines a guard function", "", { "refuse() { :; }\n#": "x" }, /line \d+ is not NAME=value/],
    ["an unquoted value with < > (a shell syntax error)", "", { EMAIL_FROM: "Alembic <alembic@orz.how>" }, /not valid shell/],
    ["the transaction pooler (6543) for the services", "", { DATABASE_URL_POOLER: `postgresql://postgres.${REF}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres` }, /DATABASE_URL_POOLER uses the transaction pooler/],
    // M2: never testing's buckets, keys or machines (compared with those lines of the testing env file).
    ["testing's sources bucket", "", { R2_BUCKET: "alembic-testing" }, /R2_BUCKET is testing's value/],
    ["testing's R2 token", "", { R2_ACCESS_KEY_ID: "testing-r2-key-id" }, /R2_ACCESS_KEY_ID is testing's value/],
    ["testing's R2 secret (quoted there)", "", { R2_SECRET_ACCESS_KEY: "testing-r2-secret" }, /R2_SECRET_ACCESS_KEY is testing's value/],
    ["testing's instabox key", "", { INSTABOX_API_KEY: "ib_testing" }, /INSTABOX_API_KEY is testing's value/],
    ["testing's instabox machine", "", { INSTABOX_SANDBOX_ID: "sbx-testing" }, /INSTABOX_SANDBOX_ID is testing's value/],
    ["testing's GitHub App", "", { GITHUB_APP_ID: "999" }, /GITHUB_APP_ID is testing's value/],
    ["testing's Resend key (export form there)", "", { RESEND_API_KEY: "re_testing" }, /RESEND_API_KEY is testing's value/],
    ["testing's Supabase secret key", "", { SUPABASE_SECRET_KEY: "sb_secret_testing" }, /SUPABASE_SECRET_KEY is testing's value/],
    ["the backups in testing's sources bucket", "", { BACKUP_S3_BUCKET: "alembic-testing" }, /BACKUP_S3_BUCKET is testing's R2_BUCKET/],
    // L1: an ssh alias that resolves to the testing machine.
    ["an ssh alias for the testing VM", "", { VM_HOST: "prod-box" }, /VM_HOST is the testing VM/],
    // L7: the ref must be in the address's user or host, not anywhere.
    ["the production ref only in the password", "", { DATABASE_URL_POOLER: `postgresql://postgres.zyxwvutsrqponmlkjihg:${REF}@pooler:5432/postgres` }, /DATABASE_URL_POOLER is not the production/],
    ["the production ref only as the database name", "", { BACKUP_DATABASE_URL: `postgresql://postgres:pw@pooler.example:5432/${REF}` }, /BACKUP_DATABASE_URL is not the production/],
    ["user and host naming different projects", "", { DATABASE_URL: `postgresql://postgres.${REF}:pw@db.zyxwvutsrqponmlkjihg.supabase.co:5432/postgres` }, /DATABASE_URL is not the production/],
    ["another postgres address in the file of another project", "", { OLD_DB: "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler:5432/postgres" }, /OLD_DB is not the production/],
  ];
  for (const [what, , over, msg] of refusals) {
    it(`refuses ${what}`, () => {
      const r = run(gw, envText(over));
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(msg);
      expect(r.out).not.toMatch(/would:/);
    });
  }

  it("accepts the direct host form (db.<ref>.supabase.co) and a production alias in the ssh config", () => {
    const r = run(gw, envText({ DATABASE_URL: `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres`, VM_HOST: "real-prod" }));
    expect(r.code, r.out).toBe(0);
  });

  it("the guard's variables and functions are read-only once it is sourced", () => {
    const out = (() => { try { return execFileSync("bash", ["-c", `. '${join(root, "ops/production/guard.sh")}'; DRY_RUN=0 2>&1; echo "dry=$DRY_RUN"; refuse() { :; } 2>&1; echo after`], { encoding: "utf8", stdio: "pipe", env: { PATH: process.env["PATH"] ?? "", HOME: root, DRY_RUN: "1" } }); } catch (e) { return String((e as { stdout?: string }).stdout) + String((e as { stderr?: string }).stderr); } })();
    expect(out).toMatch(/readonly/);
    expect(out).not.toMatch(/dry=0/);
  });

  it("refuses an env file others can read", () => {
    const r = run(gw, envText(), { mode: 0o644 });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/readable by others \(mode 644\)/);
  });

  it("outside a dry run, refuses when the production SSH key is missing", () => {
    const r = run(gw, envText(), { args: [] });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/PROD_SSH_KEY .* not found/);
  });

  it("the VM-side guard: runs only where ~/alembic-production/.production-ref names this project", () => {
    const vmHome = join(root, "vm-home");
    mkdirSync(join(vmHome, "alembic-production"), { recursive: true });
    const remote = (marker: string | null) => {
      if (marker === null) rmSync(join(vmHome, "alembic-production/.production-ref"), { force: true });
      else writeFileSync(join(vmHome, "alembic-production/.production-ref"), `${marker}\n`);
      const cmd = execFileSync("bash", ["-c", `. '${join(root, "ops/production/guard.sh")}'; REMOTE=alembic-production; remote_guard`], { encoding: "utf8" });
      try { return execFileSync("sh", ["-c", `${cmd} echo ran`], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: vmHome }, stdio: "pipe" }); } catch (e) { return String((e as { stdout?: string }).stdout); }
    };
    expect(remote(REF)).toContain("ran");
    expect(remote(TESTING_REF)).toMatch(/refusing: this VM is not set up as production/);
    expect(remote(null)).toMatch(/refusing/);
  });
});

describe("[S6] per-script checks", () => {
  it("fetch proxy: only the alembic_fetch_proxy role's address, never the full-privilege one", () => {
    const s = "apps/fetch-proxy/scripts/deploy-production.sh";
    expect(run(s, envText({ FETCH_PROXY_DATABASE_URL: null })).out).toMatch(/FETCH_PROXY_DATABASE_URL is not set/);
    expect(run(s, envText({ FETCH_PROXY_DATABASE_URL: `postgresql://postgres.${REF}:x@pooler:5432/postgres` })).out).toMatch(/not the alembic_fetch_proxy role/);
    const full = `postgresql://alembic_fetch_proxy.${REF}:x@pooler:5432/postgres`;
    expect(run(s, envText({ FETCH_PROXY_DATABASE_URL: full, DATABASE_URL_POOLER: full })).out).toMatch(/full-privilege address/);
  });

  it("gateway: refuses without the Anthropic key", () => {
    expect(run("apps/gateway/scripts/deploy-production.sh", envText({ ANTHROPIC_API_KEY: null })).out).toMatch(/ANTHROPIC_API_KEY missing/);
  });

  it("backup: session pooler only, a real age public key, its own bucket and token", () => {
    const s = "apps/backup/scripts/deploy-production.sh";
    expect(run(s, envText({ BACKUP_DATABASE_URL: `postgresql://postgres.${REF}:x@pooler:6543/postgres` })).out).toMatch(/transaction pooler/);
    expect(run(s, envText({ BACKUP_DATABASE_URL: null })).out).toMatch(/BACKUP_DATABASE_URL .* is not set/);
    expect(run(s, envText({ BACKUP_AGE_RECIPIENT: "AGE-SECRET-KEY-1QQQ" })).out).toMatch(/not an age public key/);
    expect(run(s, envText({ BACKUP_S3_BUCKET: "alembic-sources" })).out).toMatch(/is the sources bucket/);
    expect(run(s, envText({ BACKUP_S3_ACCESS_KEY_ID: "sources-key-id" })).out).toMatch(/its own token/);
  });

  it("web (L6): the browser's anon key and VAPID key must be there, the anon key the production project's anon key", () => {
    const s = "apps/web/scripts/deploy-production.sh";
    expect(run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: null })).out).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY is not set/);
    expect(run(s, envText({ NEXT_PUBLIC_VAPID_PUBLIC_KEY: null })).out).toMatch(/NEXT_PUBLIC_VAPID_PUBLIC_KEY is not set/);
    expect(run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ ref: "zyxwvutsrqponmlkjihg", role: "anon" }) })).out).toMatch(/not the production project's \(its ref\)/);
    expect(run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ ref: REF, role: "service_role" }) })).out).toMatch(/not an anon key/);
    expect(run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_secret_abc" })).out).toMatch(/is a secret key/);
    expect(run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abc" })).code).toBe(0);
  });

  it("web: refuses without the new workspace switch, the enforced CSP and the gateway address (2026-11-25: production first came up with the previous model's pages)", () => {
    const s = "apps/web/scripts/deploy-production.sh";
    expect(run(s, envText({ ALEMBIC_V3_COURSES: null })).out).toMatch(/ALEMBIC_V3_COURSES=1 is not set/);
    expect(run(s, envText({ ALEMBIC_V3_COURSES: "0" })).out).toMatch(/ALEMBIC_V3_COURSES=1 is not set/);
    expect(run(s, envText({ ALEMBIC_CSP: "report" })).out).toMatch(/ALEMBIC_CSP=enforce is not set/);
    expect(run(s, envText({ TRY_GATEWAY_URL: null })).out).toMatch(/TRY_GATEWAY_URL=http:\/\/gateway:4100 is not set/);
  });

  it("web (L6): builds in an explicit environment, never reading apps/web/.env*, and checks the bundle", () => {
    const out = run("apps/web/scripts/deploy-production.sh", envText()).out;
    expect(out).toMatch(/explicit environment \(apps\/web\/\.env\* not read\).*__NEXT_PROCESSED_ENV/);
    expect(out).toMatch(/explicit environment.*NEXT_PUBLIC_SUPABASE_ANON_KEY/);
    expect(out).not.toMatch(/explicit environment.*GITHUB_APP_PRIVATE_KEY/);
    expect(out).toMatch(/never the testing one/);
    const text = readFileSync(join(REPO, "apps/web/scripts/deploy-production.sh"), "utf8");
    expect(text).toMatch(/env -i "\$\{BUILD_ENV\[@\]\}" npx next build/);
  });

  it("restore drill --on-vm (L2): the VM's marker is checked before anything else goes there", () => {
    const bin = join(root, "fake-bin");
    mkdirSync(bin, { recursive: true });
    const log = join(root, "ssh.log");
    writeFileSync(join(bin, "ssh"), `#!/bin/sh\nfor a in "$@"; do case "$a" in -G) exec /usr/bin/ssh "$@" ;; esac; done\nprintf '%s\\n' "$*" >> '${log}'\nexit 1\n`);
    chmodSync(join(bin, "ssh"), 0o755);
    mkdirSync(join(root, ".ssh"), { recursive: true });
    writeFileSync(join(root, ".ssh/alembic_production_ed25519"), "fake");
    rmSync(log, { force: true });
    const r = run("apps/backup/scripts/restore-drill.sh", envText(), { args: ["--on-vm", "--identity", join(root, "nokey")], vars: { PATH: `${bin}:${process.env["PATH"] ?? ""}` } });
    expect(r.code).not.toBe(0);
    const calls = (() => { try { return readFileSync(log, "utf8"); } catch { return ""; } })();
    expect(calls.split("\n")[0]).toMatch(/\.production-ref/);
  });

  it("keep-now (M4): needs a name; runs the installed job with --keep", () => {
    const s = "apps/backup/scripts/keep-now.sh";
    expect(run(s, envText(), { args: ["--dry-run"] }).out).toMatch(/--name <name> is required/);
    expect(run(s, envText(), { args: ["--dry-run", "--name", "../x"] }).out).toMatch(/--name <name> is required/);
    expect(run(s, envText()).out).toMatch(/keep\/old-production-final-2026-12-01\.dump\.age/);
  });

  it("gateway (H1): runs as the owner of gateway-data on the host and hands it the folder, so the backup (same user, no capabilities) can read it", () => {
    const text = readFileSync(join(REPO, "apps/gateway/scripts/deploy-production.sh"), "utf8");
    expect(text).toMatch(/user: \\"UIDGID\\"[\s\S]*sed -i .*s#\^    user: .*UIDGID.*\\\$CUSER/);
    expect(text).toMatch(/\nown gateway-data\nchmod 700 gateway-data\n/);
    expect(run("apps/gateway/scripts/deploy-production.sh", envText()).out).toMatch(/runs as the VM user's uid:gid/);
    // The backup service runs as the same user (CUSER, set by the VM-side guard for the Docker mode).
    expect(readFileSync(join(REPO, "apps/backup/scripts/deploy-production.sh"), "utf8")).toMatch(/user: \\"UIDGID\\"[\s\S]*s#UIDGID#\\\$CUSER#/);
  });

  it("bootstrap (L1): looks for a testing setup of any user and a compose project named alembic-testing", () => {
    const text = readFileSync(join(REPO, "ops/production/bootstrap-vm.sh"), "utf8");
    expect(text).toContain("/home/*/alembic-testing");
    expect(text.match(/dk compose ls --all --quiet .*grep -qx alembic-testing/g)).toHaveLength(2); // both Docker modes
  });

  it("bootstrap: refuses without a tunnel token", () => {
    expect(run("ops/production/bootstrap-vm.sh", envText({ CLOUDFLARE_TUNNEL_TOKEN: null })).out).toMatch(/CLOUDFLARE_TUNNEL_TOKEN .* is not set/);
  });

  it("web and worker: refuse without the GitHub App key file", () => {
    for (const s of ["apps/web/scripts/deploy-production.sh", "apps/worker/scripts/deploy-production.sh"]) {
      expect(run(s, envText({ GITHUB_APP_PRIVATE_KEY_FILE: join(root, "missing.pem") })).out, s).toMatch(/GitHub App key .* not found/);
    }
  });
});

describe("[S6] dry runs: the plan, names only, no secret ever printed", () => {
  for (const s of SCRIPTS) {
    it(`${s} --dry-run passes the guard, prints its plan and no value`, () => {
      const r = run(s, envText({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_sekrit-12" }));
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/\(dry run\)/);
      expect(r.out).toMatch(/would:/);
      expect(r.out).not.toMatch(/sekrit/);
      if (!s.includes("restore-drill")) expect(r.out).toContain(REF);
    });
  }

  it("web.env gets the app's settings, never the deploy's, the backup's, the tunnel's or the AI key; plus the fixed lines", () => {
    const out = run("apps/web/scripts/deploy-production.sh", envText()).out;
    const names = /write web\.env \(mode 600\) with: (.*)$/m.exec(out)![1]!.trim().split(" ");
    for (const want of ["NODE_ENV", "DATABASE_URL", "GITHUB_APP_PRIVATE_KEY", "FETCH_PROXY_URL", "ALEMBIC_BACKUPS_EXPECTED", "SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "R2_BUCKET", "GITHUB_APP_SLUG", "RESEND_API_KEY"]) expect(names, want).toContain(want);
    for (const never of ["ANTHROPIC_API_KEY", "VM_HOST", "VM_USER", "DATABASE_URL_POOLER", "FETCH_PROXY_DATABASE_URL", "BACKUP_DATABASE_URL",
      "BACKUP_S3_SECRET_ACCESS_KEY", "BACKUP_AGE_RECIPIENT", "CLOUDFLARE_TUNNEL_TOKEN"]) expect(names, never).not.toContain(never);
    expect(names.filter((x) => x === "DATABASE_URL")).toHaveLength(1);
  });

  it("worker.env and backup.env list what they hold; backups are expected on production", () => {
    const w = run("apps/worker/scripts/deploy-production.sh", envText({ INSTABOX_API_KEY: "sekrit-11" })).out;
    expect(w).toMatch(/worker\.env .*ALEMBIC_BACKUPS_EXPECTED/);
    expect(w).toMatch(/worker\.env .*INSTABOX_API_KEY/);
    expect(w).not.toMatch(/worker\.env .*BACKUP_S3/);
    const b = run("apps/backup/scripts/deploy-production.sh", envText()).out;
    expect(b).toMatch(/backup\.env \(mode 600\) with: BACKUP_DATABASE_URL BACKUP_EXPECTED_REF BACKUP_REFUSED_REFS BACKUP_AGE_RECIPIENT/);
    expect(b).not.toMatch(/SUPABASE_SECRET_KEY|ANTHROPIC/);
  });
});

describe("[S6] the testing scripts keep their own guard, untouched by production", () => {
  for (const app of TESTING_APPS) {
    it(`apps/${app}/scripts/deploy-testing.sh refuses anything but testing, reads the env file only through ops/testing/guard.sh, never the production guard`, () => {
      const t = readFileSync(join(REPO, `apps/${app}/scripts/deploy-testing.sh`), "utf8");
      expect(t).toMatch(new RegExp(`\\*${TESTING_REF}\\*.*not the testing project; refusing`));
      expect(t).not.toMatch(/ops\/production|alembic-production|production_guard/);
      // The testing guard comes right after the cd, before anything is built or sent.
      const lines = t.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
      expect(lines.slice(0, 4).join("\n")).toMatch(/cd "\$\(dirname "\$0"\)\/\.\."\n\. \.\.\/\.\.\/ops\/testing\/guard\.sh/);
      expect(t).not.toMatch(/^set -a; \. ~\/alembic-testing\.env/m);
    });
  }

  it("ops/testing/guard.sh reads only the PRODUCTION_REF line of the production guard, never sources it", () => {
    const g = readFileSync(join(REPO, "ops/testing/guard.sh"), "utf8");
    expect(g).not.toMatch(/^\s*(\.|source) .*production/m);
    expect(g).toMatch(/sed -n 's\/\^PRODUCTION_REF=/);
  });

  // M3: the testing guard run for real (zsh, like the scripts) against fixture testing env files in a fake HOME.
  const testingEnv = (over: Record<string, string | null> = {}) => {
    const base: Record<string, string> = {
      SUPABASE_URL: `https://${TESTING_REF}.supabase.co`,
      NEXT_PUBLIC_SUPABASE_URL: `https://${TESTING_REF}.supabase.co`,
      DATABASE_URL_POOLER: `postgresql://postgres.${TESTING_REF}:sekrit@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
      FETCH_PROXY_DATABASE_URL: `postgresql://alembic_fetch_proxy.${TESTING_REF}:sekrit@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
      VM_HOST: "198.51.100.4", VM_USER: "ubuntu",
    };
    return Object.entries({ ...base, ...over }).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  };
  const testingGuard = (env: string, app = "web") => {
    const home = mkdtempSync(join(root, "thome-"));
    writeFileSync(join(home, "alembic-testing.env"), env);
    try {
      return execFileSync("zsh", ["-c", `set -euo pipefail; cd '${join(root, "apps", app)}'; . ../../ops/testing/guard.sh; echo "passed $DATABASE_URL_POOLER"`], { encoding: "utf8", stdio: "pipe", env: { PATH: process.env["PATH"] ?? "", HOME: home } });
    } catch (e) {
      return `${(e as { stdout?: string }).stdout ?? ""}${(e as { stderr?: string }).stderr ?? ""}`;
    }
  };
  it("passes today's testing env (pooler user postgres.<ref>, the proxy role, the direct host) and exports it", () => {
    expect(testingGuard(testingEnv())).toMatch(/passed postgresql:\/\/postgres\.whbh/);
    expect(testingGuard(testingEnv({ DATABASE_URL: `postgresql://postgres:sekrit@db.${TESTING_REF}.supabase.co:5432/postgres` }), "gateway")).toMatch(/^passed/);
    for (const app of TESTING_APPS) expect(testingGuard(testingEnv(), app), app).toMatch(/^passed/);
  });
  it("refuses a database address of another project, even with the testing ref elsewhere in it", () => {
    expect(testingGuard(testingEnv({ DATABASE_URL_POOLER: "postgresql://postgres.zyxwvutsrqponmlkjihg:sekrit@pooler:6543/postgres" }))).toMatch(/DATABASE_URL_POOLER is not the testing project's database/);
    expect(testingGuard(testingEnv({ FETCH_PROXY_DATABASE_URL: `postgresql://alembic_fetch_proxy.zyxwvutsrqponmlkjihg:${TESTING_REF}@pooler:6543/postgres` }))).toMatch(/FETCH_PROXY_DATABASE_URL is not the testing/);
    expect(testingGuard(testingEnv({ DATABASE_URL: `postgresql://postgres:pw@pooler.example:5432/${TESTING_REF}` }))).toMatch(/DATABASE_URL is not the testing/);
    expect(testingGuard(testingEnv({ SOME_OTHER_DB: "postgres://postgres.zyxwvutsrqponmlkjihg:x@h:5432/postgres" }))).toMatch(/SOME_OTHER_DB is not the testing/);
  });
  it("refuses a testing env file that mentions the production project once its ref is filled in", () => {
    expect(testingGuard(testingEnv({ "# copied from": `https://${REF}.supabase.co` }))).toMatch(/mentions the production project/);
  });
});

describe("migration guard (2026-11-30): every deploy refuses while a migration in supabase/migrations is not recorded in the target", { timeout: 180_000 }, () => {
  // (timeout: each run starts the checker, tsx, once more, and these cases run tens of scripts.)
  const newest = () => allVersions()[allVersions().length - 1]!;
  const missingNewest = () => {
    const f = join(root, `recorded-${++n}`);
    writeFileSync(f, allVersions().slice(0, -1).join("\n") + "\n");
    return f;
  };
  const DEPLOYS = SCRIPTS.filter((s) => /deploy-production\.sh$/.test(s));

  it("a dry run reads the records and says they are all there", () => {
    for (const s of DEPLOYS) {
      const r = run(s, envText());
      expect(r.code, `${s}\n${r.out}`).toBe(0);
      expect(r.out, s).toMatch(new RegExp(`migrations: every one in supabase/migrations is recorded in production \\(\\d+ versions, newest ${newest()}\\)`));
    }
  });

  it("each production deploy (dry run too) refuses with the missing files in order and the SQL-editor form; nothing planned, no secret printed", () => {
    const file = readdirSync(join(REPO, "supabase/migrations")).filter((f) => f.startsWith(`${newest()}_`)).sort()[0]!;
    const key = join(root, "fake-production-key"); writeFileSync(key, "fake");
    for (const s of DEPLOYS) {
      for (const args of [["--dry-run", ...(DRY_ARGS[s] ?? [])], []]) {
        // Outside a dry run the guard wants the SSH key file first (never used: the check refuses before any ssh).
        const r = run(s, envText({ PROD_SSH_KEY: key }), { args, vars: { ALEMBIC_MIGRATIONS_RECORDED: missingNewest() } });
        expect(r.code, `${s} ${args.join(" ")}\n${r.out}`).not.toBe(0);
        expect(r.out).toMatch(/refusing: production's database is missing a migration/);
        expect(r.out).toContain(`  ${file}`);
        expect(r.out).toContain(`begin;\n-- paste the whole of supabase/migrations/${file} here\ninsert into supabase_migrations.schema_migrations (version, name) values ('${newest()}', '${file.slice(5, -4)}');\ncommit;`);
        expect(r.out).toMatch(/Nothing was built or sent/);
        expect(r.out).not.toMatch(/would:|sekrit/);
      }
    }
  });

  it("--allow-pending-migrations=NNNN lets exactly that one wait (and says so); a malformed value or a bare flag refuses", () => {
    const gw = "apps/gateway/scripts/deploy-production.sh";
    const ok = run(gw, envText(), { args: ["--dry-run", `--allow-pending-migrations=${newest()}`], vars: { ALEMBIC_MIGRATIONS_RECORDED: missingNewest() } });
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(new RegExp(`except ${newest()}, left pending on purpose`));
    expect(ok.out).toMatch(/would:/);
    // Another missing one still refuses.
    const two = join(root, "recorded-two"); writeFileSync(two, allVersions().slice(0, -2).join("\n") + "\n");
    const r2 = run(gw, envText(), { args: ["--dry-run", `--allow-pending-migrations=${newest()}`], vars: { ALEMBIC_MIGRATIONS_RECORDED: two } });
    expect(r2.code).not.toBe(0);
    expect(r2.out).toMatch(/missing a migration/);
    for (const bad of ["--allow-pending-migrations=all", "--allow-pending-migrations=", "--allow-pending-migrations", "--allow-pending-migrations=109"]) {
      const r = run(gw, envText(), { args: ["--dry-run", bad], vars: { ALEMBIC_MIGRATIONS_RECORDED: missingNewest() } });
      expect(r.code, bad).not.toBe(0);
      expect(r.out, bad).not.toMatch(/would:/);
    }
  });

  it("the test fixture can never come from an env file", () => {
    const r = run("apps/gateway/scripts/deploy-production.sh", envText({ ALEMBIC_MIGRATIONS_RECORDED: "/dev/null" }));
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/sets ALEMBIC_MIGRATIONS_RECORDED, which only the guard sets/);
  });

  // The testing scripts (zsh): the same check; --dry-run stops right after it.
  const tenv = [`SUPABASE_URL=https://${TESTING_REF}.supabase.co`, `NEXT_PUBLIC_SUPABASE_URL=https://${TESTING_REF}.supabase.co`,
    `DATABASE_URL_POOLER=postgresql://postgres.${TESTING_REF}:sekrit@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    `FETCH_PROXY_DATABASE_URL=postgresql://alembic_fetch_proxy.${TESTING_REF}:sekrit-p@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    "ANTHROPIC_API_KEY=sekrit-a", "VM_HOST=198.51.100.4", "VM_USER=ubuntu", ""].join("\n");
  const testingRun = (app: string, args: string[], recorded: string, env = tenv) => {
    const home = mkdtempSync(join(root, "thome-"));
    writeFileSync(join(home, "alembic-testing.env"), env);
    try {
      const out = execFileSync("zsh", [join(root, `apps/${app}/scripts/deploy-testing.sh`), ...args], { encoding: "utf8", stdio: "pipe",
        env: { PATH: process.env["PATH"] ?? "", HOME: home, ALEMBIC_MIGRATIONS_RECORDED: recorded } });
      return { code: 0, out };
    } catch (e) {
      const x = e as { status?: number; stdout?: string; stderr?: string };
      return { code: x.status ?? 1, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
    }
  };

  it("each testing deploy: --dry-run checks and stops; a missing migration refuses before anything is built or sent", () => {
    for (const app of TESTING_APPS) {
      const ok = testingRun(app, ["--dry-run"], join(root, "recorded"));
      expect(ok.code, `${app}\n${ok.out}`).toBe(0);
      expect(ok.out).toMatch(/recorded in testing .*\n.*dry run: the guard and the migration check pass; nothing built or sent/);
      for (const args of [["--dry-run"], []]) {
        const r = testingRun(app, args, missingNewest());
        expect(r.code, `${app} ${args.join(" ")}\n${r.out}`).not.toBe(0);
        expect(r.out).toMatch(/refusing: testing's database is missing a migration/);
        expect(r.out).toMatch(/Nothing was built or sent/);
        expect(r.out).not.toMatch(/sekrit|dry run: the guard/);
      }
      const allowed = testingRun(app, ["--dry-run", `--allow-pending-migrations=${newest()}`], missingNewest());
      expect(allowed.code, allowed.out).toBe(0);
      expect(allowed.out).toMatch(/left pending on purpose/);
    }
  });

  it("a testing env file may not set the test fixture", () => {
    const r = testingRun("gateway", ["--dry-run"], join(root, "recorded"), tenv + "ALEMBIC_MIGRATIONS_RECORDED=/dev/null\n");
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/sets ALEMBIC_MIGRATIONS_RECORDED \(tests only\); refusing/);
  });
});
