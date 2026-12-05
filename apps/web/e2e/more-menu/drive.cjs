const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("http://127.0.0.1:" + (process.env.PORT || 8782) + "/index.html");
  await page.waitForSelector("[data-testid=studio-more] summary");
  const out = {};
  for (const round of [1, 2]) {
    await page.click("[data-testid=studio-more] > summary");
    out[`open${round}`] = await page.$eval("[data-testid=studio-more]", (d) => d.open);
    // A real click on the icon (the target React swaps out while handling it).
    await page.click("[data-testid=studio-more] button[aria-label*=theme] svg");
    out[`closedAfterTheme${round}`] = !(await page.$eval("[data-testid=studio-more]", (d) => d.open));
    out[`theme${round}`] = await page.evaluate(() => document.documentElement.dataset.theme);
    if (!out[`closedAfterTheme${round}`]) break;
  }
  out.errors = errors;
  console.log(JSON.stringify(out));
  await browser.close();
  const ok = out.open1 && out.closedAfterTheme1 && out.closedAfterTheme2 && out.theme1 === "dark" && out.theme2 === "light" && !errors.length;
  console.log(ok ? "PASS" : "FAIL");
  process.exit(ok ? 0 : 1);
})();
