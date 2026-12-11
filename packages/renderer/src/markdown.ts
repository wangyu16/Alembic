/**
 * The one server-side Markdown render in Alembic (STATUS D-39).
 *
 * Educator content is untrusted input to the server. orz-markdown ≥ 2.0 makes
 * file includes (`{{md path}}`, `{{markdown path}}`, `{{md-include path}}`)
 * opt-in: they resolve only when the render env carries `markdownBasePath` or
 * `readFile`. Alembic passes NEITHER — a fresh, empty env per render — so no
 * render here can read a local file (`{{md /etc/hosts}}`, `{{md ../.env}}`).
 * URL includes are resolved earlier, by `prepareSources` with an allowlist and
 * a guarded fetcher (apps/web `resolve-includes.ts`), never by the renderer.
 *
 * Every renderer module goes through this function; do not call `md.render`
 * directly, and never add a file-access key to the env here.
 */

import { md } from "orz-markdown";
import { includeTargets } from "orz-markdown/carrier";

/** Render orz-markdown source to HTML (preview, student pages, artifacts). */
export function renderMarkdown(source: string): string {
  return md.render(source, {});
}

/** Token types whose content is raw HTML (its `src`/`href` attributes are addresses too). */
const HTML_TOKENS = new Set(["html_inline", "html_block"]);
/** `src=` / `href=` in raw HTML, quoted either way or unquoted (closed-loop round 1 on course map v3, P-M3). */
const HTML_ATTR = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
/** `style=` in raw HTML (closed-loop round 2 on course map v3, M3). */
const HTML_STYLE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
/** The addresses of CSS `url(…)` in a style value, quoted either way or not. */
function cssUrls(style: string): string[] {
  return [...style.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)].map((m) => m[1] ?? m[2] ?? m[3] ?? "").filter(Boolean);
}

/**
 * Every address a Markdown text links to or embeds, as orz-markdown itself reads it (the token stream of the one
 * parser, never a second one): links (inline, `<…>` with spaces, with any title form, reference-style), images, and
 * `src`/`href` in raw HTML (quoted or not). Each address as the parser hands it (a link's percent-encoding as
 * markdown-it normalises it). Path detection only: nothing is rendered, nothing is read but addresses.
 */
export function linkAddresses(source: string): string[] {
  const out: string[] = [];
  const walk = (tokens: ReadonlyArray<{ type: string; attrGet(name: string): string | null; content: string; children: unknown }>) => {
    for (const t of tokens) {
      if (t.type === "link_open") { const h = t.attrGet("href"); if (h) out.push(h); }
      else if (t.type === "image") { const s = t.attrGet("src"); if (s) out.push(s); }
      else if (HTML_TOKENS.has(t.type)) {
        for (const m of t.content.matchAll(HTML_ATTR)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
        // A browser decodes the attribute's character references before CSS reads it (`url(&quot;x.png&quot;)`).
        for (const m of t.content.matchAll(HTML_STYLE)) out.push(...cssUrls(md.utils.unescapeAll(m[1] ?? m[2] ?? "")));
      }
      // A style the page sets (`{{attrs[style="…"]}}` lands on the block's token): its CSS url(…)s (round 2, M3).
      const style = typeof t.attrGet === "function" ? t.attrGet("style") : null;
      if (style) out.push(...cssUrls(style));
      if (Array.isArray(t.children)) walk(t.children as typeof tokens);
    }
  };
  walk(md.parse(source, {}) as unknown as Parameters<typeof walk>[0]);
  return out.filter(Boolean);
}

/**
 * The addresses of a Markdown text's reference definitions (`[label]: address`), as orz-markdown itself reads them,
 * used or not (closed-loop round 3 on course map v3): a definition no link uses yet is still an address the page holds.
 * Never a footnote (`[^1]: …`), never a line that only looks like a definition (`[Note]: remember this`), never in code.
 */
export function definitionAddresses(source: string): string[] {
  const env: { references?: Record<string, { href?: string }> } = {};
  md.parse(source, env);
  return Object.values(env.references ?? {}).map((r) => r.href ?? "").filter(Boolean);
}

/**
 * The file includes of a Markdown text (`{{md …}}`, `{{markdown …}}`, `{{md-include …}}`: orz-markdown's own list), as
 * its parser finds them (never in code), each target as written (closed-loop round 2 on course map v3, M3). Path
 * detection only: nothing is read or included (D-39).
 */
export function includeAddresses(source: string): string[] {
  return includeTargets(source);
}
