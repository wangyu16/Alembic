import { describe, expect, it } from "vitest";
import { KEPT_LABEL, KEPT_TOAST, statusWords } from "./device-status";

describe("the editor's own words for a change only on this device (blind re-check F3)", () => {
  it("offline: 'Kept on this device', never 'Saved'; online: the editor's own words", () => {
    expect(statusWords(true, false)).toBe(KEPT_LABEL);
    expect(statusWords(true, true)).toBe(KEPT_LABEL);
    expect(statusWords(false, true)).toBe("Unsaved changes");
    expect(statusWords(false, false)).toBe("Saved");
    expect(KEPT_TOAST).not.toMatch(/Saved/);
    expect(statusWords(true, false, true)).toBe("Kept on device"); // phones: the short version
  });
});
