/** Installing Alembic as an app (Door F, offline-v3.md "The installed app", claims I1–I3). */
import { describe, expect, it } from "vitest";
import { NEW_SUGGEST, SUGGEST_AFTER_DAYS, answered, dayOf, installSteps, installWay, isIos, noteVisit, readSuggest, shouldSuggest, whyNoInstall } from "./install";

const UA = {
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  // iPadOS asks for the desktop site: it says Macintosh, but has touch.
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  safariMac17: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  safariMac16: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:132.0) Gecko/20100101 Firefox/132.0",
};
const facts = (userAgent: string, o: { touch?: number; standalone?: boolean; prompt?: boolean } = {}) =>
  ({ userAgent, maxTouchPoints: o.touch ?? 0, standalone: o.standalone ?? false, promptReady: o.prompt ?? false });

describe("I1: how this browser installs Alembic", () => {
  it("offers the browser's own prompt where it exists (Chrome, Edge, Android)", () => {
    expect(installWay(facts(UA.chromeMac, { prompt: true }))).toBe("prompt");
    expect(installWay(facts(UA.edgeWin, { prompt: true }))).toBe("prompt");
    expect(installWay(facts(UA.android, { prompt: true, touch: 5 }))).toBe("prompt");
  });
  it("offers nothing where the prompt hasn't come (already installed, or Firefox on a computer)", () => {
    expect(installWay(facts(UA.chromeMac))).toBe("none");
    expect(installWay(facts(UA.firefoxMac))).toBe("none");
    expect(installWay(facts(UA.safariMac16))).toBe("none");
  });
  it("gives short steps on an iPhone or iPad (any browser there), and on Safari 17+ on a Mac", () => {
    expect(installWay(facts(UA.iphone, { touch: 5 }))).toBe("ios-steps");
    expect(installWay(facts(UA.iphoneChrome, { touch: 5 }))).toBe("ios-steps");
    expect(installWay(facts(UA.ipad, { touch: 5 }))).toBe("ios-steps");
    expect(isIos(facts(UA.ipad, { touch: 5 }))).toBe(true);
    expect(installWay(facts(UA.safariMac17))).toBe("mac-safari-steps");
  });
  it("offers nothing inside the installed app itself", () => {
    expect(installWay(facts(UA.android, { prompt: true, standalone: true }))).toBe("none");
    expect(installWay(facts(UA.iphone, { touch: 5, standalone: true }))).toBe("none");
  });
  it("steps are short, plain, and say to open the courses while online", () => {
    const ios = installSteps("ios-steps");
    expect(ios).toHaveLength(3);
    expect(ios.join(" ")).toMatch(/Share[^]*Add to Home Screen[^]*sign in[^]*online/);
    expect(installSteps("ios-steps", true)[0]).toMatch(/top of the screen/);
    expect(installSteps("mac-safari-steps").join(" ")).toMatch(/File menu.*Add to Dock/);
    expect(installSteps("prompt")).toEqual([]);
    for (const s of [...ios, ...installSteps("mac-safari-steps")]) expect(s).not.toMatch(/PWA|manifest|service worker|cache|IndexedDB/i);
  });
});

describe("I2: the gentle one-time suggestion", () => {
  it("counts a visit once per day and suggests from the third day", () => {
    let s = NEW_SUGGEST;
    s = noteVisit(s, "2026-11-10");
    s = noteVisit(s, "2026-11-10");
    s = noteVisit(s, "2026-11-11");
    expect(s.days).toBe(2);
    expect(shouldSuggest(s, "prompt")).toBe(false);
    s = noteVisit(s, "2026-11-12");
    expect(s.days).toBe(SUGGEST_AFTER_DAYS);
    expect(shouldSuggest(s, "prompt")).toBe(true);
    expect(shouldSuggest(s, "ios-steps")).toBe(true);
  });
  it("never where installing isn't possible, and never again once answered", () => {
    const s = { days: 9, lastDay: "2026-11-12", done: false };
    expect(shouldSuggest(s, "none")).toBe(false);
    const a = answered(s);
    expect(shouldSuggest(a, "prompt")).toBe(false);
    expect(shouldSuggest(noteVisit(a, "2026-11-30"), "prompt")).toBe(false);
  });
  it("reads what it stored, and starts over from anything damaged", () => {
    const s = noteVisit(NEW_SUGGEST, "2026-11-12");
    expect(readSuggest(JSON.stringify(s))).toEqual(s);
    expect(readSuggest(null)).toEqual(NEW_SUGGEST);
    expect(readSuggest("{not json")).toEqual(NEW_SUGGEST);
    expect(readSuggest(JSON.stringify({ days: -3, lastDay: 5, done: "yes" }))).toEqual(NEW_SUGGEST);
  });
  it("days are local calendar days", () => {
    expect(dayOf(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("[audit 1 LOW] a page open inside another app on an iPhone or iPad", () => {
  const gmailView = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
  const instagram = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0.0";
  const googleApp = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/340.0.0 Mobile/15E148 Safari/604.1";
  it("is told to open the page in Safari first, not the Home Screen steps it can't follow there", () => {
    for (const ua of [gmailView, instagram, googleApp]) expect(installWay(facts(ua, { touch: 5 })), ua).toBe("ios-open-in-browser");
    expect(installSteps("ios-open-in-browser").join(" ")).toMatch(/inside another app[^]*Open in Safari[^]*Add to Home Screen/);
  });
  it("real browsers on iOS keep the Home Screen steps; inside the installed app, nothing", () => {
    expect(installWay(facts(UA.iphone, { touch: 5 }))).toBe("ios-steps");
    expect(installWay(facts(UA.iphoneChrome, { touch: 5 }))).toBe("ios-steps");
    expect(installWay(facts(gmailView, { touch: 5, standalone: true }))).toBe("none");
  });
});

describe("[hands-on re-check 2026-11-12] every click shows something", () => {
  it("an iPhone's steps come first even when the browser announced a prompt (Chrome with an iPhone's identity)", () => {
    expect(installWay(facts(UA.iphone, { touch: 5, prompt: true }))).toBe("ios-steps");
    const gmail = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 GoogleGmail/6.0.240512";
    expect(installWay(facts(gmail, { touch: 5, prompt: true }))).toBe("ios-open-in-browser");
  });
  it("a prompt that couldn't open falls back to the browser's own menu, in plain words", () => {
    expect(installSteps("menu-steps").join(" ")).toMatch(/didn't open its install window[^]*Install Alembic/);
  });
});

describe("[blind read 2] why nothing is offered", () => {
  it("Firefox or old Safari on a computer can't install apps; a Chromium browser may have it installed already", () => {
    expect(whyNoInstall({ userAgent: UA.firefoxMac, standalone: false })).toBe("cannot");
    expect(whyNoInstall({ userAgent: UA.safariMac16, standalone: false })).toBe("cannot");
    expect(whyNoInstall({ userAgent: UA.chromeMac, standalone: false })).toBe("maybe-installed");
    expect(whyNoInstall({ userAgent: UA.edgeWin, standalone: false })).toBe("maybe-installed");
    expect(whyNoInstall({ userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0", standalone: false })).toBe("maybe-installed");
    expect(whyNoInstall({ userAgent: UA.chromeMac, standalone: true })).toBe("app");
  });
});
