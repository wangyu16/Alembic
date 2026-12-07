"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { settingsHref, settingsTabForHash, type SettingsTab } from "@/lib/course-sections";

/**
 * An address that names a part of Settings by its anchor (`#front-page`, `#course-details`, `#on-my-computer` …: the
 * old overview's and Course options' links, bookmarks and the redirects of step 2a) opens the tab that holds it.
 * Hashes never reach the server, so this happens here; the outcome line (`?m=`) goes along.
 */
export function SettingsHashTab({ packageId, tab }: { packageId: string; tab: SettingsTab }) {
  const router = useRouter();
  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, "");
    const want = hash ? settingsTabForHash(hash) : null;
    if (!want || want === tab) return;
    const m = new URLSearchParams(window.location.search).get("m");
    const [path, h] = settingsHref(packageId, want, hash).split("#");
    router.replace(`${path}${m ? `${path!.includes("?") ? "&" : "?"}m=${encodeURIComponent(m)}` : ""}${h ? `#${h}` : ""}`);
  }, [packageId, tab, router]);
  return null;
}
