"use client";

import Link, { useLinkStatus } from "next/link";

/** The link's words, or its pending words from the moment it is clicked until the next page is there. */
function Label({ children, pending }: { children: React.ReactNode; pending: string }) {
  const { pending: busy } = useLinkStatus();
  return <span aria-live="polite">{busy ? pending : children}</span>;
}

/**
 * A link to a page that takes a few seconds to prepare, which says so at once (G9 critic 4: "Find what you changed"
 * showed nothing for 6.5 s). The navigation is an ordinary one; only the words change while it loads.
 */
export function PendingLink({ href, pending, className, children }: { href: string; pending: string; className?: string; children: React.ReactNode }) {
  return (
    <Link prefetch={false} href={href} className={className}>
      <Label pending={pending}>{children}</Label>
    </Link>
  );
}
