import { describe, expect, it } from "vitest";
import { publicTemplateState } from "./template-check";
import type { FetchLike, FetchResponse } from "./http";

const reply = (status: number, json: unknown = {}): FetchResponse => ({ ok: status < 300, status, json: async () => json, text: async () => "" });
const coords = { owner: "alembic-org", repo: "course-template" };

describe("publicTemplateState (G9 critic 3)", () => {
  it("asks anonymously for the repository itself", async () => {
    let seen: { url: string; auth?: string } | null = null;
    const f: FetchLike = async (url, init) => { seen = { url, auth: init?.headers?.["Authorization"] }; return reply(200, { private: false, is_template: true }); };
    expect(await publicTemplateState(coords, f)).toBe("ok");
    expect(seen).toEqual({ url: "https://api.github.com/repos/alembic-org/course-template", auth: undefined });
  });
  it("private or missing (404 to anyone): not public; public but not a template: said so", async () => {
    expect(await publicTemplateState(coords, async () => reply(404))).toBe("not-public");
    expect(await publicTemplateState(coords, async () => reply(200, { private: true, is_template: true }))).toBe("not-public");
    expect(await publicTemplateState(coords, async () => reply(200, { private: false, is_template: false }))).toBe("not-template");
  });
  it("GitHub not answering is unknown (thrown), never a problem", async () => {
    await expect(publicTemplateState(coords, async () => reply(503))).rejects.toThrow(/HTTP 503/);
  });
});
