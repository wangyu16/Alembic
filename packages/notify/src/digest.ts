/**
 * The weekly (or daily) Needs-you email (design §6.3, O8).
 *
 * Grouped by course, then chapter; at most DIGEST_CAP items, ranked
 * approvals → blockers → questions → information; "nothing needs you" when
 * that's true. Simple items get a one-click link that opens a confirmation
 * page (see action-token.ts). Educator language only.
 */
import { isKnownNeedsYouKind, needsYouKind, NEEDS_YOU_KINDS, NEEDS_YOU_UNKNOWN, type NeedsYouKind } from "@alembic/package-contract";
import { esc, type Email } from "./mailer";

export const DIGEST_CAP = 10;

// The kinds, their labels and ranks come from the one registry (package-contract needs-you-kinds.ts,
// extension-seams-v3 §1); these names stay for the callers that use them.
export type { NeedsYouKind };

export const NEEDS_YOU_RANK = Object.fromEntries(NEEDS_YOU_KINDS.map((k) => [k.id, k.rank])) as Record<NeedsYouKind, number>;

export const NEEDS_YOU_LABEL = Object.fromEntries(NEEDS_YOU_KINDS.map((k) => [k.id, k.label])) as Record<NeedsYouKind, string>;

/** A kind's rank, any kind (an unknown one ranks as information). */
export const rankOfKind = (kind: string): number => needsYouKind(kind).rank;

/** A kind's label: the registry's, else the label the database gave (a kind added as data), else the generic one. */
export const labelOfKind = (kind: string, dbLabel?: string | null): string =>
  isKnownNeedsYouKind(kind) ? needsYouKind(kind).label : dbLabel?.trim() || NEEDS_YOU_UNKNOWN.label;

/** Kinds that can be answered in one step from the email, and that step. */
export const ONE_CLICK: Partial<Record<string, { action: string; label: string }>> = {
  "to-confirm": { action: "confirm", label: "Confirm" },
};

export interface DigestItem {
  id: string;
  /** Any kind: one this code doesn't know gets the generic label and no one-click link. */
  kind: NeedsYouKind | (string & {});
  /** The database's label for the kind (needs_you_kinds), used when this code doesn't know the kind. */
  label?: string;
  chapter: string | null;
  title?: string;
  createdAt: string;
  /** False when the person can see the item but not decide it (no one-click link). */
  canDecide?: boolean;
}

export interface DigestCourse {
  title: string;
  url: string;
  items: DigestItem[];
}

export interface DigestInput {
  person: { userId: string; email: string; name: string };
  period: "week" | "day";
  /** Identifies this period, e.g. "2026-W44"; one email per person per period. */
  periodKey: string;
  courses: DigestCourse[];
  settingsUrl: string;
  /** Link for a one-click action (a signed confirmation-page URL). */
  actionLink(item: DigestItem, action: string): string;
}

interface Ranked { course: DigestCourse; item: DigestItem }

export function rankItems(courses: DigestCourse[]): Ranked[] {
  return courses
    .flatMap((course) => course.items.map((item) => ({ course, item })))
    .sort((a, b) => rankOfKind(a.item.kind) - rankOfKind(b.item.kind) || a.item.createdAt.localeCompare(b.item.createdAt));
}

export function buildDigest(input: DigestInput): Email {
  const ranked = rankItems(input.courses);
  const shown = ranked.slice(0, DIGEST_CAP);
  const waiting = ranked.length - shown.length;
  const when = input.period === "week" ? "this week" : "today";
  const subject = ranked.length === 0
    ? `Nothing needs you ${when}`
    : `${ranked.length} ${ranked.length === 1 ? "thing needs" : "things need"} you ${when}`;

  // Group the shown items by course, then chapter, keeping rank order inside.
  const groups = new Map<DigestCourse, Map<string, DigestItem[]>>();
  for (const { course, item } of shown) {
    const byChapter = groups.get(course) ?? new Map<string, DigestItem[]>();
    const ch = item.chapter ?? "";
    byChapter.set(ch, [...(byChapter.get(ch) ?? []), item]);
    groups.set(course, byChapter);
  }

  const text: string[] = [`Hello ${input.person.name},`, ""];
  const html: string[] = [`<p>Hello ${esc(input.person.name)},</p>`];
  if (ranked.length === 0) {
    text.push(`Nothing needs you ${when}. Your courses carry on without you.`);
    html.push(`<p>Nothing needs you ${when}. Your courses carry on without you.</p>`);
  }
  for (const [course, byChapter] of groups) {
    text.push(`${course.title} — ${course.url}`);
    html.push(`<h2 style="font-size:16px"><a href="${esc(course.url)}">${esc(course.title)}</a></h2>`);
    for (const [chapter, items] of byChapter) {
      if (chapter) { text.push(`  ${chapter}`); html.push(`<h3 style="font-size:14px">${esc(chapter)}</h3>`); }
      html.push("<ul>");
      for (const item of items) {
        const label = labelOfKind(item.kind, item.label);
        const line = item.title ? `${label}: ${item.title}` : label;
        const one = item.canDecide === false || !isKnownNeedsYouKind(item.kind) ? undefined : ONE_CLICK[item.kind];
        const link = one ? input.actionLink(item, one.action) : null;
        text.push(`  - ${line}${link ? ` (${one!.label}: ${link})` : ""}`);
        html.push(`<li>${esc(line)}${link ? ` — <a href="${esc(link)}">${esc(one!.label)}</a>` : ""}</li>`);
      }
      html.push("</ul>");
    }
    text.push("");
  }
  if (waiting > 0) {
    const more = `${waiting} more ${waiting === 1 ? "is" : "are"} waiting in your courses.`;
    text.push(more);
    html.push(`<p>${esc(more)}</p>`);
  }
  const foot = `You get this email ${input.period === "week" ? "weekly" : "daily"}. Change or stop it: ${input.settingsUrl}`;
  text.push("", foot);
  html.push(`<p style="color:#666;font-size:12px">You get this email ${input.period === "week" ? "weekly" : "daily"}. <a href="${esc(input.settingsUrl)}">Change or stop it</a>.</p>`);

  return {
    to: input.person.email,
    subject,
    text: text.join("\n"),
    html: html.join("\n"),
    idempotencyKey: `digest:${input.person.userId}:${input.periodKey}`,
  };
}
