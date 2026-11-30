/**
 * Rootless mode of the production scripts (VM_DOCKER=rootless; docs/runbooks/production.md §Shared machine): production
 * runs as an ordinary user with its own rootless Docker daemon, never sudo. Run for real in bash against throwaway env
 * files in a temp folder. The VM is a fake: `ssh` runs the remote command locally in a fake VM home, with stand-ins for
 * docker, systemctl, journalctl, id and sudo that only log (sudo logs and, in system mode, runs the command with
 * /etc/systemd/system moved into the fake home). No real VM, Docker, database or network is touched.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";

const REPO = resolve(__dirname, "../../..");
const REF = "abcdefghijklmnopqrst";
const SCRIPTS = ["apps/web/scripts/deploy-production.sh", "apps/worker/scripts/deploy-production.sh", "apps/gateway/scripts/deploy-production.sh",
  "apps/fetch-proxy/scripts/deploy-production.sh", "apps/backup/scripts/deploy-production.sh", "apps/backup/scripts/restore-drill.sh",
  "apps/backup/scripts/keep-now.sh", "ops/production/bootstrap-vm.sh"];
const DRY_ARGS: Record<string, string[]> = { "apps/backup/scripts/keep-now.sh": ["--name", "kept-1"], "apps/backup/scripts/restore-drill.sh": ["--on-vm"] };
/** sudo as a command (not the word in a message such as "the docker/sudo group"). */
const SUDO = /\bsudo +(-\S+ +)*(docker|systemctl|journalctl|tee|chown|apt-get|test|true)\b/;
const ME = { uid: execFileSync("id", ["-u"], { encoding: "utf8" }).trim(), gid: execFileSync("id", ["-g"], { encoding: "utf8" }).trim() };

vi.setConfig({ testTimeout: 60_000 });

let root: string;
let recipient: string;

function envText(over: Record<string, string | null> = {}): string {
  const base: Record<string, string> = {
    SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_sekrit-12",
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
    R2_BUCKET: "alembic-sources",
    R2_ACCESS_KEY_ID: "sources-key-id",
    SUPABASE_SECRET_KEY: "sekrit-5",
    GITHUB_APP_ID: "123",
    GITHUB_TEMPLATE_OWNER: "orz-oer",
    GITHUB_PUBLIC_TEMPLATE: "tpl-public",
    ACTION_LINK_SECRET: "sekrit-6",
    RESEND_API_KEY: "sekrit-7",
    EMAIL_FROM: "alembic@orz.how",
    ANTHROPIC_API_KEY: "sekrit-8",
    CLOUDFLARE_TUNNEL_TOKEN: "eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoic2Vrcml0In0sekrit10",
    VM_HOST: "203.0.113.7",
    VM_USER: "alembic",
    VM_DOCKER: "rootless",
  };
  return Object.entries({ ...base, ...over }).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
}

let n = 0;
function run(script: string, env: string, extra: { args?: string[]; vars?: Record<string, string> } = {}) {
  const file = join(root, `env-${++n}`);
  writeFileSync(file, env);
  chmodSync(file, 0o600);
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

const sh = (path: string, text: string) => { writeFileSync(path, text); chmodSync(path, 0o755); };

/** A fake VM: a home folder, the stand-ins, and logs of every docker/systemctl/journalctl/sudo call and ssh command. */
function fakeVm(opts: { mode?: "rootless" | "system" | null; groups?: string; secopts?: string } = {}) {
  const dir = mkdtempSync(join(root, "vm-"));
  const home = join(dir, "home"), vmBin = join(dir, "vm-bin"), localBin = join(dir, "local-bin"), log = join(dir, "log");
  for (const d of [home, vmBin, localBin]) mkdirSync(d, { recursive: true });
  mkdirSync(join(home, "alembic-production/gateway-data"), { recursive: true });
  writeFileSync(join(home, "alembic-production/.production-ref"), `${REF}\n`);
  if (opts.mode) writeFileSync(join(home, "alembic-production/.docker-mode"), `${opts.mode}\n`);
  writeFileSync(join(home, "alembic-production/compose.yaml"), "name: alembic-production\nservices:\n  web:\n    image: node:22-alpine\n    restart: unless-stopped\n");
  // ssh: -G goes to the real ssh (the guard resolves host names); anything else runs the remote command here.
  sh(join(localBin, "ssh"), `#!/bin/bash
for a in "$@"; do [ "$a" = -G ] && exec /usr/bin/ssh "$@"; done
while [ $# -gt 0 ]; do case "$1" in -F|-i|-o) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
printf '%s\\n' "$*" >> '${log}.ssh'
cd '${home}' && HOME='${home}' PATH='${vmBin}':"$PATH" exec bash -c "$*"
`);
  sh(join(vmBin, "id"), `#!/bin/sh\ncase "$1" in -nG) echo '${opts.groups ?? "alembic users"}' ;; -un) echo alembic ;; *) exec /usr/bin/id "$@" ;; esac\n`);
  sh(join(vmBin, "docker"), `#!/bin/sh
printf 'DOCKER_HOST=%s %s\\n' "\${DOCKER_HOST:-}" "$*" >> '${log}.docker'
case "$*" in "info --format {{json .SecurityOptions}}") echo '${opts.secopts ?? '["name=seccomp,profile=builtin","name=rootless","name=cgroupns"]'}' ;; esac
exit 0
`);
  for (const t of ["systemctl", "journalctl"]) sh(join(vmBin, t), `#!/bin/sh\nprintf '%s\\n' "${t} $*" >> '${log}.systemd'\nexit 0\n`);
  sh(join(vmBin, "curl"), "#!/bin/sh\nexit 7\n");
  // sed -i as on the VM (GNU) on a Mac (BSD).
  sh(join(vmBin, "sed"), `#!/bin/sh\nif /usr/bin/sed --version >/dev/null 2>&1; then exec /usr/bin/sed "$@"; fi\nif [ "$1" = -i ]; then shift; exec /usr/bin/sed -i '' "$@"; fi\nexec /usr/bin/sed "$@"\n`);
  sh(join(vmBin, "sudo"), `#!/bin/bash
printf '%s\\n' "$*" >> '${log}.sudo'
if [ "$1" = tee ] && [[ "$2" == /etc/systemd/system/* ]]; then mkdir -p '${home}/_etc'; exec tee '${home}/_etc/'"\${2##*/}"; fi
exec "$@"
`);
  const read = (suffix: string) => (existsSync(`${log}.${suffix}`) ? readFileSync(`${log}.${suffix}`, "utf8") : "");
  return {
    home, localBin, vars: { PATH: `${localBin}:${process.env["PATH"] ?? ""}` },
    ssh: () => read("ssh"), docker: () => read("docker"), systemd: () => read("systemd"), sudo: () => read("sudo"),
    compose: () => readFileSync(join(home, "alembic-production/compose.yaml"), "utf8"),
  };
}

/** The block of one compose service. */
const service = (compose: string, name: string) => {
  const m = new RegExp(`^  ${name}:.*\\n((?:    .*\\n?)*)`, "m").exec(compose);
  return m ? m[1]! : "";
};

beforeAll(async () => {
  recipient = await identityToRecipient(await generateIdentity());
  root = mkdtempSync(join(tmpdir(), "alembic-prod-rootless-"));
  for (const s of [...SCRIPTS, "ops/production/guard.sh", "ops/check-migrations.ts"]) {
    mkdirSync(dirname(join(root, s)), { recursive: true });
    copyFileSync(join(REPO, s), join(root, s));
  }
  const guard = readFileSync(join(root, "ops/production/guard.sh"), "utf8");
  writeFileSync(join(root, "ops/production/guard.sh"), guard.replace(/^PRODUCTION_REF="[a-z]*"$/m, `PRODUCTION_REF="${REF}"`));
  // The real sources and tools for the scripts' local build step (esbuild).
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"));
  for (const a of ["gateway", "backup", "fetch-proxy"]) symlinkSync(join(REPO, "apps", a, "src"), join(root, "apps", a, "src"));
  // The migration check (migration_guard): the real checker and migrations, every version recorded (a fixture file,
  // ALEMBIC_MIGRATIONS_RECORDED, tests only; production-guard.test.ts and migration-guard.test.ts cover the refusals).
  mkdirSync(join(root, "supabase"), { recursive: true });
  symlinkSync(join(REPO, "supabase/migrations"), join(root, "supabase/migrations"));
  writeFileSync(join(root, "recorded"), [...new Set(readdirSync(join(REPO, "supabase/migrations")).map((f) => f.slice(0, 4)))].join("\n") + "\n");
  writeFileSync(join(root, "alembic-production-app.pem"), "-----BEGIN RSA PRIVATE KEY-----\nsekrit-PEM\n-----END RSA PRIVATE KEY-----\n");
  writeFileSync(join(root, "testing.env"), `SUPABASE_URL=https://whbhiqnzknxnaxlulqga.supabase.co\nVM_HOST=198.51.100.4\n`);
  writeFileSync(join(root, "ssh_config"), "Host real-prod\n  HostName 203.0.113.7\n");
  mkdirSync(join(root, ".ssh"), { recursive: true });
  writeFileSync(join(root, ".ssh/alembic_production_ed25519"), "fake");
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe("[S6 rootless] the setting", () => {
  const gw = "apps/gateway/scripts/deploy-production.sh";

  it("VM_DOCKER is system or rootless, nothing else", () => {
    const r = run(gw, envText({ VM_DOCKER: "sudo" }));
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/VM_DOCKER must be system or rootless/);
  });

  it("rootless never runs as root", () => {
    expect(run(gw, envText({ VM_USER: "root" })).out).toMatch(/VM_DOCKER=rootless runs as an ordinary user, never root/);
  });

  it("only the env file decides the mode: the caller's VM_DOCKER is ignored either way", () => {
    expect(run(gw, envText({ VM_DOCKER: null }), { vars: { VM_DOCKER: "rootless" } }).out).toMatch(/through sudo \(VM_DOCKER=system/);
    expect(run(gw, envText(), { vars: { VM_DOCKER: "system" } }).out).toMatch(/own rootless Docker as alembic/);
  });

  it("the mode is read-only once the guard has read it", () => {
    const file = join(root, "env-ro"); writeFileSync(file, envText()); chmodSync(file, 0o600);
    const out = (() => { try { return execFileSync("bash", ["-c", `. '${join(root, "ops/production/guard.sh")}'; production_guard; VM_DOCKER=system 2>&1; echo "mode=$VM_DOCKER"`], { encoding: "utf8", stdio: "pipe", env: { PATH: process.env["PATH"] ?? "", HOME: root, ALEMBIC_PRODUCTION_ENV: file, ALEMBIC_TESTING_ENV: join(root, "testing.env"), DRY_RUN: "1" } }); } catch (e) { return String((e as { stdout?: string }).stdout) + String((e as { stderr?: string }).stderr); } })();
    expect(out).toMatch(/readonly/);
    expect(out).not.toMatch(/mode=system/);
  });

  for (const v of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]) {
    it(`an env file may not set ${v} (the guard sets where Docker is)`, () => {
      const r = run(gw, envText({ [v]: "unix:///var/run/docker.sock" }));
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(new RegExp(`sets ${v}, which only the guard sets`));
    });
  }

  it("VM_DOCKER never reaches the web's settings", () => {
    const out = run("apps/web/scripts/deploy-production.sh", envText()).out;
    expect(/write web\.env \(mode 600\) with: (.*)$/m.exec(out)![1]).not.toMatch(/VM_DOCKER/);
  });
});

describe("[S6 rootless] dry runs", () => {
  for (const s of SCRIPTS) {
    it(`${s} --dry-run: rootless, never sudo, no value printed`, () => {
      const r = run(s, envText());
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(/\(dry run\)/);
      expect(r.out).toMatch(/production's own rootless Docker as alembic .*never sudo/);
      expect(r.out).not.toMatch(SUDO);
      expect(r.out).not.toMatch(/sekrit/);
    });
  }

  it("the backup installs user units in rootless mode, system units otherwise", () => {
    expect(run("apps/backup/scripts/deploy-production.sh", envText(), { args: ["--dry-run", "--run-now"] }).out)
      .toMatch(/~\/\.config\/systemd\/user\/alembic-backup\.\{service,timer\} \(systemctl --user[\s\S]*journalctl --user/);
    expect(run("apps/backup/scripts/deploy-production.sh", envText({ VM_DOCKER: null, VM_USER: "ubuntu" })).out).toMatch(/\/etc\/systemd\/system\/alembic-backup/);
  });

  it("bootstrap lists the owner's root steps it checks", () => {
    const out = run("ops/production/bootstrap-vm.sh", envText()).out;
    for (const w of ["docker/sudo/admin/wheel/lxd/incus-admin/libvirt/disk", "from 100000 up, shared with no other user", "can't reach the host's 127.0.0.1", "linger", "/etc/subuid", "delegated", "AppArmor", "rootlesskit", "dockerd-rootless-setuptool.sh install"]) expect(out).toContain(w);
    expect(out).not.toMatch(/apt/);
  });
});

describe("[S6 rootless] the VM-side guard (fake VM)", () => {
  /** The VM-side guard for this mode, then `cmd`, run on a fake VM. */
  function onVm(vm: ReturnType<typeof fakeVm>, mode: "rootless" | "system", cmd: string) {
    const guard = execFileSync("bash", ["-c", `. '${join(root, "ops/production/guard.sh")}'; REMOTE=alembic-production; VM_DOCKER=${mode}; remote_guard`], { encoding: "utf8" });
    try {
      return execFileSync(join(vm.localBin, "ssh"), ["-i", "k", "alembic@vm", `${guard} ${cmd}`], { encoding: "utf8", stdio: "pipe", env: { PATH: process.env["PATH"] ?? "" } });
    } catch (e) {
      return `${(e as { stdout?: string }).stdout ?? ""}${(e as { stderr?: string }).stderr ?? ""}`;
    }
  }

  it("rootless: docker is production's own daemon (DOCKER_HOST), systemctl and journalctl are --user, the containers' user is 0:0, never sudo", () => {
    const vm = fakeVm({ mode: "rootless" });
    const out = onVm(vm, "rootless", "dk compose ps; sctl start x; jctl -u x; echo \"cuser=$CUSER mode=$DMODE\"");
    expect(out).toContain("cuser=0:0 mode=rootless");
    const uid = ME.uid;
    for (const line of vm.docker().trim().split("\n")) expect(line).toMatch(new RegExp(`^DOCKER_HOST=unix:///run/user/${uid}/docker\\.sock `));
    expect(vm.docker()).toMatch(/compose ps/);
    expect(vm.systemd()).toMatch(/^systemctl --user start x$/m);
    expect(vm.systemd()).toMatch(/^journalctl --user -u x$/m);
    expect(vm.sudo()).toBe("");
  });

  it("rootless: refuses a user in a group that is root on the machine, before any docker call", () => {
    for (const g of ["alembic docker", "alembic sudo users", "alembic lxd", "alembic incus-admin", "alembic libvirt", "disk alembic"]) {
      const vm = fakeVm({ mode: "rootless", groups: g });
      expect(onVm(vm, "rootless", "dk ps; echo ran")).toMatch(/refusing: the production user is in a group that is root on this machine/);
      expect(vm.docker()).toBe("");
      expect(vm.sudo()).toBe("");
    }
  });

  it("rootless: refuses when the daemon at DOCKER_HOST is not rootless (or doesn't answer)", () => {
    const vm = fakeVm({ mode: "rootless", secopts: '["name=seccomp,profile=builtin"]' });
    const out = onVm(vm, "rootless", "echo ran");
    expect(out).toMatch(/refusing: production's rootless Docker does not answer/);
    expect(out).not.toContain("ran");
  });

  it("a VM set up rootless refuses a system-mode run (it would use sudo), and the other way round", () => {
    const a = fakeVm({ mode: "rootless" });
    expect(onVm(a, "system", "dk ps; echo ran")).toMatch(/refusing: this VM runs Docker as rootless but VM_DOCKER is system \(set VM_DOCKER=rootless/);
    expect(a.sudo()).toBe("");
    const b = fakeVm({ mode: null });
    expect(onVm(b, "rootless", "dk ps; echo ran")).toMatch(/refusing: this VM runs Docker as system but VM_DOCKER is rootless/);
    expect(b.docker()).toBe("");
  });

  it("system mode refuses a user that runs its own rootless Docker (a rootless VM whose marker went missing)", () => {
    const vm = fakeVm({ mode: null });
    mkdirSync(join(vm.home, ".config/systemd/user"), { recursive: true });
    writeFileSync(join(vm.home, ".config/systemd/user/docker.service"), "[Service]\n");
    expect(onVm(vm, "system", "dk ps; echo ran")).toMatch(/refusing: this user runs its own rootless Docker; set VM_DOCKER=rootless/);
    expect(vm.sudo()).toBe("");
  });

  it("quiet: silent on success; on failure shows the command's last lines and fails (set -e stops the deploy)", () => {
    const vm = fakeVm({ mode: "rootless" });
    expect(onVm(vm, "rootless", "set -e; quiet echo hidden; quiet sh -c 'echo why >&2; exit 3'; echo after")).toMatch(/^why\n?$/);
  });

  it("system: unchanged for a VM of its own (sudo docker, system units, the VM user's uid:gid)", () => {
    const vm = fakeVm({ mode: "system" });
    expect(onVm(vm, "system", "dk ps; echo \"cuser=$CUSER\"")).toContain(`cuser=${ME.uid}:${ME.gid}`);
    expect(vm.sudo()).toMatch(/^docker ps$/m);
  });
});

describe("[S6 rootless] deploys against a fake VM", () => {
  it("the remote steps stop at the first failure (set -e) and say why (quiet), never report a half deploy as done", () => {
    for (const a of ["gateway", "fetch-proxy", "worker"]) {
      const t = readFileSync(join(REPO, `apps/${a}/scripts/deploy-production.sh`), "utf8");
      expect(t, a).toMatch(new RegExp(`on_vm "set -e; cd ~/\\$REMOTE\\ngrep -q '\\^  ${a}:'`));
      expect(t, a).toMatch(new RegExp(`quiet dk compose up -d ${a}; quiet dk compose restart ${a}`));
    }
    expect(readFileSync(join(REPO, "apps/gateway/scripts/deploy-production.sh"), "utf8")).toMatch(/\nown gateway-data\nchmod 700 gateway-data\n/);
  });

  it("gateway: runs as 0:0 (the VM user on the host), capped and logged, through production's own Docker; no sudo, no secret on a command line", () => {
    const vm = fakeVm({ mode: "rootless" });
    const r = run("apps/gateway/scripts/deploy-production.sh", envText(), { args: [], vars: vm.vars });
    expect(r.code, r.out).toBe(0);
    const g = service(vm.compose(), "gateway");
    expect(g).toMatch(/^    user: "0:0"/m);
    for (const k of [/mem_limit: 160m/, /memswap_limit: 160m/, /cpu_shares: 512/, /cap_drop: \[ALL\]/, /logging: \{driver: json-file, options: \{max-size: 10m, max-file: "3"\}\}/, /restart: unless-stopped/]) expect(g).toMatch(k);
    expect(g).not.toMatch(/ports:/);
    expect(vm.docker()).toMatch(/compose up -d gateway/);
    for (const line of vm.docker().trim().split("\n")) expect(line).toMatch(/^DOCKER_HOST=unix:\/\/\/run\/user\/\d+\/docker\.sock /);
    expect(vm.sudo()).toBe("");
    expect(vm.ssh()).not.toMatch(/sekrit/);
    expect(vm.ssh()).not.toMatch(SUDO);
    // The env file went over stdin, mode 600.
    expect(readFileSync(join(vm.home, "alembic-production/gateway.env"), "utf8")).toContain("ANTHROPIC_API_KEY=sekrit-8");
  });

  it("fetch proxy: 160m with a 64 MB read budget, two reads, Node's heap at 96 MB", () => {
    const vm = fakeVm({ mode: "rootless" });
    const r = run("apps/fetch-proxy/scripts/deploy-production.sh", envText(), { args: [], vars: vm.vars });
    expect(r.code, r.out).toBe(0);
    const f = service(vm.compose(), "fetch-proxy");
    for (const k of [/^    user: "65534:65534"/m, /mem_limit: 160m/, /memswap_limit: 160m/, /--max-old-space-size=96/, /read_only: true/, /cap_drop: \[ALL\]/, /logging:/, /restart: unless-stopped/]) expect(f).toMatch(k);
    const env = readFileSync(join(vm.home, "alembic-production/fetch-proxy.env"), "utf8");
    expect(env).toContain("FETCH_PROXY_MEMORY_MB=64\n");
    expect(env).toContain("FETCH_PROXY_MAX_READS=2\n");
    expect(vm.sudo()).toBe("");
  });

  it("backup --run-now: the service as 0:0, user units with production's DOCKER_HOST, systemctl/journalctl --user, nothing in /etc", () => {
    const vm = fakeVm({ mode: "rootless" });
    const r = run("apps/backup/scripts/deploy-production.sh", envText(), { args: ["--run-now"], vars: vm.vars });
    expect(r.code, r.out).toBe(0);
    const b = service(vm.compose(), "backup");
    for (const k of [/^    user: "0:0"/m, /mem_limit: 384m/, /memswap_limit: 384m/, /cpu_shares: 128/, /read_only: true/, /cap_drop: \[ALL\]/, /tmpfs: \["\/tmp:size=64m"\]/, /logging:/]) expect(b).toMatch(k);
    const unit = readFileSync(join(vm.home, ".config/systemd/user/alembic-backup.service"), "utf8");
    expect(unit).toMatch(/^Environment=DOCKER_HOST=unix:\/\/%t\/docker\.sock$/m);
    expect(unit).toMatch(/^WorkingDirectory=%h\/alembic-production$/m);
    expect(unit).toMatch(/^After=docker\.service$/m);
    expect(unit).toMatch(/^ExecStart=\/usr\/bin\/docker compose --profile backup run --rm -T backup$/m);
    expect(readFileSync(join(vm.home, ".config/systemd/user/alembic-backup.timer"), "utf8")).toMatch(/OnCalendar=\*-\*-\* 03:17:00 UTC[\s\S]*Persistent=true[\s\S]*WantedBy=timers\.target/);
    expect(vm.systemd()).toMatch(/^systemctl --user enable --now alembic-backup\.timer$/m);
    expect(vm.systemd()).toMatch(/^systemctl --user start alembic-backup\.service$/m);
    expect(vm.systemd()).toMatch(/^journalctl --user -u alembic-backup\.service/m);
    expect(vm.systemd()).not.toMatch(/^systemctl (?!--user)/m);
    expect(existsSync(join(vm.home, "_etc"))).toBe(false);
    expect(vm.docker()).toMatch(/DOCKER_HOST=unix:\/\/\/run\/user\/\d+\/docker\.sock build -q -t alembic-backup:pg17/);
    expect(vm.sudo()).toBe("");
    expect(vm.ssh()).not.toMatch(/sekrit/);
    expect(vm.ssh()).not.toMatch(SUDO);
  });

  it("backup in system mode still installs system units through sudo (a VM of its own)", () => {
    const vm = fakeVm({ mode: "system" });
    const r = run("apps/backup/scripts/deploy-production.sh", envText({ VM_DOCKER: null, VM_USER: "ubuntu" }), { args: [], vars: vm.vars });
    expect(r.code, r.out).toBe(0);
    expect(service(vm.compose(), "backup")).toMatch(new RegExp(`^    user: "${ME.uid}:${ME.gid}"`, "m"));
    expect(vm.sudo()).toMatch(/^docker build -q/m);
    expect(vm.sudo()).toMatch(/^tee \/etc\/systemd\/system\/alembic-backup\.service$/m);
    expect(readFileSync(join(vm.home, "_etc/alembic-backup.service"), "utf8")).toMatch(/After=docker\.service network-online\.target/);
    expect(vm.sudo()).toMatch(/^systemctl enable --now alembic-backup\.timer$/m);
  });

  it("keep-now runs the job through production's own Docker", () => {
    const vm = fakeVm({ mode: "rootless" });
    writeFileSync(join(vm.home, "alembic-production/compose.yaml"), "services:\n  backup:\n    image: x\n");
    const r = run("apps/backup/scripts/keep-now.sh", envText(), { args: ["--name", "kept-1"], vars: vm.vars });
    expect(r.code, r.out).toBe(0);
    expect(vm.docker()).toMatch(/DOCKER_HOST=unix:\/\/\/run\/user\/\d+\/docker\.sock compose --profile backup run --rm -T backup node \/app\/backup\.mjs --keep kept-1/);
    expect(vm.sudo()).toBe("");
  });

  it("restore drill --on-vm: rootless names production's daemon, never sudo", () => {
    const t = readFileSync(join(REPO, "apps/backup/scripts/restore-drill.sh"), "utf8");
    const rootless = t.slice(t.indexOf('if [[ "$VM_DOCKER" == rootless ]]'), t.indexOf("  else\n    on_vm"));
    expect(rootless).toMatch(/\$VM DOCKER_HOST=unix:\/\/\/run\/user\/\$VM_UID\/docker\.sock docker"/);
    expect(rootless).not.toMatch(/sudo docker/);
  });

  it("no production script calls sudo outside the system-mode branches", () => {
    for (const s of SCRIPTS.filter((x) => !x.includes("bootstrap"))) {
      const t = readFileSync(join(REPO, s), "utf8");
      const lines = t.split("\n").filter((l) => /\bsudo\b/.test(l) && !/^\s*#/.test(l));
      for (const l of lines) expect(l, s).toMatch(/UNITS_WHERE='\[ "\$DMODE" = system \] \|\| exit 1; put\(\) \{ sudo tee|\$VM sudo docker"$/);
    }
    const g = readFileSync(join(REPO, "ops/production/guard.sh"), "utf8");
    const rootlessPrelude = g.slice(g.indexOf('if [[ "$mode" == rootless ]]'), g.indexOf("  else\n    # shellcheck disable=SC2016\n    printf '%s' '[ ! -e ~/.config/systemd/user/docker.service ]"));
    expect(rootlessPrelude).toMatch(/DMODE=rootless/);
    expect(rootlessPrelude).not.toMatch(/DMODE=system/);
    expect(rootlessPrelude).not.toMatch(SUDO);
    const b = readFileSync(join(REPO, "ops/production/bootstrap-vm.sh"), "utf8");
    const rootlessBoot = b.slice(b.indexOf("  # Rootless: production's own Docker daemon"), b.indexOf("umask 077; mkdir -p \"$R/web\""));
    expect(rootlessBoot).not.toMatch(SUDO);
    expect(rootlessBoot.length).toBeGreaterThan(1000);
  });
});
