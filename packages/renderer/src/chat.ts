/**
 * The assistant's replies in the conversation panel (assistant-sessions-v3 §22.5, second blind check 2026-12-08: replies
 * showed raw Markdown, `**Avogadro's law:**`). The reply is the assistant's text, so untrusted: it is parsed by the one
 * parser (orz-markdown's tokens, never a second Markdown parser) and written out by an allowlist of plain elements built
 * here, never by the document renderer (whose plugins write iframes, scripts and author HTML):
 *
 * - raw HTML in the reply is shown as text (`<b>` reads as `<b>`), never as markup;
 * - a link keeps only an `http(s):` or `mailto:` address, opens in a new tab with `rel="noopener noreferrer nofollow"`;
 *   any other address (relative, `javascript:`, `data:`) leaves only its words;
 * - an image is never loaded (no address outside the course, and none inside it, is fetched from a reply): its
 *   description is shown as text;
 * - math, `{{…}}` plugins, containers and anything else the parser knows but this list doesn't are shown as their
 *   source text (escaped), or their content only.
 *
 * Pure and synchronous; the parse gets a fresh empty env, so no include is ever read (D-39).
 */
import { md } from "orz-markdown";

interface Tok {
  type: string;
  tag: string;
  nesting: number;
  hidden: boolean;
  content: string;
  markup: string;
  info: string;
  attrs: Array<[string, string]> | null;
  children: Tok[] | null;
  attrGet(name: string): string | null;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);

/** At most this much of a reply is rendered (a stored text block is at most 32,000 characters). */
export const CHAT_MAX_CHARS = 40_000;

/** An address a reply's link may keep: http(s) or mailto, with no control characters or spaces. */
export function chatLinkOk(href: string): boolean {
  const h = href.trim();
  if (!h || /[\u0000- \u007f]/.test(h)) return false;
  return /^(https?:\/\/[^/]|mailto:)/i.test(h);
}

const BLOCK_TAGS: Record<string, string> = {
  paragraph: "p", bullet_list: "ul", ordered_list: "ol", list_item: "li", blockquote: "blockquote",
  table: "table", thead: "thead", tbody: "tbody", tr: "tr", th: "th", td: "td",
};
const INLINE_TAGS: Record<string, string> = { strong: "strong", em: "em", s: "del" };

function inline(children: readonly Tok[]): string {
  let out = "";
  // A link whose address isn't kept: its words only (and no closing tag for it).
  const links: boolean[] = [];
  for (const t of children) {
    switch (t.type) {
      case "text": out += escapeHtml(t.content); break;
      case "softbreak": case "hardbreak": out += "<br>"; break;
      case "code_inline": out += `<code>${escapeHtml(t.content)}</code>`; break;
      case "link_open": {
        const href = t.attrGet("href") ?? "";
        const ok = chatLinkOk(href);
        links.push(ok);
        if (ok) out += `<a href="${escapeHtml(href.trim())}" target="_blank" rel="noopener noreferrer nofollow">`;
        break;
      }
      case "link_close": if (links.pop()) out += "</a>"; break;
      case "image": {
        const alt = (t.children ?? []).map((c) => c.content).join("") || t.content;
        out += `<span class="chat-image">[${escapeHtml(alt ? `picture: ${alt}` : "picture")}]</span>`;
        break;
      }
      case "math_inline": out += `<code>${escapeHtml(`$${t.content}$`)}</code>`; break;
      default: {
        const base = t.type.replace(/_(open|close)$/, "");
        const tag = INLINE_TAGS[base];
        if (tag && t.nesting !== 0) out += t.nesting === 1 ? `<${tag}>` : `</${tag}>`;
        // html_inline, plugins and anything unknown: their source as text.
        else if (t.nesting === 0 && t.content) out += escapeHtml(t.content);
        else if (t.children?.length) out += inline(t.children);
      }
    }
  }
  // An unclosed kept link (never from the parser, but bounded anyway).
  for (const ok of links) if (ok) out += "</a>";
  return out;
}

/**
 * A reply's text as safe HTML (see the module note). Headings are written as bold paragraphs (a reply has no outline
 * of its own in the panel); code keeps its text exactly; tables keep their cells.
 */
export function renderChatMarkdown(source: string): string {
  const src = source.length > CHAT_MAX_CHARS ? source.slice(0, CHAT_MAX_CHARS) : source;
  let tokens: Tok[];
  try {
    tokens = md.parse(src, {}) as unknown as Tok[];
  } catch {
    return `<p>${escapeHtml(src).replace(/\n/g, "<br>")}</p>`;
  }
  let out = "";
  for (const t of tokens) {
    if (t.type === "inline") { out += inline(t.children ?? []); continue; }
    if (t.type === "fence" || t.type === "code_block") { out += `<pre><code>${escapeHtml(t.content)}</code></pre>`; continue; }
    if (t.type === "math_block") { out += `<pre><code>${escapeHtml(`$$\n${t.content}$$`)}</code></pre>`; continue; }
    if (t.type === "hr") { out += "<hr>"; continue; }
    if (t.type === "html_block") { out += `<p>${escapeHtml(t.content).replace(/\n/g, "<br>")}</p>`; continue; }
    if (t.type === "heading_open") { out += `<p class="chat-heading"><strong>`; continue; }
    if (t.type === "heading_close") { out += "</strong></p>"; continue; }
    const base = t.type.replace(/_(open|close)$/, "");
    const tag = BLOCK_TAGS[base];
    if (tag && t.nesting !== 0) {
      if (t.hidden) continue; // a tight list's paragraph
      if (t.nesting === -1) { out += `</${tag}>`; continue; }
      const start = tag === "ol" ? Number(t.attrGet("start")) : NaN;
      out += Number.isSafeInteger(start) && start > 1 ? `<ol start="${start}">` : `<${tag}>`;
      continue;
    }
    // Containers and anything else with nesting: its content only. A leaf the list doesn't know: its source as text.
    if (t.nesting === 0 && t.content) out += `<p>${escapeHtml(t.content).replace(/\n/g, "<br>")}</p>`;
  }
  return out;
}
