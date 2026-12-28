# Production runbook (S6 minimal-cost setup)

The plan behind this: [production-hosting-plan.md §Start: minimal cost](../specs/v3/production-hosting-plan.md)
(approved by the owner 2026-11-21). Production mirrors testing: one Oracle Always Free VM runs **web, worker,
gateway, fetch proxy** in docker compose behind a **Cloudflare tunnel**; the database and sign-in are the existing
**Supabase production project (free plan)**; files are on **R2** (bucket `alembic-sources`); **backups** go to their own
R2 bucket (`alembic-backups`); AI is on the owner's **Anthropic credit** (Console spend limit just under $400/month);
assistant jobs run on a **second free instabox account** made for production at the switch.

In use: production has run on this setup since the switch on 2026-11-25 (`yu-oracle1`, https://alembic.orz.how). Note
2026-12-27: the old production's Vercel project and Fly app `alembic-worker` have been deleted, so the rollback to
them in §The switch no longer exists; recovery is §Rebuild the VM from scratch and §Restore drill.

**Owner decision 2026-11-24:** production runs on `yu-oracle1`, a machine **shared** with the owner's other services,
as the user `alembic` with **its own rootless Docker** (`VM_DOCKER=rootless`, §Shared machine). The scripts keep the
older mode (`VM_DOCKER=system`, the default: the machine's Docker through sudo) for a VM of production's own.

## What's where

| Place | Holds |
|---|---|
| **The Mac** | `~/alembic-production.env` (mode 600; every setting and secret, the only copy besides the services themselves), `~/alembic-production-app.pem` (the GitHub App's private key), `~/.ssh/alembic_production_ed25519` (SSH to the VM), this repo with the deploy scripts. The **age private key** for backups is in the password manager, copied to a file only for a restore drill. |
| **The production VM** | `~/alembic-production/`: `.production-ref` (marker), `.docker-mode` (`rootless` or `system`), `compose.yaml`, `web/ worker/ gateway/ fetch-proxy/ backup/` (bundles), `*.env` (written by the deploy scripts, mode 600), `gateway-data/` (the gateway's unrecorded-usage journal, the only file made on the VM; the gateway runs as the VM user, so the journal is that user's and the nightly backup, the same user, copies it to R2), `backup-work/` (scratch, empty between runs). systemd: `alembic-backup.timer` (rootless: a **user** timer in `~/.config/systemd/user/`, next to the user's `docker.service`; images and containers in `~/.local/share/docker`). Nothing on it is unique: everything can be rebuilt from the Mac. |
| **Supabase** | the database (incl. `auth`), sign-in. No backups on the free plan: ours are below. |
| **R2** | `alembic-sources` (course sources), `alembic-backups` (`db/<stamp>.dump.age`, `journal/<stamp>.jsonl.age`, `keep/` for permanent records, `storage/` when the optional storage copy is on). |
| **GitHub** | the courses (the permanent store), the App. |

## The guard (why a production script can't hit testing, and the other way round)

- `ops/production/guard.sh` holds **`PRODUCTION_REF`**: the production Supabase project's ref, **filled in by the owner**
  (not a secret). Until it is filled in, every production script refuses.
- Every production script sources the guard first. The guard's own settings (`PRODUCTION_REF`, the testing ref, host
  and key, `DRY_RUN`, where the env files are) are read-only before the env file is read, and so are its functions;
  the env file may hold only `NAME=value` lines and comments, and one that sets any guard setting (or `PATH`, `HOME`,
  `IFS`, …) is refused before it is read; after reading it the guard checks its settings again. It refuses unless: the
  env file exists and is mode 600; it never mentions the testing ref (`whbhiqnzknxnaxlulqga`) or
  `alembic-test.orz.how`, even in a comment; `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` are exactly
  `https://<PRODUCTION_REF>.supabase.co`; every database address (the known names and any other postgres address in
  the file) names the production ref **in its user** (`<role>.<ref>`, the pooler) **or host** (`db.<ref>.supabase.co`),
  never just somewhere in it; `VM_HOST` is set and is not the testing VM, as written or as `ssh -G` resolves either
  (an alias in `~/.ssh/config` pointing at the testing machine counts); none of `R2_BUCKET`, `R2_ACCESS_KEY_ID`,
  `R2_SECRET_ACCESS_KEY`, `INSTABOX_API_KEY`, `INSTABOX_SANDBOX_ID`, `GITHUB_APP_ID`, `RESEND_API_KEY`,
  `SUPABASE_SECRET_KEY` equals testing's, and the backups bucket and token are not testing's sources ones (it reads only
  those lines and `VM_HOST` from `~/alembic-testing.env`, at run time, and prints no value); the SSH key is not the
  testing key.
- On the VM, every remote command first checks `~/alembic-production/.production-ref` equals `PRODUCTION_REF` (written
  by `bootstrap-vm.sh`), so a deploy can't land on a machine not set up as this production, and that
  `~/alembic-production/.docker-mode` (none = `system`) is the env file's `VM_DOCKER`, so a machine set up rootless never
  gets a sudo command and the other way round. In rootless mode it then checks, every time, that the user is not root
  and in none of the groups `docker`, `sudo`, `admin`, `wheel`, `lxd`, can't write `/var/run/docker.sock`, and that
  the daemon at `DOCKER_HOST=unix:///run/user/<uid>/docker.sock` (set there, never taken from anywhere else) answers
  and says it is rootless; otherwise it refuses before any docker command.
- `VM_DOCKER` comes only from the env file (a `VM_DOCKER` in the caller's shell is ignored), must be `system` or
  `rootless`, and is read-only once read; rootless refuses `VM_USER=root`. The env file may not set `DOCKER_HOST`,
  `DOCKER_CONTEXT`, `DOCKER_CONFIG` or `XDG_RUNTIME_DIR` (refused like the guard's own settings).
- The backup container checks again: its database address must name `BACKUP_EXPECTED_REF` in its user or host and
  never the testing ref anywhere.
- The testing scripts keep their own guard, `ops/testing/guard.sh` (never the production one): every database address
  in `~/alembic-testing.env` must name the testing ref in its user or host, the file may never mention the production
  ref (once filled in; only that line of `ops/production/guard.sh` is read), and `SUPABASE_URL` must be testing's.
  Check the testing env file without deploying: `zsh -c 'cd apps/web && . ../../ops/testing/guard.sh && echo passes'`.
- Every production script has `--dry-run`: the guard runs, then it prints what it would do (env files by **name**
  only, never values) and stops before building or sending anything. The deploy scripts' dry run also runs the
  migration guard (§Deploying: migrations first), which reads the database once (read-only).

## `~/alembic-production.env`

Start from the template below, with production values only; don't copy the testing file (the guard refuses testing's
values, ref and site). The web gets every name in the file except the deploy's, the backup's, the tunnel's and the AI
key. One `NAME=value` per line; comments allowed.

```bash
SUPABASE_URL=https://<PRODUCTION_REF>.supabase.co
NEXT_PUBLIC_SUPABASE_URL=https://<PRODUCTION_REF>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SECRET_KEY=
DATABASE_URL_POOLER=postgresql://postgres.<PRODUCTION_REF>:<password>@<pooler host>:5432/postgres
FETCH_PROXY_DATABASE_URL=postgresql://alembic_fetch_proxy.<PRODUCTION_REF>:<password>@<pooler host>:5432/postgres
BACKUP_DATABASE_URL=postgresql://postgres.<PRODUCTION_REF>:<password>@<pooler host>:5432/postgres
NEXT_PUBLIC_APP_URL=https://alembic.orz.how
APP_URL=https://alembic.orz.how
ALEMBIC_V3_COURSES=1
ALEMBIC_CSP=enforce
TRY_GATEWAY_URL=http://gateway:4100
VM_HOST=yu-oracle1
VM_USER=alembic
VM_DOCKER=rootless
CLOUDFLARE_TUNNEL_TOKEN=
ANTHROPIC_API_KEY=
R2_ACCOUNT_ID=
R2_BUCKET=alembic-sources
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
BACKUP_R2_ACCOUNT_ID=
BACKUP_S3_BUCKET=alembic-backups
BACKUP_S3_ACCESS_KEY_ID=
BACKUP_S3_SECRET_ACCESS_KEY=
BACKUP_AGE_RECIPIENT=age1...
BACKUP_PG_MAJOR=17
GITHUB_APP_ID=
GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=
GITHUB_TEMPLATE_OWNER=
GITHUB_PUBLIC_TEMPLATE=
GITHUB_PRIVATE_TEMPLATE=
RESEND_API_KEY=
EMAIL_FROM=
ACTION_LINK_SECRET=
RATE_LIMIT_SECRET=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
INSTABOX_API_KEY=
INSTABOX_SANDBOX_ID=
```

What each holds:

| Name | What |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | `https://<PRODUCTION_REF>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` | the production project's keys (the web deploy refuses an anon JWT whose `ref` isn't production's or whose role isn't `anon`, and a secret key there) |
| `DATABASE_URL_POOLER` | **session** pooler (5432), `postgres.<ref>` user: web, worker, gateway. Never the transaction pooler (6543): from the VM's rootless Docker its connections wedged after a larger result and the worker's passes waited for ever (2026-11-25; the guard refuses 6543) |
| `FETCH_PROXY_DATABASE_URL` | the `alembic_fetch_proxy` role's pooler address (migration 0098's OWNER STEP) |
| `BACKUP_DATABASE_URL` | **session** pooler (port **5432**), `postgres.<ref>` user: pg_dump needs a session; the free plan's direct host is IPv6-only |
| `NEXT_PUBLIC_APP_URL`, `APP_URL` | `https://alembic.orz.how` (or the temporary hostname before the switch) |
| `VM_HOST`, `VM_USER` | the production VM; `PROD_SSH_KEY` if not `~/.ssh/alembic_production_ed25519` |
| `VM_DOCKER` | `rootless` (production's own rootless Docker as `VM_USER`, never sudo: a shared machine) or `system` (default: the machine's Docker through sudo, a VM of production's own); never passed to any service |
| `CLOUDFLARE_TUNNEL_TOKEN` | the production tunnel's token |
| `ANTHROPIC_API_KEY` | the production key (gateway; the worker's own AI calls) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET=alembic-sources` | sources |
| `BACKUP_R2_ACCOUNT_ID`, `BACKUP_S3_BUCKET=alembic-backups`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | the backups bucket's **own** token (Object Read & Write on that bucket only) |
| `BACKUP_READ_ACCESS_KEY_ID`, `BACKUP_READ_SECRET_ACCESS_KEY` | optional: a read-only token for the drill |
| `BACKUP_AGE_RECIPIENT` | the age **public** key (`age1…`) |
| `BACKUP_PG_MAJOR` | the server's Postgres major version (default 17; check Supabase → Settings → Infrastructure) |
| `INSTABOX_API_KEY`, `INSTABOX_SANDBOX_ID`, `ALEMBIC_AGENT_*`, … | the production instabox (second free account) and the assistant's settings, passed to the worker when present |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | required by the web deploy (built into the browser bundle) |
| `BACKUP_STORAGE_BUCKETS` | optional: Supabase storage buckets copied by the nightly backup, e.g. `assistant-releases` (uses `SUPABASE_URL` and `SUPABASE_SECRET_KEY`; see §Backups) |
| `GITHUB_APP_*`, `GITHUB_TEMPLATE_OWNER`, `GITHUB_*_TEMPLATE`, `GITHUB_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `ACTION_LINK_SECRET`, `RATE_LIMIT_SECRET`, `VAPID_*`, … | production values (own App, own Resend key) |

Check the names before the first deploy: `apps/web/scripts/deploy-production.sh --dry-run` lists what web.env and the
build get (names only); compare with the names (only) the app reads in the repo's `.env.example`.

## Shared machine (rootless mode, `VM_DOCKER=rootless`)

Production on `yu-oracle1` shares the machine (1 core, ~5.9 GB RAM, 2 GB swap, ~20 GB free disk, cgroup v2) with the
owner's other services (Caddy, a Postgres container, …) under the machine's own Docker, whose `docker` group holds
`ubuntu`. Production runs entirely as the user `alembic` with **its own rootless Docker daemon** (a systemd `--user`
service; socket `/run/user/1002/docker.sock`), so nothing in the production path uses sudo and production's containers
never have root on the host: a container's root is `alembic` on the host, any other container user one of `alembic`'s
subordinate ids (231072…296607).

What this does and doesn't separate:

- `alembic` is in no group that is root on the machine (`docker`, `sudo`, `admin`, `wheel`, `lxd`, `incus-admin`,
  `libvirt`, `disk`; checked before every remote command; a sudoers rule naming `alembic` directly can't be seen from
  there: don't make one): production can't see or touch the other services' containers, and its own daemon's socket is in `/run/user/1002` (mode 700): ordinary users can't
  reach production's containers.
- The containers can't reach the host's `127.0.0.1` (rootlesskit's `--disable-host-loopback`, pinned by a drop-in the
  bootstrap writes): the other services' local ports (Caddy's admin API, a local Postgres) are closed to them. They can
  reach what any process of `alembic` can over the network (the internet through slirp4netns; addresses on the
  machine's other interfaces), as before; the fetch proxy still refuses private addresses. That includes Oracle's
  instance metadata at `169.254.169.254` (any local user can read it too; it matters only for a request forgery in
  the web or the worker, which have no address policy of their own). Optional root step to close it to production:
  `sudo iptables -I OUTPUT -m owner --uid-owner alembic -d 169.254.169.254 -p tcp --dport 80 -j REJECT` (slirp4netns
  sends as `alembic`), made persistent by a root oneshot unit (yu-oracle1: `alembic-no-metadata.service`). **Only port
  80:** on Oracle, 169.254.169.254 is also the VCN's DNS resolver (port 53) and NTP; blocking the whole address breaks
  every name lookup in production's containers (found 2026-11-24: the backup image's `apk add` failed).
- The database owner's password is never on a command line there (`pg_dump` gets it in its environment), nor any
  other secret: every env file goes over ssh's stdin, the tunnel token too.
- **Not** separated: anyone who is root on the machine, which includes every member of the machine's `docker` group
  (`ubuntu`): they can read `/home/alembic` and production's env files. That is the owner, by design; keep the `docker`
  group to the owner's own account.
- No service publishes a port (the tunnel dials out; the services talk on the compose network as on testing), so
  rootless port forwarding isn't used.

### The owner's one-time root steps (done 2026-11-24)

The bootstrap checks each of these (read-only) and refuses, naming the step, if one is missing:

```bash
sudo adduser --disabled-password --gecos '' alembic          # uid 1002; not in docker or sudo; home mode 700
sudo usermod --add-subuids 231072-296607 --add-subgids 231072-296607 alembic   # if adduser didn't add a range (from 100000 up, no other user's, above every uid)
sudo loginctl enable-linger alembic                           # its systemd (Docker, the backup timer) runs without a login
sudo mkdir -p /etc/systemd/system/user@.service.d
printf '[Service]\nDelegate=cpu cpuset io memory pids\n' | sudo tee /etc/systemd/system/user@.service.d/delegate.conf
sudo systemctl daemon-reload                                  # then reboot (or restart user@1002.service)
sudo apt-get install -y uidmap slirp4netns dbus-user-session docker-ce-rootless-extras
# Ubuntu 24.04 restricts unprivileged user namespaces: an AppArmor profile that allows them for rootlesskit
sudo tee /etc/apparmor.d/usr.bin.rootlesskit <<'P'
abi <abi/4.0>,
include <tunables/global>
"/usr/bin/rootlesskit" flags=(unconfined) {
  userns,
  include if exists <local/usr.bin.rootlesskit>
}
P
sudo apparmor_parser -r /etc/apparmor.d/usr.bin.rootlesskit
# then: ~alembic/.ssh/authorized_keys gets ~/.ssh/alembic_production_ed25519.pub (mode 600)
```

Optional, recommended: a hard ceiling on everything `alembic` runs (containers, plus its Docker daemon, rootlesskit and
slirp4netns, about 100–150 MB on top of the caps below): `sudo systemctl set-property user-1002.slice MemoryMax=2300M
CPUWeight=80` (the caps add up to 1.95 GB while the backup runs; the other services then never lose memory to
production, and production gets a little less CPU than an equal share when the machine is busy).

### What the bootstrap does as `alembic`

`ops/production/bootstrap-vm.sh` (with `VM_DOCKER=rootless`): the checks above, the subordinate id range also from
100000 up and shared with no other user or account (and refuses on a machine with a testing setup it can see, as
before; other users' homes are closed to `alembic`, so the Mac-side check that `VM_HOST` isn't the testing VM is what
counts there); `~/.config/docker/daemon.json` with rotated json-file logs (10 MB × 3) when there is none; the
drop-in `~/.config/systemd/user/docker.service.d/alembic.conf` (no host loopback); `dockerd-rootless-setuptool.sh
install` when `~/.config/systemd/user/docker.service` isn't there yet; `systemctl --user enable --now docker`; checks
the daemon says it is rootless and can cap memory and CPU (swap limits: a note if not) and that a container can't
reach the host's sshd through `10.0.2.2` (the host loopback is really closed); a `DOCKER_HOST` line in
`~/.bashrc` for interactive logins; then the folder, markers, compose file and tunnel as in system mode.

### Network notes (found 2026-11-25)

- **Session pooler only** (port 5432) for every database address: see the env table. Through the transaction pooler (6543) a connection from rootless Docker wedged after its first larger result (a test reproduced it outside Alembic's code; the same test through 5432 never failed).
- Rootless Docker's MTU is set to 1500 (`DOCKERD_ROOTLESS_ROOTLESSKIT_MTU=1500` in `~/.config/systemd/user/docker.service.d/alembic.conf`; the VM's NIC uses Oracle's 9000). It was tried for the wedge above and did not cause or fix it; kept as the conservative value.
- The worker fails a statement after 60 s with no answer, logs it by its first words and rebuilds its pool; a scheduled pass still running after 2 minutes is logged once a minute.

### Memory and CPU

Every service is capped in `compose.yaml` (written by the bootstrap and the deploy scripts when the service is added),
with rotated logs (json-file, 10 MB × 3: at most ~180 MB of logs) and `restart: unless-stopped` (the backup is a
one-shot run, never restarted):

| Service | Memory | Swap on top | CPU share | Why this size |
|---|---|---|---|---|
| web | 1024 MB (heap 768 MB; was 512 MB until a course bring-in ran out of heap, 2026-11-26) | 256 MB | 1024 | Next.js standalone server, ~150–250 MB at rest; peaks are a course archive built or read in memory (the assistant's pull, the hand-out bundle): fits a course of roughly 100 MB of files; a bigger one slows down in swap rather than being killed. The `.next/cache` tmpfs counts against it, so it is capped at 64 MB. |
| worker | 640 MB | 256 MB | 512 | committer, schedules, site builds (a child process, in the same cap) and up to two commits' archives at once; background work yields CPU to the web and the tunnel. |
| gateway | 160 MB | none | 512 | a streaming relay: Node itself plus a few calls in flight. |
| fetch proxy | 160 MB | none | 256 | runs as `nobody`. Node's heap at 96 MB, reads budgeted at 64 MB (`FETCH_PROXY_MEMORY_MB=64`, `FETCH_PROXY_MAX_READS=2`): two 5 MB pages at once, or one up to ~10 MB (larger pages are cut there; testing allows 20 MB with 120 MB in 256 MB). |
| tunnel | 96 MB | none | 1024 | cloudflared uses ~30–50 MB; every request passes through it. |
| backup (nightly) | 384 MB | none | 128 | pg_dump streams to `backup-work/`, encryption and upload stream; a storage-copy object is held whole (Supabase free caps a file at 50 MB). |
| restore drill (`--on-vm`, by hand) | 768 MB | none | — | the throwaway Postgres for the restore. |

Total: 1.57 GB of caps for the always-on services, 1.95 GB while the backup runs; expected use at rest about
0.5–0.8 GB plus the daemon's ~0.1–0.15 GB. These are estimates from the apps' design (not measured on testing): after
the first deploy check `docker stats --no-stream` as `alembic` and adjust. To change a cap: edit it in the deploy script
(so a rebuild keeps it) and in `~/alembic-production/compose.yaml` on the VM, then `docker compose up -d <service>`.
CPU shares only order production's own containers among themselves (they sit in `alembic`'s user slice); production's
share against the other services is the slice's (the optional `CPUWeight` above).

Swap only where a rare peak should slow down rather than be killed (web, worker: a big archive); the always-small
services get none, so a leak there is killed and restarted at once instead of spreading into the machine's shared swap.

### Who owns what (uid mapping)

Container root (0) is `alembic` (1002) on the host; container uid *n* ≥ 1 is 231072 + *n* − 1 on the host. So:

- web and worker run as the image's root (node:22-alpine has no `USER`), i.e. as `alembic`: they read their
  bind-mounted bundles, owned by `alembic`, as owner. The cost: a container escape from them lands as `alembic`, which
  holds the env files. Running them as a non-root user (a subordinate id on the host) needs their write paths checked
  (the web's cache tmpfs, the worker's site builds) on testing first: a follow-up, not done here.
- the fetch proxy, which reads untrusted pages, runs as `nobody` (65534: a subordinate id on the host, not `alembic`);
  it is read-only and writes nothing; its bundle is made world-readable inside `~/alembic-production` (mode 700).
- the gateway and the backup run as `user: "0:0"` (rootless) instead of the VM user's uid:gid (system mode): uid 1002
  *inside* the namespace would be subordinate id 232073 on the host and couldn't write `gateway-data/` (mode 700,
  `alembic`'s). As 0:0 the gateway writes the journal (mode 600) as `alembic` on the host, and the backup (0:0, no
  capabilities, read-only) reads it as its owner. Anything a container left there under another id is handed back by
  the deploy (`own`: `chown -R 0:0` from inside a throwaway container, only when needed).
- the worker's `npm ci` container writes `node_modules` as `alembic`; no chown needed.
- the tunnel (cloudflared runs as uid 65532 in its image) maps to a subordinate id; it has no bind mount.

### Logs and everyday commands, as `alembic`

```bash
ssh -i ~/.ssh/alembic_production_ed25519 alembic@yu-oracle1
cd ~/alembic-production                      # DOCKER_HOST is set for interactive logins (~/.bashrc)
docker compose ps                            # production's own containers only
docker compose logs --tail 50 web            # also worker, gateway, fetch-proxy, tunnel
docker stats --no-stream                     # memory and CPU against the caps
journalctl --user -u alembic-backup -n 30    # the nightly backup
systemctl --user list-timers alembic-backup.timer
journalctl --user -u docker -n 30            # production's Docker daemon
```

### Recovery

- **The daemon is down** (containers gone, `docker ps` can't connect): `systemctl --user restart docker`; the services
  come back by themselves (`restart: unless-stopped`). After a reboot it starts on its own (linger).
- **The daemon won't start:** `journalctl --user -u docker -n 50`. Usual causes: a root step undone (delegation,
  AppArmor profile, subuid range, linger), or `XDG_RUNTIME_DIR` missing (log in again over ssh, not with `su`).
  Run `ops/production/bootstrap-vm.sh --dry-run` then without: it names the missing root step.
- **Start the rootless Docker afresh** (rebuilds images and containers; the VM holds nothing unique):
  `docker compose down; systemctl --user stop docker; dockerd-rootless-setuptool.sh uninstall -f;
  rootlesskit rm -rf ~/.local/share/docker; rm ~/.config/systemd/user/docker.service`, then the bootstrap and the deploys
  (gateway first; its journal folder stays).
- **A container is killed for memory** (`docker inspect -f '{{.State.OOMKilled}}' <container>` is true, or the
  restart count climbs): raise its cap (above).

## Backup key (once)

age, because it is one small key pair, no keyring, and a standard file format: `age-keygen -o alembic-backup.agekey`
(or the TypeScript `age-encryption` package the scripts use; the format is the same). Put the **public** key line
(`age1…`) in the env file as `BACKUP_AGE_RECIPIENT`; keep the file with the `AGE-SECRET-KEY-1…` line **only** in the
password manager. Losing it makes every backup unreadable; the VM never sees it.

## Deploying: migrations first (the migration guard)

Found 2026-11-30: a testing worker deploy went out with code that needed migrations 0107/0108 before they were applied;
the worker crash-looped on `column j.kind does not exist` and saving stopped until it was rolled back. So every deploy
script (`apps/{web,worker,gateway,fetch-proxy}/scripts/deploy-testing.sh` and `deploy-production.sh`,
`apps/backup/scripts/deploy-production.sh`: the backup calls `backup_record`, 0101) calls `migration_guard` (in
`ops/testing/guard.sh` / `ops/production/guard.sh`) after its own checks and **before anything is built or sent**,
dry run included:

- It runs `ops/check-migrations.ts` (`apps/backup/src/migration-guard.ts`): every file in `supabase/migrations/` must be
  recorded in the target's `supabase_migrations.schema_migrations`, as the owner records them (version = the file's
  number, name = the rest; when numbers repeat the first file's name is recorded and the number counts for all its
  files; A1 recorded production's the same way). ONE read-only query (`select version from
  supabase_migrations.schema_migrations`, in a read-only transaction) on `DATABASE_URL_POOLER`, read from the
  environment the guard loaded; the address is never on a command line or printed, and a failed read is reported by
  its code only (and refuses: no records read = no deploy).
- If any is missing it refuses, lists the missing files in order, and prints the SQL-editor form for each version:

  ```sql
  begin;
  -- paste the whole of supabase/migrations/0107_v3_assistant_conversations.sql here
  insert into supabase_migrations.schema_migrations (version, name) values ('0107', 'v3_assistant_conversations');
  commit;
  ```

  The same blocks with each file's text already in them are written to `$TMPDIR/alembic-pending-migrations-<testing|production>.sql`
  (mode 600): open it, paste it whole into the SQL editor, run, then run the deploy again. Read each migration's header
  first (READ-ONLY PRE-CHECK, OWNER STEP).
- When it passes it prints `migrations: every one in supabase/migrations is recorded in <target> (N versions, newest NNNN)`.
- `--allow-pending-migrations=NNNN[,NNNN…]` lets **exactly those** versions stay unapplied, and only for a migration
  whose header says the code goes first (`DEPLOY ORDER: CODE FIRST`: it drops or narrows something the running code
  still uses; the refusal points such a file at the flag). Deploy, then apply it at once. Any other missing migration
  still refuses; there is no blanket skip ("this code doesn't use the new migration" is not a reason: apply it first,
  migrations are written to run before the code that needs them).
- The testing scripts take `--dry-run` too: the guard and the migration check, then they stop (nothing built or sent).
- Tests only: `ALEMBIC_MIGRATIONS_RECORDED` names a file of recorded versions read instead of the database (every run
  says `TEST FIXTURE`); an env file that sets it is refused by both guards.

## Rebuild the VM from scratch (target: under an hour)

1. A machine: either a shared one set up as in §Shared machine (the owner's root steps, `VM_USER=alembic`,
   `VM_DOCKER=rootless`), or an Always Free A1 VM of its own (Ubuntu 24.04, ~2 OCPU / 12 GB; `VM_USER=ubuntu`,
   `VM_DOCKER=system`). Add `~/.ssh/alembic_production_ed25519.pub` to `VM_USER`'s `authorized_keys`, note the address
   → `VM_HOST`. (No open inbound port is needed: the tunnel dials out.)
2. `ops/production/bootstrap-vm.sh --dry-run`, then without `--dry-run`: rootless: checks the root steps and installs
   production's own Docker; system: installs Docker. Both write the markers, the base `compose.yaml` (web + tunnel) and
   `tunnel.env`, and start the tunnel.
3. **If the old VM still runs, stop it now**, before anything starts on the new one: `docker compose down` in its
   `~/alembic-production` (as its `VM_USER`; `sudo docker compose down` on a system-mode VM) (two workers must never
   run at once: both would commit and run the schedules). Copy its
   `gateway-data/unrecorded-usage.jsonl` to the new VM's `~/alembic-production/gateway-data/` if it is reachable;
   otherwise decrypt the newest `journal/<stamp>.jsonl.age` from R2 to that place (lines still unrecorded are replayed,
   idempotently, when the gateway starts).
4. Deploy, in this order (each prints its own check; each first checks every migration is recorded, §Deploying):
   1. `apps/gateway/scripts/deploy-production.sh`
   2. `apps/fetch-proxy/scripts/deploy-production.sh`
   3. `apps/worker/scripts/deploy-production.sh`
   4. `apps/web/scripts/deploy-production.sh`
   5. `apps/backup/scripts/deploy-production.sh --run-now` (installs the nightly timer and takes a backup now)
5. Check: `https://alembic.orz.how/api/health` answers 200; `/admin/health` all green, "Backup age" a few minutes.
6. Delete the old VM.

## The switch (S8), from the plan

> Done 2026-11-25. Kept as the record of how it was done. The rollback steps below pointed at Vercel and the Fly
> worker, which have since been deleted (note 2026-12-27).

1. Owner creates the accounts and resources (plan §Owner checklist), fills in `PRODUCTION_REF` in
   `ops/production/guard.sh`, writes `~/alembic-production.env`.
2. Scripts: built (this runbook).
3. VM up (above), first on a temporary hostname (e.g. `alembic-next.orz.how` as the tunnel's public hostname), against
   **a copy**: restore a production backup into a throwaway Postgres on the VM and rehearse the A1 reset on it
   (§The A1 reset → Rehearsal: `restore-drill.sh … --on-vm --then a1-reset`). First backup taken, first restore drill
   passed (below).
   The first backup runs against the real project's **pre-v3 schema**, which has no `backup_record` yet (migration
   0101 comes with the reset): the job detects that, takes and stores the backup all the same, and only skips the
   record (the log says "not recorded: backup_record is not in this database"); the run is not failed. "Backup age"
   on `/admin/health` starts after 0101. Don't apply 0101 to the old schema early: the reset brings it.
   **Rollback rehearsal:** take a kept copy (`apps/backup/scripts/keep-now.sh --name rehearsal-<date>`), run the
   restore drill on it (`restore-drill.sh --identity … --key keep/rehearsal-<date>.dump.age`), and time the way back
   on the temporary hostname: point it at the Vercel deployment and back again in Cloudflare. Write down the minutes it
   took; the real rollback is the same steps (below).
4. Gate G9 on testing (full blind round as a new visitor and a new educator); the owner picks the date.
5. Cut-over window (A1), in this order:
   1. **Stop every writer of the old production:** pause the Vercel project (or take `alembic.orz.how` off it) and stop
      the Fly worker (`fly scale count 0 -a alembic-worker`). Nothing writes to the database from here on.
   2. **Final dump**, now that nothing changes it: `apps/backup/scripts/keep-now.sh --name old-production-final-<YYYY-MM-DD>`
      runs the installed backup job once with `--keep`: `keep/old-production-final-<date>.dump.age` in the backups
      bucket (size and checksums checked; an existing name is never overwritten; retention never touches `keep/`).
   3. **The A1 reset** (§The A1 reset → At the switch): `--dry-run`, `--trial`, then the reset itself; it keeps the
      accounts and applies every migration (0101 included) in one transaction.
   4. Deploy against the real project → GitHub App: v3 permissions, webhook URL and secret → Cloudflare:
      `alembic.orz.how` from the Vercel CNAME to the production tunnel's public hostname → smoke test: sign in, create,
      save, publish, open the site, run one assistant job (production instabox).
   **Rollback** (within the two weeks): stop the VM's compose project, restore `keep/old-production-final-<date>`
   into the project (§A real restore), unpause Vercel, `fly scale count 1 -a alembic-worker`, point
   `alembic.orz.how` back to the Vercel CNAME.
6. Move the courses in (A14).
7. After: uptime checker on `/api/health`; the first nightly backup in R2 and "Backup age" green; monitoring emails
   reach the owner; Vercel and the Fly worker stopped (two weeks' rollback = restore the final dump + point DNS back),
   then deleted.

### The A1 reset (keeping accounts)

What it does (DecisionLog 2026-11-24 "A1 keeps accounts"; code `apps/backup/src/a1-reset.ts`, runner
`ops/production/a1-reset.ts`): in **one transaction**, it checks the target, saves the kept rows (every
`public.profiles` row, `admin_bootstrap_logins`, `admin_audit`) into temporary tables, drops every object in `public`
(the schema itself, its grants and Supabase's default privileges stay), applies migrations 0001…0035, puts the kept rows
back, applies 0036…the newest (each recorded in `supabase_migrations.schema_migrations` as testing's script records
them), gives any account without a profile one, and verifies: the kept rows identical, one profile per account, every
account readable by the sign-in service (0097/0102's repairs ran on production's old rows), every migration recorded,
the schema's fingerprint. Any failure raises and **nothing commits**: no change to the schema, data, roles or jobs. `auth.*` is
never dropped (sign-ins and sessions carry over); courses, documents, discovery rows, research events, AI logs and
reports stay behind, in the final kept dump (step 5.2), and courses come back from their repos (A14).

It refuses: a production run without `--confirm <PRODUCTION_REF>`, an address that isn't the production project's
pooler user or `db.<ref>` host, the testing ref anywhere in the address; a database that already has v3 tables or v3
migration records (a second run), an old schema whose fingerprint differs from the 0001-0035 build (unless that exact
fingerprint is passed with `--accept-old-schema`), an extension living in `public`, objects in `public` owned by another
role, and anything outside `public` that depends on it except the four kinds the migrations make again (the sign-up
trigger on `auth.users`, the staging bucket's storage policies, the presence policies, the realtime publication). It
prints names and counts, never a row's values; the address comes only from `A1_DATABASE_URL` (never argv) and is shown
without its password.

**Rehearsal** (step 3; the owner's age key on the Mac for a few minutes; nothing touches the real project): restore a
production backup into the throwaway container on the VM and run the reset on that copy, exactly as at the switch (psql,
one transaction). The hook marks the copy (`a1_rehearsal.marker`), prints the A1 dry run, runs the reset, prints its
verification and checks that a second run is refused; the container is removed afterwards as always.

```bash
apps/backup/scripts/restore-drill.sh --dry-run --on-vm --then a1-reset                     # the plan; nothing sent
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey --on-vm \
  --key db/20261124T200924Z.dump.age --then a1-reset                                       # today's backup
rm /path/to/alembic-backup.agekey
```

Read in its output: `A1 rehearsal: PASSED`; the kept counts against the live numbers; "accounts without a profile";
the sign-in repairs (rows affected); the "left behind" tables; and the **old schema** line. If it says the old schema
differs from the 0001-0035 build, the `+`/`-` lines list how (names only: e.g. an optional migration never applied, or a
table made by hand; the rehearsal goes on with the copy's fingerprint): when each difference is understood, the switch
needs `--accept-old-schema <fp>` with the fingerprint production's own `--dry-run` prints (read-only, any time). The drill part may say FAILED for "no migration record found" if production
never recorded its migrations (applied in the SQL editor): that is expected before A1 (the reset makes the records), and
the rehearsal's own PASSED is what counts here. On a Mac with Docker, drop `--on-vm`.

**What the rehearsal does not prove:** in the container `postgres` is a superuser and the restore drops owners and
grants, so it proves the data path (checks, kept rows, migrations, repairs, verification), not the project's
permissions (the sign-up trigger on `auth.users`, the storage and realtime policies, a new role). The tests run the
reset as Supabase's non-superuser owner on stand-ins; the first run against Supabase's real permissions is a `--trial`
on the production project. Recommended, the owner's call: one **pre-window trial** at a quiet time on the live project
(`--dry-run`, then `--trial --confirm …`): it rolls back, but while it runs (seconds) it holds locks on every table,
`auth.users` and `storage.objects`, so requests and sign-ins of the old site wait; if the old site holds a lock longer
than 15 s it simply fails (safe). Take the value for `--accept-old-schema`, if one is needed, from production's own
`--dry-run` (a restore can skip objects whose extension the container lacks), not from the rehearsal.

**Testing's fingerprint (read-only, any time before the window):**
`A1_DATABASE_URL='<testing session pooler address>' npx tsx ops/production/a1-reset.ts --fingerprint` prints the v3
schema's fingerprint of testing (definitions and grants, written with the owner as OWNER; no data); `--lines` lists
them. Production should end up with exactly that schema: the trial below is run with `--expect-schema <testing's>`.

**At the switch** (step 5.3; on the Mac in the repo's root, after the old writers are stopped and the final dump is
kept; the production project's session pooler address, port 5432, typed into the shell's environment, never on the
command line):

```bash
read -rs A1_DATABASE_URL && export A1_DATABASE_URL        # paste the production session pooler address, Enter
npx tsx ops/production/a1-reset.ts --dry-run               # every check [ok]; counts as in the rehearsal; "other sessions": no old worker; pg_cron jobs
#   if pg_cron lists alembic-discovery-drain: pause it for the window (0030/0031 schedule it again during the reset):
#   select cron.unschedule('alembic-discovery-drain');   (SQL editor)
npx tsx ops/production/a1-reset.ts --trial --confirm jmvflrhboiflqaiolloh --expect-schema <testing's> [--accept-old-schema <fp>]
#   runs everything, verifies, rolls back: "A1 TRIAL PASSED", "schema fingerprint <S> = the expected one"
npx tsx ops/production/a1-reset.ts --confirm jmvflrhboiflqaiolloh --expect-schema <S> [--accept-old-schema <fp>]
#   the reset: "A1 DONE: committed", then a second run is refused
unset A1_DATABASE_URL
```

If the trial's fingerprint is not testing's, nothing is committed by it anyway: run the trial again with `--lines`
(it prints production's would-be fingerprint lines, `fp …`) and diff them with testing's `--fingerprint --lines`. A
difference in `grant …` lines means the two projects' default privileges differ (Supabase changed its defaults between
the projects' creation); in function bodies or columns, testing carries a migration edited in place after it ran there.
Decide with the owner, then pass the trial's own fingerprint as `--expect-schema` for the real run (it pins the real
run to exactly what the trial built). While the reset runs (seconds), sign-ins and token refreshes wait (the sign-up
trigger on `auth.users` is being made again); nothing is lost.

After it, as for every new project: the fetch proxy role's password (0098's OWNER STEP), a row in `credit_prices` (no
price → every AI ask is refused, ledger-v3 §11), and pg_cron's `alembic-discovery-drain` if pg_cron is enabled
(0030/0031 schedule it themselves when it is: check `select jobname, active from cron.job;`). The first nightly backup
after A1 is recorded (`backup_record`, 0101).

If it fails, the runner looks at the database again on a new connection and says which it is: "the old schema is
still there, nothing was committed" (no change to the schema, data, roles or jobs; fix the cause the message names and
run again), "the v3 schema IS there: the reset committed" (e.g. the connection broke during COMMIT: compare the counts
of `--dry-run` with the trial's before anything else), or "UNKNOWN" (it could not connect: run `--dry-run` first). A
rollback after a committed reset is this runbook's rollback (restore `keep/old-production-final-<date>`).

## Backups

- **What:** every night at 03:17 UTC (+ up to 10 min; a missed night runs at boot) the `alembic-backup` systemd timer
  runs the `backup` compose service (image `alembic-backup:pg<major>`: node 22 + the PostgreSQL client; read-only, no
  capabilities, the VM user on the host, 384 MB): first it removes work folders a killed run left behind, then `pg_dump --format=custom`
  of the whole database (auth included), read back with `pg_restore --list`, encrypted with the age public key,
  uploaded as `db/<stamp>.dump.age` with `Content-MD5` (the store refuses a corrupted body) and its SHA-256 as metadata;
  the stored size, ETag (MD5) and SHA-256 are read back and must match. Then the gateway journal as
  `journal/<stamp>.jsonl.age`, the optional storage copy, retention, and `backup_record` (migration 0101).
- **What decides the run:** the dump and the checked upload. Anything after a good upload (the journal can't be
  read, the storage copy, retention, the record) is a warning in the run's record ("uploaded; journal not copied: …",
  "uploaded; cleanup failed: …") and in the log, never a failed run. A database without `backup_record` (before
  0101) is backed up all the same; the run is just not recorded.
- **Not in the dump:** files kept in Supabase Storage (`pg_dump` has the `storage.objects` rows, not the files).
  The buckets: the staging bucket (24-hour intake of uploads, nothing to keep) and `assistant-releases` (the
  assistant's job releases, named by SHA-256; they can be uploaded again from the Coursewerk release). To copy them
  too, set `BACKUP_STORAGE_BUCKETS=assistant-releases` and redeploy the backup: each night new objects are copied once,
  encrypted, as `storage/<bucket>/<name>.age` (retention never touches `storage/`; the job then also holds the
  project's secret key, besides the database owner's address it already has). The R2 sources bucket is not copied by
  this job.
- **Retention:** 30 daily (the newest backup of each of the 30 newest days that have one) + 12 monthly (the oldest of
  each of the 12 newest months). Done by the job itself (`apps/backup/src/retention.ts`), so no R2 lifecycle rule is
  needed. It deletes only `db/…` and `journal/…` objects that follow the pattern, never `keep/` or `storage/`, and
  nothing at all if the run just made wouldn't be kept. Optional hardening: an R2 bucket lock rule on `db/` and
  `journal/` for 7 days (a stolen VM token then can't wipe the recent ones). Retention does delete young objects in one
  case: two runs on one day (a `--run-now` and the nightly) keep only the day's newest. Under a lock that delete is
  refused; the run is still good, recorded as "uploaded; cleanup failed: …", and a later run deletes the object once
  the lock has lapsed.
- **Seen on `/admin/health`:** "Backup age": amber after 26 h without a good backup (or when the latest try failed),
  red after 50 h (red emails the operators). Production's web and worker get `ALEMBIC_BACKUPS_EXPECTED=1`, so "never
  backed up" is red there; on testing (no backup job) the line says "not set up on this server".
- **By hand:** rootless: `ssh alembic@yu-oracle1 'systemctl --user start alembic-backup.service; journalctl --user -u alembic-backup -n 20'`;
  system mode: `ssh … 'sudo systemctl start alembic-backup.service; sudo journalctl -u alembic-backup -n 20'`.
- **A kept copy** (never deleted): `apps/backup/scripts/keep-now.sh --name <name>` → `keep/<name>.dump.age`.
- **Failure:** the run is recorded with its error (shown on `/admin/health`); the log is in `journalctl --user -u alembic-backup`
  (system mode: `sudo journalctl -u alembic-backup`).
  Usual causes: the session pooler address (must be port 5432), the R2 token, a Postgres major newer than the image's
  client (raise `BACKUP_PG_MAJOR` and redeploy the backup). "journal not copied: EACCES" means the journal isn't the
  VM user's on the host: redeploy the gateway (it runs as that user, 0:0 in the user namespace under rootless Docker,
  and hands it `gateway-data/`). Schemas the `postgres` role can't read: add
  `BACKUP_PG_DUMP_ARGS=--exclude-schema=<name>` and redeploy; check the first dump of the real project in step 3.

## Restore drill (before the cut-over, then monthly)

(`--then a1-reset` adds the A1 rehearsal on the restored copy: §The A1 reset.)

On the Mac, with the age private key in a temporary file:

```bash
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey            # needs Docker on the Mac
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey --on-vm    # no Docker here: the throwaway container runs on the VM (its marker checked first)
rm /path/to/alembic-backup.agekey
```

It downloads the newest `db/…` (or `--key db/<stamp>.dump.age`), decrypts it into a private temp folder, starts a
throwaway `postgres:17-alpine` container **with no network**, creates Supabase's role names, runs
`pg_restore --no-owner --no-acl`, and reports the row counts of the main tables, the newest migration, the newest
recorded backup, and the error lines of the restore (Supabase-only extensions and event triggers are expected there).
**PASSED** needs: the restore ran, `auth.users`, `public.profiles`, `public.packages` exist, `auth.users` and
`public.profiles` hold rows, no restore error on a `public` or `auth` table (its definition or its rows; errors on
Supabase's own schemas and extensions are expected and only listed), a migration record, and the backup under 26 h old
(`--max-age-hours`; not checked for a kept copy, `--key keep/…`). The container and the decrypted file are always removed. Compare the
counts with the live numbers (Supabase table editor) before calling it good.

**A real restore** (production lost): decrypt the newest dump (`age -d -i key db.dump.age > db.dump`) and restore it
into the production project, or a new Supabase project, following Supabase's guide for restoring a `pg_dump` (its own
schemas such as `auth` already exist there: restore `public` and the `auth` rows, not Supabase's internals); rehearse it
once on a scratch project before you need it. A new project means a new ref: update `PRODUCTION_REF`, the env file and
the auth/App URLs, then redeploy everything. Course content is on GitHub regardless; the loss window is up to 24 h of
database-only state.

## Database size (free plan: 500 MB)

The database must stay well under the free plan's 500 MB. What grows: `write_queue` (every save's texts). Since
migration 0104 the worker's `queue-compact` schedule keeps only a small stub of a finished row's payload: after 3 days
for done rows, 14 for refused and bounced; failed rows are kept whole (queue-and-jobs-v3 §10); the log says
`queue-compact: N finished row(s) cleared, X MB -> Y MB`. Postgres reuses the freed space for new rows, but it gives
space already used back to the plan only with a `vacuum full`. Check the size in Supabase → Database → Database size
(or `select pg_size_pretty(pg_database_size(current_database()));`) and per table with
`select relname, pg_size_pretty(pg_total_relation_size(oid)) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by pg_total_relation_size(oid) desc limit 10;`.

**Once per project, after 0104 is applied and the worker has cleared the backlog** (testing: written 2026-11-24, the
table was 591 MB; production: at the switch, after the reset, nothing to clear but harmless):

1. Apply `supabase/migrations/0104_v3_write_queue_retention.sql` (SQL editor, as every migration), then deploy the
   worker. Its log shows `queue-compact: …` lines every 10 minutes while rows are cleared (100 rows per run at most;
   testing's ~950 finished rows clear within about two hours). Done when this says 0:
   ```sql
   select count(*) from public.write_queue
    where compacted_at is null and status in ('done', 'refused', 'bounced', 'failed')
      and status <> 'failed' and finished_at < now() - (case status when 'done' then interval '3 days' else interval '14 days' end);
   ```
2. Give the space back, each statement run **on its own** (VACUUM can't run inside a transaction block), at a quiet
   time:
   ```sql
   vacuum full public.write_queue;
   ```
   ```sql
   analyze public.write_queue;
   ```
   `vacuum full` rewrites the table and holds an exclusive lock on it while it runs: saves wait (the editor keeps the
   text and retries), nothing is lost. With the payloads cleared it copies only a few MB: seconds for ~1,000 rows.
   It needs free space for that copy only (the live rows), not for the old 591 MB.
3. Check the size again (above): `write_queue` should be a few MB plus the last 3 days' saves.

**If the project went read-only** for being over the limit (`show default_transaction_read_only;` says `on`), the
worker can't write and the migration can't be applied. Do the clearing yourself in the SQL editor, starting each run
with `set session characteristics as transaction read write;` (the editor may open a new session per run): apply 0104,
then run `select public.write_queue_compact(100, 3, 14);` again until its `more` is `false` (each call clears at most
~32 MB; about 20 times on testing), then step 2 (with the same first line; if `vacuum full` is still refused there, follow Supabase's guide
"Disabling read-only mode" or ask its support). Supabase lifts read-only mode once the size is under the limit.

## Tests behind this

- `apps/backup/src/production-rootless.test.ts`: rootless mode. The setting (values, only from the env file,
  read-only, no `DOCKER_HOST` & co. in the env file, never in web.env); every dry run rootless and without a sudo
  command; the VM-side guard on a fake VM (production's `DOCKER_HOST`, `--user` units, `CUSER=0:0`; refusals for the
  docker/sudo group, a daemon that isn't rootless, a mode mismatch either way, with no docker or sudo call made); the
  gateway, fetch proxy, backup (`--run-now`) and keep-now deploys run for real against the fake VM (caps, log
  rotation, `user: "0:0"`, user units with `DOCKER_HOST=unix://%t/docker.sock`, nothing in `/etc`, no sudo, no secret
  on a command line), the backup in system mode unchanged.
- `apps/backup/src/production-guard.test.ts`: every refusal of the guard and the VM marker (incl. an env file setting
  guard variables, testing's values, an ssh alias for the testing VM, a ref only in a password), each script's dry run
  (names only, no value ever printed), the web's anon key and explicit build environment, the drill's VM guard,
  keep-now; the testing guard run for real (zsh) on fixture env files.
- `apps/backup/src/migration-guard.test.ts`: the migration guard: what counts as applied (shared numbers, gaps, other
  record formats), the refusal (files in order, the SQL-editor form, the code-first hint), `--allow-pending-migrations`,
  the query and the ready-to-paste SQL run on PGlite against a fake `schema_migrations`, the CLI (address only from a
  variable, never printed, read errors by code), and a static check that every deploy script calls `migration_guard`
  once, after its guard and before any build or send (production: before the dry-run branch).
  `production-guard.test.ts` runs every production and testing deploy script against fixtures: refused with the list
  and the SQL (dry run and real run), the narrow escape, the fixture never from an env file.
- `apps/backup/src/retention.test.ts`, `backup.test.ts`: retention, the container's guard, age round trip, the database
  password never on pg_dump's command line (PGPASSWORD), the
  nightly run with stand-ins (journal unreadable, stale work folders, cleanup/record failures after a good upload, no
  `backup_record`, checksum mismatch, `--keep`), the storage copy, the drill's verdict and its public/auth errors. `packages/notify/src/monitor.test.ts`, `apps/web/src/lib/backup-runs.sql.test.ts`: the signal.
- `apps/backup/e2e/run-local.sh`: the whole pipeline on throwaway local services (Postgres with every migration,
  MinIO for R2, a throwaway age key): backup → checksums → retention → record → a kept copy of a database without
  `backup_record` → `age -d` → restore drill → PASSED.
- `apps/backup/src/a1-reset.sql.test.ts` (PGlite, Supabase's non-superuser owner): the A1 reset on an old production
  built from 0001..0035 with accounts (a banned one, one without a profile, the odd auth rows 0097/0102 repair) and course
  data: the dry run (counts, names, no value), the schema afterwards equal to a fresh build of every migration (full
  fingerprint), kept rows identical, the repairs, a new sign-up's profile, a second run refused; refusals (production
  mode off Supabase, no marker, an old schema that differs until its fingerprint is accepted, v3 migration records, an
  unknown object depending on `public`), atomicity (a failing v3 migration, a wrong expected fingerprint, a migration
  that changes the session: the old database unchanged), a trial rolled back; the runner's address guard and CLI; the
  expected old schema regenerated with `A1_WRITE_EXPECTED=1`.
- `apps/backup/e2e/a1-local.sh` (Postgres 17, `E2E_BIN=…`): the old production dumped, encrypted and put through the
  real restore drill with `--then a1-reset` (psql through the docker stand-in), then `ops/production/a1-reset.ts`
  itself (`--dry-run`, `--trial`, the reset, a second run refused) as the non-superuser owner, the result equal to a
  fresh build and the accounts kept.
- Lint: `shellcheck -x -P SCRIPTDIR -e SC2218 ops/production/*.sh ops/testing/guard.sh apps/*/scripts/deploy-production.sh apps/backup/scripts/*.sh`
  (SC2218 is a false positive of shellcheck 0.11 here); the bootstrap's VM script (the `SH` heredoc) separately with
  `shellcheck -s bash`.
