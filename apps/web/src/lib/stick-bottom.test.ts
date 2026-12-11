import { describe, expect, it } from "vitest";
import { followBottom, nearBottom, toBottom } from "./stick-bottom";

const box = (scrollHeight: number, clientHeight = 400, scrollTop = 0) => ({ scrollTop, scrollHeight, clientHeight });

describe("§22.6 #6: a conversation opens at its newest line and follows it while the person is there", () => {
  it("[AS.P13e1] [AS.P13] goes to the end at once, then again on each change while following; not once the person scrolled up", () => {
    const el = { scrollTop: 0, scrollHeight: 3000, clientHeight: 400 };
    let fire = () => {};
    let stopped = false;
    let follow = true;
    const stop = followBottom(el, () => follow, (_el, on) => { fire = on; return () => { stopped = true; }; });
    expect(el.scrollTop).toBe(3000); // the old reopen showed the top (scrollTop 0)
    el.scrollHeight = 3600; fire(); // a reply's rendered text grew the thread
    expect(el.scrollTop).toBe(3600);
    follow = false; el.scrollTop = 1000; el.scrollHeight = 4000; fire(); // they scrolled up to read: left there
    expect(el.scrollTop).toBe(1000);
    stop();
    expect(stopped).toBe(true);
  });
  it("[AS.P13e2] [AS.P13] near the end counts as at the end", () => {
    expect(nearBottom(box(1000, 400, 560))).toBe(true);
    expect(nearBottom(box(1000, 400, 400))).toBe(false);
    const b = box(900); toBottom(b); expect(b.scrollTop).toBe(900);
  });
});
