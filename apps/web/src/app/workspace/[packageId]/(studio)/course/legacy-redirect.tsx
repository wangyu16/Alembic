"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { legacyOverviewTarget, sectionHref } from "@/lib/course-sections";

/**
 * The old overview's addresses keep working (course-map-v3 step 2a): a link or bookmark that named one of its tabs or
 * tool panels by its hash (`#options`, `#front-page`, `#chapters`, `#private` …) goes on to the section page that
 * holds it now. Hashes never reach the server, so this happens here; `#panel=…` stays the studio's.
 */
export function LegacyHashRedirect({ packageId, message }: { packageId: string; message?: string }) {
  const router = useRouter();
  useEffect(() => {
    const to = legacyOverviewTarget(window.location.hash);
    if (!to) return;
    router.replace(`${sectionHref(packageId, to.section)}${message ? `?m=${encodeURIComponent(message)}` : ""}${to.hash ? `#${to.hash}` : ""}`);
  }, [packageId, message, router]);
  return null;
}
