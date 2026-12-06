/** Adversarial audit probes for upstream-v3 (E4). Each `it` states the expected safe behaviour; a failure is a finding. */
import { describe, expect, it } from "vitest";
import { notCopied } from "./upstream-v3";


describe("audit: what an adaptation copies", () => {
  it("never copies this term's files (current/<term>/…, design §4.2: never shareable)", () => {
    expect(notCopied("current/2026-fall/announcements.md")).toBe(true);
  });

});
