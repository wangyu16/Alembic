/**
 * The assistant's replies rendered for the conversation panel (assistant-sessions-v3 §22.5, AS.P12a): Markdown reads as
 * formatting, and nothing a reply writes can run, load or style anything.
 */
import { describe, expect, it } from "vitest";
import { chatLinkOk, renderChatMarkdown } from "./chat";

describe("[AS.P12a] renderChatMarkdown", () => {
  it("renders the usual Markdown of a reply", () => {
    const h = renderChatMarkdown("## Summary\n\n- **Avogadro's law:** added\n- `PV = nRT` kept\n\n1. one\n2. two\n\n> quoted\n\n```\ncode <b>\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(h).toContain("<p class=\"chat-heading\"><strong>Summary</strong></p>");
    expect(h).toContain("<li><strong>Avogadro’s law:</strong> added</li>");
    expect(h).toContain("<code>PV = nRT</code>");
    expect(h).toContain("<ol><li>one</li>");
    expect(h).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(h).toContain("<pre><code>code &lt;b&gt;\n</code></pre>");
    expect(h).toContain("<table><thead><tr><th>a</th>");
    expect(h).not.toContain("**");
  });

  it("[AS.P12] shows raw HTML as text, never markup", () => {
    for (const bad of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "hi <b onclick=x>there</b>", "<iframe src=https://e.com></iframe>", "<style>body{display:none}</style>"]) {
      const h = renderChatMarkdown(bad);
      expect(h).not.toMatch(/<(script|img|b |iframe|style)/i);
      expect(h).toContain("&lt;");
    }
  });

  it("[AS.P12] keeps only http(s) and mailto links, each opening apart with noopener; other addresses leave their words", () => {
    const h = renderChatMarkdown("[ok](https://example.org/a?b=1) [js](javascript:alert(1)) [rel](study-guide/gases.md) [data](data:text/html,x) [m](mailto:a@b.c)");
    expect(h).toContain('<a href="https://example.org/a?b=1" target="_blank" rel="noopener noreferrer nofollow">ok</a>');
    expect(h).toContain('<a href="mailto:a@b.c" target="_blank" rel="noopener noreferrer nofollow">m</a>');
    expect(h).not.toMatch(/href="(javascript|data|study-guide)/);
    expect(h.match(/<a /g)).toHaveLength(2);
    expect(h).toContain("js");
    expect(h).toContain("rel");
    expect(chatLinkOk("https://x.org")).toBe(true);
    expect(chatLinkOk("https:// x")).toBe(false);
    expect(chatLinkOk("//evil.org")).toBe(false);
  });

  it("[AS.P12] never loads an image (inside or outside the course): its description as text", () => {
    const h = renderChatMarkdown("![a graph](https://evil.org/track.png) ![](figures/x.png)");
    expect(h).not.toMatch(/<img|evil\.org|figures\/x/);
    expect(h).toContain("[picture: a graph]");
    expect(h).toContain("[picture]");
  });

  it("math, plugins and containers show as their text; no include is ever read", () => {
    const h = renderChatMarkdown("Use $PV = nRT$.\n\n{{youtube abc}}\n\n{{md /etc/hosts}}\n\n::: info\nnote\n:::");
    expect(h).toContain("<code>$PV = nRT$</code>");
    expect(h).not.toMatch(/<iframe|localhost|<div/);
    expect(h).toContain("note");
  });

  it("escapes attribute-breaking characters in kept links", () => {
    const h = renderChatMarkdown('[x](https://e.org/"onmouseover="alert(1))');
    expect(h).not.toMatch(/"onmouseover=/);
  });
});
