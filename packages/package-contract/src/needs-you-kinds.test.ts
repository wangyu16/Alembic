/** The Needs-you kind registry (extension-seams-v3 §1). The database side is bound by apps/web extension-seams.sql.test.ts. */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCESS_MATRIX, genericAnswer, genericChoices, isKnownNeedsYouKind, mayDecideKind, NEEDS_YOU_KINDS, NEEDS_YOU_UNKNOWN,
  needsYouKind, rendersGeneric,
} from ".";

describe("[ES-1] the Needs-you kind registry", () => {
  it("[ES-1f] one row per kind, every field filled; the 13 kinds of migration 0040 are all there", () => {
    const ids = NEEDS_YOU_KINDS.map((k) => k.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/0040_v3_needs_you.sql"), "utf8");
    const listed = /kind\s+text not null check \(kind in \(([^)]*)\)\)/.exec(sql)![1]!.match(/'[^']+'/g)!.map((s) => s.slice(1, -1));
    // Every kind of 0040 is in the registry; a kind added later is a row added by its own migration ([ES-1g]).
    for (const k of listed) expect(ids).toContain(k);
    for (const k of NEEDS_YOU_KINDS) {
      expect(k.label.length, k.id).toBeGreaterThan(0);
      expect(k.pushWords.length, k.id).toBeGreaterThan(0);
      expect([0, 1, 2, 3]).toContain(k.rank);
    }
  });

  it("[ES-1g] the seed in migration 0099 is the registry (id, label, rank, decider)", () => {
    // 0099's seed, then each later migration's own row (0107: unsaved-changes), as `insert into public.needs_you_kinds`.
    const dir = resolve(__dirname, "../../../supabase/migrations");
    const seeded = readdirSync(dir).filter((f) => f.endsWith(".sql") && f >= "0099").sort().flatMap((f) => {
      const sql = readFileSync(resolve(dir, f), "utf8");
      return [...sql.matchAll(/insert into public\.needs_you_kinds[^;]*;/g)].flatMap((ins) =>
        [...ins[0].matchAll(/\('([a-z-]+)',\s*'([^']+)',\s*(\d),\s*'(member|lead|owner)'(?:,\s*(?:true|false))?\)/g)].map((m) => ({ id: m[1], label: m[2], rank: Number(m[3]), decider: m[4] })));
    });
    const byId = (a: { id?: string }, b: { id?: string }) => String(a.id).localeCompare(String(b.id));
    expect(seeded.sort(byId)).toEqual(NEEDS_YOU_KINDS.map((k) => ({ id: k.id, label: k.label, rank: k.rank, decider: k.decider })).sort(byId));
  });

  it("[ES-1h] deciders agree with the matrix where it has a row: suggestions and updates are the owner's or deputy's", () => {
    for (const [kind, action] of [["suggestion", "suggestion.decide"], ["update", "update.take"]] as const) {
      for (const role of ["owner", "deputy", "co-author"] as const) expect(mayDecideKind(kind, role), `${kind} ${role}`).toBe(ACCESS_MATRIX[action][role] === true);
    }
    // The legacy method-version kind stays the owner's alone; the course type's update offer (kind update) is not.
    expect(mayDecideKind("method-version", "deputy")).toBe(false);
    expect(mayDecideKind("update", "deputy")).toBe(true);
  });

  it("[ES-1i] a kind this code doesn't know fails closed: owner or deputy, a generic label and push words, never undefined", () => {
    expect(isKnownNeedsYouKind("addon-check")).toBe(false);
    expect(needsYouKind("addon-check")).toEqual({ id: "addon-check", ...NEEDS_YOU_UNKNOWN });
    expect(mayDecideKind("addon-check", "co-author")).toBe(false);
    expect(mayDecideKind("addon-check", "deputy")).toBe(true);
    for (const role of ["agent", "operator", "none", null, undefined]) expect(mayDecideKind("question", role)).toBe(false);
  });

  it("[ES-1j] the generic card: unknown kinds and newer payloads; its choices are the item's (or OK), and only those answer", () => {
    expect(rendersGeneric("addon-check", {})).toBe(true);
    expect(rendersGeneric("to-confirm", { v: 2 })).toBe(true);
    expect(rendersGeneric("to-confirm", { v: 1 })).toBe(false);
    expect(rendersGeneric("to-confirm", null)).toBe(false);
    expect(genericChoices({ choices: ["Keep", "Drop"] })).toEqual(["Keep", "Drop"]);
    expect(genericChoices({ choices: [1, ""] })).toEqual(["OK"]);
    expect(genericChoices(null)).toEqual(["OK"]);
    expect(genericAnswer({ choices: ["Keep"] }, "Keep")).toEqual({ choice: "Keep" });
    expect(genericAnswer({ choices: ["Keep"] }, "Drop")).toBeNull();
    expect(genericAnswer({}, "OK")).toEqual({ choice: "OK" });
    expect(genericAnswer({}, 3)).toBeNull();
  });

  it("[ES-1k] an item whose payload sets `choices` is answered through the generic card ({choice}), whatever its kind, as needs_you_answer requires (audit L3)", () => {
    expect(rendersGeneric("to-confirm", {})).toBe(false);
    expect(rendersGeneric("to-confirm", { choices: ["Keep", "Drop"] })).toBe(true);
    expect(rendersGeneric("to-confirm", { choices: [] })).toBe(true);
    expect(genericChoices({ choices: ["a", "b", "c", "d", "e", "f", "g"] })).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});
