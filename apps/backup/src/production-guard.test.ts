/**
 * The production guard (ops/production/guard.sh) and every production script's dry run, run for real in bash against
 * throwaway env files in a temp folder: no VM, no database, no network is touched (a dry run stops before building or
 * connecting). The guard file is copied with a made-up PRODUCTION_REF, as the owner will fill it in.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";

const REPO = resolve(__dirname, "../../..");
const REF = "abcdefghijklmnopqrst";
const TESTING_REF = "whbhiqnzknxnaxlulqga";
const SCRIPTS = ["apps/web/scripts/deploy-production.sh", "apps/worker/scripts/deploy-production.sh", "apps/gateway/scripts/deploy-production.sh",
  "apps/fetch-proxy/scripts/deploy-production.sh", "apps/backup/scripts/deploy-production.sh", "apps/backup/scripts/restore-drill.sh",
  "ops/production/bootstrap-vm.sh"];

let root: string;
let recipient: string;

/** A good production env file; `over` replaces or removes (null) lines. */
function envText(over: Record<string, string | null> = {}): string {
  const base: Record<string, string> = {
    SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-sekrit-1",
    NEXT_PUBLIC_APP_URL: "https://alembic.orz.how",
    APP_URL: "https://alembic.orz.how",
    DATABASE_URL_POOLER: `postgresql://postgres.${REF}:sekrit-2@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
    FETCH_PROXY_DATABASE_URL: `postgresql://alembic_fetch_proxy.${REF}:sekrit-3@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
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

let n = 0;
/** Run one script's dry run (or a snippet with the guard) against an env file; returns { code, out }. */
function run(script: string, env: string, extra: { mode?: number; args?: string[]; vars?: Record<string, string> } = {}) {
  const file = join(root, `env-${++n}`);
  writeFileSync(file, env);
  chmodSync(file, extra.mode ?? 0o600);
  try {
    const out = execFileSync("bash", [join(root, script), ...(extra.args ?? ["--dry-run"])], {
      env: { PATH: process.env["PATH"] ?? "", HOME: root, ALEMBIC_PRODUCTION_ENV: file, ALEMBIC_TESTING_ENV: join(root, "testing.env"), ...extra.vars },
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
  for (const s of [...SCRIPTS, "ops/production/guard.sh"]) {
    mkdirSync(dirname(join(root, s)), { recursive: true });
    copyFileSync(join(REPO, s), join(root, s));
  }
  const guard = readFileSync(join(root, "ops/production/guard.sh"), "utf8");
  writeFileSync(join(root, "ops/production/guard.sh"), guard.replace(/^PRODUCTION_REF=""$/m, `PRODUCTION_REF="${REF}"`));
  writeFileSync(join(root, "alembic-production-app.pem"), "-----BEGIN RSA PRIVATE KEY-----\nsekrit-PEM\n-----END RSA PRIVATE KEY-----\n");
  writeFileSync(join(root, "testing.env"), `SUPABASE_URL=https://${TESTING_REF}.supabase.co\nVM_HOST="198.51.100.4"\n`);
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe("[S6] production guard: what it refuses", () => {
  const gw = "apps/gateway/scripts/deploy-production.sh";

  it("the guard in the repo is unfilled, so every production script refuses until the owner fills in PRODUCTION_REF", () => {
    expect(readFileSync(join(REPO, "ops/production/guard.sh"), "utf8")).toMatch(/^PRODUCTION_REF=""$/m);
    expect(sourced(join(REPO, "ops/production/guard.sh"), {})).toMatch(/refusing: PRODUCTION_REF is not filled in/);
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
    ["a database address of another project", "", { DATABASE_URL_POOLER: "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler:6543/postgres" }, /DATABASE_URL_POOLER is not the production/],
    ["a backup address of another project", "", { BACKUP_DATABASE_URL: "postgresql://postgres.zyxwvutsrqponmlkjihg:pw@pooler:5432/postgres" }, /BACKUP_DATABASE_URL is not the production/],
    ["no VM_HOST", "", { VM_HOST: null }, /VM_HOST and VM_USER/],
    ["the testing VM's host (from the testing env file's VM_HOST line)", "", { VM_HOST: "198.51.100.4" }, /VM_HOST is the testing VM/],
    ["the testing SSH key", "", { PROD_SSH_KEY: "$HOME/.ssh/alembic_testing_ed25519" }, /PROD_SSH_KEY is the testing key/],
    ["an http app address", "", { NEXT_PUBLIC_APP_URL: "http://alembic.orz.how" }, /NEXT_PUBLIC_APP_URL is not an https/],
  ];
  for (const [what, , over, msg] of refusals) {
    it(`refuses ${what}`, () => {
      const r = run(gw, envText(over));
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(msg);
      expect(r.out).not.toMatch(/would:/);
    });
  }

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
    expect(run(s, envText({ FETCH_PROXY_DATABASE_URL: `postgresql://postgres.${REF}:x@pooler:6543/postgres` })).out).toMatch(/not the alembic_fetch_proxy role/);
    const full = `postgresql://alembic_fetch_proxy.${REF}:x@pooler:6543/postgres`;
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
      const r = run(s, envText());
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
  for (const app of ["web", "worker", "gateway", "fetch-proxy"]) {
    it(`apps/${app}/scripts/deploy-testing.sh still refuses anything but testing and never sources the production guard`, () => {
      const t = readFileSync(join(REPO, `apps/${app}/scripts/deploy-testing.sh`), "utf8");
      expect(t).toMatch(new RegExp(`\\*${TESTING_REF}\\*.*not the testing project; refusing`));
      expect(t).toContain("~/alembic-testing.env");
      expect(t).not.toMatch(/ops\/production|alembic-production|production_guard/);
    });
  }
});
