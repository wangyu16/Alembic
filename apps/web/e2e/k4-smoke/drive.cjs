const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("http://127.0.0.1:" + (process.env.PORT || 8781) + "/index.html");
  await page.waitForFunction(() => window.k4 && window.k4.editor);
  const ready = await page.evaluate(() => window.k4.editor.ready.then((r) => r.engine));
  const out = { engine: ready, hasApplyEdits: await page.evaluate(() => window.k4.hasApplyEdits) };
  // Preview shows the course include through hooks.fetchInclude.
  await page.waitForTimeout(2500);
  const frames = page.frames().map((f) => f.url());
  let included = false;
  for (const f of page.frames()) { try { if ((await f.content()).includes("Included <strong>paragraph</strong>")) included = true; } catch {} }
  out.includeShown = included; out.frames = frames.length;
  // Typing: a change event, kept text.
  await page.evaluate(() => { const e = window.k4.editor; e.setText(e.getText().replace("First paragraph.", "First paragraph, edited.")); });
  out.changes = await page.evaluate(() => window.k4.changes.length);
  // A remote change to another block: one edit, undo history kept.
  const before = await page.evaluate(() => window.k4.editor.getText());
  const remote = before.replace("Last paragraph.", "Last paragraph, by a co-author.");
  out.applyVia = await page.evaluate((t) => window.k4.applyRemote(t), remote);
  out.afterRemote = await page.evaluate(() => window.k4.editor.getText().includes("by a co-author") && window.k4.editor.getText().includes("edited"));
  out.undoWorks = await page.evaluate(() => { const e = window.k4.editor; e.undo(); return !e.getText().includes("by a co-author"); });
  await page.evaluate(() => window.k4.editor.redo());
  // Save (Cmd+S path) → hooks.save → device + sync now.
  const save = await page.evaluate(() => window.k4.editor.save());
  out.save = save; out.sent = await page.evaluate(() => window.k4.sent.length);
  out.uid = await page.evaluate(() => window.k4.editor.ensureUid());
  // FC-19 2.7.0 with Alembic's hooks: save words (D-131), reveal (D-134), the folded header (D-130).
  const look = () => page.evaluate(() => {
    const roots = [document];
    for (let k = 0; k < roots.length; k++) for (const el of roots[k].querySelectorAll("*")) if (el.shadowRoot) roots.push(el.shadowRoot);
    const q = (sel) => roots.map((r) => r.querySelector(sel)).find(Boolean);
    const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
    const ed = q(".orz-editor");
    const scroller = q(".cm-scroller");
    return {
      status: (q(".orz-editor__status-text")?.firstChild?.data ?? q(".orz-editor__status")?.textContent ?? "").trim(),
      tone: ed?.getAttribute("data-save-tone"),
      saveButton: all("button").map((b) => (b.textContent || "").trim()).find((t) => /^Save/.test(t)) ?? null,
      fold: q("[data-orz-header-fold]")?.getAttribute("data-orz-header-fold") ?? null,
      nymlLineShown: all(".cm-line").some((l) => (l.textContent || "").startsWith("{{nyml")),
      scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
      headingDrawnAtTop: (() => {
        if (!scroller) return null;
        const top = scroller.getBoundingClientRect().top;
        const line = all(".cm-line").find((l) => (l.textContent || "").startsWith("## Relating"));
        return line ? Math.round(line.getBoundingClientRect().top - top) : null;
      })(),
    };
  });
  await page.waitForTimeout(400);
  out.afterSave = await look();
  await page.evaluate(() => { const e = window.k4.editor; e.setText(e.getText().replace("The end.", "The end, again.")); });
  await page.waitForTimeout(100);
  out.afterTyping = await look(); // kept on the device, routine wait
  await page.evaluate(() => window.k4.setOffline(true));
  out.offline = await look();
  await page.evaluate(() => window.k4.setOffline(false));
  const saving = page.evaluate(() => window.k4.syncNow());
  await page.waitForTimeout(100);
  out.saving = await look();
  await saving;
  await page.evaluate(() => window.k4.editor.markSaved());
  await page.waitForTimeout(100);
  out.saved = await look();
  // Go to… a section: the range Alembic computes, then reveal + focus.
  out.range = await page.evaluate(() => window.k4.sectionRange("Relating ΔH to ΔU"));
  out.revealed = await page.evaluate((r) => { const e = window.k4.editor; const x = e.reveal(r); e.focus(); return x; }, out.range);
  await page.waitForTimeout(600);
  out.afterReveal = await look();
  out.caret = await page.evaluate(() => window.k4.editor.getSelection());
  out.revealByHeading = await page.evaluate(() => window.k4.editor.reveal({ heading: "Nowhere at all" }));
  out.errors = errors;
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
