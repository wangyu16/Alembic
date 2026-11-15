/**
 * Words joined at a link or bold boundary ("Describe itto", "on its way.We")
 * came from the compiler, not from the source: Next's SWC drops the leading
 * space of a JSX text that spans lines and contains an HTML entity (&rsquo;,
 * &apos;, …), so `<em>…</em> We don&rsquo;t\n  …` rendered as "…</em>We".
 * Spaces typed in the source must reach the page.
 *
 * Two checks over every .tsx file in the app:
 *  1. the trigger never appears: no HTML entity in a JSX text that spans lines
 *     (write the character itself — ’ “ ” — instead);
 *  2. for the pages people read first (home, try, the guide), each JSX text,
 *     normalized the way JSX defines it, comes out of Next's own compiler
 *     unchanged, so a different compiler slip at an element boundary fails too.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
const APP = __dirname;

const walk = (d: string, out: string[] = []): string[] => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (n.endsWith(".tsx") && !n.endsWith(".test.tsx")) out.push(p);
  }
  return out;
};

const jsxTexts = (file: string): { raw: string; line: number }[] => {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: { raw: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      out.push({ raw: src.slice(node.pos, node.end), line: sf.getLineAndCharacterOfPosition(node.pos).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rarr: "→", larr: "←", times: "×", middot: "·" };
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e] ?? m),
  );

/** The string a JSX text becomes, by the JSX whitespace rule (the same algorithm Babel and TypeScript use). */
const jsxNormalize = (raw: string): string => {
  const lines = raw.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  lines.forEach((l, i) => { if (/[^ \t]/.test(l)) lastNonEmpty = i; });
  let str = "";
  lines.forEach((line, i) => {
    let t = line.replace(/\t/g, " ");
    if (i !== 0) t = t.replace(/^[ ]+/, "");
    if (i !== lines.length - 1) t = t.replace(/[ ]+$/, "");
    if (t) str += i === lastNonEmpty ? t : `${t} `;
  });
  return decode(str);
};

const stringLiterals = (code: string): Set<string> => {
  const sf = ts.createSourceFile("out.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const out = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

describe("JSX text keeps the spaces typed around links and bold words", () => {
  it("no HTML entity sits in a JSX text that spans lines (the compiler drops the leading space there)", () => {
    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      for (const t of jsxTexts(f)) {
        if (t.raw.includes("\n") && /&(#x?[0-9a-f]+|\w+);/i.test(t.raw)) offenders.push(`${f.slice(SRC.length + 1)}:${t.line}`);
      }
    }
    expect(offenders, "write ’ “ ” directly instead of &rsquo; &ldquo; &rdquo; &apos;").toEqual([]);
  });

  type Swc = { loadBindings: () => Promise<unknown>; transform: (src: string, opts: object) => Promise<{ code: string }> };
  let swc: Swc;
  beforeAll(async () => {
    const require = createRequire(join(SRC, "..", "package.json"));
    swc = require("next/dist/build/swc/index.js") as Swc;
    await swc.loadBindings();
  }, 60_000);

  it("home, try and every guide page come out of Next's compiler with the text as written", async () => {
    const files = [join(APP, "page.tsx"), ...walk(join(APP, "try")), ...walk(join(APP, "guide"))];
    const wrong: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const { code } = await swc.transform(src, {
        filename: f,
        jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
      });
      const literals = stringLiterals(code);
      for (const t of jsxTexts(f)) {
        const want = jsxNormalize(t.raw);
        if (!want.trim()) continue;
        if (!literals.has(want)) wrong.push(`${f.slice(SRC.length + 1)}:${t.line} ${JSON.stringify(want.slice(0, 50))}`);
      }
    }
    expect(files.length).toBeGreaterThan(15);
    expect(wrong).toEqual([]);
  }, 120_000);
});
