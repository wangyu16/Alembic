/**
 * The course studio (workspace UI v3, docs/specs/v3/workspace-ui-v3.md): the pages of a v3 course that live inside
 * the full-screen shell instead of under the site header. Pure.
 */
export const STUDIO_SEGMENTS = ["course", "doc", "publish", "needs-you", "history", "people", "assistant", "beside", "open", "assets", "sources", "sharing", "suggestions", "s", "move"] as const;

const STUDIO_PATH = new RegExp(`^/workspace/[^/]+/(${STUDIO_SEGMENTS.join("|")})(/|$)`);

/** Is this a studio page (by its path)? */
export function isStudioPath(pathname: string | null | undefined): boolean {
  return !!pathname && STUDIO_PATH.test(pathname);
}

/** A course document's address in the studio. */
export const docHref = (packageId: string, path: string) => `/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}`;
