// Door F, the installed app (docs/specs/v3/offline-v3.md "The installed app"): a browser check in real Chrome.
// Not part of CI (needs Chrome and a running build). Run against a production build (`next start`):
//   BASE=http://localhost:3998 lockf /tmp/orz-heavy.lock node apps/web/e2e/door-f-app/check.mjs
// It checks, with a fresh browser profile:
//   I0  Chrome reports no installability errors for the manifest;
//   O1  a COLD launch with no network (the browser restarted offline, the helper not running) of the app's start page
//       lands on the offline home: the courses kept on this device, with what waits to be sent;
//   O3  a kept page opens in the editor offline, and typing is kept on this device for its owner;
//   S1  signing out with no connection keeps the unsent changes for their owner, clears the courses, and says so;
//   S3  a second window, open on a page when the first signs out, stops keeping at once and then shows signed out;
//   S4  copies of pages already in their course don't outlive sign-out; S5 courses without a sign-in offer Sign out;
//   U2  "A new version is ready" waits while typing, then shows; Reload reloads.
// The kept courses are seeded straight into the browser's database (the same records the studio writes), so it needs
// no account. On the testing site, the same steps by hand: open a course online, close the app, airplane mode, open it.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(process.env.ORZ_PLAYWRIGHT_FROM ?? new URL("../../../../../orz-paged/package.json", import.meta.url)) // Playwright from the sibling orz-paged checkout (orz-family layout);
const { chromium } = require("playwright-core");
const BASE = process.env.BASE ?? "http://localhost:3998";
const SHOTS = "/tmp/door-f-app";
mkdirSync(SHOTS, { recursive: true });
const U = "user-door-f";
const results = [];
const ok = (id, pass, detail = "") => { results.push({ id, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"} ${id}${detail ? ` — ${detail}` : ""}`); };

const profile = mkdtempSync(join(tmpdir(), "doorf-"));
const session = Buffer.from(JSON.stringify({ access_token: "x", user: { id: U } })).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const host = new URL(BASE).hostname;
const seed = async (pg) => {
  // Two courses kept for U (as the studio keeps them), one change of U's waiting to be sent, and one copy of a page
  // already in its course (it must not outlive sign-out, audit 1 F2).
  await pg.evaluate(async (U) => {
    const open = (name, stores) => new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => stores(r.result); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const put = (db, store, v) => new Promise((res, rej) => { const t = db.transaction(store, "readwrite"); t.objectStore(store).put(v); t.oncomplete = res; t.onerror = () => rej(t.error); });
    const now = Date.now();
    const course = (packageId, title, pages, openedAt) => ({ packageId, userId: U, title, openedAt, savedAt: now, head: "h", keep: false, instructor: false, mayPrivate: false, outline: null, pages, pictures: { kept: false, paths: {}, bytes: 0 } });
    const page = (text) => ({ blob: "b", version: "v-" + text.length, text, private: false });
    const off = await open("alembic-offline", (db) => { db.createObjectStore("courses", { keyPath: "packageId" }); db.createObjectStore("settings", { keyPath: "id" }); });
    await put(off, "courses", course("pkg-chem", "General Chemistry", { "study-guide/gases.md": page("# Gases\n\nPressure and volume.\n") }, now));
    await put(off, "courses", course("pkg-bio", "Cell Biology", { "notes.md": page("# Notes\n") }, now - 1000));
    await put(off, "settings", { id: "settings", allowance: 100 * 1024 * 1024, declinedAt: null, userId: U });
    const dev = await open("alembic-device", (db) => { db.createObjectStore("drafts", { keyPath: "key" }); });
    await put(dev, "drafts", { key: "pkg-bio:notes.md", text: "# Notes\n\nWritten on the train.\n", baseVersion: "v-8", savedAt: now, private: false, synced: false, sentId: "sync-tried-offline", userId: U }); // a send was tried (realistic, audit 2)
    await put(dev, "drafts", { key: "pkg-chem:old.md", text: "# A whole page already in the course\n", baseVersion: "v-1", savedAt: now, private: false, synced: true, sentId: "sync-landed", userId: U }); // landed copies carry their sentId
  }, U);
};
const readAll = (pg) => pg.evaluate(async () => {
  const read = (name, store) => new Promise((res) => { const r = indexedDB.open(name, 1); r.onsuccess = () => { try { const g = r.result.transaction(store).objectStore(store).getAll(); g.onsuccess = () => res(g.result); } catch { res([]); } }; r.onerror = () => res([]); });
  return { h1: document.querySelector("h1")?.textContent, courses: (await read("alembic-offline", "courses")).length, drafts: await read("alembic-device", "drafts"), cookie: /sb-[^=]+-auth-token/.test(document.cookie) };
});
const launch = (o = {}) => chromium.launchPersistentContext(profile, { channel: "chrome", headless: true, viewport: { width: 1280, height: 860 }, ...o });

try {
  /* ---------- Online: installability, the helper keeps the offline page, a course is kept ---------- */
  let ctx = await launch();
  await ctx.addCookies([{ name: "sb-doorf-auth-token", value: `base64-${session}`, domain: host, path: "/", expires: Math.floor(Date.now() / 1000) + 86400 }]); // a sign-in cookie outlives a restart
  let page = await ctx.newPage();
  // A plain page of the site (the offline page, online, would ask the course who is signed in and tidy up meanwhile).
  await page.goto(`${BASE}/`, { waitUntil: "load" });
  const cdp = await ctx.newCDPSession(page);
  const inst = await cdp.send("Page.getInstallabilityErrors");
  const man = await cdp.send("Page.getAppManifest");
  ok("I0 installable", inst.installabilityErrors.length === 0 && man.errors.length === 0, JSON.stringify({ installability: inst.installabilityErrors, manifest: man.errors }));

  // What a workspace page does (app-helpers.tsx / offline-line.tsx): register the helper and ask it to keep the offline page.
  const kept = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.register("/push-sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    const active = reg.active ?? (await navigator.serviceWorker.ready).active;
    return await new Promise((resolve) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => resolve({ ok: false, timeout: true }), 120000);
      ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
      active.postMessage({ type: "offline-keep" }, [ch.port2]);
    });
  });
  ok("helper keeps the offline page", kept.ok === true, JSON.stringify(kept).slice(0, 120));

  await seed(page);
  await ctx.close();

  /* ---------- Cold launch with no network ---------- */
  ctx = await launch({ offline: true });
  page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`${BASE}/workspace`, { waitUntil: "load" }).catch((e) => console.log("goto:", e.message));
  await page.waitForSelector('[data-testid="offline-home"]', { timeout: 20000 }).catch(() => null);
  const home = await page.evaluate(() => ({ url: location.pathname + location.search, h1: document.querySelector("h1")?.textContent, line: document.querySelector('[data-testid="offline-home-line"]')?.textContent, text: document.body.innerText }));
  await page.screenshot({ path: `${SHOTS}/cold-home-desk.png` });
  ok("O1 cold offline launch lands on the offline home", home.url.startsWith("/offline") && home.h1 === "You're offline" && /General Chemistry/.test(home.text) && /Cell Biology/.test(home.text), `${home.url} in ${Date.now() - t0} ms; "${home.h1}"`);
  ok("O2 says what waits to be sent, plainly", /1 change waiting/.test(home.text) && /1 change is waiting on this device to go to your courses/.test(home.line ?? ""), home.line ?? "");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/cold-home-phone.png` });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  ok("O2 the offline home fits a phone", !overflow);
  await page.setViewportSize({ width: 1280, height: 860 });

  // "Courses" from inside a course goes back to the list (hands-on check 2026-11-12).
  await page.getByRole("button", { name: /General Chemistry/ }).click();
  await page.waitForFunction(() => /General Chemistry/.test(document.querySelector("h1")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => null);
  await page.getByRole("button", { name: "Courses", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "You're offline", null, { timeout: 5000 }).catch(() => null);
  const back = await page.evaluate(() => ({ h1: document.querySelector("h1")?.textContent, both: /General Chemistry/.test(document.body.innerText) && /Cell Biology/.test(document.body.innerText), url: location.search }));
  ok("O5 'Courses' shows the list of kept courses", back.h1 === "You're offline" && back.both, JSON.stringify(back));

  // A kept page in the editor, offline.
  await page.getByRole("button", { name: /General Chemistry/ }).click();
  await page.getByRole("button", { name: /gases/ }).first().click();
  const editor = await page.waitForSelector(".cm-content", { timeout: 30000 }).catch(() => null);
  ok("O3 a kept page opens in the editor offline", Boolean(editor));
  if (editor) {
    await page.click(".cm-content");
    await page.keyboard.press("End");
    await page.keyboard.type(" Kept offline.");
    await page.waitForTimeout(2500);
    const draft = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("alembic-device", 1); r.onsuccess = () => { const g = r.result.transaction("drafts").objectStore("drafts").get("pkg-chem:study-guide/gases.md"); g.onsuccess = () => res(g.result ?? null); }; r.onerror = () => res(null); }));
    ok("O3 typing is kept on this device for its owner", Boolean(draft && /Kept offline\./.test(draft.text) && draft.userId === "user-door-f" && draft.synced === false), draft ? `userId=${draft.userId} synced=${draft.synced}` : "no record");
    const words = await page.evaluate(() => document.body.innerText);
    ok("O4 clear words offline", /Offline/.test(words) && !/sync|IndexedDB|service worker|cache/i.test(words.replace(/Offline: kept on this device/g, "")), (words.match(/Offline[^\n]*/) ?? [""])[0]);
    await page.screenshot({ path: `${SHOTS}/cold-editor.png` });
  }

  /* ---------- Signing out with no connection, from another window (audit 1 F1) ---------- */
  // Window 1 (`page`) still has the kept page open in the editor. Window 2 signs out.
  const w2 = await ctx.newPage();
  await w2.goto(`${BASE}/offline`, { waitUntil: "load" });
  await w2.waitForSelector('[data-testid="offline-home"]', { timeout: 20000 }).catch(() => null);
  const signOut = async () => { await w2.click('[data-testid="offline-more"] summary'); await w2.click('[data-testid="offline-signout"]'); };
  await signOut();
  const warned = await w2.waitForSelector('[data-testid="signout-unsent"]', { timeout: 15000 }).catch(() => null);
  ok("S1 offline sign-out says changes stay on this device", Boolean(warned));
  if (warned) {
    ok("S1 the question is plain and counts the changes", /^2 changes haven't reached their course yet\. They stay on this device for you\. Sign out\?/.test((await w2.textContent('[data-testid="signout-unsent"]')) ?? ""));
    await w2.click('[data-testid="signout-confirm"]');
    await w2.waitForFunction(() => /signed out/i.test(document.querySelector("h1")?.textContent ?? ""), null, { timeout: 15000 }).catch(() => null);

    // Window 1, at once: its editor stops keeping; the next person's typing is not kept as the owner's.
    await page.bringToFront();
    const line = await page.waitForSelector('[data-testid="editor-signed-out"]', { timeout: 2000 }).catch(() => null);
    if (await page.$(".cm-content")) {
      await page.click(".cm-content").catch(() => {});
      await page.keyboard.press("End").catch(() => {});
      await page.keyboard.type(" TYPED BY THE NEXT PERSON.").catch(() => {});
    }
    await page.waitForTimeout(2000);
    const w1 = await readAll(page);
    const gases = w1.drafts.find((d) => d.key === "pkg-chem:study-guide/gases.md");
    ok("S3 another window stops keeping at once: the next person's typing is not kept as the owner's", Boolean(line) && Boolean(gases) && !/NEXT PERSON/.test(gases.text) && /Kept offline\./.test(gases.text), `signed-out line: ${Boolean(line)}; kept: ${gases ? JSON.stringify(gases.text.slice(-40)) : "none"}`);
    await page.waitForFunction(() => /signed out/i.test(document.querySelector("h1")?.textContent ?? ""), null, { timeout: 15000 }).catch(() => null);
    await page.screenshot({ path: `${SHOTS}/window1-after-signout.png` });
    ok("S3 the other window then shows the signed-out state", /signed out/i.test((await page.evaluate(() => document.querySelector("h1")?.textContent)) ?? ""));

    // Signed out, the menu offers only signing in (and the device line), not a course's greyed actions.
    await w2.click('[data-testid="offline-more"] summary');
    const menu = await w2.evaluate(() => ({ text: document.querySelector('[data-testid="offline-more"] .panel')?.textContent ?? "", signin: Boolean(document.querySelector('[data-testid="offline-signin"]')) }));
    ok("S6 the signed-out menu shows only what makes sense signed out", menu.signin && !/Publish|Needs you|Assistant/.test(menu.text), menu.text.slice(0, 120));
    await w2.keyboard.press("Escape");
    const after = await readAll(w2);
    const unsent = after.drafts.filter((d) => d.synced === false).map((d) => d.userId);
    await w2.screenshot({ path: `${SHOTS}/signed-out-offline.png` });
    ok("S1 signed out offline: courses cleared, sign-in gone, unsent changes kept for their owner", after.courses === 0 && !after.cookie && unsent.length === 2 && unsent.every((u) => u === U), JSON.stringify({ ...after, drafts: unsent }));
    ok("S4 copies of pages already in their course are gone (audit 1 F2)", !after.drafts.some((d) => d.key === "pkg-chem:old.md"), after.drafts.map((d) => d.key).join(", "));

    // Courses kept but no stored sign-in and no sign-out under way (the sign-in went some other way): Sign out is offered.
    await w2.evaluate(() => localStorage.removeItem("alembic.offline.signedOut"));
    await seed(w2);
    await w2.goto(`${BASE}/offline`, { waitUntil: "load" });
    await w2.waitForSelector('[data-testid="offline-home"]', { timeout: 20000 }).catch(() => null);
    await w2.click('[data-testid="offline-more"] summary');
    const offered = await w2.evaluate(() => ({ chem: document.body.innerText.includes("General Chemistry"), signOut: Boolean(document.querySelector('[data-testid="offline-signout"]')) }));
    ok("S5 courses kept without a stored sign-in still offer Sign out (audit 1 F5)", offered.chem && offered.signOut, JSON.stringify(offered));
  }
  await ctx.close();

  /* ---------- The update notice (online; the site's version answered as a newer one) ---------- */
  const b = await chromium.launch({ channel: "chrome", headless: true });
  const c2 = await b.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  await c2.route("**/api/app-version", (r) => r.fulfill({ json: { build: "a-newer-build" }, headers: { "cache-control": "no-store" } }));
  const p2 = await c2.newPage();
  await p2.goto(`${BASE}/offline`, { waitUntil: "load" });
  await p2.evaluate(() => { const t = document.createElement("textarea"); t.id = "typing"; document.body.prepend(t); });
  await p2.focus("#typing");
  const until = Date.now() + 22000; // past the first check (15 s), typing all along
  while (Date.now() < until) { await p2.keyboard.type("ab"); await p2.waitForTimeout(400); }
  const duringTyping = await p2.$('[data-testid="update-notice"]');
  ok("U2 no notice while typing", !duringTyping);
  const shown = await p2.waitForSelector('[data-testid="update-notice"]', { timeout: 12000 }).catch(() => null);
  const focusKept = await p2.evaluate(() => document.activeElement?.id);
  ok("U2 the notice shows once typing pauses, and leaves the keyboard where it was", Boolean(shown) && focusKept === "typing", `focus on #${focusKept}`);
  await p2.screenshot({ path: `${SHOTS}/update-notice-phone.png` });
  if (shown) {
    // Offline, Reload waits for the connection and says so (audit 1 LOW).
    await c2.setOffline(true);
    await p2.waitForTimeout(300);
    const off = await p2.evaluate(() => { const b = document.querySelector('[data-testid="update-reload"]'); return { disabled: b?.disabled, text: b?.textContent }; });
    ok("U4 offline, Reload waits for the connection", off.disabled === true && /back online/.test(off.text ?? ""), JSON.stringify(off));
    await c2.setOffline(false);
    await p2.waitForTimeout(300);
    const nav = p2.waitForEvent("framenavigated", { timeout: 15000 }).then(() => true, () => false);
    await p2.click('[data-testid="update-reload"]');
    ok("U3 Reload reloads", await nav);
  }
  /* ---------- Online sign-out whose post can't get through (audit 2 M3) ---------- */
  const c3 = await b.newContext({ serviceWorkers: "block" });
  await c3.addCookies([{ name: "sb-doorf-auth-token", value: `base64-${session}`, domain: host, path: "/", expires: Math.floor(Date.now() / 1000) + 86400 }]);
  await c3.route("**/auth/signout", (r) => r.abort("internetdisconnected"));
  const p3 = await c3.newPage();
  await p3.goto(`${BASE}/offline`, { waitUntil: "load" });
  await p3.waitForSelector('[data-testid="offline-home"]', { timeout: 20000 }).catch(() => null);
  // A change kept here from an earlier session (its send tried: it carries a sentId).
  await p3.evaluate((U) => new Promise((res) => { const r = indexedDB.open("alembic-device", 1); r.onupgradeneeded = () => r.result.createObjectStore("drafts", { keyPath: "key" }); r.onsuccess = () => { const t = r.result.transaction("drafts", "readwrite"); t.objectStore("drafts").put({ key: "pkg-chem:study-guide/gases.md", text: "# Gases\n\nfrom yesterday\n", baseVersion: "v-1", savedAt: Date.now(), private: false, synced: false, sentId: "sync-yesterday", userId: U }); t.oncomplete = res; }; }), U);
  await p3.click('[data-testid="offline-more"] summary');
  await p3.click('[data-testid="offline-signout"]');
  // Online too, the one question comes first (hands-on re-check), never the browser's "Leave site?".
  const asked = await p3.waitForSelector('[data-testid="signout-unsent"]', { timeout: 20000 }).catch(() => null);
  ok("S8 online, the same question asks first, counted from the device's store", Boolean(asked) && /^1 change hasn't reached the course yet/.test((await asked?.textContent()) ?? ""));
  if (asked) await p3.click('[data-testid="signout-confirm"]');
  await p3.waitForFunction(() => /signed out/i.test(document.querySelector("h1")?.textContent ?? ""), null, { timeout: 20000 }).catch(() => null);
  const s7 = await p3.evaluate(() => ({ h1: document.querySelector("h1")?.textContent, cookie: /sb-[^=]+-auth-token/.test(document.cookie), url: location.pathname }));
  ok("S7 online sign-out whose post fails signs out on this device instead", s7.url === "/offline" && !s7.cookie && /signed out/i.test(s7.h1 ?? ""), JSON.stringify(s7));
  await b.close();
} finally {
  rmSync(profile, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${SHOTS}`);
process.exit(failed.length ? 1 : 0);
