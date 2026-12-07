// Records the README demo: CHROME=/path/to/chrome node scripts/demo.mjs [out.mp4]
// Needs `npm run dev` and `npm run emulator` running, and ffmpeg on PATH. Frames are captured as screenshots at a
// fixed rate and encoded with ffmpeg, so the video plays at real speed regardless of machine load.
import puppeteer from "puppeteer-core";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

const OUT = process.argv[2] ?? "docs/demo.mp4";
const FRAMES = "/tmp/archboard-demo";
const FPS = 12;
rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const browser = await puppeteer.launch({ executablePath: process.env.CHROME, headless: "shell", args: ["--no-sandbox", "--hide-scrollbars"], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
const base = "http://127.0.0.1:5317/";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
let recording = true;
const caption = { text: "" };
async function setCaption(text) {
  caption.text = text;
  await page.evaluate((t) => {
    let el = document.getElementById("demo-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-caption";
      Object.assign(el.style, { position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: 99999,
        background: "rgba(20,22,26,.88)", color: "#fff", font: "600 20px system-ui, sans-serif", padding: "12px 22px",
        borderRadius: "10px", boxShadow: "0 6px 24px rgba(0,0,0,.25)", pointerEvents: "none", maxWidth: "80vw", textAlign: "center" });
      document.body.appendChild(el);
    }
    el.textContent = t;
    el.style.display = t ? "block" : "none";
  }, text);
}
async function recorder() {
  while (recording) {
    const t0 = Date.now();
    await page.screenshot({ path: `${FRAMES}/f${String(n++).padStart(5, "0")}.jpg`, type: "jpeg", quality: 82 }).catch(() => n--);
    await wait(Math.max(0, 1000 / FPS - (Date.now() - t0)));
  }
}
const clickText = async (sel, text) => {
  const ok = await page.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(text));
    if (el) { el.scrollIntoView({ block: "center" }); el.click(); return true; }
    return false;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} "${text}"`);
};
const waitFor = async (fn, ms = 60_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await page.evaluate(fn)) return true; await wait(300); }
  return false;
};

await page.goto(base, { waitUntil: "networkidle0" });
await page.evaluate(() => localStorage.clear());
await page.goto(base, { waitUntil: "networkidle0" });
const rec = recorder();

await setCaption("Archboard: draw an AWS architecture, break it, fix it, then run it for real");
await wait(3000);
await setCaption("Start from a template: an e-commerce backend with 25 services");
await clickText("button", "Templates"); await wait(700);
await clickText(".menu-item", "E-commerce backend"); await wait(2500);
await setCaption("Every service has real quotas, capacity and prices: click one to inspect it");
await page.click(".react-flow__node:nth-of-type(3)"); await wait(3000);
await page.keyboard.press("Escape"); await wait(500);

await setCaption("Simulate a traffic spike and see what breaks first");
await clickText(".mode-tab", "Simulate"); await wait(1500);
await clickText(".dock button", "Run simulation"); await wait(6500);
await setCaption("Throughput, throttling, backlog and cost per service, with the bottleneck named");
await wait(1500);
if (process.env.HERO) { await setCaption(""); await page.screenshot({ path: process.env.HERO }); await setCaption("Throughput, throttling, backlog and cost per service, with the bottleneck named"); }
await wait(2000);
const log = async (label) => console.log(label, "|", await page.evaluate(() => (document.querySelector(".deploy-summary")?.textContent ?? document.querySelector(".sim-summary, .dock")?.textContent ?? "").slice(0, 160)));
await log("after simulation");

await setCaption("The Advisor turns findings into one-click fixes");
await clickText(".tab", "Advisor"); await wait(3000);
await page.evaluate(() => { const b = document.querySelector(".finding-actions .btn-outline"); b?.scrollIntoView({ block: "center" }); b?.click(); });
await setCaption("Apply a fix and the design changes; re-run to confirm"); await wait(3500);

await setCaption("Deploy the whole design to the local AWS Emulator: real APIs, real Lambda code");
await clickText(".mode-tab", "Deploy"); await wait(1500);
await clickText(".dock button", "Deploy to emulator");
await waitFor(() => !!document.querySelector(".deploy-summary"), 120_000); await wait(2000);
await log("after deploy");
await setCaption("A live trace sends a probe through every hop");
await clickText(".dock button", "Live trace");
await waitFor(() => document.querySelector(".deploy-summary")?.textContent.startsWith("Live trace"), 120_000); await wait(3000);
await log("after trace");
await setCaption("Teardown removes everything it created and checks nothing is left");
await clickText(".dock button", "Tear down");
await waitFor(() => /Removed|Teardown left/.test(document.querySelector(".deploy-summary")?.textContent ?? ""), 180_000); await wait(2500);
await log("after teardown");
await setCaption("github.com/Robobc/archboard");
await wait(3000);

recording = false;
await rec;
await browser.close();
await new Promise((ok, fail) => spawn("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", `${FRAMES}/f%05d.jpg`,
  "-vf", "scale=1280:-2,format=yuv420p", "-c:v", "libx264", "-crf", "26", "-preset", "slow", "-movflags", "+faststart", OUT], { stdio: "inherit" })
  .on("exit", (c) => (c ? fail(new Error(`ffmpeg ${c}`)) : ok())));
console.log(`${OUT}: ${n} frames, ${(n / FPS).toFixed(1)} s`);
