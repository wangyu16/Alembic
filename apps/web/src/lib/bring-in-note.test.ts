/** G9 re-check: bringing a course in names what was left out in plain words; paths only in a details toggle. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { leftOutNote, leftOutWords } from "./bring-in-note";

const OWN = "Alembic's own files are never taken from a package";

describe("what a course brought in left out", () => {
  it("names a source record in words, never its path", () => {
    const { m, lo } = leftOutNote("Chem", [{ path: "private/sources/src_9f2c1a.json", why: OWN }]);
    expect(m).toBe("“Chem” was brought in. Left out: 1 source record.");
    expect(m).not.toMatch(/private\/|\.json|src_/);
    expect(lo).toBe(`private/sources/src_9f2c1a.json: ${OWN}`);
  });

  it("counts each kind once: pages, pictures, settings, other files", () => {
    expect(leftOutWords([
      { path: "private/sources/a.json", why: OWN }, { path: "private/sources/b.json", why: OWN },
      { path: "study-guide/x.md", why: "isn't text" }, { path: "assets/big.png", why: "larger than 4 MB" },
      { path: ".github/workflows/x.yml", why: OWN }, { path: "tools/run.exe", why: "a kind of file a course can't hold" },
    ])).toBe("2 source records, 1 settings file, 1 page, 1 picture and 1 other file");
  });

  it("the form sends the files apart (lo), and the overview shows them only in a details toggle", () => {
    const form = readFileSync(join(__dirname, "../app/workspace/bring-in-form.tsx"), "utf8");
    expect(form).toMatch(/\?m=\$\{encodeURIComponent\(note\.m\)\}&lo=\$\{encodeURIComponent\(note\.lo\)\}/);
    const page = readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course/page.tsx"), "utf8");
    expect(page).toMatch(/<details[^>]*data-testid="left-out-details"/);
  });
});
