/**
 * This semester's common items as forms (course-map-v3 §5, owner 2026-12-09): each structured kind's page is plain
 * orz-markdown in one documented shape, and its editor is a friendlier view over that shape. The file stays the text
 * the website and the assistant read; the shape is defined here, once, as a pure parse and serialize. Mechanism only
 * (FD-09/FD-10): the shape says where a date or a cell goes, never what an item says.
 *
 * - **In the shape** means exactly what `serialize` writes, the page's header and title kept as they are (`splitPage`),
 *   ignoring only how many newlines end the file. `readTermForm` returns null for anything else (edited by hand or by
 *   the assistant into another form): the editor then opens the text as it is and never rewrites it.
 *   `serializeTermForm(kind, parseTermForm(kind, body)) === body` for every body in the shape, and
 *   `parseTermForm(kind, serializeTermForm(kind, v))` equals `v` for every valid value (`isTermFormValue`); a value from
 *   the form is made valid by `normalizeTermForm` before it is written.
 * - **A blank page, or an untouched starter of before the forms** (an empty office-hours table, "Newest first. ## Welcome")
 *   opens as the empty form (`start: "empty"`): nothing in it is the teacher's; the first change writes the shape.
 *
 * The shapes (the body after the page's header and `# Title`; "intro" is optional text above, any Markdown without a
 * `#`/`##` heading or a line the shape would read as its own; a list with text above but no entry is not the shape):
 *
 * - **announcements** (a dated list, newest first): `## <title>`, a blank line, `*YYYY-MM-DD*`, then optionally a blank
 *   line and the text (no line starting `## `). Entries in the file's order; the form puts a new or re-dated one at its
 *   date's place (newest first) and never reorders the others.
 * - **schedule** (a table): `| Week | Dates | Topics | Readings | Due |`, `|---|---|---|---|---|`, then one row a week.
 * - **assignments** (a list with due dates): `| Assignment | Due | Notes |`, `|---|---|---|`, then one row each.
 *   Table cells: one line, trimmed, `|` written `\|`; an empty cell is `|  |`.
 * - **office-hours** (fields): `**Who:** …`, `**When:** …`, `**Where:** …`, `**How to book:** …`, each its own
 *   paragraph (a blank line between; an empty field is `**Who:**`).
 * - **links** (a list): `[<title>](<address>)`, each its own paragraph (a blank line between); in the title `\`, `[`
 *   and `]` are written `\\`, `\[`, `\]`; the address has no spaces, parentheses, angle brackets or backslashes (nor
 *   a script or data address). The text above holds no list item and no line that is a link alone.
 *
 * **Each field and entry is its own block** (2026-12-10 re-check, F2): the course combines two people's changes to
 * these pages block by block (`termFormPathKind`: one block per top-level paragraph, list, table or heading), so a
 * change to When and one to Where made at the same time are both kept. A table is one block: two changes to a schedule
 * or the assignments at the same time keep both versions (Needs you asks which to keep). **The shapes before** (office
 * hours as a list `- **Who:** …`, links as a list `- [title](address)`) are still read (`legacy`); the form's next
 * change writes the page in the shape above.
 */

export const TERM_FORM_KINDS = ["announcements", "schedule", "assignments", "office-hours", "links"] as const;
export type TermFormKind = (typeof TERM_FORM_KINDS)[number];
export const isTermFormKind = (k: unknown): k is TermFormKind => typeof k === "string" && (TERM_FORM_KINDS as readonly string[]).includes(k);

export interface Announcement { date: string; title: string; text: string }
export interface AnnouncementsValue { intro: string; items: Announcement[] }
export interface TableValue { intro: string; rows: string[][] }
export interface OfficeHoursValue { intro: string; who: string; when: string; where: string; book: string }
export interface TermLink { title: string; url: string }
export interface LinksValue { intro: string; links: TermLink[] }
export interface TermFormValues {
  announcements: AnnouncementsValue;
  schedule: TableValue;
  assignments: TableValue;
  "office-hours": OfficeHoursValue;
  links: LinksValue;
}
export type TermFormValue = TermFormValues[TermFormKind];

/** The tables' columns, as their header names them. */
export const TERM_TABLE_COLUMNS = {
  schedule: ["Week", "Dates", "Topics", "Readings", "Due"],
  assignments: ["Assignment", "Due", "Notes"],
} as const;
export type TermTableKind = keyof typeof TERM_TABLE_COLUMNS;
export const isTermTableKind = (k: TermFormKind): k is TermTableKind => k === "schedule" || k === "assignments";

/** Office hours' fields, in the file's order: the value's key and the field's name. */
export const OFFICE_HOURS_FIELDS = [["who", "Who"], ["when", "When"], ["where", "Where"], ["book", "How to book"]] as const;

/** The most entries a form holds (announcements, rows, links): beyond it the page is edited as text. */
export const TERM_FORM_MAX_ENTRIES = 500;

// ——— the page around the body ———

/** The page's header (`{{nyml … }}`) and `# Title`, with the blank lines after them, kept as they are. */
const HEAD = /^(?:\{\{nyml[^\n]*\n(?:[^\n]*\n)*?\}\}[ \t]*(?:\n|$))?\n*(?:# [^\n]*(?:\n|$))?\n*/;

/** A page split into its head (header, title and the blank lines after them, verbatim) and its body. */
export function splitPage(text: string): { head: string; body: string } {
  const head = HEAD.exec(text)?.[0] ?? "";
  return { head, body: text.slice(head.length) };
}

/** The whole page from its head and a body (a head without a final newline gets a blank line before a body). */
export function joinPage(head: string, body: string): string {
  return `${head}${head && body && !head.endsWith("\n") ? "\n\n" : ""}${body}`;
}

// ——— small pieces ———

const ANNOUNCEMENT_HEADING = /^## /;
const DATE_LINE = /^\*(\d{4}-\d{2}-\d{2})\*$/;
const LINK_LINE = /^- \[((?:[^\\[\]\n]|\\[\\[\]])+)\]\(([^\s()<>\\]+)\)$/;
/** A link alone on its line (the shape's entry, its own paragraph). */
const LINK_PARA = /^\[((?:[^\\[\]\n]|\\[\\[\]])+)\]\(([^\s()<>\\]+)\)$/;
/** An office-hours field's paragraph (any field's name). */
const FIELD_PARA = /^\*\*(?:Who|When|Where|How to book):\*\*/;
const blank = (l: string) => /^\s*$/.test(l);

/** A real calendar date written `YYYY-MM-DD`. */
export function isTermDate(d: unknown): d is string {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, day));
  return y >= 1000 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}

/** Lines without the blank ones at either end. */
function trimLines(lines: string[]): string[] {
  let a = 0, b = lines.length;
  while (a < b && blank(lines[a]!)) a++;
  while (b > a && blank(lines[b - 1]!)) b--;
  return lines.slice(a, b);
}

const escCell = (c: string) => c.replace(/\|/g, "\\|");
const unescCell = (c: string) => c.replace(/\\\|/g, "|");
const escLinkTitle = (t: string) => t.replace(/[\\[\]]/g, "\\$&");
const unescLinkTitle = (t: string) => t.replace(/\\([\\[\]])/g, "$1");
const tableHeader = (cols: readonly string[]) => `| ${cols.join(" | ")} |`;
const tableRule = (cols: readonly string[]) => `|${cols.map(() => "---").join("|")}|`;
const tableRow = (cells: readonly string[]) => `|${cells.map((c) => ` ${escCell(c)} `).join("|")}|`;
const fieldLine = (name: string, v: string) => `**${name}:**${v ? ` ${v}` : ""}`;
const legacyFieldLine = (name: string, v: string) => `- ${fieldLine(name, v)}`;

/** A row's cells (null: not a row of this many cells). Pipes preceded by a backslash are the cell's own. */
function rowCells(line: string, n: number): string[] | null {
  if (!line.startsWith("|") || !line.endsWith("|") || line.endsWith("\\|") || line.length < 2) return null;
  const cells = line.slice(1, -1).split(/(?<!\\)\|/).map((c) => unescCell(c.trim()));
  return cells.length === n ? cells : null;
}

/** The body as text lines (the file's final newlines dropped; null when it has a carriage return). */
function bodyLines(body: string): string[] | null {
  if (body.includes("\r")) return null;
  const b = body.replace(/\n+$/, "");
  return b ? b.split("\n") : [];
}

/** An intro and the lines after it: the intro is what comes before the first line `starts` takes, without blank edges. */
function introAnd(lines: string[], starts: (l: string) => boolean): { intro: string; rest: string[] } {
  const at = lines.findIndex(starts);
  const cut = at < 0 ? lines.length : at;
  return { intro: trimLines(lines.slice(0, cut)).join("\n"), rest: lines.slice(cut) };
}

// ——— parse (loose: the caller checks the result writes back the same text) ———

function parseAnnouncements(lines: string[]): AnnouncementsValue | null {
  const { intro, rest } = introAnd(lines, (l) => ANNOUNCEMENT_HEADING.test(l));
  const items: Announcement[] = [];
  let i = 0;
  while (i < rest.length) {
    const title = rest[i]!.slice(3).trim();
    let j = i + 1;
    while (j < rest.length && !ANNOUNCEMENT_HEADING.test(rest[j]!)) j++;
    const after = trimLines(rest.slice(i + 1, j));
    const date = DATE_LINE.exec(after[0] ?? "")?.[1];
    if (!title || !date || !isTermDate(date)) return null;
    items.push({ date, title, text: trimLines(after.slice(1)).join("\n") });
    i = j;
  }
  return { intro, items };
}

function parseTable(kind: TermTableKind, lines: string[]): TableValue | null {
  const cols = TERM_TABLE_COLUMNS[kind];
  const { intro, rest } = introAnd(lines, (l) => l.startsWith("|"));
  if (rest[0] !== tableHeader(cols) || rest[1] !== tableRule(cols)) return null;
  const rows: string[][] = [];
  for (const line of rest.slice(2)) {
    const cells = rowCells(line, cols.length);
    if (!cells) return null;
    rows.push(cells);
  }
  return { intro, rows };
}

/** Office hours: the four fields as their own paragraphs (`legacy`: as the list written before 2026-12-10). */
function parseOfficeHours(lines: string[], legacy = false): OfficeHoursValue | null {
  const n = OFFICE_HOURS_FIELDS.length;
  const span = legacy ? n : 2 * n - 1; // a blank line between paragraphs
  if (lines.length < span) return null;
  const at = lines.length - span;
  const v: OfficeHoursValue = { intro: trimLines(lines.slice(0, at)).join("\n"), who: "", when: "", where: "", book: "" };
  for (let k = 0; k < n; k++) {
    const [key, name] = OFFICE_HOURS_FIELDS[k]!;
    const prefix = legacy ? `- **${name}:**` : `**${name}:**`;
    const line = lines[at + (legacy ? k : 2 * k)]!;
    if (!line.startsWith(prefix) || (!legacy && k > 0 && lines[at + 2 * k - 1] !== "")) return null;
    v[key] = line.slice(prefix.length).trim();
  }
  return v;
}

/** Links: each its own paragraph, the last ones of the page (`legacy`: the list written before 2026-12-10). */
function parseLinks(lines: string[], legacy = false): LinksValue | null {
  if (!legacy) {
    // From the end: a link alone on its line, a blank line, a link …; what is above is the text above.
    let k = lines.length - 1;
    if (k < 0 || !LINK_PARA.test(lines[k]!)) return { intro: trimLines(lines).join("\n"), links: [] };
    while (k >= 2 && lines[k - 1] === "" && LINK_PARA.test(lines[k - 2]!)) k -= 2;
    const links = lines.slice(k).filter((l) => l !== "").map((l) => { const m = LINK_PARA.exec(l)!; return { title: unescLinkTitle(m[1]!), url: m[2]! }; });
    return { intro: trimLines(lines.slice(0, k)).join("\n"), links };
  }
  const { intro, rest } = introAnd(lines, (l) => LINK_LINE.test(l));
  const links: TermLink[] = [];
  for (const line of rest) {
    const m = LINK_LINE.exec(line);
    if (!m) return null;
    links.push({ title: unescLinkTitle(m[1]!), url: m[2]! });
  }
  return { intro, links };
}

/** The kinds whose shape changed (2026-12-10): their earlier shape is still read, and written over at the next change. */
const HAS_LEGACY: readonly TermFormKind[] = ["office-hours", "links"];

/**
 * A body read as the kind's form, loosely (null: not even near the shape). Use `readTermForm` to know it is in the shape.
 * `legacy`: read it as the shape written before 2026-12-10 (office hours and links as lists).
 */
export function parseTermForm<K extends TermFormKind>(kind: K, body: string, legacy = false): TermFormValues[K] | null {
  const lines = bodyLines(body);
  if (!lines) return null;
  if (legacy && !HAS_LEGACY.includes(kind)) return null;
  switch (kind) {
    case "announcements": return parseAnnouncements(lines) as TermFormValues[K] | null;
    case "schedule": case "assignments": return parseTable(kind as TermTableKind, lines) as TermFormValues[K] | null;
    case "office-hours": return parseOfficeHours(lines, legacy) as TermFormValues[K] | null;
    case "links": return parseLinks(lines, legacy) as TermFormValues[K] | null;
  }
  return null;
}

// ——— serialize ———

/**
 * The body the form writes (ends with one newline; "" for an empty announcements or links list). `legacy`: as written
 * before 2026-12-10 (office hours and links as lists; only to tell that shape when reading).
 */
export function serializeTermForm<K extends TermFormKind>(kind: K, value: TermFormValues[K], legacy = false): string {
  const blocks: string[] = [];
  const v = value as TermFormValue;
  if (v.intro) blocks.push(v.intro);
  switch (kind) {
    case "announcements":
      for (const a of (v as AnnouncementsValue).items) blocks.push(`## ${a.title}\n\n*${a.date}*${a.text ? `\n\n${a.text}` : ""}`);
      break;
    case "schedule": case "assignments": {
      const cols = TERM_TABLE_COLUMNS[kind as TermTableKind];
      blocks.push([tableHeader(cols), tableRule(cols), ...(v as TableValue).rows.map(tableRow)].join("\n"));
      break;
    }
    case "office-hours":
      // Each field its own paragraph (block): two people's changes to different fields combine.
      if (legacy) blocks.push(OFFICE_HOURS_FIELDS.map(([key, name]) => legacyFieldLine(name, (v as OfficeHoursValue)[key])).join("\n"));
      else for (const [key, name] of OFFICE_HOURS_FIELDS) blocks.push(fieldLine(name, (v as OfficeHoursValue)[key]));
      break;
    case "links":
      // Each link its own paragraph (block): two people's changes to different links combine.
      if (legacy) { if ((v as LinksValue).links.length) blocks.push((v as LinksValue).links.map((l) => `- [${escLinkTitle(l.title)}](${l.url})`).join("\n")); }
      else for (const l of (v as LinksValue).links) blocks.push(`[${escLinkTitle(l.title)}](${l.url})`);
      break;
  }
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}

// ——— reading a page ———

/** The bodies the starters wrote before the forms (untouched: nothing in them is the teacher's). */
export const LEGACY_TERM_STARTERS: Readonly<Partial<Record<TermFormKind, readonly string[]>>> = {
  announcements: ["Newest first.\n\n## Welcome\n\n"],
  "office-hours": ["| Who | When | Where |\n|---|---|---|\n|  |  |  |\n"],
};

/** Each kind's starting body (in the shape): what a new item's page holds after its header and title. */
export const TERM_FORM_STARTERS: Readonly<Record<TermFormKind, string>> = {
  announcements: "",
  schedule: `${tableHeader(TERM_TABLE_COLUMNS.schedule)}\n${tableRule(TERM_TABLE_COLUMNS.schedule)}\n${tableRow(["1", "", "", "", ""])}\n`,
  assignments: `${tableHeader(TERM_TABLE_COLUMNS.assignments)}\n${tableRule(TERM_TABLE_COLUMNS.assignments)}\n${tableRow(["", "", ""])}\n`,
  "office-hours": `${OFFICE_HOURS_FIELDS.map(([, name]) => fieldLine(name, "")).join("\n\n")}\n`,
  links: "[A useful site](https://example.org)\n",
};

/** The kind's empty value (no entries, no intro). */
export function emptyTermForm<K extends TermFormKind>(kind: K): TermFormValues[K] {
  switch (kind) {
    case "announcements": return { intro: "", items: [] } as unknown as TermFormValues[K];
    case "office-hours": return { intro: "", who: "", when: "", where: "", book: "" } as unknown as TermFormValues[K];
    case "links": return { intro: "", links: [] } as unknown as TermFormValues[K];
    default: return { intro: "", rows: [] } as unknown as TermFormValues[K];
  }
}

export interface TermFormRead<K extends TermFormKind> {
  /** The page's header and title, kept exactly. */
  head: string;
  value: TermFormValues[K];
  /** "shape": the body is in the shape; "empty": blank, or an untouched starter of before the forms (the first change replaces it). */
  start: "shape" | "empty";
  /** In the shape written before 2026-12-10 (office hours, links as lists): the next change writes the current shape. */
  legacy?: true;
}

const endless = (t: string) => t.replace(/\n+$/, "");

/**
 * A page read as its kind's form, or null when its text is not in the shape (then it is edited as text, never rewritten).
 * In the shape: the body writes back exactly (but for how many newlines end the file) and holds at most
 * `TERM_FORM_MAX_ENTRIES` entries.
 */
export function readTermForm<K extends TermFormKind>(kind: K, text: string): TermFormRead<K> | null {
  if (typeof text !== "string" || text.includes("\r")) return null;
  const { head, body } = splitPage(text);
  if (blank(body) || (LEGACY_TERM_STARTERS[kind] ?? []).some((s) => endless(s) === endless(body))) {
    return { head, value: emptyTermForm(kind), start: "empty" };
  }
  for (const legacy of HAS_LEGACY.includes(kind) ? [false, true] : [false]) {
    const value = parseTermForm(kind, body, legacy);
    if (!value || !isTermFormValue(kind, value)) continue;
    // A dated list or a list of links with text but no entry is a page of prose, not the list (opened as text).
    if (value.intro && ((kind === "announcements" && !(value as AnnouncementsValue).items.length) || (kind === "links" && !(value as LinksValue).links.length))) continue;
    if (endless(serializeTermForm(kind, value, legacy)) === endless(body)) return { head, value, start: "shape", ...(legacy ? { legacy: true as const } : {}) };
  }
  return null;
}

/**
 * The form's page a course path is (`current/<term>/<kind>.md`: a common item's page, its id being its kind), or null.
 * The course combines two people's changes to such a page block by block, one block per top-level paragraph, list,
 * table or heading (write-path-v3 §4.1, `constructs`), so each field and entry of its shape is combined on its own.
 */
export function termFormPathKind(path: string): TermFormKind | null {
  const m = /^current\/[a-z0-9]+(?:-[a-z0-9]+)*\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(path);
  return m && isTermFormKind(m[1]) ? m[1] : null;
}

/** The page with the form's value written in (its head kept). */
export function writeTermForm<K extends TermFormKind>(kind: K, head: string, value: TermFormValues[K]): string {
  return joinPage(head, serializeTermForm(kind, value));
}

// ——— validity and the form's input made valid ———

const oneLineOk = (s: unknown): s is string => typeof s === "string" && termFormLine(s) === s;
const blockOk = (s: string, bad: (l: string) => boolean) => s === "" || (!s.includes("\r") && trimLines(s.split("\n")).join("\n") === s && !s.split("\n").some(bad));

/** Lines an intro can't hold: a heading of the page's level, or a line the kind's shape reads as its own. */
const introBad: Record<TermFormKind, (l: string) => boolean> = {
  announcements: (l) => /^#{1,2} /.test(l),
  schedule: (l) => /^#{1,2} /.test(l) || l.startsWith("|"),
  assignments: (l) => /^#{1,2} /.test(l) || l.startsWith("|"),
  "office-hours": (l) => /^#{1,2} /.test(l) || /^- \*\*/.test(l) || FIELD_PARA.test(l),
  // No list item at all (a line near a link's, another marker) and no link alone on its line (an entry's own).
  links: (l) => /^#{1,2} /.test(l) || /^[-*+] /.test(l) || LINK_PARA.test(l),
};

/** A link's address the shape can hold. */
export const isTermLinkUrl = (u: unknown): u is string => typeof u === "string" && /^[^\s()<>\\]+$/.test(u) && !UNSAFE_URL.test(u);
const UNSAFE_URL = /^(?:javascript|data|vbscript):/i;

/** Is this a value the shape writes and reads back as it is? */
export function isTermFormValue<K extends TermFormKind>(kind: K, value: unknown): value is TermFormValues[K] {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.intro !== "string" || !blockOk(v.intro, introBad[kind])) return false;
  switch (kind) {
    case "announcements":
      return Array.isArray(v.items) && v.items.length <= TERM_FORM_MAX_ENTRIES && v.items.every((a: Announcement) =>
        a && isTermDate(a.date) && oneLineOk(a.title) && a.title !== "" && typeof a.text === "string" && blockOk(a.text, (l) => ANNOUNCEMENT_HEADING.test(l)));
    case "schedule": case "assignments":
      return Array.isArray(v.rows) && v.rows.length <= TERM_FORM_MAX_ENTRIES && v.rows.every((r: unknown) =>
        Array.isArray(r) && r.length === TERM_TABLE_COLUMNS[kind as TermTableKind].length && r.every(oneLineOk));
    case "office-hours":
      return OFFICE_HOURS_FIELDS.every(([key]) => oneLineOk(v[key]));
    case "links":
      return Array.isArray(v.links) && v.links.length <= TERM_FORM_MAX_ENTRIES && v.links.every((l: TermLink) =>
        l && oneLineOk(l.title) && l.title !== "" && isTermLinkUrl(l.url));
  }
  return false;
}

/** A field as typed, on one line: line breaks become spaces, the ends trimmed (nothing else is changed). */
export function termFormLine(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/[\r\n]+/g, " ").trim() : "";
}

/** A text block as typed: Unix line breaks, no blank lines at its ends, and no line the shape would read as its own (`bad`: escaped). */
function termFormBlock(raw: unknown, bad: (l: string) => boolean): string {
  if (typeof raw !== "string") return "";
  const lines = trimLines(raw.replace(/\r\n?/g, "\n").split("\n"));
  return lines.map((l) => (bad(l) ? (/^#{1,2} /.test(l) ? `### ${l.replace(/^#+ /, "")}` : `\\${l}`) : l)).join("\n");
}

/**
 * A link's address as typed, made one the shape holds: a bare site ("example.org/x") gets `https://`; spaces,
 * parentheses, angle brackets and backslashes are percent-written. "" when nothing is left. Script and data
 * addresses are refused ("").
 */
export function termLinkUrl(raw: unknown): string {
  let u = termFormLine(raw);
  if (!u) return "";
  if (UNSAFE_URL.test(u)) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^[/#.?]/.test(u) && /^[\w-]+(?:\.[\w-]+)+(?:[/?#:]|$)/.test(u)) u = `https://${u}`;
  return u.replace(/[\s()<>\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

/**
 * A value from the form, made valid (so it writes and reads back as it is): one-line fields, intros and texts without
 * the shape's own lines, empty announcement titles and links left out, rows padded to the table's columns.
 */
export function normalizeTermForm<K extends TermFormKind>(kind: K, value: TermFormValues[K]): TermFormValues[K] {
  const v = value as TermFormValue;
  const intro = termFormBlock(v.intro, introBad[kind]);
  switch (kind) {
    case "announcements": {
      const items = (v as AnnouncementsValue).items
        .map((a) => ({ date: isTermDate(a.date) ? a.date : todayTermDate(), title: termFormLine(a.title), text: termFormBlock(a.text, (l) => ANNOUNCEMENT_HEADING.test(l)) }))
        .filter((a) => a.title);
      return { intro, items: items.slice(0, TERM_FORM_MAX_ENTRIES) } as unknown as TermFormValues[K];
    }
    case "schedule": case "assignments": {
      const n = TERM_TABLE_COLUMNS[kind as TermTableKind].length;
      const rows = (v as TableValue).rows.map((r) => Array.from({ length: n }, (_, k) => termFormLine(r[k])));
      return { intro, rows: rows.slice(0, TERM_FORM_MAX_ENTRIES) } as unknown as TermFormValues[K];
    }
    case "office-hours": {
      const o = v as OfficeHoursValue;
      return { intro, who: termFormLine(o.who), when: termFormLine(o.when), where: termFormLine(o.where), book: termFormLine(o.book) } as unknown as TermFormValues[K];
    }
    case "links": {
      // An address already in the shape is kept as it is (a bare "example.org" the teacher wrote stays so).
      const links = (v as LinksValue).links.map((l) => ({ title: termFormLine(l.title), url: isTermLinkUrl(l.url) ? l.url : termLinkUrl(l.url) })).filter((l) => l.title && l.url);
      return { intro, links: links.slice(0, TERM_FORM_MAX_ENTRIES) } as unknown as TermFormValues[K];
    }
  }
  return value;
}

/** Today as `YYYY-MM-DD` (the device's own day). */
export function todayTermDate(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * Announcements with one put at its date's place, newest first: before the first entry dated on or before it (ties: the
 * new one first), never moving the others (a list kept in another order stays as it is).
 */
export function placeAnnouncement(items: readonly Announcement[], a: Announcement): Announcement[] {
  const at = items.findIndex((x) => x.date <= a.date);
  const out = items.slice();
  out.splice(at < 0 ? out.length : at, 0, a);
  return out;
}
