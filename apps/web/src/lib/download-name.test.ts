/** A downloaded source keeps its file's extension (G9 blind run: "G9 notes file" came without one). */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { downloadNameOf } = await import("./r2-source-store");

describe("downloadNameOf", () => {
  it("adds the extension of the file's own name", () => {
    expect(downloadNameOf("G9 notes file", { contentType: "text/plain", fileName: "g9-notes.txt" })).toBe("G9 notes file.txt");
    expect(downloadNameOf("Lecture", { contentType: "application/octet-stream", fileName: "slides.KEY" })).toBe("Lecture.KEY");
  });
  it("falls back to the stored type when no name was kept", () => {
    expect(downloadNameOf("Reading", { contentType: "application/pdf", fileName: null })).toBe("Reading.pdf");
  });
  it("keeps a title that already ends so, and one with nothing to go on", () => {
    expect(downloadNameOf("notes.txt", { contentType: "text/plain", fileName: "notes.txt" })).toBe("notes.txt");
    expect(downloadNameOf("Data", { contentType: "application/octet-stream", fileName: null })).toBe("Data");
    expect(downloadNameOf("Data", null)).toBe("Data");
  });
});
