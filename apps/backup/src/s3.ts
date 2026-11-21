/**
 * A tiny S3 client for the backups bucket (R2 in production; any S3-compatible store in the local drill): list, put a
 * file, get to a file, delete. Path-style requests signed with the web app's SigV4 (node:crypto only, checked against
 * AWS's published examples in apps/web/src/lib/sigv4.test.ts).
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { encodePath, EMPTY_SHA256, rfc3986, signHeaders, UNSIGNED_PAYLOAD, type SigV4Credentials } from "../../web/src/lib/sigv4";

export interface S3Config {
  /** e.g. https://<account>.r2.cloudflarestorage.com, or http://minio:9000 in the drill. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** R2: "auto". */
  region?: string;
}

/** BACKUP_S3_ENDPOINT (or BACKUP_R2_ACCOUNT_ID), BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY. */
export function s3FromEnv(env: NodeJS.ProcessEnv = process.env): S3Config {
  const account = env["BACKUP_R2_ACCOUNT_ID"];
  const endpoint = env["BACKUP_S3_ENDPOINT"] || (account ? `https://${account}.r2.cloudflarestorage.com` : "");
  const c = {
    endpoint,
    bucket: env["BACKUP_S3_BUCKET"] ?? "",
    accessKeyId: env["BACKUP_S3_ACCESS_KEY_ID"] ?? "",
    secretAccessKey: env["BACKUP_S3_SECRET_ACCESS_KEY"] ?? "",
    region: env["BACKUP_S3_REGION"] || "auto",
  };
  const missing = Object.entries({ BACKUP_S3_ENDPOINT: c.endpoint, BACKUP_S3_BUCKET: c.bucket, BACKUP_S3_ACCESS_KEY_ID: c.accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: c.secretAccessKey })
    .filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`backup store not configured: ${missing.join(", ")} missing`);
  if (!/^https?:\/\/[^/]+$/.test(c.endpoint)) throw new Error("BACKUP_S3_ENDPOINT must be scheme://host[:port] with no path");
  return c;
}

export class S3Client {
  private readonly creds: SigV4Credentials;
  private readonly host: string;
  constructor(private readonly c: S3Config) {
    this.creds = { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region ?? "auto", service: "s3" };
    this.host = new URL(c.endpoint).host;
  }

  private async request(method: string, key: string | null, init: { query?: Record<string, string>; body?: Readable; length?: number; headers?: Record<string, string> } = {}): Promise<Response> {
    const path = `/${encodePath(this.c.bucket)}${key === null ? "" : `/${encodePath(key)}`}`;
    const headers = signHeaders(this.creds, {
      method, host: this.host, path, query: init.query,
      headers: { ...(init.length !== undefined ? { "content-length": String(init.length) } : {}), ...init.headers },
      payloadHash: init.body ? UNSIGNED_PAYLOAD : EMPTY_SHA256,
    });
    delete (headers as Record<string, string>)["host"]; // fetch sets it
    const qs = init.query ? `?${Object.entries(init.query).map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).join("&")}` : "";
    return fetch(`${this.c.endpoint}${path}${qs}`, {
      method, headers,
      ...(init.body ? { body: Readable.toWeb(init.body) as ReadableStream, duplex: "half" } : {}),
    } as RequestInit);
  }

  private static async fail(r: Response, what: string): Promise<never> {
    const text = (await r.text().catch(() => "")).slice(0, 300).replace(/\s+/g, " ");
    throw new Error(`backup store refused ${what} (${r.status}) ${text}`);
  }

  /** Every key under a prefix. */
  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) };
      const r = await this.request("GET", null, { query });
      if (!r.ok) await S3Client.fail(r, `listing ${prefix}`);
      const xml = await r.text();
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(unxml(m[1]!));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") : undefined;
    } while (token);
    return keys;
  }

  /**
   * Upload a file with its checksums: Content-MD5 (the store refuses a body that doesn't match it) and its SHA-256 as
   * metadata (x-amz-meta-sha256, read back by verifiedPut). Returns the file's size and checksums.
   */
  async putFile(key: string, file: string): Promise<PutResult> {
    const { md5, sha256 } = await fileChecksums(file);
    const length = statSync(file).size;
    const r = await this.request("PUT", key, {
      body: createReadStream(file), length,
      headers: { "content-md5": Buffer.from(md5, "hex").toString("base64"), "x-amz-meta-sha256": sha256 },
    });
    if (!r.ok) await S3Client.fail(r, `storing ${key}`);
    return { bytes: length, md5, sha256 };
  }

  /** What the store holds for a key (HEAD): size, ETag (quotes removed), the sha256 metadata; null when absent. */
  async head(key: string): Promise<HeadResult | null> {
    const r = await this.request("HEAD", key);
    if (r.status === 404) return null;
    if (!r.ok) await S3Client.fail(r, `reading ${key}`);
    return {
      bytes: Number(r.headers.get("content-length") ?? NaN),
      etag: (r.headers.get("etag") ?? "").replace(/^W\//, "").replace(/"/g, "").toLowerCase(),
      sha256: (r.headers.get("x-amz-meta-sha256") ?? "").toLowerCase(),
    };
  }

  async getToFile(key: string, file: string): Promise<void> {
    const r = await this.request("GET", key);
    if (!r.ok || !r.body) await S3Client.fail(r, `reading ${key}`);
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(file, { mode: 0o600 }));
  }

  async delete(key: string): Promise<void> {
    const r = await this.request("DELETE", key);
    if (!r.ok && r.status !== 404) await S3Client.fail(r, `deleting ${key}`);
  }
}

export interface PutResult { bytes: number; md5: string; sha256: string }
export interface HeadResult { bytes: number; etag: string; sha256: string }

/** The parts of the store the backup uses (the S3 client, or a stand-in in tests). */
export interface BackupStore {
  list(prefix: string): Promise<string[]>;
  putFile(key: string, file: string): Promise<PutResult>;
  head(key: string): Promise<HeadResult | null>;
  delete(key: string): Promise<void>;
}

/** MD5 and SHA-256 of a file, hex, read once as a stream. */
export async function fileChecksums(file: string): Promise<{ md5: string; sha256: string }> {
  const md5 = createHash("md5"), sha = createHash("sha256");
  for await (const chunk of createReadStream(file)) { md5.update(chunk as Buffer); sha.update(chunk as Buffer); }
  return { md5: md5.digest("hex"), sha256: sha.digest("hex") };
}

/**
 * Upload and check what was stored (L5): the size, the ETag (a single PUT's ETag is the body's MD5 on S3, R2 and MinIO)
 * and the SHA-256 metadata must all match the local file, else it throws.
 */
export async function verifiedPut(store: BackupStore, key: string, file: string): Promise<PutResult> {
  const put = await store.putFile(key, file);
  const h = await store.head(key);
  if (!h) throw new Error(`${key} is not in the store after the upload`);
  if (h.bytes !== put.bytes) throw new Error(`stored size ${h.bytes} of ${key} is not the file's ${put.bytes}`);
  if (h.etag !== put.md5) throw new Error(`stored ETag of ${key} is not the file's MD5 (upload corrupted?)`);
  if (h.sha256 !== put.sha256) throw new Error(`stored SHA-256 of ${key} is not the file's`);
  return put;
}

const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
