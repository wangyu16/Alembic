/** Discover's cards read the owners of a whole results page in one call (migration 0106) and word the author line. */
import { describe, expect, it, vi } from "vitest";
import { authorLine, fetchCourseOwners, OWNERS_PER_CALL, ownerName } from "./course-owners";

const row = (id: string, over: Record<string, unknown> = {}) => ({
  package_id: id, display_name: `Name ${id}`, github_username: `gh-${id}`, title: null, affiliation: null, ...over,
});

describe("PD.9 the owners of a results page", () => {
  it("[PD.9] one call for a page of results, keyed by course; unknown or malformed rows are dropped", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `pkg-${i}`);
    const rpc = vi.fn(async () => ({ data: [row("pkg-1", { title: " Lecturer " }), row("pkg-x"), null, { package_id: 3 }], error: null }));
    const owners = await fetchCourseOwners({ rpc } as never, [...ids, "pkg-1"]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("discovery_course_owners", { p_package_ids: ids });
    expect(owners).toEqual({ "pkg-1": { display_name: "Name pkg-1", github_username: "gh-pkg-1", title: "Lecturer", affiliation: null } });
  });

  it("[PD.9] never more than the function's bound in one call; no ids, no call; a failure is an empty answer", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    await fetchCourseOwners({ rpc } as never, Array.from({ length: 80 }, (_, i) => `pkg-${i}`));
    expect((rpc.mock.calls[0] as unknown as [string, { p_package_ids: string[] }])[1].p_package_ids).toHaveLength(OWNERS_PER_CALL);
    rpc.mockClear();
    expect(await fetchCourseOwners({ rpc } as never, [])).toEqual({});
    expect(rpc).not.toHaveBeenCalled();
    expect(await fetchCourseOwners({ rpc: async () => ({ data: null, error: { message: "no function" } }) } as never, ["pkg-1"])).toEqual({});
    expect(await fetchCourseOwners({ rpc: async () => { throw new Error("down"); } } as never, ["pkg-1"])).toEqual({});
  });

  it("[PD.9] the author line: name, then title and affiliation; the GitHub name when there is no display name; never an email", () => {
    const o = { display_name: "Yu Wang", github_username: "wangyu16", title: "Associate Professor", affiliation: "University of Louisiana at Lafayette" };
    expect(authorLine(o)).toBe("Yu Wang · Associate Professor · University of Louisiana at Lafayette");
    expect(authorLine({ ...o, title: null })).toBe("Yu Wang · University of Louisiana at Lafayette");
    expect(authorLine({ ...o, display_name: null, affiliation: "  " })).toBe("wangyu16 · Associate Professor");
    expect(ownerName({ ...o, display_name: "yu@example.edu" })).toBe("wangyu16");
    expect(authorLine({ ...o, display_name: "yu@example.edu", github_username: null })).toBeNull();
    expect(authorLine(null)).toBeNull();
  });
});
