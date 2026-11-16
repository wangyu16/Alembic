/** Fetch proxy policy (C6; agent-runtime §2, R.13). */
import { describe, expect, it } from "vitest";
import { allowedContentType, assembleFetchPolicy, checkFetchUrl, checkJobFetchUrl, FETCH_LIMITS, isForbiddenAddress, linkSourceHost, parseJobFetchPolicy } from "./fetch-policy";

const policy = { allow: ["wikipedia.org", "doi.org", "openstax.org"], deny: ["alembic.orz.how", "orz.how"] };
const ok = (u: string) => checkFetchUrl(u, policy).ok;

describe("checkFetchUrl", () => {
  it("allows allowlisted hosts and their subdomains", () => {
    expect(ok("https://en.wikipedia.org/wiki/Ideal_gas_law")).toBe(true);
    expect(ok("https://doi.org/10.1000/xyz")).toBe(true);
  });
  it("refuses everything else", () => {
    for (const u of [
      "https://evil.example/x", "https://wikipedia.org.evil.example/", "ftp://en.wikipedia.org/",
      "https://alembic.orz.how/api/agent/changes", "https://api.orz.how/", "http://169.254.169.254/latest/meta-data",
      "http://127.0.0.1/", "http://[::1]/", "http://2130706433/", "http://0x7f000001/", "http://worker.internal/",
      "http://localhost:3000/", "https://user:pw@en.wikipedia.org/",
    ]) expect(ok(u), u).toBe(false);
  });
  it("refuses long queries and URLs carrying secrets", () => {
    expect(ok(`https://en.wikipedia.org/w?q=${"a".repeat(600)}`)).toBe(false);
    expect(ok("https://en.wikipedia.org/w?q=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0")).toBe(false);
    expect(ok("https://en.wikipedia.org/w?q=ibsec_64405db0626f01004f92e481")).toBe(false);
    expect(ok("https://en.wikipedia.org/w?q=%65%79%4A%68%62%47%63%69%4F%69%4A%49%55%7A%49")).toBe(false);
  });
});

describe("isForbiddenAddress", () => {
  it("blocks private, loopback, link-local, metadata, CGNAT, multicast and v6 equivalents", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
      "::1", "fd00::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1"]) {
      expect(isForbiddenAddress(ip), ip).toBe(true);
    }
  });
  it("allows public addresses", () => {
    for (const ip of ["198.35.26.224", "8.8.8.8", "2620:0:862:ed1a::1"]) expect(isForbiddenAddress(ip), ip).toBe(false);
  });
});

// ── C6 service: the job's policy as data ──────────────────────────────────────────────────────────────────────────

describe("a job's fetch policy comes from data (C6)", () => {
  const rules = [
    { host: "wikipedia.org", rule: "allow" as const, scope: "all" },
    { host: "openstax.org", rule: "allow" as const, scope: "type:oer-course@1" },
    { host: "chem.example.edu", rule: "allow" as const, scope: "course:pkg-a" },
    { host: "other.example.edu", rule: "allow" as const, scope: "course:pkg-b" },
    { host: "orz.how", rule: "deny" as const, scope: "all" },
    { host: "10.0.0.1", rule: "allow" as const, scope: "all" },
  ];
  const p = assembleFetchPolicy({ rules, siteTypeKey: "oer-course@1", packageId: "pkg-a", sourceHosts: ["www.nist.gov", "127.0.0.1"], jobHosts: ["doi.org"], alembicHost: "https://alembic-test.orz.how", limits: { perMinute: 9999, maxBytes: 1000 } });
  it("[C6.4] the operator's list (everyone, the course type, the course), the course's own link sources and the job's hosts; never an IP; Alembic's own host denied; limits clamped to their ceilings", () => {
    expect(p.allow).toEqual(["chem.example.edu", "doi.org", "openstax.org", "wikipedia.org"]);
    expect(p.allowExact).toEqual(["www.nist.gov"]);
    expect(p.deny).toEqual(["alembic-test.orz.how", "orz.how"]);
    expect(p.limits.perMinute).toBe(120);
    expect(p.limits.maxBytes).toBe(1000);
    expect(p.limits.contentTypes).toEqual(FETCH_LIMITS.contentTypes);
    expect(checkJobFetchUrl("https://en.wikipedia.org/wiki/Gas", p).ok).toBe(true);
    expect(checkJobFetchUrl("https://www.nist.gov/pml", p).ok).toBe(true);
    expect(checkJobFetchUrl("https://sub.www.nist.gov/pml", p).ok).toBe(false); // exact: the source's host only
    expect(checkJobFetchUrl("https://other.example.edu/", p).ok).toBe(false); // another course's rule
    expect(checkJobFetchUrl("https://en.wikipedia.org:8443/wiki/Gas", p).ok).toBe(false); // only the usual web ports
    expect(checkJobFetchUrl("https://en.wikipedia.org:443/wiki/Gas", p).ok).toBe(true);
    expect(checkJobFetchUrl("https://alembic-test.orz.how/api/agent/changes", p).ok).toBe(false);
  });
  it("[C6.4] a stored policy is read back only when well formed (the proxy fails closed)", () => {
    expect(parseJobFetchPolicy(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(parseJobFetchPolicy(null)).toBeNull();
    expect(parseJobFetchPolicy({ ...p, allow: ["10.0.0.1"] })).toBeNull();
    expect(parseJobFetchPolicy({ ...p, allow: "wikipedia.org" })).toBeNull();
    expect(parseJobFetchPolicy({ ...p, limits: undefined })).toBeNull();
    expect(parseJobFetchPolicy({ ...p, limits: { timeoutMs: 1e9 } })!.limits.timeoutMs).toBe(60_000);
  });
  it("[C6.3] decimal, octal, hexadecimal, short and IPv6 forms of internal addresses are refused before any lookup", () => {
    const open = { ...p, allow: ["wikipedia.org"] };
    for (const u of ["http://127.0.0.1/", "http://2130706433/", "http://0177.0.0.1/", "http://0x7f.0.0.1/", "http://0x7f000001/", "http://127.1/",
      "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://017700000001/"]) {
      expect(checkJobFetchUrl(u, open).ok, u).toBe(false);
    }
  });
  it("[C6.5] content types: only the listed media types, parameters ignored", () => {
    expect(allowedContentType("text/html; charset=utf-8", FETCH_LIMITS)).toBe("text/html");
    expect(allowedContentType("application/pdf", FETCH_LIMITS)).toBeNull();
    expect(allowedContentType("image/svg+xml", FETCH_LIMITS)).toBeNull();
    expect(allowedContentType(null, FETCH_LIMITS)).toBeNull();
  });
  it("[C6.4] a link source's host is read from its stored title", () => {
    expect(linkSourceHost("NIST WebBook — https://webbook.nist.gov/chemistry/")).toBe("webbook.nist.gov");
    expect(linkSourceHost("https://EN.Wikipedia.org/wiki/X")).toBe("en.wikipedia.org");
    expect(linkSourceHost("just a name")).toBeNull();
    expect(linkSourceHost("x — http://10.0.0.1/")).toBeNull();
  });
});
