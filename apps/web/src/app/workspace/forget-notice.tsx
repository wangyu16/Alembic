"use client";

import { useEffect } from "react";

/** The address without the one-time notice parameters (the rest, and the #part, kept); null when there are none. */
export function addressWithout(href: string, params: readonly string[]): string | null {
  const u = new URL(href);
  if (!params.some((p) => u.searchParams.has(p))) return null;
  for (const p of params) u.searchParams.delete(p);
  return `${u.pathname}${u.search}${u.hash}`;
}

/**
 * A notice is shown once (G9 critic 3): once the page has drawn it, its words leave the address, so a reload or a
 * bookmark doesn't show it again (and no message text stays in the address bar).
 */
export function ForgetNotice({ params }: { params: readonly string[] }) {
  useEffect(() => {
    const next = addressWithout(window.location.href, params);
    if (next !== null) window.history.replaceState(null, "", next);
    // Once per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
