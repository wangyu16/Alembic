/** Fetch proxy policy (C6; agent-runtime §2, R.13). */
import { describe, expect, it } from "vitest";
import { allowedContentType, assembleFetchPolicy, carriesCredential, checkFetchUrl, checkJobFetchUrl, FETCH_LIMITS, isForbiddenAddress, linkSourcePage, parseJobFetchPolicy } from "./fetch-policy";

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
  const p = assembleFetchPolicy({ rules, siteTypeKey: "oer-course@1", packageId: "pkg-a", sourcePages: ["www.nist.gov/pml", "127.0.0.1/", "docs.google.com"], jobHosts: ["doi.org"], alembicHost: "https://alembic-test.orz.how", limits: { perMinute: 9999, maxBytes: 1000 } });
  it("[C6.4] the operator's list (everyone, the course type, the course), the course's own link sources and the job's hosts; never an IP; Alembic's own host denied; limits clamped to their ceilings", () => {
    expect(p.allow).toEqual(["chem.example.edu", "doi.org", "openstax.org", "wikipedia.org"]);
    expect(p.allowPages).toEqual(["www.nist.gov/pml"]); // a page, never a bare host or an IP
    expect(p.deny).toEqual(["alembic-test.orz.how", "orz.how"]);
    expect(p.limits.perMinute).toBe(120);
    expect(p.limits.maxBytes).toBe(1000);
    expect(p.limits.contentTypes).toEqual(FETCH_LIMITS.contentTypes);
    expect(checkJobFetchUrl("https://en.wikipedia.org/wiki/Gas", p).ok).toBe(true);
    expect(checkJobFetchUrl("https://www.nist.gov/pml", p).ok).toBe(true);
    expect(checkJobFetchUrl("https://sub.www.nist.gov/pml", p).ok).toBe(false); // exact: the source's host only
    expect(checkJobFetchUrl("https://www.nist.gov/other", p).ok).toBe(false); // and its page only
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
  it("[C6.4] a link source's page is read from its stored title", () => {
    expect(linkSourcePage("NIST WebBook — https://webbook.nist.gov/chemistry/")).toBe("webbook.nist.gov/chemistry/");
    expect(linkSourcePage("https://EN.Wikipedia.org/wiki/X#History")).toBe("en.wikipedia.org/wiki/X");
    expect(linkSourcePage("Water — https://webbook.nist.gov/cgi/cbook.cgi?ID=C7732185")).toBe("webbook.nist.gov/cgi/cbook.cgi?ID=C7732185");
    expect(linkSourcePage("just a name")).toBeNull();
    expect(linkSourcePage("x — http://10.0.0.1/")).toBeNull();
    expect(linkSourcePage("x — https://u:p@example.org/")).toBeNull();
    expect(linkSourcePage("x — https://example.org:8080/")).toBeNull();
    expect(linkSourcePage("x — https://example.org/a%2F..%2Fb")).toBeNull();
  });
});

// ── C6 audit round 1 ──────────────────────────────────────────────────────────────────────────────────────────────

describe("C6 audit round 1", () => {
  const base = { rules: [{ host: "wikipedia.org", rule: "allow" as const, scope: "all" }], siteTypeKey: "oer-course@1", packageId: "pkg-a", alembicHost: "https://alembic-test.orz.how" };
  const FORM = "https://docs.google.com/forms/d/e/1FAIpQLSfAbCdEf/viewform";
  const pages = ["Quiz form — " + FORM, "NIST — https://webbook.nist.gov/chemistry/", "Home — https://example.org/", "Water — https://webbook.nist.gov/cgi/cbook.cgi?ID=C7732185"]
    .map(linkSourcePage).filter((x): x is string => !!x);
  const p = assembleFetchPolicy({ ...base, sourcePages: pages });
  const ok = (u: string) => checkJobFetchUrl(u, p).ok;

  it("[C6.4] MEDIUM: a course link on a shared host (Google Forms) opens that page only: no form submission, no other form, no query", () => {
    expect(ok(FORM)).toBe(true);
    expect(ok(`${FORM}#top`)).toBe(true);
    for (const u of [
      "https://docs.google.com/forms/d/e/1FAIpQLSfAbCdEf/formResponse?entry.1=the-course-secret&submit=Submit",
      "https://docs.google.com/forms/d/e/1FAIpQLSfAbCdEf/formResponse",
      `${FORM}?entry.1=x`, `${FORM}?`, `${FORM}/../formResponse?entry.1=x`,
      "https://docs.google.com/forms/d/e/ATTACKERFORM/formResponse?entry.1=x",
      "https://docs.google.com/forms/d/e/ATTACKERFORM/viewform",
      "https://docs.google.com/", "https://docs.google.com/document/d/x/edit",
    ]) expect(ok(u), u).toBe(false);
  });

  it("[C6.4] a folder address opens what's below it (no query); a home page only itself; an address with a query only exactly", () => {
    expect(ok("https://webbook.nist.gov/chemistry/")).toBe(true);
    expect(ok("https://webbook.nist.gov/chemistry/name-ser/")).toBe(true);
    expect(ok("http://webbook.nist.gov/chemistry/form-ser/")).toBe(true);
    expect(ok("https://webbook.nist.gov/chemistry/?q=x")).toBe(false);
    expect(ok("https://webbook.nist.gov/chemistry/a%2F..%2F..%2Fcgi")).toBe(false);
    expect(ok("https://webbook.nist.gov/chemistry")).toBe(false);
    expect(ok("https://webbook.nist.gov/cgi/cbook.cgi?ID=C7732185")).toBe(true);
    expect(ok("https://webbook.nist.gov/cgi/cbook.cgi?ID=C7732185&x=secret")).toBe(false);
    expect(ok("https://webbook.nist.gov/cgi/cbook.cgi?ID=other")).toBe(false);
    expect(ok("https://example.org/")).toBe(true);
    expect(ok("https://example.org/anything")).toBe(false);
    expect(ok("https://example.org/?q=x")).toBe(false);
  });

  it("[C6.4] a stored policy can't widen a page back to a host", () => {
    expect(parseJobFetchPolicy(JSON.parse(JSON.stringify(p)))).toEqual(p);
    for (const bad of [["docs.google.com"], ["docs.google.com/x?"], ["docs.google.com/a#b"], ["10.0.0.1/"], [7]]) {
      expect(parseJobFetchPolicy({ ...p, allowPages: bad }), JSON.stringify(bad)).toBeNull();
    }
  });

  it("[C6.3] LOW-2: addresses are judged by range after parsing, every IPv6 form of an internal IPv4 address included", () => {
    for (const ip of ["::127.0.0.1", "::7f00:1", "::ffff:7f00:1", "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "::ffff:8.8.8.8",
      "fec0::1", "feff::1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "2002:0a00:0001::", "100::1", "64:ff9b::7f00:1", "64:ff9b::8.8.8.8", "64:ff9b:1::1",
      "2001::1", "2001:db8::1", "fe80::1%eth0", "[::1]", "0:0:0:0:0:0:0:1", "::", "ff02::1", "fc00::1", "fdff::1",
      "192.0.2.1", "198.51.100.7", "203.0.113.9", "192.88.99.1", "255.255.255.255", "240.0.0.1",
      "not-an-address", "1:2:3", "1::2::3", "12345::1", "300.1.1.1", ""]) {
      expect(isForbiddenAddress(ip), ip).toBe(true);
    }
    for (const ip of ["198.35.26.224", "8.8.8.8", "2620:0:862:ed1a::1", "2a00:1450:4001:80b::200e", "2002:0808:0808::1", "2001:4860:4860::8888", "1.1.1.1"]) {
      expect(isForbiddenAddress(ip), ip).toBe(false);
    }
  });

  it("[C6.3] LOW-1: secrets are found through repeated percent-encoding; Alembic's own key shapes are markers", () => {
    const open = { allow: ["wikipedia.org"], deny: [] };
    expect(checkFetchUrl("https://en.wikipedia.org/wiki/%2565yJhbGciOiJIUzI1NiJ9", open).ok).toBe(false);
    expect(checkFetchUrl("https://en.wikipedia.org/wiki/%252565yJhbGciOiJIUzI1NiJ9", open).ok).toBe(false);
    expect(checkFetchUrl("https://en.wikipedia.org/wiki/x?q=%25%36%35yJhbGciOiJIUzI1NiJ9", open).ok).toBe(false);
    expect(checkFetchUrl(`https://en.wikipedia.org/wiki/afk_${"k".repeat(43)}`, open).ok).toBe(false);
    expect(checkFetchUrl("https://en.wikipedia.org/wiki/100%25_pure", open).ok).toBe(true);
  });

  it("[C6.2] LOW-1: the sandbox's own credentials in an address, in any case and through repeated encoding, whole or in part", () => {
    const own = ["sbk_" + "Q7xw9Lm2Zp".repeat(4), "jsk_" + "Hh3Kd8Rt0Y".repeat(4)];
    expect(carriesCredential("https://en.wikipedia.org/wiki/Gas", own)).toBe(false);
    expect(carriesCredential(`https://en.wikipedia.org/wiki/${own[0]}`, own)).toBe(true);
    expect(carriesCredential(`https://en.wikipedia.org/wiki/${own[1]!.toUpperCase()}`, own)).toBe(true);
    expect(carriesCredential(`https://en.wikipedia.org/wiki/${own[1]!.slice(10, 24)}`, own)).toBe(true);
    const twice = encodeURIComponent(encodeURIComponent(own[0]!.split("").map((c) => `%${c.charCodeAt(0).toString(16)}`).join("")));
    expect(carriesCredential(`https://en.wikipedia.org/wiki/${twice}`, own)).toBe(true);
    expect(carriesCredential("https://en.wikipedia.org/wiki/x", ["short"])).toBe(false);
  });
});
