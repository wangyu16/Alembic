/**
 * A tiny S3 client for the backups bucket (R2 in production; any S3-compatible store in the local drill): list, put a
 * file, get to a file, delete. Path-style requests signed with the web app's SigV4 (node:crypto only, checked against
 * AWS's published examples in apps/web/src/lib/sigv4.test.ts).
 */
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

  private async request(method: string, key: string | null, init: { query?: Record<string, string>; body?: Readable; length?: number } = {}): Promise<Response> {
    const path = `/${encodePath(this.c.bucket)}${key === null ? "" : `/${encodePath(key)}`}`;
    const headers = signHeaders(this.creds, {
      method, host: this.host, path, query: init.query,
      headers: init.length !== undefined ? { "content-length": String(init.length) } : {},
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

  /** Upload a file; returns its size. */
  async putFile(key: string, file: string): Promise<number> {
    const length = statSync(file).size;
    const r = await this.request("PUT", key, { body: createReadStream(file), length });
    if (!r.ok) await S3Client.fail(r, `storing ${key}`);
    return length;
  }

  /** The stored size of an object (HEAD). */
  async size(key: string): Promise<number> {
    const r = await this.request("HEAD", key);
    if (!r.ok) await S3Client.fail(r, `reading ${key}`);
    return Number(r.headers.get("content-length") ?? NaN);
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

const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
