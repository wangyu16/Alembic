/**
 * Live round trip against the TESTING R2 bucket (module B4): put a tiny object, stat it (size + sha256),
 * read it through a 60-second signed link, delete it, and check it is gone. Never prints a secret.
 *
 *   cd apps/web && set -a && . ~/alembic-testing.env && set +a && \
 *     ../../node_modules/.bin/tsx --conditions=react-server scripts/r2-roundtrip.ts
 *
 * Refuses unless the settings are the testing project's.
 */
import { createHash, randomBytes } from "node:crypto";
import { r2FromEnv } from "../src/lib/r2-source-store";

void (async () => {
  if (!(process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "").includes("whbhiqnzknxnaxlulqga")) throw new Error("not the testing project; refusing");
  const store = r2FromEnv();
  if (!store) throw new Error("R2_* settings missing");
  const key = `b4-roundtrip-test/${randomBytes(16).toString("hex")}`;
  const text = `Alembic B4 round trip ${new Date().toISOString()}\n`;
  const bytes = new TextEncoder().encode(text);
  const want = createHash("sha256").update(bytes).digest("hex");
  const step = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); if (!ok) process.exitCode = 1; };
  try {
    async function* chunks() { yield bytes.slice(0, 5); yield bytes.slice(5); }
    const put = await store.put(key, chunks(), "text/plain", bytes.length);
    step("put (streamed)", put.sha256 === want && put.sizeBytes === bytes.length);
    const st = await store.stat(key);
    step("stat", st?.sha256 === want && st?.sizeBytes === bytes.length, `${st?.sizeBytes} bytes`);
    const url = await store.presignGet(key, 60, { downloadName: "round trip.txt" });
    const got = await fetch(url);
    step("signed link GET", got.status === 200 && (await got.text()) === text, `HTTP ${got.status}, ${got.headers.get("content-disposition")}`);
    const tampered = url.replace(/X-Amz-Expires=60/, "X-Amz-Expires=3600");
    step("tampered link refused", (await fetch(tampered)).status === 403);
    const unsigned = `https://${store.host}/${process.env["R2_BUCKET"]}/${key}`;
    step("unsigned GET refused", [400, 401, 403].includes((await fetch(unsigned)).status));
  } finally {
    await store.delete(key);
    step("delete", (await store.stat(key)) === null);
  }
})().catch((e) => { console.error("FAIL", e instanceof Error ? e.message : e); process.exitCode = 1; });
