// Visual QA: drives the app through its modes and saves screenshots.
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
const out = process.argv[2] ?? "/tmp/archboard-shots";
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 960 } });
const page = await browser.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
const base = "http://127.0.0.1:5317/";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = async (sel, text) => {
  const ok = await page.evaluate((sel, text) => { const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(text)); if (el) { el.click(); return true; } return false; }, sel, text);
  if (!ok) { console.log("errors:", errors.slice(0, 5)); throw new Error(`no ${sel} "${text}"`); }
};
await page.goto(base, { waitUntil: "networkidle0" });
await page.evaluate(() => localStorage.clear());
await page.goto(base, { waitUntil: "networkidle0" });
const tpl = process.env.TEMPLATE;
if (tpl) { await clickText("button", "Templates"); await wait(100); await clickText(".menu-item", tpl); await wait(800); }
await page.screenshot({ path: `${out}/1-design.png` });
await page.click(".react-flow__node:nth-of-type(3)"); await wait(300);
await page.screenshot({ path: `${out}/2-inspect.png` });
await page.keyboard.press("Escape");
await clickText(".mode-tab", "Simulate"); await wait(300);
await page.screenshot({ path: `${out}/3-sim-empty.png` });
await clickText(".dock button", "Run simulation"); await wait(4200);
await page.screenshot({ path: `${out}/4-sim-run.png` });
await clickText(".tab", "Checks"); await wait(200);
await page.screenshot({ path: `${out}/5-advisor.png` });
await clickText(".mode-tab", "Deploy"); await wait(800);
await clickText(".dock button", "Deploy to emulator");
for (let i = 0; i < 60; i++) { await wait(500); if (await page.evaluate(() => !!document.querySelector(".deploy-summary"))) break; }
await page.screenshot({ path: `${out}/6-deployed.png` });
await clickText(".dock button", "Live trace");
for (let i = 0; i < 60; i++) { await wait(500); if (await page.evaluate(() => document.querySelector(".deploy-summary")?.textContent.startsWith("Live trace"))) break; }
await page.screenshot({ path: `${out}/7-traced.png` });
await clickText(".dock button", "Tear down");
for (let i = 0; i < 120; i++) { await wait(500); if (await page.evaluate(() => /Removed|Teardown left/.test(document.querySelector(".deploy-summary")?.textContent ?? ""))) break; }
console.log("summary:", await page.evaluate(() => document.querySelector(".deploy-summary")?.textContent));
console.log("errors:", errors.length ? errors.slice(0, 5) : "none");
await browser.close();
