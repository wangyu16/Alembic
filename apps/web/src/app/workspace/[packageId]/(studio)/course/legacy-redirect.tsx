"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { legacyOverviewTarget, sectionHref, settingsReturnHref } from "@/lib/course-sections";

/**
 * The old addresses keep working (course-map-v3 step 2a; owner 2026-12-06, "Settings joins the course name"): a link or
 * bookmark that named one of the old overview's tabs or tool panels, or a part of Settings, by its hash (`#options`,
 * `#front-page`, `#on-my-computer`, `#chapters`, `#private` …) goes on to the section page that holds it now, or to
 * Settings here at the tab that holds it (`?tab=…#settings`, the outcome line `m` along). An address with `?tab=` and no
 * hash (the old Settings page's redirect) scrolls Settings into view. Hashes never reach the server, so this happens
 * here; `#panel=…` stays the studio's.
 */
export function LegacyHashRedirect({ packageId, message, hasTab }: { packageId: string; message?: string; hasTab?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const hash = window.location.hash;
    const to = legacyOverviewTarget(hash);
    if (to) {
      router.replace("settings" in to ? settingsReturnHref(packageId, to.settings, undefined, message)
        : `${sectionHref(packageId, to.section)}${message ? `?m=${encodeURIComponent(message)}` : ""}${to.hash ? `#${to.hash}` : ""}`);
      return;
    }
    if (hasTab && !hash) document.getElementById("settings")?.scrollIntoView({ block: "start" });
  }, [packageId, message, hasTab, router]);
  return null;
}
