import { renderMarkdown, themedDocument, type RenderTheme } from "@alembic/renderer";
import { LIVE_EXAMPLES, formatExample } from "../../../format-examples";

/**
 * One example's result on the Writing formats page, as a page of its own for
 * the page's frame: the example drawn by @alembic/renderer in the same themed
 * document the editor preview uses (KaTeX, the reader runtime for tabs). Built
 * once at build time for each example and look; nothing here reads a request.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return (["dark", "light"] as const).flatMap((theme) => LIVE_EXAMPLES.map((e) => ({ theme, id: e.id })));
}

/** The frame's page sits flush in its frame, and reports its height so the frame fits it. */
const FIT = `<base target="_blank"><style>html,body{margin:0!important;padding:0!important;min-height:0!important;background:var(--bg,var(--bg-color))}.markdown-body{padding:14px 20px}</style>`;
const REPORT_HEIGHT = `<script>(function(){function s(){parent.postMessage({guideResultHeight:Math.ceil(document.documentElement.getBoundingClientRect().height)},"*")}addEventListener("load",s);if(window.ResizeObserver)new ResizeObserver(s).observe(document.documentElement);s()})()</script>`;

export async function GET(_req: Request, { params }: { params: Promise<{ theme: string; id: string }> }) {
  const { theme, id } = await params;
  const example = formatExample(id);
  if (!example || example.picture || example.slides || (theme !== "dark" && theme !== "light")) {
    return new Response("Not found", { status: 404 });
  }
  const html = themedDocument({
    title: `Example: ${id}`,
    bodyHtml: renderMarkdown(example.source),
    theme: theme as RenderTheme,
    headHtml: FIT,
    trailingHtml: REPORT_HEIGHT,
  });
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Shown only inside the guide's frame: its own scripts, no access to the guide page.
      "content-security-policy": "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
      "x-robots-tag": "noindex",
    },
  });
}
