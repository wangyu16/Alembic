/** The teacher's own files come with the assistant's pull (owner 2026-12-05), within limits. */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { privateFilesForPull, PULL_PRIVATE_FILE_MAX, PULL_PRIVATE_TOTAL_MAX } = await import("./agent-endpoint");

const MB = 1024 * 1024;
describe("[PF-1] private files in the assistant's pull", () => {
  it("[PF-1a] private/files/ blobs within the per-file limit, in order until the total's; nothing else", () => {
    const entries = [
      { path: "private/files/reading.pdf", type: "blob", size: 3 * MB },
      { path: "private/files/huge-video.mp4", type: "blob", size: PULL_PRIVATE_FILE_MAX + 1 },
      { path: "private/files/notes.docx", type: "blob", size: 1 * MB },
      { path: "private/files/Exams/final.pdf", type: "blob", size: 1 * MB }, // a folder (owner 2026-12-05): the same prefix
      { path: "private/files/Exams", type: "tree" },
      { path: "private/files", type: "tree" },
      { path: "assets/fig.png", type: "blob", size: 1 * MB },
      { path: "private/instructor/key.md", type: "blob", size: 1000 },
    ];
    expect([...privateFilesForPull(entries)]).toEqual(["private/files/reading.pdf", "private/files/notes.docx", "private/files/Exams/final.pdf"]);
  });
  it("[PF-1b] past the total, a file that no longer fits is left out and a smaller one after it still comes", () => {
    const big = Math.floor(PULL_PRIVATE_FILE_MAX * 0.9);
    const n = Math.floor(PULL_PRIVATE_TOTAL_MAX / big);
    const entries = [...Array.from({ length: n + 1 }, (_, k) => ({ path: `private/files/big-${k}.pdf`, type: "blob", size: big })), { path: "private/files/small.pdf", type: "blob", size: 1 }];
    const got = privateFilesForPull(entries);
    expect(got.size).toBe(n + 1);
    expect(got.has(`private/files/big-${n}.pdf`)).toBe(false);
    expect(got.has("private/files/small.pdf")).toBe(true);
  });
});
