import { describe, expect, it } from "vitest";
import { isPushEndpoint, knownTimeZone, parsePushDevice } from "./web-push";

const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "B".repeat(87), auth: "a".repeat(22), timeZone: "America/Chicago" };

describe("a push device from the settings switch", () => {
  it("takes a browser subscription and its time zone", () => {
    expect(parsePushDevice(good)).toEqual(good);
  });
  it("an unknown time zone counts as UTC", () => {
    expect(parsePushDevice({ ...good, timeZone: "Mars/Olympus" })!.timeZone).toBe("UTC");
    expect(parsePushDevice({ ...good, timeZone: "x; drop" })!.timeZone).toBe("UTC");
    expect(knownTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
  });
  it("refuses anything that isn't one", () => {
    for (const bad of [null, "x", {}, { ...good, endpoint: "http://insecure.example/x" }, { ...good, endpoint: "javascript:alert(1)" },
      { ...good, endpoint: `https://x.example/${"a".repeat(1000)}` }, { ...good, p256dh: "short" }, { ...good, auth: "has space in it!!" }]) {
      expect(parsePushDevice(bad)).toBeNull();
    }
    expect(isPushEndpoint("https://a.example/ b")).toBe(false);
  });
});
