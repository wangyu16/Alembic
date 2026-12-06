/**
 * "Not started": a page still exactly as its starter made it (G9 critic 4: "Mark 7 website drafts completed" put
 * untouched starters — "First objective", "Start writing here." — on the website). A MECHANICAL test, never a judgement
 * of content (FD-09/FD-10): Alembic doesn't read what a page says, it only compares the page's text with the starter
 * text the course type gave it.
 *
 * The rule, exactly: a page is "not started" when the text after its header equals the text after the header of the
 * starter for its place in the course (the course type's `starter` for that document), with the starter's `{{title}}`
 * and `{{uid}}` filled from the page's own header — ignoring only line endings (CRLF/LF), spaces at the ends of lines
 * and blank lines at the very start and end. Any other change, one character anywhere in the body, and it is started.
 * A document without a starter is never "not started". The header itself is not compared (an editor may add settings
 * to it without anyone writing anything). Pure.
 */
import { fillStarter } from "./profile-bridge";
import type { SiteType } from "./schema";

const HEADER = /^\{\{nyml\n([\s\S]*?)\n\}\}(?:\n|$)/;

/** The unfilled starter text for the document at `path`, from its definition (a site document by its path, a unit document by its pattern). */
export function starterTemplateFor(def: SiteType, files: Readonly<Record<string, string>>, path: string): string | undefined {
  for (const d of def.documents) {
    if (!d.starter) continue;
    if (d.scope === "site" ? d.path === path : (() => {
      const [pre, post] = d.path.split("{unit}") as [string, string | undefined];
      if (post === undefined) return false;
      const slug = path.startsWith(pre) && path.endsWith(post) ? path.slice(pre.length, path.length - post.length) : "";
      return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
    })()) return files[d.starter];
  }
  return undefined;
}

const field = (header: string, name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(header)?.[1]?.trim() ?? "";
const body = (text: string) => text.replace(HEADER, "");
const norm = (text: string) => text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").replace(/^\n+|\n+$/g, "");

/** Whether `text` is still exactly its starter `template` (see the rule above). */
export function stillStarter(text: string, template: string | undefined): boolean {
  if (template === undefined) return false;
  const page = norm(text);
  const h = HEADER.exec(page);
  if (!h) return false;
  const filled = norm(fillStarter(template, field(h[1]!, "title"), field(h[1]!, "uid"), "Untitled"));
  return norm(body(page)) === norm(body(filled));
}
