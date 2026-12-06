"use client";

import Link, { useLinkStatus } from "next/link";

/** "Opening…" the moment the course is chosen: its studio's first load reads the course and takes a few seconds. */
function Label({ children }: { children: React.ReactNode }) {
  const { pending } = useLinkStatus();
  return <span aria-live="polite">{pending ? "Opening…" : children}</span>;
}

export function OpenCourseLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link prefetch={false} href={href} className="btn btn-ghost btn-sm">
      <Label>{children}</Label>
    </Link>
  );
}
