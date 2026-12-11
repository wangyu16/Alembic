"use client";

import { useEffect } from "react";
import { offlineAddressFor } from "@/lib/offline/address";

/**
 * A workspace page that loads while the browser is offline is a saved copy of the online page (its buttons and data
 * aren't live): it hands over to the offline page at once (blind check F2), whatever kept the copy. Only at load: a
 * page opened online stays when the connection drops (its editor keeps changes on this device).
 */
export function OfflineGate() {
  useEffect(() => {
    if (navigator.onLine) return;
    const to = offlineAddressFor(new URL(window.location.href));
    if (to) window.location.replace(to);
  }, []);
  return null;
}
