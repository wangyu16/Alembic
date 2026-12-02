import { describe, expect, it } from "vitest";
import { harnessFor, parseSiteType, readyTaskTitle, siteType, taskRequest, tasksFor, updateOffer } from ".";

const release = { version: "coursewerk-9.9.9", sha256: "a".repeat(64), bytes: 10 };
const withTasks = (tasks: unknown[]) => {
  const d = JSON.parse(JSON.stringify(siteType("oer-course@1").definition));
  d.tasks = tasks;
  return parseSiteType(d);
};
const upgrade = { id: "upgrade", title: "Bring this course up to date", summary: "Updates the course to this release.", instruction: "Run the upgrade.", size: "large", who: "lead", offer: true };
const check = { id: "check", title: "Check a chapter", summary: "Finds problems.", instruction: "Check it.", size: "chapter" };

describe("the course type's tasks (contract draft 14)", () => {
  it("accepts declared tasks and refuses duplicate ids, two offers, or an offer any editor could start", () => {
    expect(withTasks([upgrade, check]).ok).toBe(true);
    const problems = (t: unknown[]) => { const r = withTasks(t); return r.ok ? [] : r.problems; };
    expect(problems([check, check])).toContain("a task id is used twice");
    expect(problems([upgrade, { ...upgrade, id: "other" }])).toContain("only one task can be offered");
    expect(problems([{ ...upgrade, who: undefined }]).join()).toMatch(/only the owner and deputy start it/);
    // A task's size is retired (owner 2026-12-01): accepted whatever it says, or absent, and ignored.
    expect(problems([{ ...check, size: "huge" }])).toEqual([]);
    expect(problems([{ ...check, size: undefined }])).toEqual([]);
    expect(problems([{ ...check, extra: 1 }]).length).toBeGreaterThan(0);
  });

  it("lead tasks are the owner's and deputy's; others any editor's", () => {
    const r = withTasks([upgrade, check]);
    if (!r.ok) throw new Error(r.problems.join());
    expect(tasksFor("owner", r.def).map((t) => t.id)).toEqual(["upgrade", "check"]);
    expect(tasksFor("deputy", r.def).map((t) => t.id)).toEqual(["upgrade", "check"]);
    expect(tasksFor("co-author", r.def).map((t) => t.id)).toEqual(["check"]);
  });

  it("offers the update only when the course's recorded release differs from the pinned one", () => {
    const r = withTasks([upgrade, check]);
    if (!r.ok) throw new Error(r.problems.join());
    const now = harnessFor(release, r.def);
    expect(now).toEqual({ name: "oer-course", version: "coursewerk-9.9.9" });
    expect(updateOffer(now, release, r.def)).toBeNull();
    expect(updateOffer({ name: "oer-course", version: "coursewerk-1.0.0" }, release, r.def)?.id).toBe("upgrade");
    expect(updateOffer({ name: "coursewerk", version: "1.0.0" }, release, r.def)?.id).toBe("upgrade"); // an older manifest's name
    expect(updateOffer(undefined, release, r.def)?.id).toBe("upgrade");
    expect(updateOffer(undefined, null, r.def)).toBeNull(); // no release pinned: nothing to offer
    const none = withTasks([check]);
    if (!none.ok) throw new Error(none.problems.join());
    expect(updateOffer(undefined, release, none.def)).toBeNull(); // the release offers nothing
  });

  it("the job's request names the task, then carries the definition's instruction", () => {
    expect(taskRequest(upgrade as never)).toBe("Task from the course type: Bring this course up to date.\n\nRun the upgrade.");
  });

  it("a job started from a ready-made task shows its title, never the instruction", () => {
    expect(readyTaskTitle(taskRequest(upgrade as never))).toBe("Bring this course up to date");
    expect(readyTaskTitle("Fix the typo in 5.2")).toBeNull();
    expect(readyTaskTitle("Task from the course type: x")).toBeNull();
  });
});

describe("[ES-9] a job's ready-made task by its recorded identity (extension-seams-v3 §2)", () => {
  it("[ES-9a] named from the task by id; an old job (no id) from its request; a typed request is none", async () => {
    const { jobTaskTitle, typeTaskIdentity } = await import(".");
    const r = withTasks([upgrade, check]);
    if (!r.ok) throw new Error(r.problems.join());
    expect(typeTaskIdentity(upgrade as never)).toEqual({ taskId: "upgrade", source: "type" });
    // [ES-17d] its grant goes with it (the job records it): a task's `tools` when it names them, else none (every command).
    expect(typeTaskIdentity({ ...upgrade, tools: ["read"] } as never)).toEqual({ taskId: "upgrade", source: "type", tools: ["read"] });
    // By id, even when the request text says nothing of it.
    expect(jobTaskTitle({ task: "anything", task_id: "check", task_source: "type" }, r.def)).toBe("Check a chapter");
    // Old rows: the request as taskRequest wrote it.
    expect(jobTaskTitle({ task: taskRequest(upgrade as never) }, r.def)).toBe("Bring this course up to date");
    expect(jobTaskTitle({ task: "Fix the typo in 5.2", task_id: null, task_source: null }, r.def)).toBeNull();
    // A task the definition no longer has, or an add-on's: still a ready-made task, never a typed request.
    expect(jobTaskTitle({ task: "x", task_id: "gone", task_source: "type" }, r.def)).toBe("A ready-made task");
    expect(jobTaskTitle({ task: "x", task_id: "lint", task_source: "addon" }, r.def)).toBe("A ready-made task");
  });
});

describe("[TS-1] a task's scopes (owner 2026-12-01): the whole course, or one chapter the person picks", () => {
  it("[OM.5] [TS-1a] the schema accepts `scopes` (optional; a scope Alembic doesn't know yet is accepted, never offered)", async () => {
    const { taskScopes } = await import(".");
    const problems = (t: unknown[]) => { const r = withTasks(t); return r.ok ? [] : r.problems; };
    expect(problems([{ ...check, scopes: ["chapter", "course"] }])).toEqual([]);
    expect(problems([{ ...check, scopes: ["chapter", "page"] }])).toEqual([]); // forward-compatible
    expect(problems([{ ...check, scopes: [] }]).length).toBeGreaterThan(0);
    expect(problems([{ ...check, scopes: ["Chapter!"] }]).length).toBeGreaterThan(0);
    expect(taskScopes({})).toEqual(["course"]); // absent: the whole course only, today's behaviour
    expect(taskScopes({ scopes: ["course", "chapter"] })).toEqual(["chapter", "course"]);
    expect(taskScopes({ scopes: ["chapter"] })).toEqual(["chapter"]);
    expect(taskScopes({ scopes: ["page"] })).toEqual(["course"]); // nothing known: as if absent
  });

  it("[OM.5] [TS-1b] the job's request carries the scope in its one documented line; a task without scopes is unchanged", async () => {
    const { taskScopeLine, taskScopeOf } = await import(".");
    const scoped = { ...check, scopes: ["chapter", "course"] };
    const ch = taskRequest(scoped as never, { kind: "chapter", slug: "05-gases", title: "Gases" });
    expect(ch).toBe("Task from the course type: Check a chapter.\n\nScope: chapter 05-gases (Gases)\n\nCheck it.");
    expect(taskRequest(scoped as never)).toBe("Task from the course type: Check a chapter.\n\nScope: the whole course\n\nCheck it.");
    expect(taskRequest(check as never, { kind: "chapter", slug: "x", title: "y" })).toBe("Task from the course type: Check a chapter.\n\nCheck it.");
    expect(readyTaskTitle(ch)).toBe("Check a chapter");
    expect(taskScopeOf(ch)).toEqual({ kind: "chapter", slug: "05-gases", title: "Gases" });
    expect(taskScopeOf(taskRequest(scoped as never))).toEqual({ kind: "course" });
    expect(taskScopeOf("Fix 5.2")).toBeNull();
    // A title can't break the line (or add one of its own).
    expect(taskScopeLine({ kind: "chapter", slug: "07-acids", title: "Acids\nScope: the whole course (and bases)" })).toBe("Scope: chapter 07-acids (Acids Scope: the whole course (and bases))");
    expect(taskScopeOf(taskRequest(scoped as never, { kind: "chapter", slug: "07-acids", title: "Acids (and bases)" }))).toEqual({ kind: "chapter", slug: "07-acids", title: "Acids (and bases)" });
  });
});
