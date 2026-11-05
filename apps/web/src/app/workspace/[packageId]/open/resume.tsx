"use client";

import { useEffect } from "react";
import { docHref } from "@/lib/studio";
import { recentKey } from "../(studio)/goto-palette";

/** Go on where the person left this course (Recent, on this device); the overview when there is nothing yet. */
export function ResumeCourse({ packageId }: { packageId: string }) {
  useEffect(() => {
    let last: string | null = null;
    try { last = (JSON.parse(localStorage.getItem(recentKey(packageId)) ?? "[]") as string[])[0] ?? null; } catch { last = null; }
    window.location.replace(last ? docHref(packageId, last) : `/workspace/${packageId}/course`);
  }, [packageId]);
  return <p className="p-6 text-sm text-muted">Opening the course…</p>;
}
