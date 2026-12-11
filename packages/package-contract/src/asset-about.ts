/**
 * An asset's description beside it (family SITE-TYPE-CONTRACT §5 "Assets and their descriptions", draft 12):
 * `<asset path>.about.json`, plain-text fields, all optional. Alembic asks for a title, what it shows, a subject
 * and a topic, and never judges them. Pure.
 */
export const ABOUT_SUFFIX = ".about.json";
export const ABOUT_FIELDS = {
  title: 200, shows: 2000, subject: 120, topic: 200, source: 500, credit: 300, licence: 120,
} as const;
export type AboutField = keyof typeof ABOUT_FIELDS;
export type About = Partial<Record<AboutField, string>>;

export const aboutPath = (assetPath: string) => `${assetPath}${ABOUT_SUFFIX}`;
export const isAboutPath = (path: string) => path.endsWith(ABOUT_SUFFIX);
/** The asset a description belongs to. */
export const assetOfAbout = (aboutFile: string) => aboutFile.slice(0, -ABOUT_SUFFIX.length);

/**
 * A description file's fields. Not JSON, or not an object: `null` (shown as missing, never deleted). Fields of the
 * wrong type are dropped; values are trimmed and cut to their bounds; unknown fields are returned to be kept.
 */
export function readAbout(text: string | null): { about: About; rest: Record<string, unknown> } | null {
  if (text === null) return { about: {}, rest: {} };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const about: About = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === "schema") continue;
    if (k in ABOUT_FIELDS) { if (typeof v === "string" && v.trim()) about[k as AboutField] = v.trim().slice(0, ABOUT_FIELDS[k as AboutField]); }
    else rest[k] = v;
  }
  return { about, rest };
}

/** The file's text: `schema: 1`, the filled fields in a fixed order, then any unknown fields kept as they were. */
export function writeAbout(about: About, rest: Record<string, unknown> = {}): string {
  const out: Record<string, unknown> = { schema: 1 };
  for (const k of Object.keys(ABOUT_FIELDS) as AboutField[]) {
    const v = about[k]?.replace(/\r\n?/g, "\n").trim();
    if (v) out[k] = v.slice(0, ABOUT_FIELDS[k]);
  }
  for (const [k, v] of Object.entries(rest)) if (!(k in out)) out[k] = v;
  return `${JSON.stringify(out, null, 2)}\n`;
}
