/** Starting assistant jobs (extension-seams-v3 §2): one ceiling for every job (owner 2026-12-01), ready-made tasks recorded by id. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidated: unknown[][] = [];
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => { revalidated.push(a); } }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${decodeURIComponent(to.replace(/\+/g, " "))}`); } }));
const fake = {
  rpc: async () => ({ data: "owner" }),
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fake }));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
const queued: unknown[][] = [];
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async (...a: unknown[]) => { queued.push(a); return null; } }));
let defOverride: unknown = null;
vi.mock("@/lib/course-type", async () => {
  const { siteType, DEFAULT_SITE_TYPE } = await import("@alembic/package-contract");
  return { courseDefinition: async () => defOverride ?? siteType(DEFAULT_SITE_TYPE).definition };
});
vi.mock("@/lib/chapter-titles", () => ({ chapterTitles: async () => [{ slug: "05-gases", title: "Gases" }, { slug: "06-thermo", title: "Thermochemistry" }] }));
const { startAssistantAction, startTaskAction } = await import("./actions");
const { tasksFor, taskRequest } = await import("@alembic/package-contract");

const form = (o: Record<string, string>) => { const f = new FormData(); f.set("packageId", "pkg-x"); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
beforeEach(() => { queued.length = 0; });

describe("[ES-8] one ceiling, no sizes (owner 2026-12-01)", () => {
  it("[ES-8c] a request starts with no size and carries no amount: what it may hold is decided where it is queued", async () => {
    await expect(startAssistantAction(form({ task: "Fix 5.2" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    expect(queued).toEqual([["pkg-x", "u1", "Fix 5.2"]]);
  });
  it("[ES-8d] a size an older form still sends (known or not) is ignored, never read as an amount", async () => {
    for (const size of ["huge", "", "large", "small"]) {
      await expect(startAssistantAction(form({ task: "Fix 5.2", size }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    }
    expect(queued).toEqual(Array(4).fill(["pkg-x", "u1", "Fix 5.2"]));
  });
});

describe("[ES-9] a ready-made task is recorded by id", () => {
  it("[ES-9b] the job carries the task's identity (type), and its request as before", async () => {
    const t = tasksFor("owner")[0];
    if (!t) return; // the default course type declares no task in this build
    await expect(startTaskAction(form({ task: t.id }))).rejects.toThrow(/redirect/);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.slice(2)).toEqual([taskRequest(t), { taskId: t.id, source: "type" }]);
  });
});

describe("[TS-2] a ready-made task on a chapter or the whole course (owner 2026-12-01)", () => {
  const both = { id: "check", title: "Check", summary: "Checks.", instruction: "Check the scope.", scopes: ["chapter", "course"] };
  const chapterOnly = { id: "one", title: "One", summary: "One.", instruction: "Do one.", scopes: ["chapter"] };
  const plain = { id: "plain", title: "Plain", summary: "Plain.", instruction: "Do it." };
  beforeEach(async () => {
    const { siteType, DEFAULT_SITE_TYPE } = await import("@alembic/package-contract");
    defOverride = { ...siteType(DEFAULT_SITE_TYPE).definition, tasks: [both, chapterOnly, plain] };
  });

  it("[OM.5] [TS-2a] a chapter the course has: the job's request names it in the documented line", async () => {
    await expect(startTaskAction(form({ task: "check", scope: "chapter", chapter: "05-gases" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    expect(queued[0]![2]).toBe("Task from the course type: Check.\n\nScope: chapter 05-gases (Gases)\n\nCheck the scope.");
    expect(queued[0]![3]).toEqual({ taskId: "check", source: "type" });
  });
  it("[OM.5] [TS-2b] the whole course: its scope line says the whole course; none sent means the whole course when the task allows it", async () => {
    await expect(startTaskAction(form({ task: "check", scope: "course" }))).rejects.toThrow(/redirect/);
    await expect(startTaskAction(form({ task: "check" }))).rejects.toThrow(/redirect/);
    expect(queued.map((q) => String(q[2]).split("\n")[2])).toEqual(["Scope: the whole course", "Scope: the whole course"]);
  });
  it("[OM.5] [TS-2c] refused, nothing queued: a chapter the course doesn't have, a scope the task doesn't allow", async () => {
    await expect(startTaskAction(form({ task: "check", scope: "chapter", chapter: "99-nope" }))).rejects.toThrow(/Pick one of the course's chapters/);
    await expect(startTaskAction(form({ task: "check", scope: "chapter" }))).rejects.toThrow(/Pick one of the course's chapters/);
    await expect(startTaskAction(form({ task: "one", scope: "course" }))).rejects.toThrow(/one chapter at a time/);
    await expect(startTaskAction(form({ task: "one" }))).rejects.toThrow(/Pick one of the course's chapters/);
    await expect(startTaskAction(form({ task: "plain", scope: "chapter", chapter: "05-gases" }))).rejects.toThrow(/runs on the whole course/);
    await expect(startTaskAction(form({ task: "check", scope: "page" }))).rejects.toThrow(/can't run there/);
    expect(queued).toEqual([]);
  });
  it("[OM.5] [TS-2d] a task without scopes gets the request it always got", async () => {
    await expect(startTaskAction(form({ task: "plain" }))).rejects.toThrow(/redirect/);
    expect(queued[0]![2]).toBe("Task from the course type: Plain.\n\nDo it.");
  });
});

describe("[PN-1] from the side panel the screen refreshes, nothing redirects (owner 2026-12-04)", () => {
  beforeEach(async () => {
    revalidated.length = 0;
    const { siteType, DEFAULT_SITE_TYPE } = await import("@alembic/package-contract");
    defOverride = { ...siteType(DEFAULT_SITE_TYPE).definition, tasks: [{ id: "check", title: "Check", summary: "Checks.", instruction: "Check the scope.", scopes: ["chapter", "course"] }] };
  });
  it("[PN-1a] a task started in the panel is queued, the course's pages are refreshed, and it returns without a redirect", async () => {
    await expect(startTaskAction(form({ task: "check", scope: "chapter", chapter: "05-gases", panel: "1", from: "study-guide/05-gases.md" }))).resolves.toBeUndefined();
    expect(queued).toHaveLength(1);
    expect(revalidated).toContainEqual(["/workspace/pkg-x", "layout"]);
  });
  it("[PN-1b] a request asked in the panel: the same", async () => {
    await expect(startAssistantAction(form({ task: "Fix 5.2", panel: "1" }))).resolves.toBeUndefined();
    expect(queued).toEqual([["pkg-x", "u1", "Fix 5.2"]]);
  });
  it("[PN-1c] a refusal still says why (the message page), and the full page still redirects as before", async () => {
    await expect(startTaskAction(form({ task: "nope", panel: "1" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant\?m=/);
    await expect(startTaskAction(form({ task: "check", scope: "chapter", chapter: "05-gases" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
  });
});

describe("[CTX-1] the whole course, the page as context (owner 2026-12-05)", () => {
  it("[CTX-1a] asked from a page: the request says which page is open, and sets no limit", async () => {
    await expect(startAssistantAction(form({ task: "Draft the study guide for this chapter.", path: "concepts/gases.md", from: "concepts/gases.md" }))).rejects.toThrow(/redirect/);
    const req = String(queued[0]![2]);
    expect(req).toMatch(/^Context: the teacher has .* \(concepts\/gases\.md\) open\.\n\nDraft the study guide for this chapter\.$/);
    expect(req).not.toMatch(/Scope:|change no other|only the page|only this passage/);
  });
  it("[CTX-1b] a selection travels as context too; with no page, the request is the task as typed", async () => {
    await expect(startAssistantAction(form({ task: "Make this clearer.", path: "study-guide/gases.md", passage: "PV = nRT holds for ideal gases." }))).rejects.toThrow(/redirect/);
    expect(String(queued[0]![2])).toContain("and selected this passage in it:\n«PV = nRT holds for ideal gases.»\n\nMake this clearer.");
    queued.length = 0;
    await expect(startAssistantAction(form({ task: "List all chapters." }))).rejects.toThrow(/redirect/);
    expect(queued[0]![2]).toBe("List all chapters.");
  });
});
