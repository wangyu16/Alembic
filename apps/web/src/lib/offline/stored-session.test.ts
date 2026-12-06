import { describe, expect, it } from "vitest";
import { storedSessionUser } from "./stored-session";

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("who is signed in, from the stored sign-in, never the network (blind check F1)", () => {
  it("reads the person from the sign-in cookie, whole or in parts, plain or base64", () => {
    const session = JSON.stringify({ access_token: "x".repeat(50), user: { id: "u-1", user_metadata: { name: "Ä" } } });
    expect(storedSessionUser(`a=1; sb-abc-auth-token=${encodeURIComponent(session)}`)).toBe("u-1");
    const v = `base64-${b64url(session)}`;
    expect(storedSessionUser(`sb-abc-auth-token.1=${v.slice(40)}; theme=dark; sb-abc-auth-token.0=${v.slice(0, 40)}`)).toBe("u-1");
  });
  it("nobody signed in: null; unreadable: can't tell", () => {
    expect(storedSessionUser("theme=dark")).toBeNull();
    expect(storedSessionUser("")).toBeNull();
    expect(storedSessionUser("sb-abc-auth-token=not-json")).toBeUndefined();
    expect(storedSessionUser(undefined)).toBeUndefined();
  });
});

describe("signing out with no connection removes the stored sign-in from this device (Door F, claim S2)", () => {
  it("finds the sign-in's cookies, whole or in parts, and nothing else", async () => {
    const { sessionCookieNames } = await import("./stored-session");
    expect(sessionCookieNames("theme=dark; sb-abc-auth-token.0=x; sb-abc-auth-token.1=y; sb-abc-auth-token-code-verifier=z; alembic=1")).toEqual(["sb-abc-auth-token.0", "sb-abc-auth-token.1"]);
    expect(sessionCookieNames("sb-abc-auth-token=x")).toEqual(["sb-abc-auth-token"]);
    expect(sessionCookieNames("")).toEqual([]);
    expect(sessionCookieNames(undefined)).toEqual([]);
  });
});

describe("[Door F audit 1 F1] who may keep text while a sign-in is being signed out", () => {
  it("nobody while that very sign-in is being ended, or when none is left; a new sign-in is not mistaken for it", async () => {
    const { sessionForKeeping, signInFingerprint, signedOutMark } = await import("./stored-session");
    const a = signInFingerprint("theme=dark; sb-x-auth-token=AAA");
    const b = signInFingerprint("sb-x-auth-token=BBB");
    expect(a).not.toBe(b);
    expect(signInFingerprint("theme=dark")).toBe("");
    expect(sessionForKeeping("A", null, a)).toBe("A"); // no sign-out under way
    expect(sessionForKeeping("A", signedOutMark(a), a)).toBeNull(); // this window still holds the sign-in being ended
    expect(sessionForKeeping(null, signedOutMark(a), "")).toBeNull(); // signed out with no connection: cookie gone
    expect(sessionForKeeping(undefined, signedOutMark(a), a)).toBeNull(); // can't read it, and signing out: nobody
    expect(sessionForKeeping("B", signedOutMark(a), b)).toBe("B"); // B signed in since: B
    expect(sessionForKeeping("A", "1", a)).toBe("A"); // a mark from before it named the sign-in: a stored sign-in counts as new
    expect(sessionForKeeping(null, "1", "")).toBeNull();
    expect(sessionForKeeping(null, null, "")).toBeNull();
    expect(sessionForKeeping(undefined, null, "")).toBeUndefined();
  });
});
