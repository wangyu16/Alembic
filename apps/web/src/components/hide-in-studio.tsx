"use client";

import { usePathname } from "next/navigation";
import { isStudioPath } from "@/lib/studio";

/**
 * The site header steps aside on a course's studio pages (workspace UI v3: the page owns the screen). Decided from
 * the current address on every navigation: the root layout persists across clicks, so a server-side check would
 * keep the header from the page the person came from.
 */
export function HideInStudio({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  return enabled && isStudioPath(pathname) ? null : <>{children}</>;
}
