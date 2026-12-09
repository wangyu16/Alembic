/**
 * This semester's forms as rendered (owner 2026-12-09): a page in its shape opens as the form; a page edited out of it
 * opens as text with one line saying why (nothing rewritten); every control is a finger-sized target on a phone; the
 * form never shows before the editor can take its changes.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { commonTermItem, coursePageText, TERM_FORM_KINDS, TERM_FORM_STARTERS, type TermFormKind } from "@alembic/package-contract";
import { renderChatMarkdown } from "@alembic/renderer/chat";
import { formStart, LinkFields, NOT_SHAPE, TermItemForm } from "./term-item-form";

const head = coursePageText("Item — Fall 2026", "doc-abc123");
const FILLED: Record<TermFormKind, string> = {
  announcements: "## Midterm moved\n\n*2026-12-05*\n\nIt is on **Friday** now.\n",
  schedule: "| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n| 1 | Aug 24–28 | Atoms | Ch. 1 | PS 1 |\n",
  assignments: "| Assignment | Due | Notes |\n|---|---|---|\n| Problem set 1 | Sep 4 | Ch. 1 |\n",
  "office-hours": "- **Who:** Dr. Lee\n- **When:** Mon 2–4 pm\n- **Where:** Room 214\n- **How to book:** Drop in\n",
  links: "- [Textbook](https://book.example)\n",
};
const render = (kind: TermFormKind, body: string, ready = true) => renderToStaticMarkup(
  <TermItemForm kind={kind} text={`${head}${body}`} ready={ready} current={() => `${head}${body}`} type={() => true} saveWords={{ text: "Saved to the course" }}
    saveNow={async () => {}} onEditAsText={() => {}} />,
);

describe("how a page opens", () => {
  it("in its shape (also a new item's starter): the form; edited out of it: as text, with one line why", () => {
    for (const kind of TERM_FORM_KINDS) {
      expect(formStart(kind, `${head}${FILLED[kind]}`)).toEqual({ mode: "form", why: null });
      expect(formStart(kind, `${head}${TERM_FORM_STARTERS[kind]}`).mode).toBe("form");
      expect(formStart(kind, `${head}Something written by hand.\n\n- a list\n`)).toEqual({ mode: "text", why: NOT_SHAPE });
    }
    expect(formStart(undefined, `${head}x`)).toEqual({ mode: "text", why: null });
  });
});

describe("the forms", () => {
  for (const kind of TERM_FORM_KINDS) {
    it(`${kind}: shows the page's entries, Save now and Edit as text; every button and field is ≥ 44 px on a phone`, () => {
      const html = render(kind, FILLED[kind]);
      expect(html).toContain('data-testid="term-item-form"');
      expect(html).toContain("Edit as text");
      expect(html).toContain("Save now");
      expect(html).toContain("Saved to the course");
      for (const tag of html.match(/<(button|input)\b[^>]*>/g) ?? []) {
        if (/type="hidden"/.test(tag)) continue;
        expect(tag, tag).toMatch(/max-sm:min-h-11/);
      }
      // Every field says what it is.
      for (const tag of html.match(/<input\b[^>]*>/g) ?? []) expect(tag).not.toMatch(/aria-label=""/);
    });
  }
  it("shows the entries as the page has them", () => {
    expect(render("announcements", FILLED.announcements)).toMatch(/Midterm moved[^]*Dec 5, 2026/);
    expect(render("schedule", FILLED.schedule)).toContain('value="Atoms"');
    expect(render("office-hours", FILLED["office-hours"])).toContain('value="Room 214"');
    expect(render("links", FILLED.links)).toContain('href="https://book.example"');
  });
  it("until the editor is open, nothing can be changed (its buttons are off) and it says Opening…", () => {
    const html = render("links", FILLED.links, false);
    expect(html).toContain("Opening…");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save now/);
  });
  it("a page not in the shape renders no form (the editor shows its text)", () => {
    expect(render("links", "Prose.\n")).toBe("");
  });
});

describe("2026-12-08 hands-on fixes", () => {
  it("links: the title is the link (a target of at least 24 px); the address under it is plain text", () => {
    const html = render("links", FILLED.links);
    expect(html).toMatch(/<a class="[^"]*min-h-6[^"]*" href="https:\/\/book.example"[^>]*>Textbook<\/a>/);
    expect(html).toMatch(/<span class="[^"]*" data-testid="link-address">https:\/\/book.example<\/span>/);
    expect(html.match(/<a\b/g)).toHaveLength(1);
  });
  it("links: an address that can't be used is said under that Address field, which is marked invalid and points to it", () => {
    const html = renderToStaticMarkup(<LinkFields draft={{ title: "T", url: "javascript:x" }} set={() => {}} idPrefix="edit" error="That address can't be used here." />);
    const input = html.match(/<input[^>]*data-testid="edit-link-url"[^>]*>/)![0];
    expect(input).toContain('aria-invalid="true"');
    const id = /aria-describedby="([^"]+)"/.exec(input)![1];
    expect(html).toContain(`<p id="${id}" class="text-sm text-danger" role="alert"`);
    expect(renderToStaticMarkup(<LinkFields draft={{ title: "", url: "" }} set={() => {}} idPrefix="add" />)).not.toContain("aria-invalid");
  });
  it("tables get more room (wide), and the column names use the rows' own grid so each sits over its field", () => {
    for (const kind of ["schedule", "assignments"] as const) {
      const html = render(kind, FILLED[kind]);
      expect(html).toContain("max-w-6xl");
      const grid = /@3xl:grid-cols-\[[^\]]+\]/.exec(html)![0];
      expect(html.split(grid).length - 1).toBeGreaterThanOrEqual(2); // the names and each row
    }
    expect(render("office-hours", FILLED["office-hours"])).toContain("max-w-3xl");
  });
  it("rows are named with a capital in their buttons (Week 1, Problem set 1); a long cell shows whole on hover", () => {
    const html = render("schedule", FILLED.schedule);
    expect(html).toContain('aria-label="Move Week 1 down"');
    expect(html).toContain('aria-label="Remove Week 1"');
    expect(html).toContain('title="Atoms"');
    expect(render("assignments", FILLED.assignments)).toContain('aria-label="Remove Problem set 1"');
  });
  it("Assignments says what its editor has (due date and notes), in the catalogue and over the form", () => {
    expect(commonTermItem("assignments")!.what).not.toMatch(/link|file/i);
    expect(render("assignments", FILLED.assignments)).toContain("due date and notes");
  });
  it("an announcement's text previews as safe Markdown (the project's reply renderer: no raw HTML, no script links)", () => {
    expect(renderChatMarkdown("It is on **Friday** now.")).toContain("<strong>Friday</strong>");
    const bad = renderChatMarkdown('<img src=x onerror="alert(1)"> [x](javascript:alert(1))');
    expect(bad).not.toMatch(/<img|href="javascript/);
  });
  it("the page's This semester chip is at least 24 px (44 on a coarse pointer)", () => {
    const src = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/className=\{`badge min-h-6 shrink-0 pointer-coarse:min-h-11[^`]*`\}[^>]*data-testid="term-item-status"/);
  });
});
