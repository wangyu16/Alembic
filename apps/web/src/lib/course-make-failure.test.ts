/** G9 critic 3: why a course couldn't be made, in the teacher's words; a template we can't reach is ours. */
import { describe, expect, it } from "vitest";
import { GitHubError } from "@alembic/github-bridge";
import { classifyMakeFailure, isTemplateUnreachable, MAKE_FAILURE_WORDS } from "./course-make-failure";

const gen = (status: number, detail?: string, rateLimited = false) =>
  new GitHubError("GitHub POST /repos/fishdream25/alembic-private-template/generate failed", status, detail, { rateLimited });
const other = (status: number, detail?: string) => new GitHubError("GitHub POST /repos/manyu26/c/git/trees failed", status, detail);

describe("classifyMakeFailure", () => {
  it("the testing log's failure (a private template: 404 on generate) is a setup problem on our side", () => {
    expect(classifyMakeFailure(gen(404, '{"message":"Not Found"}'))).toBe("setup");
    expect(isTemplateUnreachable(gen(404))).toBe(true);
    expect(classifyMakeFailure(gen(403, '{"message":"Must have admin rights to Repository."}'))).toBe("setup");
  });
  it("the App limited to some projects of the person's account is theirs to change, not ours", () => {
    expect(classifyMakeFailure(gen(403, '{"message":"Resource not accessible by integration"}'))).toBe("scope");
    expect(isTemplateUnreachable(gen(403, "Resource not accessible by integration"))).toBe(false);
  });
  it("GitHub limiting or failing is 'busy'; never a setup problem", () => {
    expect(classifyMakeFailure(gen(403, "rate limit", true))).toBe("busy");
    expect(isTemplateUnreachable(gen(403, "rate limit", true))).toBe(false);
    expect(classifyMakeFailure(gen(502))).toBe("busy");
  });
  it("access lost, a name clash, the network, and the rest", () => {
    expect(classifyMakeFailure(gen(401))).toBe("access");
    expect(classifyMakeFailure(other(403))).toBe("access");
    expect(classifyMakeFailure(other(404))).toBe("unknown");
    expect(isTemplateUnreachable(other(404))).toBe(false);
    expect(classifyMakeFailure(gen(422, '{"message":"Repository creation failed.","errors":[{"message":"name already exists on this account"}]}'))).toBe("name-taken");
    expect(classifyMakeFailure(new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND api.github.com") }))).toBe("unreachable");
    expect(classifyMakeFailure(new Error("the new repository did not become ready"))).toBe("unreachable");
    expect(classifyMakeFailure(new Error("something else"))).toBe("unknown");
    expect(classifyMakeFailure("x")).toBe("unknown");
  });
  it("the teacher's words carry no Git words, and the setup one says it's ours and we know", () => {
    expect(MAKE_FAILURE_WORDS.setup).toBe("Alembic couldn't start your course because of a setup problem on our side. We've been told; please try again later.");
    for (const w of Object.values(MAKE_FAILURE_WORDS)) expect(w).not.toMatch(/\b(repo|repository|git|branch|commit|template|HTTP|404|403)\b/i);
  });
});
