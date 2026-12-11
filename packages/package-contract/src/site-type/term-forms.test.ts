/**
 * This semester's form shapes (term-forms.ts, owner 2026-12-09): round trips both ways over generated values and
 * texts, non-shape text detected, the starters in the shape.
 */
import { describe, expect, it } from "vitest";
import {
  COMMON_TERM_ITEMS, coursePageText, emptyTermForm, isTermFormValue, LEGACY_TERM_STARTERS, normalizeTermForm, parseTermForm, placeAnnouncement,
  readTermForm, serializeTermForm, splitPage, TERM_FORM_KINDS, termFormPathKind, TERM_FORM_STARTERS, TERM_STARTERS, TERM_TABLE_COLUMNS, termLinkUrl, writeTermForm,
  type TermFormKind, type TermFormValues,
} from "../index";

/** A small seeded generator (no dependency): the same cases every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(xs: readonly T[]): T => xs[int(xs.length)]!;
  return { next, int, pick };
}
type R = ReturnType<typeof rng>;

// Pieces chosen to hit the edges: the shape's own characters, Markdown, braces, non-Latin text, escapes.
const BITS = ["a", "Week", "é", "数学", "|", "\\", "\\|", "[", "]", "*", "_", "`", "#", "## ", "- ", "(", ")", "{{", "}}", ":", "**", "  ", "\t", "<b>", "&amp;", "1", "2026-12-05", "x".repeat(30)];
const word = (r: R, n = 6) => Array.from({ length: 1 + r.int(n) }, () => r.pick(BITS)).join("");
/** Any text, then made a valid one-line field. */
const line = (r: R, empty = true) => { const t = word(r).replace(/[\r\n]+/g, " ").trim(); return t || (empty ? "" : "t"); };
const block = (r: R, n = 4) => Array.from({ length: r.int(n) }, () => (r.int(5) === 0 ? "" : word(r))).join("\n");
const date = (r: R) => `${2020 + r.int(10)}-${String(1 + r.int(12)).padStart(2, "0")}-${String(1 + r.int(28)).padStart(2, "0")}`;
const url = (r: R) => r.pick(["https://example.org", "https://x.y/a?b=c&d#e", "../chapters/gases.md", "mailto:a@b.c", "/x", "example.org", "https://a.b/%28x%29"]);

/** A random value, made valid by the form's own normalizer (what the form writes). */
function value(kind: TermFormKind, r: R): TermFormValues[TermFormKind] {
  const intro = r.int(3) === 0 ? block(r) : "";
  const n = r.int(6);
  switch (kind) {
    case "announcements": return normalizeTermForm(kind, { intro, items: Array.from({ length: n }, () => ({ date: date(r), title: line(r, false), text: block(r) })) });
    case "schedule": case "assignments": return normalizeTermForm(kind, { intro, rows: Array.from({ length: n }, () => TERM_TABLE_COLUMNS[kind].map(() => line(r))) });
    case "office-hours": return normalizeTermForm(kind, { intro, who: line(r), when: line(r), where: line(r), book: line(r) });
    case "links": return normalizeTermForm(kind, { intro, links: Array.from({ length: n }, () => ({ title: line(r, false), url: url(r) })) });
  }
}

const HEAD = coursePageText("Announcements — Fall 2026", "u-1");

describe("term forms: round trips (property)", () => {
  for (const kind of TERM_FORM_KINDS) {
    it(`${kind}: parse(serialize(x)) == x and serialize(parse(t)) == t over 400 generated values`, () => {
      const r = rng(kind.length * 7919);
      for (let k = 0; k < 400; k++) {
        const x = value(kind, r);
        expect(isTermFormValue(kind, x)).toBe(true);
        // The normalizer leaves a valid value as it is (so the form never rewrites what it didn't change).
        expect(normalizeTermForm(kind, x)).toEqual(x);
        const body = serializeTermForm(kind, x);
        expect(parseTermForm(kind, body)).toEqual(x);
        expect(serializeTermForm(kind, parseTermForm(kind, body)!)).toBe(body);
        // The whole page: its head kept exactly, the text read back the same.
        const text = writeTermForm(kind, HEAD, x);
        const read = readTermForm(kind, text);
        if (body.trim() === "") { expect(read?.start).toBe("empty"); continue; }
        // Text above a dated list or a list of links with no entry is prose, not the list.
        const v = x as { intro: string; items?: unknown[]; links?: unknown[] };
        if (v.intro && (v.items ?? v.links)?.length === 0) { expect(read).toBeNull(); continue; }
        expect(read).not.toBeNull();
        expect(read!.head).toBe(HEAD);
        expect(read!.value).toEqual(x);
        expect(writeTermForm(kind, read!.head, read!.value)).toBe(text);
      }
    });
  }

  it("the head is kept exactly, whatever it holds (no header, no title, more blank lines)", () => {
    const x = { intro: "", links: [{ title: "A", url: "https://a.b" }] };
    for (const head of ["", "# Links\n\n", "{{nyml\nkind: document\ntitle: L\n}}\n\n\n# Links\n\n\n", "{{nyml\nkind: document\n}}\n\n"]) {
      const text = writeTermForm("links", head, x);
      const read = readTermForm("links", text)!;
      expect(read.head).toBe(head);
      expect(writeTermForm("links", read.head, read.value)).toBe(text);
    }
  });

  it("how many newlines end the file doesn't matter; the next write ends it with one", () => {
    const text = `${HEAD}- [A](https://a.b)`;
    expect(readTermForm("links", text)?.value.links).toEqual([{ title: "A", url: "https://a.b" }]);
    expect(readTermForm("links", `${text}\n\n\n`)?.start).toBe("shape");
  });
});

describe("term forms: text not in the shape is detected (the editor then opens it as text)", () => {
  const cases: Array<[TermFormKind, string]> = [
    ["announcements", "## Exam moved\n\nIt is on Friday now.\n"], // no date line
    ["announcements", "## Exam moved\n\n*2026-02-30*\n"], // no such day
    ["announcements", "## Exam moved\n*2026-02-03*\n"], // no blank line
    ["announcements", "## Exam moved\n\n*Dec 5*\n"],
    ["announcements", "Intro\n## A\n\n*2026-01-01*\n"],
    ["announcements", "# Old intro\n\n## A\n\n*2026-01-01*\n"], // a top heading in the intro
    ["announcements", "Mondays 2-4 pm.\n"], // prose, no entry
    ["links", "Some useful sites.\n"],
    ["links", "- [A](https://a.b) note\n- [B](https://c.d)\n"], // a near-link line never becomes text above
    ["schedule", "| Week | Topics |\n|---|---|\n| 1 | Gases |\n"], // other columns
    ["schedule", "| Week | Dates | Topics | Readings | Due |\n| --- | --- | --- | --- | --- |\n"], // another rule line
    ["schedule", "| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n|1|a|b|c|d|\n"], // cells not spaced
    ["schedule", "| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n| 1 | a | b | c |\n"], // a cell short
    ["schedule", "| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n| 1 |  |  |  |  |\n\nMore text below.\n"],
    ["assignments", "- Problem set 1, due Sep 12\n"],
    ["office-hours", "Mondays 2-4 pm in Room 101.\n"],
    ["office-hours", "- **Who:** Me\n- **Where:** Room 1\n- **When:** Mon\n- **How to book:** -\n"], // order changed
    ["office-hours", "- **Who:**Me\n- **When:**\n- **Where:**\n- **How to book:**\n"],
    ["links", "- [A](https://a.b) — a note\n"],
    ["links", "- [A](https://a.b)\n\n- [B](https://c.d)\n"], // a blank line between
    ["links", "* [A](https://a.b)\n"],
    ["links", "- [A](javascript:alert(1))\n"],
    ["links", "- [A](<https://a b>)\n"],
    ["links", "- [A \\* B](https://a.b)\n"], // an escape the shape doesn't write
  ];
  for (const [kind, body] of cases) {
    it(`${kind}: ${JSON.stringify(body).slice(0, 70)}`, () => {
      expect(readTermForm(kind, `${HEAD}${body}`)).toBeNull();
    });
  }
  it("a carriage return anywhere is not the shape", () => {
    expect(readTermForm("links", `${HEAD}- [A](https://a.b)\r\n`)).toBeNull();
  });
});

describe("term forms: starters and empty pages", () => {
  it("every structured kind's starter is in its shape (new items open in the form)", () => {
    for (const kind of TERM_FORM_KINDS) {
      const r = readTermForm(kind, `${HEAD}${TERM_FORM_STARTERS[kind]}`);
      expect(r, kind).not.toBeNull();
      if (TERM_FORM_STARTERS[kind].trim()) expect(serializeTermForm(kind, r!.value)).toBe(TERM_FORM_STARTERS[kind]);
    }
    // The add-on's starters and the catalogue's bodies are those starters.
    for (const s of TERM_STARTERS) if ((TERM_FORM_KINDS as readonly string[]).includes(s.id)) expect(s.body).toBe(TERM_FORM_STARTERS[s.id as TermFormKind]);
    for (const c of COMMON_TERM_ITEMS) if ((TERM_FORM_KINDS as readonly string[]).includes(c.kind)) expect(c.body).toBe(TERM_FORM_STARTERS[c.kind as TermFormKind]);
  });
  it("a blank page and an untouched starter of before the forms open as the empty form", () => {
    for (const kind of TERM_FORM_KINDS) expect(readTermForm(kind, HEAD)).toEqual({ head: HEAD, value: emptyTermForm(kind), start: "empty" });
    for (const [kind, bodies] of Object.entries(LEGACY_TERM_STARTERS)) for (const b of bodies!) {
      expect(readTermForm(kind as TermFormKind, `${HEAD}${b}`)?.start).toBe("empty");
      // Touched (a cell filled in): not the shape, opened as text.
      if (kind === "office-hours") expect(readTermForm("office-hours", `${HEAD}${b.replace("|  |  |  |", "| Me | Mon | Room 1 |")}`)).toBeNull();
    }
  });
  it("splitPage keeps the header and title apart from the body", () => {
    expect(splitPage(`${HEAD}## A\n`)).toEqual({ head: HEAD, body: "## A\n" });
  });
});

describe("term forms: each field and entry its own paragraph (2026-12-10); the lists of before still read", () => {
  it("office hours and links are written one paragraph per field / link", () => {
    expect(serializeTermForm("office-hours", { intro: "", who: "A", when: "", where: "R", book: "B" })).toBe("**Who:** A\n\n**When:**\n\n**Where:** R\n\n**How to book:** B\n");
    expect(serializeTermForm("links", { intro: "Read these.", links: [{ title: "A", url: "https://a.b" }, { title: "B [2]", url: "https://c.d" }] })).toBe("Read these.\n\n[A](https://a.b)\n\n[B \\[2\\]](https://c.d)\n");
  });
  it("the shape of before reads as the form, marked legacy (the next change writes the new one); out-of-shape still isn't", () => {
    const oh = readTermForm("office-hours", `${HEAD}Intro.\n\n- **Who:** A\n- **When:** M\n- **Where:** R\n- **How to book:** B\n`);
    expect(oh).toMatchObject({ start: "shape", legacy: true, value: { intro: "Intro.", who: "A", when: "M", where: "R", book: "B" } });
    expect(readTermForm("links", `${HEAD}- [A](https://a.b)\n- [B](https://c.d)\n`)).toMatchObject({ legacy: true, value: { links: [{ title: "A" }, { title: "B" }] } });
    expect(readTermForm("office-hours", `${HEAD}**Who:** A\n\n**When:** M\n\n**Where:** R\n\n**How to book:** B\n`)!.legacy).toBeUndefined();
    // Mixed, or not one blank line between: not the shape (opened as text).
    expect(readTermForm("office-hours", `${HEAD}**Who:** A\n**When:** M\n\n**Where:** R\n\n**How to book:** B\n`)).toBeNull();
    expect(readTermForm("links", `${HEAD}[A](https://a.b)\n[B](https://c.d)\n`)).toBeNull();
    expect(readTermForm("links", `${HEAD}- [A](https://a.b)\n\n[B](https://c.d)\n`)).toBeNull();
  });
  it("text above can't hold what the shape reads as its own (a link alone, a field's label): escaped", () => {
    const l = normalizeTermForm("links", { intro: "[Not an entry](https://x.y)", links: [{ title: "A", url: "https://a.b" }] });
    expect(l.intro).toBe("\\[Not an entry](https://x.y)");
    expect(parseTermForm("links", serializeTermForm("links", l))).toEqual(l);
    const o = normalizeTermForm("office-hours", { intro: "**When:** later", who: "", when: "", where: "", book: "" });
    expect(o.intro).toBe("\\**When:** later");
    expect(readTermForm("office-hours", writeTermForm("office-hours", HEAD, o))?.value).toEqual(o);
  });
  it("termFormPathKind: a common item's page of a form kind under a term", () => {
    expect(termFormPathKind("current/fall-2026/office-hours.md")).toBe("office-hours");
    expect(termFormPathKind("current/fall-2026/syllabus.md")).toBeNull();
    expect(termFormPathKind("current/fall-2026/files/links/a.md")).toBeNull();
    expect(termFormPathKind("study-guide/links.md")).toBeNull();
  });
});

describe("term forms: the form's input made valid", () => {
  it("an announcement's text can't start a new one; a typed title is one line", () => {
    const v = normalizeTermForm("announcements", { intro: "", items: [{ date: "2026-12-05", title: " Exam\nmoved ", text: "\n\n## Not a new one\nok\n\n" }] });
    expect(v.items).toEqual([{ date: "2026-12-05", title: "Exam moved", text: "### Not a new one\nok" }]);
    expect(isTermFormValue("announcements", v)).toBe(true);
  });
  it("a table intro's line that would read as a row is escaped", () => {
    const v = normalizeTermForm("schedule", { intro: "| not a row", rows: [["1", "a|b"]] });
    expect(v).toEqual({ intro: "\\| not a row", rows: [["1", "a|b", "", "", ""]] });
    expect(parseTermForm("schedule", serializeTermForm("schedule", v))).toEqual(v);
  });
  it("a typed address: a bare site gets https, spaces are written %20, scripts are refused", () => {
    expect(termLinkUrl(" example.org/a b ")).toBe("https://example.org/a%20b");
    expect(termLinkUrl("https://a.b/(x)")).toBe("https://a.b/%28x%29");
    expect(termLinkUrl("JavaScript:alert(1)")).toBe("");
    expect(termLinkUrl("../chapters/gases.md")).toBe("../chapters/gases.md");
  });
  it("announcements go in at their date's place, newest first, the others never moved", () => {
    const a = (date: string, title = date) => ({ date, title, text: "" });
    expect(placeAnnouncement([a("2026-12-05"), a("2026-11-01")], a("2026-11-20")).map((x) => x.date)).toEqual(["2026-12-05", "2026-11-20", "2026-11-01"]);
    expect(placeAnnouncement([a("2026-12-05")], a("2026-12-05", "new"))[0]!.title).toBe("new");
    // A list kept in another order stays so.
    expect(placeAnnouncement([a("2026-01-01"), a("2026-12-01")], a("2026-06-01")).map((x) => x.date).filter((d) => d !== "2026-06-01")).toEqual(["2026-01-01", "2026-12-01"]);
  });
});
