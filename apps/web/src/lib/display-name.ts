/**
 * The name courses credit a person by (G9 critic 4: Discover showed the GitHub handle because nobody could set a
 * name). One line, no control characters, at most 100 characters; empty means "use my GitHub name". Pure.
 */
export const DISPLAY_NAME_MAX = 100;

export function cleanDisplayName(raw: unknown): string | null {
  const one = String(raw ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim();
  return one ? one.slice(0, DISPLAY_NAME_MAX).trim() : null;
}

/** Whether the person has a name of their own, or courses credit them by their GitHub name. */
export function creditedByHandle(p: { display_name?: string | null; github_username?: string | null } | null | undefined): boolean {
  const name = p?.display_name?.trim();
  return !name || name === p?.github_username;
}
