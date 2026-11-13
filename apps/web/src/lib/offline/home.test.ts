/** The offline home of the installed app (Door F, offline-v3.md "The installed app", claim O2). */
import { describe, expect, it } from "vitest";
import { homeCourses, homeLine, waitingByCourse, waitingWords } from "./home";
import type { DeviceDraft } from "@/lib/device-save/store";
import type { CourseSnapshot } from "./policy";

const d = (key: string, o: Partial<DeviceDraft> = {}): DeviceDraft => ({ key, text: "t", baseVersion: "v", savedAt: 1, private: false, synced: false, userId: "A", ...o });

describe("O2: the offline home's courses and what waits to be sent", () => {
  it("counts the person's own unsent changes, one per page, and those put aside for them", () => {
    const drafts = [
      d("c1:a.md"), d("c1:b.md"), d("c2:x.md"),
      d("c1:c.md", { synced: true }), // already in the course
      d("c1:d.md", { synced: undefined }), // from before the flag: the editor decides, not counted here
      d("c2:y.md", { userId: "B" }), // someone else's: never counted
      d("parked:A:c2:z.md", { userId: "A" }), // put aside for A
      d("parked:A:c1:a.md", { userId: "A" }), // the same page as A's own: once
      d("parked:B:c1:q.md", { userId: "B" }),
      d("parked:orphan:c1:r.md", { userId: undefined }),
      d("c1:e.md", { sentId: "s1" }), // sent, reply lost: still waiting for the course to confirm
    ];
    const w = waitingByCourse(drafts, "A");
    expect(w.get("c1")).toBe(3);
    expect(w.get("c2")).toBe(2);
    expect(waitingByCourse(drafts, "B").get("c1")).toBe(1);
    expect(waitingByCourse(drafts, null).size).toBe(0);
  });
  it("lists the kept courses with their counts, in the order given", () => {
    const snap = (packageId: string, title: string) => ({ packageId, title, savedAt: 5 } as unknown as CourseSnapshot);
    expect(homeCourses([snap("c2", "Two"), snap("c1", "One")], [d("c1:a.md")], "A")).toEqual([
      { packageId: "c2", title: "Two", savedAt: 5, waiting: 0 },
      { packageId: "c1", title: "One", savedAt: 5, waiting: 1 },
    ]);
  });
  it("says plainly what works offline and what happens to the changes", () => {
    expect(homeLine({ online: false, courses: 2, waiting: 0 })).toMatch(/read and change these courses here.*back online/);
    expect(homeLine({ online: false, courses: 2, waiting: 3 })).toMatch(/3 changes are waiting on this device to go to your courses\. They go to the course on their own when you're back online\./);
    expect(homeLine({ online: true, courses: 1, waiting: 1 })).toMatch(/1 change is waiting.*being sent now/);
    expect(homeLine({ online: false, courses: 0, waiting: 0 })).toMatch(/nothing to open without a connection/);
    expect(waitingWords(0)).toBeNull();
    for (const s of [homeLine({ online: false, courses: 1, waiting: 2 }), homeLine({ online: true, courses: 0, waiting: 0 })]) expect(s).not.toMatch(/sync|cache|IndexedDB|commit|offline mode/i);
  });
});
