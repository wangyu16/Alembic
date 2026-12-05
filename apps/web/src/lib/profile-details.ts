/**
 * A few words about a person, shown with their name to fellow members of a course (People) and on their listed courses'
 * pages: title, affiliation, a short bio, a web page. Plain text only. The limits match migration 0105's CHECKs; lengths
 * count characters as the database does (code points, not UTF-16 units). Pure.
 */
export const TITLE_MAX = 100;
export const AFFILIATION_MAX = 200;
export const BIO_MAX = 500;
export const WEBSITE_MAX = 300;

// Control characters and the invisible direction/zero-width marks (as cleanDisplayName): they could disguise a text.
const HIDDEN = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g;

function cut(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : s;
}

/** One line (title, affiliation): hidden characters and runs of spaces become one space; empty means none. */
export function cleanLine(raw: unknown, max: number): string | null {
  const one = String(raw ?? "").replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  return one ? cut(one, max) : null;
}

/** The bio: line breaks kept (at most one empty line in a row), every other hidden character a space. */
export function cleanBio(raw: unknown): string | null {
  const lines = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(HIDDEN, " ").replace(/\s+/g, " ").trim());
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text ? cut(text, BIO_MAX) : null;
}

export type WebsiteProblem = "not-https" | "not-an-address" | "has-password" | "too-long";

/** What a person reads when their web page address can't be used. */
export const WEBSITE_PROBLEMS: Record<WebsiteProblem, string> = {
  "not-https": "The web page address must start with https:// (a secure page).",
  "not-an-address": "That doesn’t look like a web page address. Try one like https://example.edu/your-page.",
  "has-password": "Leave any user name or password out of the web page address.",
  "too-long": `That web page address is too long (at most ${WEBSITE_MAX} characters).`,
};

/**
 * The web page: empty is none; a bare "example.edu/me" gets https:// in front; anything else must be an https address
 * that parses, with no user name or password, at most WEBSITE_MAX characters once written out in full.
 */
export function cleanWebsite(raw: unknown): { ok: true; value: string | null } | { ok: false; problem: WebsiteProblem } {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: true, value: null };
  if (/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(s)) return { ok: false, problem: "not-an-address" };
  // "mailto:", "http:" are schemes; "example.edu:8443/me" is a site with a port.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s);
  if (hasScheme && !/^https:\/\//i.test(s)) return { ok: false, problem: "not-https" };
  let url: URL;
  try {
    url = new URL(hasScheme ? s : `https://${s}`);
  } catch {
    return { ok: false, problem: "not-an-address" };
  }
  if (url.protocol !== "https:") return { ok: false, problem: "not-https" };
  if (url.username || url.password) return { ok: false, problem: "has-password" };
  // A real site name has a dot (example.edu), not "localhost" or a typo like "https://myschool".
  if (!url.hostname.includes(".") || url.hostname.startsWith(".") || url.hostname.endsWith(".")) {
    return { ok: false, problem: "not-an-address" };
  }
  const value = url.href;
  if (Array.from(value).length > WEBSITE_MAX) return { ok: false, problem: "too-long" };
  return { ok: true, value };
}

/** Whether a query value names a website problem (the Settings page's message). */
export function isWebsiteProblem(v: unknown): v is WebsiteProblem {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(WEBSITE_PROBLEMS, v);
}

/** The web page as a link shows it: the site's name only ("example.edu"), or null if it isn't a safe address. */
export function websiteLabel(website: string | null | undefined): string | null {
  if (!website || !/^https:\/\//i.test(website)) return null;
  try {
    return new URL(website).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export interface ProfileDetails {
  title?: string | null;
  affiliation?: string | null;
  bio?: string | null;
  website?: string | null;
}

/** "Associate Professor · University of X", or null when neither is set. */
export function titleLine(p: ProfileDetails | null | undefined): string | null {
  const parts = [p?.title?.trim(), p?.affiliation?.trim()].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}
