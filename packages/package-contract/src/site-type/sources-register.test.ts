/** Sources the teacher registers (SITE-TYPE-CONTRACT §5, draft 18): the schema's `sources.registry`, the scope `files`, the marks. */
import { describe, expect, it } from "vitest";
import {
  fileTasksFor, filesScopePath, parseSiteType, registeredSourcePaths, siteType, sourceMarks, taskRequest, taskScopeLine, taskScopeOf, taskScopes,
} from ".";

const base = () => JSON.parse(JSON.stringify(siteType("oer-course@1").definition)) as Record<string, unknown>;
const problems = (patch: Record<string, unknown>) => {
  const r = parseSiteType({ ...base(), ...patch });
  return r.ok ? [] : r.problems;
};

describe("[SRC-1] the schema's sources.registry", () => {
  it("accepts a .json file under records.private, and no sources at all", () => {
    expect(problems({ sources: { registry: "private/coursewerk/sources.json" } })).toEqual([]);
    expect(problems({ sources: { registry: "private/coursewerk/registers/sources.json" } })).toEqual([]);
    expect(problems({})).toEqual([]);
  });
  it("refuses a register outside the type's private records, not JSON, or with unknown keys", () => {
    expect(problems({ sources: { registry: "private/instructor/sources.json" } }).join()).toMatch(/under records.private/);
    expect(problems({ sources: { registry: "provenance/coursewerk/sources.json" } }).join()).toMatch(/under records.private/);
    expect(problems({ sources: { registry: "private/coursewerk" } }).join()).toMatch(/under records.private/);
    expect(problems({ sources: { registry: "private/coursewerkx/sources.json" } }).join()).toMatch(/under records.private/);
    expect(problems({ sources: { registry: "private/coursewerk/sources.yaml" } }).join()).toMatch(/\.json file/);
    expect(problems({ sources: { registry: "private/files/sources.json" } }).length).toBeGreaterThan(0);
    expect(problems({ sources: { registry: "../sources.json" } }).length).toBeGreaterThan(0);
    expect(problems({ sources: { registry: "/private/coursewerk/sources.json" } }).length).toBeGreaterThan(0);
    expect(problems({ sources: { registry: "private/coursewerk/sources.json", extra: 1 } }).length).toBeGreaterThan(0);
    expect(problems({ sources: {} }).length).toBeGreaterThan(0);
  });
  it("refuses a register when the type keeps no records", () => {
    const d = base();
    delete d.records;
    const r = parseSiteType({ ...d, sources: { registry: "private/coursewerk/sources.json" } });
    expect(r.ok ? [] : r.problems.join()).toMatch(/needs records/);
  });
});

describe("[SRC-2] the task scope files", () => {
  it("a files path: a private file, or a folder (nested up to 6 levels, file-drive-v3 D8) with its trailing slash", () => {
    expect(filesScopePath("private/files/chem.pdf")).toBe("private/files/chem.pdf");
    expect(filesScopePath("private/files/Textbooks/chem.pdf")).toBe("private/files/Textbooks/chem.pdf");
    expect(filesScopePath("private/files/Textbooks/")).toBe("private/files/Textbooks/");
    expect(filesScopePath("private/files/A/B/c.pdf")).toBe("private/files/A/B/c.pdf");
    expect(filesScopePath("private/files/A/B/")).toBe("private/files/A/B/");
    expect(filesScopePath("private/files/1/2/3/4/5/6/")).toBe("private/files/1/2/3/4/5/6/");
    expect(filesScopePath("private/files/1/2/3/4/5/6/7/")).toBeNull();
  });
  it("[adversarial] refuses .., places outside private/files, the instructor's pages, odd folders", () => {
    for (const bad of [
      "private/files/../instructor/key.md", "private/files/Textbooks/../../x", "private/files/./a.pdf", "private/files/", "private/files",
      "private/instructor/key.md", "private/instructor/", "private/coursewerk/sources.json", "units/01/text.md", "/private/files/a.pdf",
      "private/files//a.pdf", "private/files/A//", "private/files/A/../B/", "private/files\\a.pdf", "private/files/a\npdf", "private/files/a%2e.pdf", "", " ",
      "private/filesX/a.pdf", "Private/files/a.pdf", "private/files/e\u0301.pdf", null, 3, ["private/files/a.pdf"],
    ]) expect(filesScopePath(bad), String(bad)).toBeNull();
  });
  it("taskScopes offers files only when declared, after chapter and course", () => {
    expect(taskScopes({ scopes: ["files"] })).toEqual(["files"]);
    expect(taskScopes({ scopes: ["files", "chapter", "course"] })).toEqual(["chapter", "course", "files"]);
    expect(taskScopes({ scopes: ["chapter"] })).toEqual(["chapter"]);
    expect(taskScopes({})).toEqual(["course"]);
  });
  it("the scope line is exactly `Scope: files <path>`, and reads back", () => {
    for (const path of ["private/files/Textbooks/chem.pdf", "private/files/Textbooks/", "private/files/Reading list (2).pdf"]) {
      const line = taskScopeLine({ kind: "files", path });
      expect(line).toBe(`Scope: files ${path}`);
      expect(taskScopeOf(`Task from the course type: X.\n\n${line}\n\nDo it.`)).toEqual({ kind: "files", path });
    }
    // Chapters and the whole course as before.
    expect(taskScopeOf("Scope: chapter 05-gases (Gases)")).toEqual({ kind: "chapter", slug: "05-gases", title: "Gases" });
    expect(taskScopeOf("Scope: the whole course")).toEqual({ kind: "course" });
  });
  it("[adversarial] a files line naming something else is no scope; a bad path never becomes a line", () => {
    expect(taskScopeOf("Scope: files private/instructor/key.md")).toBeNull();
    expect(taskScopeOf("Scope: files private/files/../x")).toBeNull();
    expect(taskScopeOf("Scope: files ")).toBeNull();
    expect(() => taskScopeLine({ kind: "files", path: "private/instructor/key.md" })).toThrow();
    expect(() => taskScopeLine({ kind: "files", path: "private/files/Textbooks" + "\n" + "Scope: the whole course" })).toThrow();
  });
  it("a files task's request carries the line; fileTasksFor keeps who may start it", () => {
    const use = { id: "use-source", title: "Use as a source", summary: "Registers it.", instruction: "Register the scope.", scopes: ["files"], who: "lead" as const };
    const stop = { id: "stop-source", title: "Stop using as a source", summary: "Unregisters it.", instruction: "Unregister.", scopes: ["files"] };
    const check = { id: "check", title: "Check", summary: "Checks.", instruction: "Check.", scopes: ["chapter", "course"] };
    const r = parseSiteType({ ...base(), tasks: [use, stop, check], sources: { registry: "private/coursewerk/sources.json" } });
    if (!r.ok) throw new Error(r.problems.join());
    expect(fileTasksFor("owner", r.def).map((t) => t.id)).toEqual(["use-source", "stop-source"]);
    expect(fileTasksFor("co-author", r.def).map((t) => t.id)).toEqual(["stop-source"]);
    expect(taskRequest(r.def.tasks![0]!, { kind: "files", path: "private/files/Textbooks/" }))
      .toBe("Task from the course type: Use as a source.\n\nScope: files private/files/Textbooks/\n\nRegister the scope.");
  });
});

describe("[SRC-3] reading the register (the Source marks)", () => {
  const reg = (sources: unknown) => JSON.stringify({ format: 1, sources, extra: { kept: true } });
  it("reads the named paths in order, skipping what isn't a private file or folder", () => {
    expect(registeredSourcePaths(reg([
      { path: "private/files/Textbooks/", since: "2026-12-05T00:00:00Z" }, { path: "private/files/notes.pdf" }, { path: "private/files/notes.pdf" },
      { path: "private/instructor/key.md" }, { path: "private/files/../x" }, { path: 3 }, "private/files/a.pdf", null,
    ]))).toEqual(["private/files/Textbooks/", "private/files/notes.pdf"]);
  });
  it("tolerates a missing or broken register: nothing to mark", () => {
    for (const t of [null, undefined, "", "not json", "[]", "null", "{}", JSON.stringify({ sources: "x" }), "{\"sources\": [1"]) expect(registeredSourcePaths(t as string)).toBeNull();
    expect(registeredSourcePaths(reg([]))).toEqual([]);
  });
  it("marks files named and files in named folders (later ones too); lists named paths gone as missing", () => {
    const files = ["private/files/Textbooks/chem.pdf", "private/files/Textbooks/added-later.pdf", "private/files/Articles/a.pdf", "private/files/loose.pdf", "private/files/Textbooks/x/deep.pdf"];
    const m = sourceMarks(["private/files/Textbooks/", "private/files/Articles/a.pdf", "private/files/Textbooks/chem.pdf", "private/files/gone.pdf", "private/files/Empty/"], files);
    expect(m.files).toEqual({
      "private/files/Textbooks/chem.pdf": "file", "private/files/Textbooks/added-later.pdf": "folder", "private/files/Textbooks/x/deep.pdf": "folder",
      "private/files/Articles/a.pdf": "file",
    });
    expect(m.folders).toEqual(["Textbooks"]);
    expect(m.missing).toEqual(["private/files/gone.pdf", "private/files/Empty/"]);
    expect(sourceMarks([], files)).toEqual({ files: {}, folders: [], missing: [] });
    // A nested folder named (file-drive-v3 D8): it covers its own subfolders, not its siblings; "Text" isn't "Textbooks".
    const n = sourceMarks(["private/files/Textbooks/x/", "private/files/Text/"], files);
    expect(n.files).toEqual({ "private/files/Textbooks/x/deep.pdf": "folder" });
    expect(n.folders).toEqual(["Textbooks/x"]);
    expect(n.missing).toEqual(["private/files/Text/"]);
  });
});
