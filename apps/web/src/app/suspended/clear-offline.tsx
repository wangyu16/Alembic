"use client";

import { useEffect } from "react";
import { clearOfflineDevice, markSigningOut } from "@/lib/offline/browser";

/** A suspended account's session was ended: what was kept for offline use goes too (Door F stage 2 audit round 1 ML2). */
export function ClearOffline() {
  useEffect(() => { markSigningOut(); void clearOfflineDevice(); }, []);
  return null;
}
