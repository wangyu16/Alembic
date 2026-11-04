/**
 * The SigV4 signer against AWS's published S3 examples (Amazon S3 API
 * reference, "Signature Calculations for the Authorization Header" and
 * "Query String Authentication"): same keys, same date, same signatures.
 */
import { describe, expect, it } from "vitest";
import { amzDate, EMPTY_SHA256, encodePath, presignUrl, rfc3986, signHeaders } from "./sigv4";

const C = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "s3" };
const WHEN = new Date("2013-05-24T00:00:00Z");
const HOST = "examplebucket.s3.amazonaws.com";
const sig = (h: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(h["authorization"]!)![1];

describe("SigV4 (AWS S3 examples)", () => {
  it("GET object with a Range header", () => {
    const h = signHeaders(C, { method: "GET", host: HOST, path: "/test.txt", headers: { Range: "bytes=0-9" }, payloadHash: EMPTY_SHA256 }, WHEN);
    expect(h["authorization"]).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("PUT object (an encoded key, a signed body hash, extra headers)", () => {
    const h = signHeaders(C, {
      method: "PUT", host: HOST, path: encodePath("/test$file.text"),
      headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      payloadHash: "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    }, WHEN);
    expect(sig(h)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("GET bucket lifecycle (a query name with no value)", () => {
    const h = signHeaders(C, { method: "GET", host: HOST, path: "/", query: { lifecycle: "" }, payloadHash: EMPTY_SHA256 }, WHEN);
    expect(sig(h)).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
  });

  it("GET bucket (query parameters sorted)", () => {
    const h = signHeaders(C, { method: "GET", host: HOST, path: "/", query: { prefix: "J", "max-keys": "2" }, payloadHash: EMPTY_SHA256 }, WHEN);
    expect(sig(h)).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });

  it("a presigned GET link", () => {
    const url = presignUrl(C, { method: "GET", host: HOST, path: "/test.txt", seconds: 86400 }, WHEN);
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("encodes like S3 expects and refuses silly lifetimes", () => {
    expect(rfc3986("a b!'()*~")).toBe("a%20b%21%27%28%29%2A~");
    expect(encodePath("/bucket/pkg-x/ab cd")).toBe("/bucket/pkg-x/ab%20cd");
    expect(amzDate(WHEN)).toBe("20130524T000000Z");
    expect(() => presignUrl(C, { method: "GET", host: HOST, path: "/x", seconds: 0 }, WHEN)).toThrow();
    expect(() => presignUrl(C, { method: "GET", host: HOST, path: "/x", seconds: 604_801 }, WHEN)).toThrow();
  });
});
