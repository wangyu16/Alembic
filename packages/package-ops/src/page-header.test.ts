/**
 * A page keeps its header and its own uid whatever text comes for it (2026-12-11: select-all and type in the page
 * editor saved six demo pages without their `{{nyml}}` header). Adversarial: the ways a person or the assistant can
 * hand in a page's text without its header, or with another page's.
 */
import { describe, expect, it } from "vitest";
import { readHeader, withoutHeader } from "orz-markdown/carrier";
import { keepPageHeader, pageUid } from "./page-header";

const UID = "doc-aaaaaaaaaaaaaaaa";
const OTHER = "doc-bbbbbbbbbbbbbbbb";
const header = (uid: string, title = "Gases", extra = "") => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: ${uid}\n${extra}}}`;
const page = (uid: string, body: string, title?: string, extra?: string) => `${header(uid, title, extra)}\n\n${body}`;
const P = "units/gases/study-guide.md";
const current = page(UID, "# Gases\n\n## Pressure {#pressure}\n\nText.\n", "Gases", "theme: paper\n");

describe("keepPageHeader", () => {
  it("select-all and type: the page's own header comes back at the top, the typed text after it", () => {
    const out = keepPageHeader(P, current, "Hello")!;
    expect(out).toBe(`${header(UID, "Gases", "theme: paper\n")}\n\nHello`);
    expect(pageUid(out)).toBe(UID);
    expect(readHeader(out)!.fields["theme"]).toBe("paper");
    expect(withoutHeader(out).body).toBe("\n\nHello");
  });

  it("select-all and paste a whole body (block ids and all): the body is kept byte for byte under the header", () => {
    const body = "# New\n\n## Volume {#volume}\n\nText.\n";
    const out = keepPageHeader(P, current, body)!;
    expect(out.endsWith(body)).toBe(true);
    expect(pageUid(out)).toBe(UID);
  });

  it("delete everything: the page is its header, not an empty file", () => {
    const out = keepPageHeader(P, current, "")!;
    expect(out).toBe(`${header(UID, "Gases", "theme: paper\n")}\n`);
    expect(pageUid(out)).toBe(UID);
    expect(keepPageHeader(P, current, "\n\n  \n")).toBe(`${header(UID, "Gases", "theme: paper\n")}\n`);
  });

  it("paste a different page's whole text, header included: its text is taken, never its header (live check 2026-12-11)", () => {
    const other = page(OTHER, "# Liquids\n\nOther body.\n", "Liquids");
    const out = keepPageHeader(P, current, other)!;
    expect(pageUid(out)).toBe(UID);
    // Another page's header is that page's, not an edit of this one: title, kind and theme stay this page's own.
    expect(readHeader(out)!.fields["title"]).toBe("Gases");
    expect(readHeader(out)!.fields["theme"]).toBe("paper");
    expect(withoutHeader(out).body).toBe(withoutHeader(other).body);
    expect(out).not.toContain(OTHER);
  });

  it("a uid edited by hand in Document settings is put back; a uid line removed is added back", () => {
    expect(pageUid(keepPageHeader(P, current, current.replace(UID, "doc-cccccccccccccccc"))!)).toBe(UID);
    const noUid = current.replace(`uid: ${UID}\n`, "");
    const out = keepPageHeader(P, current, noUid)!;
    expect(pageUid(out)).toBe(UID);
    expect(withoutHeader(out).body).toBe(withoutHeader(noUid).body);
  });

  it("a normal edit (header untouched, or only its title or theme changed) is the text as sent", () => {
    const edited = current.replace("Text.", "More text.");
    expect(keepPageHeader(P, current, edited)).toBe(edited);
    const retitled = current.replace("title: Gases", "title: Gases and pressure").replace("theme: paper", "theme: night");
    expect(keepPageHeader(P, current, retitled)).toBe(retitled);
  });

  it("another page's header pasted below other text is body text: the page's own header goes on top", () => {
    const pasted = `Intro\n\n${page(OTHER, "x")}`;
    const out = keepPageHeader(P, current, pasted)!;
    expect(pageUid(out)).toBe(UID);
    expect(out.endsWith(pasted)).toBe(true);
  });

  it("keeps a BOM and CR LF line endings as the page has them", () => {
    const crlf = "\uFEFF" + current.replace(/\n/g, "\r\n");
    const out = keepPageHeader(P, crlf, "Hi")!;
    expect(out.startsWith("\uFEFF{{nyml\r\n")).toBe(true);
    expect(out.endsWith("}}\r\n\r\nHi")).toBe(true);
    expect(pageUid(out)).toBe(UID);
    // incoming with its own BOM: never two
    expect(keepPageHeader(P, crlf, "\uFEFFHi")).toBe(out);
  });

  it("a page without a uid never gets one from incoming text", () => {
    const noUidPage = current.replace(`uid: ${UID}\n`, "");
    const out = keepPageHeader(P, noUidPage, page(OTHER, "x"))!;
    expect(pageUid(out)).toBeNull();
    expect(out).not.toContain(OTHER);
  });

  it("leaves alone: a new file, a delete, a page the course holds without a header, a file that isn't Markdown", () => {
    expect(keepPageHeader(P, null, "x")).toBe("x");
    expect(keepPageHeader(P, current, null)).toBeNull();
    expect(keepPageHeader("README.md", "# Plain\n", "Other")).toBe("Other");
    expect(keepPageHeader("data/list.json", current, "{}")).toBe("{}");
  });

  it("slides and paged pages keep theirs too", () => {
    const deck = `{{nyml\nkind: document\nformat: 1\ncarrier: slides\ntitle: Deck\nuid: ${UID}\nratio: 16:9\ntheme: paper\n}}\n\n<!-- slide -->\n# A\n`;
    const out = keepPageHeader("units/gases/slides.slides.md", deck, "<!-- slide -->\n# B\n")!;
    expect(readHeader(out)!.fields).toMatchObject({ carrier: "slides", uid: UID, ratio: "16:9" });
    expect(out.endsWith("<!-- slide -->\n# B\n")).toBe(true);
  });

  it("is idempotent: keeping twice is keeping once", () => {
    for (const t of ["Hello", "", page(OTHER, "y"), current.replace(UID, "doc-cccccccccccccccc")]) {
      const once = keepPageHeader(P, current, t)!;
      expect(keepPageHeader(P, current, once)).toBe(once);
    }
  });
});
