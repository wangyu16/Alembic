import { describe, expect, it } from "vitest";
import { docPageCsp, isDocPage, isOfflinePage, newNonce, offlinePageCsp } from "./csp";

describe("document page CSP", () => {
  it("applies to course document pages only", () => {
    expect(isDocPage("/workspace/pkg-1/doc/study-guide/a.md")).toBe(true);
    expect(isDocPage("/workspace/pkg-1/course")).toBe(false);
    expect(isDocPage("/workspace/pkg-1/publish")).toBe(false);
  });
  it("allows scripts only from the site, the carriers' CDN, or with the nonce; never inline or eval", () => {
    const n = newNonce();
    expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    const p = docPageCsp(n, "https://abc.supabase.co");
    expect(p).toContain(`script-src 'self' 'nonce-${n}' 'strict-dynamic' https://cdn.jsdelivr.net`);
    expect(p.split("; ").filter((d) => d.includes("unsafe-inline"))).toEqual(["style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com https://cdnjs.cloudflare.com"]);
    expect(p).not.toContain("unsafe-eval");
    expect(p).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
    expect(p).toContain("frame-ancestors 'none'");
  });
  it("lets this site's notifications helper (/push-sw.js) run; the settings page and the helper itself carry no CSP", () => {
    expect(docPageCsp(newNonce(), "https://abc.supabase.co").split("; ")).toContain("worker-src 'self' blob:");
    expect(isDocPage("/workspace/settings")).toBe(false);
    expect(isDocPage("/push-sw.js")).toBe(false);
  });
  it("the offline page (Door F stage 2) has the same strict script policy, and only Alembic itself may frame it", () => {
    expect(isOfflinePage("/offline")).toBe(true);
    expect(isOfflinePage("/offline/x")).toBe(false);
    const n = newNonce();
    const p = offlinePageCsp(n, "https://abc.supabase.co");
    expect(p).toContain(`script-src 'self' 'nonce-${n}' 'strict-dynamic' https://cdn.jsdelivr.net`);
    expect(p).toContain("frame-ancestors 'self'");
    expect(p).not.toContain("frame-ancestors 'none'");
    expect(p).not.toContain("unsafe-eval");
  });
});
