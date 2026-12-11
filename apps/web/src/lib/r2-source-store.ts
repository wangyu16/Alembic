/**
 * The SourceStore on Cloudflare R2 (workspace v3, B4; contract v3 §5, R27):
 * S3-compatible requests signed with SigV4 (./sigv4, node:crypto only).
 * The bucket is private and only the server holds its keys: members get a
 * 60-second signed link, issued after the access check on the `sources` row.
 * Server code only (node:https; it is used by lib/sources.ts, which is
 * `server-only`); it has no `server-only` import itself so the live round-trip
 * script (scripts/r2-roundtrip.ts) can run it outside Next.
 */
import { createHash } from "node:crypto";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import { SourceBodyMismatch, type SourceStore } from "@alembic/package-ops";
import { encodePath, EMPTY_SHA256, presignUrl, signHeaders, UNSIGNED_PAYLOAD, type SigV4Credentials } from "./sigv4";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Defaults to `<accountId>.r2.cloudflarestorage.com`. */
  host?: string;
  /** stat() reads the object to hash it; it refuses objects larger than this (default 500 MB, the table's limit). */
  maxHashBytes?: number;
  /** A request that sends or receives nothing for this long is abandoned (default 60 s). */
  idleMs?: number;
}

/** The store from R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET; null when any is missing. */
export function r2FromEnv(env: NodeJS.ProcessEnv = process.env): R2SourceStore | null {
  const accountId = env["R2_ACCOUNT_ID"], accessKeyId = env["R2_ACCESS_KEY_ID"], secretAccessKey = env["R2_SECRET_ACCESS_KEY"], bucket = env["R2_BUCKET"];
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return new R2SourceStore({ accountId, accessKeyId, secretAccessKey, bucket });
}

/** Keys are made by newStorageKey (`<package_id>/<hex>`); nothing else is accepted, so no key can reach outside. */
const KEY = /^[a-z0-9-]+\/[0-9a-f]{32}$/;
function checkKey(key: string): void {
  if (!KEY.test(key)) throw new Error("not a source storage key");
}

/** A safe Content-Type to store (anything odd becomes application/octet-stream). */
export function storedContentType(t: string | null | undefined): string {
  const v = (t ?? "").split(";")[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]{0,62}\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(v) ? v : "application/octet-stream";
}

/** Extensions for stored types, for a file added without its own name (or before names were kept). */
const EXT_OF_TYPE: Record<string, string> = {
  "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "text/html": "html", "application/json": "json",
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
  "application/zip": "zip", "application/msword": "doc", "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "audio/mpeg": "mp3", "video/mp4": "mp4", "application/epub+zip": "epub",
};

/**
 * A source's download name: its title, ending in the extension of the file as it was added (its own name's, else its
 * type's), so the computer knows what opens it (G9 blind run: "G9 notes file" had none). A title that already ends
 * so is kept as it is.
 */
export function downloadNameOf(title: string, kept: { contentType: string | null; fileName: string | null } | null): string {
  const own = kept?.fileName ? /\.([A-Za-z0-9]{1,10})$/.exec(kept.fileName)?.[1] : undefined;
  const ext = own ?? EXT_OF_TYPE[(kept?.contentType ?? "").split(";")[0]!.trim().toLowerCase()];
  if (!ext || title.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) return title;
  return `${title.replace(/[.\s]+$/, "")}.${ext}`;
}

/** `attachment; filename*=…` for a download link: the source's title, made safe for a file name. */
export function attachmentDisposition(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) || "source";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/[%;]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export class R2Error extends Error {
  constructor(readonly status: number, what: string) {
    super(`The file store refused ${what} (${status})`);
  }
}

export class R2SourceStore implements SourceStore {
  private readonly creds: SigV4Credentials;
  readonly host: string;

  constructor(private readonly cfg: R2Config) {
    this.creds = { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: "auto", service: "s3" };
    this.host = cfg.host ?? `${cfg.accountId}.r2.cloudflarestorage.com`;
  }

  private path(key: string): string {
    checkKey(key);
    return encodePath(`/${this.cfg.bucket}/${key}`);
  }

  async presignGet(key: string, seconds = 60, opts: { downloadName?: string } = {}): Promise<string> {
    return presignUrl(this.creds, {
      method: "GET", host: this.host, path: this.path(key), seconds,
      ...(opts.downloadName !== undefined ? { query: { "response-content-disposition": attachmentDisposition(opts.downloadName) } } : {}),
    });
  }

  async presignPut(key: string, opts: { contentType: string; sizeBytes: number; seconds?: number }): Promise<string> {
    return presignUrl(this.creds, { method: "PUT", host: this.host, path: this.path(key), seconds: opts.seconds ?? 300 });
  }

  async stat(key: string): Promise<{ sha256: string; sizeBytes: number } | null> {
    const head = await this.send("HEAD", key);
    head.res.resume();
    if (head.res.statusCode === 404) return null;
    if (head.res.statusCode !== 200) throw new R2Error(head.res.statusCode ?? 0, "a look at a file");
    const size = Number(head.res.headers["content-length"]);
    const limit = this.cfg.maxHashBytes ?? 524_288_000;
    if (!Number.isFinite(size) || size > limit) throw new Error("the file is too large to check");
    const got = await this.send("GET", key);
    if (got.res.statusCode === 404) { got.res.resume(); return null; }
    if (got.res.statusCode !== 200) { got.res.resume(); throw new R2Error(got.res.statusCode ?? 0, "reading a file"); }
    const hash = createHash("sha256");
    let n = 0;
    for await (const c of got.res as AsyncIterable<Buffer>) {
      n += c.length;
      if (n > limit) { got.res.destroy(); throw new Error("the file is too large to check"); }
      hash.update(c);
    }
    return { sha256: hash.digest("hex"), sizeBytes: n };
  }

  /**
   * A stored file's bytes, at most `maxBytes` (null: not found, or larger than that). For moving a person's old sources
   * into the course's private files (owner 2026-12-05); the bytes are only copied, never looked into.
   */
  async read(key: string, maxBytes: number): Promise<Uint8Array | null> {
    const got = await this.send("GET", key);
    if (got.res.statusCode === 404) { got.res.resume(); return null; }
    if (got.res.statusCode !== 200) { got.res.resume(); throw new R2Error(got.res.statusCode ?? 0, "reading a file"); }
    const declared = Number(got.res.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) { got.res.destroy(); return null; }
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of got.res as AsyncIterable<Buffer>) {
      n += c.length;
      if (n > maxBytes) { got.res.destroy(); return null; }
      parts.push(c);
    }
    return new Uint8Array(Buffer.concat(parts, n));
  }

  async delete(key: string): Promise<void> {
    const { res } = await this.send("DELETE", key);
    res.resume();
    if (res.statusCode !== 204 && res.statusCode !== 200 && res.statusCode !== 404) throw new R2Error(res.statusCode ?? 0, "removing a file");
  }

  async head(key: string): Promise<{ contentType: string | null; fileName: string | null } | null> {
    const { res } = await this.send("HEAD", key);
    res.resume();
    if (res.statusCode === 404) return null;
    if (res.statusCode !== 200) throw new R2Error(res.statusCode ?? 0, "a look at a file");
    const type = res.headers["content-type"];
    const name = res.headers["x-amz-meta-file-name"];
    let fileName: string | null = null;
    try { fileName = typeof name === "string" && name ? decodeURIComponent(name) : null; } catch { fileName = null; }
    return { contentType: typeof type === "string" ? type : null, fileName };
  }

  async put(key: string, body: Uint8Array | AsyncIterable<Uint8Array>, contentType: string, sizeBytes?: number, opts: { fileName?: string } = {}): Promise<{ sha256: string; sizeBytes: number }> {
    const size = body instanceof Uint8Array ? body.length : sizeBytes;
    if (size === undefined) throw new Error("a stream needs its size");
    if (body instanceof Uint8Array && sizeBytes !== undefined && sizeBytes !== body.length) throw new SourceBodyMismatch(sizeBytes, body.length);
    const hash = createHash("sha256");
    let n = 0;
    const { res } = await this.send("PUT", key, {
      // The file's own name rides along (URI-encoded, so plain ASCII) for its download name (G9 blind run).
      headers: { "content-type": storedContentType(contentType), "content-length": String(size), ...(opts.fileName ? { "x-amz-meta-file-name": encodeURIComponent(opts.fileName.slice(0, 255)) } : {}) },
      body: body instanceof Uint8Array ? [body] : body,
      onChunk: (c) => {
        n += c.length;
        if (n > size) throw new SourceBodyMismatch(size, n);
        hash.update(c);
      },
      expectBytes: size,
      received: () => n,
    });
    res.resume();
    if (res.statusCode !== 200) throw new R2Error(res.statusCode ?? 0, "storing a file");
    return { sha256: hash.digest("hex"), sizeBytes: n };
  }

  /** One signed request. A body is streamed with backpressure; a body that doesn't match its size aborts the request. */
  private send(
    method: "GET" | "HEAD" | "PUT" | "DELETE",
    key: string,
    o: { headers?: Record<string, string>; body?: AsyncIterable<Uint8Array> | Uint8Array[]; onChunk?: (c: Uint8Array) => void; expectBytes?: number; received?: () => number } = {},
  ): Promise<{ res: IncomingMessage }> {
    const path = this.path(key);
    const headers = signHeaders(this.creds, { method, host: this.host, path, headers: o.headers ?? {}, payloadHash: o.body ? UNSIGNED_PAYLOAD : EMPTY_SHA256 });
    const idle = this.cfg.idleMs ?? 60_000;
    return new Promise((resolve, reject) => {
      let failed: unknown = null;
      const req = https.request({ host: this.host, path, method, headers, timeout: idle }, (res) => {
        if (failed) { res.resume(); return; }
        resolve({ res });
      });
      req.on("timeout", () => req.destroy(new Error("the file store didn't answer")));
      req.on("error", (e) => reject(failed ?? e));
      if (!o.body) { req.end(); return; }
      const body = o.body;
      void (async () => {
        try {
          for await (const chunk of body) {
            o.onChunk?.(chunk);
            if (!req.write(chunk)) await new Promise<void>((r, j) => { req.once("drain", r); req.once("error", j); });
          }
          const got = o.received?.() ?? 0;
          if (o.expectBytes !== undefined && got !== o.expectBytes) throw new SourceBodyMismatch(o.expectBytes, got);
          req.end();
        } catch (e) {
          failed = e;
          req.destroy(e instanceof Error ? e : new Error(String(e)));
          reject(e);
        }
      })();
    });
  }
}
