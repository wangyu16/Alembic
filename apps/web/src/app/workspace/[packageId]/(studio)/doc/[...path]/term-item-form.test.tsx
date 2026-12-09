/**
 * This semester's forms as rendered (owner 2026-12-09): a page in its shape opens as the form; a page edited out of it
 * opens as text with one line saying why (nothing rewritten); every control is a finger-sized target on a phone; the
 * form never shows before the editor can take its changes.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { coursePageText, TERM_FORM_KINDS, TERM_FORM_STARTERS, type TermFormKind } from "@alembic/package-contract";
import { formStart, NOT_SHAPE, TermItemForm } from "./term-item-form";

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
