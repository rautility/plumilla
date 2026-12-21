// Every promise Plumilla makes, checked in a real Chrome. npm install, then: npm test
// Files on disk are real file handles, from the browser's private file system instead of the picker.
import http from "node:http";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { chrome } from "./chrome.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", webmanifest: "application/manifest+json" };
const server = http.createServer(async (req, res) => {
  const name = new URL(req.url, "http://x").pathname.slice(1) || "index.html";
  try {
    const body = await readFile(path.join(ROOT, path.normalize("/" + name)));
    res.writeHead(200, { "content-type": TYPES[name.split(".").pop()] || "text/plain", "cache-control": "no-store" }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const URL_ = process.argv[2] || `http://localhost:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });

async function open(context, { width = 1280, height = 800, before, dark = false } = {}) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }]);
  if (before) await page.evaluateOnNewDocument(before);
  await page.goto(URL_, { waitUntil: "load" });
  await page.waitForSelector(".CodeMirror");
  return page;
}
const text = (page, value) => page.evaluate((v) => { const cm = document.querySelector(".CodeMirror").CodeMirror; if (v != null) cm.setValue(v); return cm.getValue(); }, value);
const status = (page) => page.$eval("#stat-save", (e) => e.textContent);
const says = (page, words) => page.waitForFunction((w) => !document.querySelector("#toast").hidden && document.querySelector("#toast").textContent.includes(w), { timeout: 8000 }, words);

const groups = {
  async "views and layout"(context) {
    for (const [width, height, dark] of [[1280, 800, false], [820, 1100, true], [375, 812, false]]) {
      const page = await open(context, { width, height, dark });
      for (const view of ["read", "write"]) {
        await page.click(`#view-seg button[data-view="${view}"]`);
        check(`${width}px: ${view} view opens`, (await page.$eval("#app", (e) => e.dataset.view)) === view);
      }
      const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, footer: document.querySelector(".status").scrollWidth - document.querySelector(".status").clientWidth, credit: document.querySelector(".status-credit").getBoundingClientRect().right <= innerWidth }));
      check(`${width}px: nothing runs off the screen`, m.over <= 0 && m.footer <= 0 && m.credit, JSON.stringify(m));
      check(`${width}px: no errors`, !page.errors.length, page.errors.join());
      await page.close();
    }
  },

  async "hostile files"(context) {
    const page = await open(context);
    await text(page, ["# Hi", '<img src=x onerror="window.ran=1">', '<iframe srcdoc="<script>parent.ran=2</script>"></iframe>', "[link](javascript:window.ran=3)", '<form action="https://example.com"><button>Send</button></form>',
      "```mermaid", "sequenceDiagram", '  participant A as Alice<img src="x" onerror="window.ran=4">$$\\text{Alice}$$', "  A->>John: Hello", "```",
      "```mermaid", "stateDiagram-v2", '  classDef xss fill:red</style></svg><div id="escaped">HACKED</div><svg><style>a:b', "  [*] --> A:::xss", "```", "$\\href{javascript:window.ran=5}{x}$"].join("\n\n").replaceAll("\n\n  ", "\n  ").replaceAll("```mermaid\n\n", "```mermaid\n").replaceAll("\n\n```\n\n", "\n```\n\n"));
    await page.waitForFunction(() => { const f = [...document.querySelectorAll(".diagram")]; return f.length === 2 && f.every((x) => !/^Drawing/.test(x.textContent)); }, { timeout: 25000 });
    await wait(500);
    const found = await page.evaluate(() => ({ ran: window.ran || 0, bad: document.querySelectorAll('#preview iframe, #preview form, #preview a[href^="javascript"], #preview [onerror], #escaped').length }));
    check("a hostile file runs no code", found.ran === 0 && found.bad === 0, JSON.stringify(found));
    await page.evaluate(() => { const d = document.createElement("div"); d.innerHTML = '<img src=x onerror="window.ran=9">'; document.body.append(d); });
    await wait(400);
    check("the page's policy stops what a sanitizer would miss", !(await page.evaluate(() => window.ran)));
    const blocked = await page.evaluate(() => fetch("https://example.com/").then(() => false, () => true));
    check("the page can't send anything out", blocked);
  },

  async "files on disk"(context) {
    const before = () => {
      const disk = () => navigator.storage.getDirectory();
      window.onDisk = async (name, value) => {
        const h = await (await disk()).getFileHandle(name, { create: true });
        if (value != null) { const w = await h.createWritable(); await w.write(value); await w.close(); }
        return (await h.getFile()).text();
      };
      window.showOpenFilePicker = async () => [await (await disk()).getFileHandle(window.pick)];
      window.showSaveFilePicker = async (o) => (await disk()).getFileHandle((window.suggested = o.suggestedName), { create: true });
    };
    let page = await open(context, { before });
    await page.evaluate(async () => { await onDisk("notes.md", "# Notes\r\n\r\nOne\r\n"); window.pick = "notes.md"; });
    await page.click("#btn-open");
    await page.waitForFunction(() => document.querySelector("#stat-save").textContent === "Saved to your disk");
    check("Open reads the file", (await text(page)) === "# Notes\n\nOne\n");
    await text(page, "# Notes\n\nTwo\n");
    await page.waitForFunction(() => document.querySelector("#stat-save").textContent.startsWith("Edited"));
    await page.click("#btn-save");
    await says(page, "Saved to notes.md");
    check("Save writes the same file and keeps its line endings", (await page.evaluate(() => onDisk("notes.md"))) === "# Notes\r\n\r\nTwo\r\n");

    await page.click("#btn-open");
    await wait(300);
    check("opening the same file again doesn't list it twice", (await page.$$eval(".doc-row", (r) => r.length)) === 2);

    await page.reload({ waitUntil: "load" });
    await page.waitForSelector(".CodeMirror");
    await text(page, "# Notes\n\nThree\n");
    await wait(300);
    await page.click("#btn-save");
    await says(page, "Saved to notes.md");
    check("Save still reaches the file after a reload", (await page.evaluate(() => onDisk("notes.md"))).includes("Three"));

    await text(page, "# Notes\n\nMine\n");
    await page.evaluate(() => onDisk("notes.md", "# Notes\n\nTheirs\n"));
    await wait(300);
    await page.click("#btn-save");
    await says(page, "changed by something else");
    check("Save warns before overwriting someone else's change", (await page.evaluate(() => onDisk("notes.md"))).includes("Theirs"));
    await page.click("#toast-act");
    await says(page, "Saved to notes.md");
    check("and replaces it when told to", (await page.evaluate(() => onDisk("notes.md"))).includes("Mine"));

    await page.evaluate(() => onDisk("notes.md", "# Notes\n\nFresh from outside\n"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await wait(600);
    check("an outside change shows up when there are no edits here", (await text(page)).includes("Fresh from outside"));

    await page.click("#btn-new");
    await text(page, "# Brand new\n\nText\n");
    await wait(300);
    await page.click("#btn-save");
    await says(page, "Saved to Brand new.md");
    check("a new document saves under its heading", (await page.evaluate(() => onDisk("Brand new.md"))).includes("Text"));
    check("no errors", !page.errors.length, page.errors.join());
  },

  async "other browsers download"(context) {
    const page = await open(context, { before: () => { delete window.showOpenFilePicker; } });
    const dir = await mkdtemp(path.join(tmpdir(), "plumilla-"));
    const cdp = await page.createCDPSession();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir, browserContextId: context.id });
    check("the button says Download", (await page.$eval("#btn-save", (e) => e.textContent)) === "Download");
    await page.click("#btn-save");
    await wait(1200);
    const files = await readdir(dir);
    check("and it downloads the Markdown", files.length === 1 && (await readFile(path.join(dir, files[0]), "utf8")).startsWith("# Welcome to Plumilla"), files.join());
  },

  async "two tabs"(context) {
    const a = await open(context);
    await wait(600);
    const b = await open(context);
    await a.bringToFront();
    await a.click("#btn-new");
    await text(a, "# From A\n");
    await wait(900);
    await b.bringToFront();
    await text(b, "# Changed in B\n");
    await wait(900);
    const names = (page) => page.$$eval(".doc-name", (n) => n.map((x) => x.textContent).sort().join("|"));
    check("each tab keeps the other's work", (await names(a)) === "Changed in B|From A" && (await names(b)) === "Changed in B|From A", (await names(a)) + " / " + (await names(b)));
    const id = await b.evaluate(() => { const row = [...document.querySelectorAll(".doc-row")].find((r) => r.textContent.includes("Changed in B")); const x = row.querySelector(".doc-remove"); x.click(); x.click(); return true; });
    await wait(900);
    await a.reload({ waitUntil: "load" });
    check("a deletion stays deleted", id && (await names(a)) === "From A", await names(a));
  },

  async "offline"(context) {
    const page = await open(context);
    await page.waitForSelector(".diagram svg", { timeout: 20000 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(async () => (await (await caches.open("plumilla-1")).keys()).filter((r) => /mermaid|katex|codemirror|purify|marked/.test(r.url)).length >= 12, { timeout: 20000, polling: 300 });
    await page.setOfflineMode(true);
    const worker = await browser.waitForTarget((t) => t.type() === "service_worker" && t.browserContext() === context);
    const cdp = await worker.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await page.reload({ waitUntil: "load" });
    const ok = await page.waitForSelector(".diagram svg", { timeout: 10000 }).then(() => page.evaluate(() => !!document.querySelector(".CodeMirror") && !!document.querySelector(".katex") && !navigator.onLine), () => false);
    check("the editor, math and diagrams work with no connection", ok, page.errors.join());
  },

  async "inside Claude"(context) {
    // What someone outside the owner's organization gets: no downloads, and an app window without disk access.
    const before = () => {
      window.calls = [];
      const desktop = {
        install: { state: async () => "installed" },
        window: { setOptions: async (o) => { calls.push(o); return { applied: "now" }; }, getOptions: async () => ({ applied: { titleBarStyle: "hiddenInset" } }), print: async () => true },
        Menu: { setApplicationMenu: async (m) => { window.appMenu = m; } },
        app: { dock: { setIcon: async () => ({ written: true }) } },
      };
      window.claude = { use: async (name) => ({ desktop }[name] ?? null) };
    };
    const page = await open(context, { before });
    await page.waitForSelector(".in-app");
    await wait(300);
    const m = await page.evaluate(() => ({
      asks: /full-access|"permissions"/.test(document.documentElement.innerHTML),
      save: document.querySelector("#btn-save").textContent,
      strip: calls[0]?.dragHeight,
      dead: [...document.querySelectorAll(".bar button")].filter((b) => getComputedStyle(b).getPropertyValue("app-region") !== "no-drag").length,
      menu: window.appMenu?.[0].submenu.map((x) => x.label).filter(Boolean).join("|"),
      worker: !!document.querySelector('link[rel="manifest"]'),
    }));
    check("it asks for no permission", !m.asks && !m.worker);
    check("Copy stands in for Save", m.save === "Copy" && m.menu === "New|Open…|Copy Markdown|Print…", JSON.stringify(m));
    check("the bar's buttons take clicks", m.strip === 0 && m.dead === 0, JSON.stringify(m));
    await page.click('#view-seg button[data-view="read"]');
    check("no errors", (await page.$eval("#app", (e) => e.dataset.view)) === "read" && !page.errors.length, page.errors.join());
  },
};

const started = Date.now();
await Promise.all(Object.entries(groups).map(async ([name, run]) => {
  const context = await browser.createBrowserContext();
  const from = results.length;
  try { await run(context); } catch (e) { check(`${name}: finished`, false, String(e).split("\n")[0]); }
}));
await browser.close();
server.close();
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.name}${r.ok ? "" : "  " + r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
