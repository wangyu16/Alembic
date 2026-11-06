/**
 * The Content Security Policy of course document pages (K4 step 2; FC-19
 * §8.4, carrier-migration-v3 §2): scripts and styles only from this site,
 * the carriers' CDN, or with this request's nonce (Next's own scripts and the
 * embedded editor, which is given the nonce). Report-only until a run in a
 * real browser shows no violation; `ALEMBIC_CSP=enforce` turns it on.
 * Expected report: Zod's feature probe `Function("")`, which it catches
 * (it then validates without generated code).
 */

/** Course document pages: /workspace/<course>/doc/<path>. */
export const isDocPage = (pathname: string) => /^\/workspace\/[^/]+\/doc\//.test(pathname);

/** Set by the middleware on the offline page's request only: the root layout leaves the site header out. */
export const OFFLINE_SHELL_HEADER = "x-alembic-offline-shell";

/** The offline page (Door F stage 2): the same editor, so the same policy. */
export const isOfflinePage = (pathname: string) => pathname === "/offline";

/**
 * The offline page's policy: a document page's, except that Alembic's own pages may hold it in a hidden frame (to
 * keep the editors' files while online). It is kept by the service worker with this header, nonce included; the
 * page carries no course or personal data (the courses are read from the device's database).
 */
export function offlinePageCsp(nonce: string, supabaseUrl: string): string {
  return docPageCsp(nonce, supabaseUrl).replace("frame-ancestors 'none'", "frame-ancestors 'self'");
}

export function docPageCsp(nonce: string, supabaseUrl: string): string {
  const supabase = new URL(supabaseUrl);
  const realtime = `wss://${supabase.host}`;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://cdn.jsdelivr.net`,
    // Styles: inline allowed. Mermaid (loaded by the carriers) writes <style> elements it can't
    // give a nonce, and a nonce would make browsers ignore 'unsafe-inline'. Scripts stay strict.
    // The editors' preview themes load Google Fonts and a highlight.js theme (cdnjs).
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com https://cdnjs.cloudflare.com",
    "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
    "img-src 'self' blob: data: https:",
    `connect-src 'self' ${supabase.origin} ${realtime} https://cdn.jsdelivr.net`,
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A fresh nonce per request (128 bits, base64). */
export function newNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b));
}
