"use client";
import Link from "next/link";
import { settingsHref } from "@/lib/course-sections";
import { useEffect, useState } from "react";

/** "Tuesday" within the last week, otherwise "Nov 3" (the reader's own time zone once loaded). */
export function sinceDay(at: string, now = new Date(), timeZone?: string): string {
  const d = new Date(at);
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  const opts = timeZone ? { timeZone } : {};
  if (days < 1 && d.toLocaleDateString("en-US", opts) === now.toLocaleDateString("en-US", opts)) return "today";
  if (days < 6) return d.toLocaleDateString("en-US", { weekday: "long", ...opts });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}), ...opts });
}

/** The day, rendered in UTC on the server and in the reader's own zone once loaded (no mismatch on hydration). */
export function Since({ at }: { at: string }) {
  const [text, setText] = useState(() => sinceDay(at, new Date(), "UTC"));
  useEffect(() => setText(sinceDay(at)), [at]);
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}

/**
 * Every page of a course handed to a computer says so (design §7.5 b): whose computer, since when. Editing goes on
 * as usual; the assistant waits. The owner gets the way to bring it back.
 */
export function HandoutBanner({ packageId, name, at, mine, returning }: { packageId: string; name: string | null; at: string; mine: boolean; returning: boolean }) {
  const whose = mine ? "your" : name ? `${name}’s` : "the owner’s";
  return (
    <div role="status" className="notice mx-auto mt-3 flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-1 px-4 text-sm sm:px-6" data-testid="handout-banner">
      <span className="font-medium">{returning ? `Being brought back from ${whose} computer` : <>On {whose} computer since <Since at={at} /></>}</span>
      {returning ? null : <span className="text-muted">Editing works as usual; the assistant waits until it comes back.</span>}
      {mine && !returning ? <Link className="underline" href={settingsHref(packageId, "computer")}>Bring it back</Link> : null}
    </div>
  );
}
