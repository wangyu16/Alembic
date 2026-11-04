/**
 * AWS Signature Version 4 (the S3 flavour), written with node:crypto only: the
 * R2 source store signs its requests with it (module B4). Pure apart from
 * hashing; checked against AWS's published S3 examples (sigv4.test.ts).
 *
 * S3 rules kept here: the path is URI-encoded once (each segment, `/` kept);
 * query names and values are RFC 3986 encoded and sorted; header names are
 * lower-cased, values trimmed, and signed in sorted order.
 */
import { createHash, createHmac } from "node:crypto";

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

/** The hash S3 accepts when the body isn't signed (presigned links, streamed uploads). */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";
/** SHA-256 of nothing. */
export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** RFC 3986 encoding (encodeURIComponent leaves !'()* alone; SigV4 doesn't). */
export function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** An object key as an S3 path: every segment encoded, the slashes kept. */
export function encodePath(path: string): string {
  return path.split("/").map(rfc3986).join("/");
}

/** `20130524T000000Z` */
export function amzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const hmac = (key: Buffer | string, s: string) => createHmac("sha256", key).update(s, "utf8").digest();

function signingKey(c: SigV4Credentials, day: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), c.region), c.service), "aws4_request");
}

function canonicalQuery(query: Record<string, string>): string {
  return Object.keys(query)
    .map((k) => [rfc3986(k), rfc3986(query[k]!)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

export interface CanonicalInput {
  method: string;
  /** Already-encoded path (see encodePath), starting with `/`. */
  path: string;
  query: Record<string, string>;
  /** Headers to sign (must include `host`). */
  headers: Record<string, string>;
  payloadHash: string;
}

/** The canonical request and the signed-header list. */
export function canonicalRequest(i: CanonicalInput): { text: string; signedHeaders: string } {
  const h = Object.entries(i.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = h.map(([k]) => k).join(";");
  const text = [i.method.toUpperCase(), i.path, canonicalQuery(i.query), h.map(([k, v]) => `${k}:${v}\n`).join(""), signedHeaders, i.payloadHash].join("\n");
  return { text, signedHeaders };
}

function signatureFor(c: SigV4Credentials, when: Date, canonical: string): { signature: string; scope: string } {
  const stamp = amzDate(when);
  const day = stamp.slice(0, 8);
  const scope = `${day}/${c.region}/${c.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n");
  return { signature: createHmac("sha256", signingKey(c, day)).update(toSign, "utf8").digest("hex"), scope };
}

/**
 * Sign a request in its headers. Returns the headers to send: the given ones
 * plus `x-amz-date`, `x-amz-content-sha256` and `authorization`.
 */
export function signHeaders(
  c: SigV4Credentials,
  r: { method: string; host: string; path: string; query?: Record<string, string>; headers?: Record<string, string>; payloadHash: string },
  when: Date = new Date(),
): Record<string, string> {
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    host: r.host,
    "x-amz-date": amzDate(when),
    "x-amz-content-sha256": r.payloadHash,
  };
  const { text, signedHeaders } = canonicalRequest({ method: r.method, path: r.path, query: r.query ?? {}, headers, payloadHash: r.payloadHash });
  const { signature, scope } = signatureFor(c, when, text);
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}` };
}

/** A presigned URL (query-string auth; only `host` is signed, the body is unsigned). */
export function presignUrl(
  c: SigV4Credentials,
  r: { method: string; protocol?: "https" | "http"; host: string; path: string; seconds: number; query?: Record<string, string> },
  when: Date = new Date(),
): string {
  if (!Number.isInteger(r.seconds) || r.seconds < 1 || r.seconds > 604_800) throw new Error("a signed link lasts 1 s to 7 days");
  const stamp = amzDate(when);
  const query: Record<string, string> = {
    ...(r.query ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${c.accessKeyId}/${stamp.slice(0, 8)}/${c.region}/${c.service}/aws4_request`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(r.seconds),
    "X-Amz-SignedHeaders": "host",
  };
  const { text } = canonicalRequest({ method: r.method, path: r.path, query, headers: { host: r.host }, payloadHash: UNSIGNED_PAYLOAD });
  const { signature } = signatureFor(c, when, text);
  return `${r.protocol ?? "https"}://${r.host}${r.path}?${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
}
