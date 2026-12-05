/** G9 re-check: an assistant report turns to "all saved" once its change landed, also after a reload. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { afterReportLine, changeState, jobChanges } from "./assistant-changes";

const SUMMARY = "I added the sentence. The change has been submitted and is still queued to be applied.";

describe("an assistant job's changes as they are now", () => {
  it("a change the registry still calls queued, whose queue row is done, has landed", () => {
    // The registry row stays "queued" after the job ended (only the assistant's own polling copied the outcome).
    const changes = [{ job_id: "aj-1", status: "queued", queue_row_id: "q-1" }];
    const c = jobChanges("aj-1", changes, new Map([["q-1", "done"]]));
    expect(c).toEqual({ landed: 1, waiting: 0, notIn: 0 });
    expect(afterReportLine(c, SUMMARY)).toEqual({ tone: "ok", text: "Since this report: all its changes are saved in the course." });
  });

  it("still on its way while the queue row is queued or processing; pending waits too", () => {
    expect(changeState({ job_id: "a", status: "queued", queue_row_id: "q" }, new Map([["q", "processing"]]))).toBe("waiting");
    expect(changeState({ job_id: "a", status: "pending" }, new Map())).toBe("waiting");
    const line = afterReportLine(jobChanges("a", [{ job_id: "a", status: "queued", queue_row_id: "q" }], new Map([["q", "queued"]])), SUMMARY);
    expect(line?.text).toMatch(/^One of its changes is still on the way/);
  });

  it("a change the queue refused is said as not in, never as saved", () => {
    const c = jobChanges("a", [{ job_id: "a", status: "queued", queue_row_id: "q" }, { job_id: "a", status: "done" }], new Map([["q", "bounced"]]));
    expect(c).toEqual({ landed: 1, waiting: 0, notIn: 1 });
    expect(afterReportLine(c, SUMMARY)?.text).toMatch(/^One of its changes didn't go into the course; the other is saved/);
  });

  it("a report that never spoke of waiting gets no extra line", () => {
    expect(afterReportLine({ landed: 2, waiting: 0, notIn: 0 }, "I changed two pages.")).toBeNull();
  });

  it("the assistant page reads queued changes through their queue rows, and says it under earlier reports too", () => {
    const src = readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/assistant/view.tsx"), "utf8");
    expect(src).toMatch(/from\("write_queue"\)\.select\("id, status"\)/);
    expect(src).toMatch(/<AfterReport line=\{afterReportLine\(changesOf\(recent\.id\), recent\.summary\)\} \/>/);
    expect(src).toMatch(/<AfterReport line=\{afterReportLine\(changesOf\(j\.id\), j\.summary\)\} \/>/);
  });
});
