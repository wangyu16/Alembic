/**
 * Blind round G9, A1: an address that names no course that can be adapted says why, in plain words: to a member of
 * that course, the actual reason (not published yet, no open licence, archived); to anyone else, what a course needs
 * to be adapted and what to check, never whether a private course exists.
 */
import { describe, expect, it } from "vitest";
import { adaptRefusal } from "./adapt-refusal";

const course = { member: true, v3: true, archived: false, published: true, licence: "CC-BY-4.0" };

describe("why an address can't be adapted (G9 A1)", () => {
  it("anyone, any reason (or no course there): what a course needs and what to check; nothing about a private course", () => {
    for (const c of [null, { ...course, member: false, published: false }, { ...course, member: false, licence: "ALL-RIGHTS-RESERVED" }]) {
      const m = adaptRefusal(c);
      expect(m).not.toBe("No published course was found at that address.");
      expect(m).toMatch(/published/);
      expect(m).toMatch(/licen[cs]e/);
      expect(m).toMatch(/address/);
    }
    expect(adaptRefusal(null)).toBe(adaptRefusal({ ...course, member: false, published: false }));
  });

  it("a member: the course isn't published yet", () => {
    expect(adaptRefusal({ ...course, published: false })).toBe("This course isn't published yet: publish it first, then it can be adapted.");
  });

  it("a member: its licence doesn't allow adapting, named", () => {
    expect(adaptRefusal({ ...course, licence: "ALL-RIGHTS-RESERVED" })).toMatch(/All rights reserved/);
    expect(adaptRefusal({ ...course, licence: null })).toMatch(/no open licence/i);
  });

  it("a member: archived, or an older course format", () => {
    expect(adaptRefusal({ ...course, archived: true })).toMatch(/archived/i);
    expect(adaptRefusal({ ...course, v3: false })).toMatch(/older/i);
  });
});
