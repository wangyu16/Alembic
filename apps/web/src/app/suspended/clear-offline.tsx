"use client";

import { useEffect } from "react";
import { clearOfflineDevice, markSigningOut } from "@/lib/offline/browser";
import { clearGotoSession } from "@/lib/goto-live";
import { clearPersonNotes } from "@/lib/offline/open";

/** A suspended account's session was ended: what was kept for offline use goes too (Door F stage 2 audit round 1 ML2). */
export function ClearOffline() {
  useEffect(() => { markSigningOut(); void clearOfflineDevice(); clearGotoSession(); clearPersonNotes(); }, []);
  return null;
}
