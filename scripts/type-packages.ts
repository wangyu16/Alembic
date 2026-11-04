/**
 * Vendored type packages (family docs/SITE-TYPE-CONTRACT.md §3, FD-11).
 *
 *   npx tsx scripts/type-packages.ts vendor <folder> --repo <repo> --tag <tag> --commit <sha>
 *     Copies a type package's tagged definition folder into
 *     type-packages/<type>/<major>/ and records where it came from.
 *   npx tsx scripts/type-packages.ts bundle
 *     Checks every vendored definition against the schema and writes
 *     packages/package-contract/src/site-type/bundled.generated.ts (the
 *     definitions and their files as data, so the contract package stays
 *     pure) and the JSON Schema under packages/package-contract/schema/.
 *   npx tsx scripts/type-packages.ts stand-in <type>/<major> --note <text>
 *     Records a folder written in Alembic itself as a stand-in for the type
 *     package's release (until the real one is vendored over it).
 *   npx tsx scripts/type-packages.ts assistant <folder> --type <type@major> --version <name> [--upload] [--pin]
 *     Packs a type package's assistant release (agent-runtime-v3 §20: its
 *     instructions, scripts and vendored node_modules; `CLAUDE.md` at the top)
 *     and prints its pin. --upload stores it in the private bucket (needs
 *     SUPABASE_URL and SUPABASE_SECRET_KEY); --pin writes the pin into
 *     packages/package-contract/src/site-type/assistant-releases.ts. Testing
 *     can instead set ALEMBIC_ASSISTANT_PINS on the web app and the worker.
 *   npx tsx scripts/type-packages.ts check
 *     Fails if a vendored folder doesn't match its recorded checksum, or the
 *     bundle is out of date (run by the contract package's tests too).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseSiteType, SiteTypeSchema } from "../packages/package-contract/src/site-type/schema";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorRoot = join(root, "type-packages");
const bundleFile = join(root, "packages/package-contract/src/site-type/bundled.generated.ts");
const schemaFile = join(root, "packages/package-contract/schema/alembic.site-type-1.schema.json");

/** Every file under a folder (sorted, relative), except the provenance record itself. */
function filesOf(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.filter((f) => f !== "VENDOR.json");
}

/** sha256 over each file's path and bytes, in order. */
export function checksumOf(dir: string): string {
  const h = createHash("sha256");
  for (const f of filesOf(dir)) h.update(`${f}\u0000`).update(readFileSync(join(dir, f))).update("\u0000");
  return h.digest("hex");
}

function definitionDirs(): string[] {
  if (!existsSync(vendorRoot)) return [];
  return readdirSync(vendorRoot).sort().flatMap((type) => readdirSync(join(vendorRoot, type)).sort().map((major) => join(vendorRoot, type, major)));
}

function vendor(src: string, meta: Record<string, string>): void {
  const raw = JSON.parse(readFileSync(join(src, "site-type.json"), "utf8"));
  const parsed = parseSiteType(raw);
  if (!parsed.ok) throw new Error(`the definition can't be applied:\n- ${parsed.problems.join("\n- ")}`);
  const major = parsed.def.version.split(".")[0]!;
  const dest = join(vendorRoot, parsed.def.type, major);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  // Hidden files are left out, judged inside the folder only (a source given as "../x" once copied nothing).
  cpSync(src, dest, { recursive: true, filter: (p) => !relative(src, p).split(/[\\/]/).some((part) => part.startsWith(".") && part !== "." && part !== "") });
  if (!existsSync(join(dest, "site-type.json"))) throw new Error(`nothing was copied from ${src}`);
  writeFileSync(join(dest, "VENDOR.json"), JSON.stringify({ ...meta, version: parsed.def.version, copiedAt: new Date().toISOString(), checksum: checksumOf(dest) }, null, 2) + "\n");
  console.log(`vendored ${parsed.def.type}@${parsed.def.version} into ${relative(root, dest)}`);
}

function bundleText(): string {
  const entries = definitionDirs().map((dir) => {
    const raw = JSON.parse(readFileSync(join(dir, "site-type.json"), "utf8"));
    const parsed = parseSiteType(raw);
    if (!parsed.ok) throw new Error(`${relative(root, dir)} can't be applied:\n- ${parsed.problems.join("\n- ")}`);
    const vendorMeta = JSON.parse(readFileSync(join(dir, "VENDOR.json"), "utf8"));
    if (vendorMeta.checksum !== checksumOf(dir)) throw new Error(`${relative(root, dir)} changed since it was vendored: vendor it again`);
    const files: Record<string, string> = {};
    for (const f of filesOf(dir)) if (f !== "site-type.json") files[f] = readFileSync(join(dir, f), "utf8");
    return { key: `${parsed.def.type}@${parsed.def.version.split(".")[0]}`, definition: raw, files, vendor: vendorMeta };
  });
  return `// GENERATED by scripts/type-packages.ts bundle: DO NOT EDIT BY HAND.
// The vendored type packages (family docs/SITE-TYPE-CONTRACT.md §3), as data.
/* eslint-disable */
export const BUNDLED_TYPE_PACKAGES: Readonly<Record<string, { definition: unknown; files: Readonly<Record<string, string>>; vendor: Readonly<Record<string, string>> }>> = ${JSON.stringify(Object.fromEntries(entries.map((e) => [e.key, { definition: e.definition, files: e.files, vendor: e.vendor }])), null, 2)};
`;
}

async function assistant(src: string | undefined, type: string | undefined, version: string | undefined, upload: boolean, pin: boolean): Promise<void> {
  if (!src || !type || !version || !/^[a-z0-9-]+@\d+$/.test(type) || !/^[A-Za-z0-9._+-]{1,80}$/.test(version)) throw new Error("assistant <folder> --type <type@major> --version <name> [--upload] [--pin]");
  if (!existsSync(join(src, "CLAUDE.md"))) throw new Error(`${src} has no CLAUDE.md: the release's instructions start there`);
  const out = join(root, ".assistant-release.tgz");
  // Owner and modes are reset when a job unpacks it (root-owned, read-only); macOS metadata stays out.
  execFileSync("tar", ["--no-xattrs", "--uid", "0", "--gid", "0", "-czf", out, "-C", src, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const bytes = readFileSync(out);
  const release = { version, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  if (upload) {
    const url = process.env["SUPABASE_URL"], key = process.env["SUPABASE_SECRET_KEY"];
    if (!url || !key) throw new Error("--upload needs SUPABASE_URL and SUPABASE_SECRET_KEY");
    const r = await fetch(`${url}/storage/v1/object/assistant-releases/${release.sha256}.tar.gz`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, apikey: key, "content-type": "application/gzip", "x-upsert": "true" }, body: bytes,
    });
    if (!r.ok) throw new Error(`upload: ${r.status} ${(await r.text()).slice(0, 300)}`);
    console.log(`stored ${release.sha256}.tar.gz (${release.bytes} bytes)`);
  }
  if (pin) {
    const file = join(root, "packages/package-contract/src/site-type/assistant-releases.ts");
    const text = readFileSync(file, "utf8");
    // Only this type's entry changes; the file's comments (why each pin is what it is) stay as written.
    const entry = `  "${type}": {\n    version: ${JSON.stringify(release.version)},\n    sha256: ${JSON.stringify(release.sha256)},\n    bytes: ${release.bytes},\n  },\n`;
    const at = new RegExp(`  "${type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}": \\{[\\s\\S]*?\\n  \\},\\n`);
    const next = at.test(text) ? text.replace(at, entry) : text.replace(/(ASSISTANT_RELEASES: Readonly<Record<string, AssistantRelease>> = \{\n)/, `$1${entry}`);
    if (next === text) throw new Error("the pin file doesn't have the expected shape; pin it by hand");
    writeFileSync(file, next);
    console.log(`pinned ${type} to ${version}`);
  }
  rmSync(out);
  console.log(JSON.stringify({ [type]: release }));
}

const schemaText = () => JSON.stringify({ $id: "https://github.com/wangyu16/Alembic/packages/package-contract/schema/alembic.site-type-1.schema.json", title: "Alembic site type definition, schema 1", ...z.toJSONSchema(SiteTypeSchema) }, null, 2) + "\n";

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
if (cmd === "vendor") {
  const src = rest[0];
  if (!src || src.startsWith("--")) throw new Error("vendor <folder> --repo <repo> --tag <tag> --commit <sha>");
  vendor(src, { source: "type-package", repo: flag("repo") ?? "", tag: flag("tag") ?? "", commit: flag("commit") ?? "" });
} else if (cmd === "stand-in") {
  const dir = join(vendorRoot, rest[0] ?? "");
  if (!rest[0] || !existsSync(join(dir, "site-type.json"))) throw new Error("stand-in <type>/<major> --note <text>");
  const parsed = parseSiteType(JSON.parse(readFileSync(join(dir, "site-type.json"), "utf8")));
  if (!parsed.ok) throw new Error(`the definition can't be applied:\n- ${parsed.problems.join("\n- ")}`);
  writeFileSync(join(dir, "VENDOR.json"), JSON.stringify({ source: "alembic-stand-in", note: flag("note") ?? "", version: parsed.def.version, checksum: checksumOf(dir) }, null, 2) + "\n");
  console.log(`recorded ${rest[0]} as a stand-in`);
} else if (cmd === "bundle") {
  mkdirSync(dirname(schemaFile), { recursive: true });
  writeFileSync(bundleFile, bundleText());
  writeFileSync(schemaFile, schemaText());
  console.log(`wrote ${relative(root, bundleFile)} and ${relative(root, schemaFile)}`);
} else if (cmd === "assistant") {
  assistant(rest[0], flag("type"), flag("version"), rest.includes("--upload"), rest.includes("--pin")).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
} else if (cmd === "check") {
  const stale = readFileSync(bundleFile, "utf8") !== bundleText() || readFileSync(schemaFile, "utf8") !== schemaText();
  if (stale) { console.error("the bundle or the schema is out of date: run `npx tsx scripts/type-packages.ts bundle`"); process.exit(1); }
  console.log("type packages: up to date");
} else {
  console.error("usage: type-packages.ts vendor|bundle|check");
  process.exit(2);
}
