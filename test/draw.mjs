// Draws the icons, the link-preview image and the README screenshot from the running page.
// node test/draw.mjs http://localhost:4173/
import puppeteer from "puppeteer-core";
import { chrome } from "./chrome.mjs";

const url = process.argv[2] || "http://localhost:4173/";
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);

const DROP = "M12 2.2c3 3.9 5.6 6.6 5.6 9.9a5.6 5.6 0 0 1-11.2 0c0-3.3 2.6-6 5.6-9.9z";
const HASH = "M10.9 10.2l-.5 5.2M13.6 10.2l-.5 5.2M9.4 11.9h5.3M9.2 14h5.3";
const mark = (drop, hash) => `<svg viewBox="5 1.2 14 17.6"><path fill="${drop}" d="${DROP}"/><path fill="none" stroke="${hash}" stroke-width="1.05" stroke-linecap="round" d="${HASH}"/></svg>`;

for (const size of [192, 512]) {
  await page.setViewport({ width: size, height: size });
  await page.setContent(`<style>body{margin:0;height:100vh;display:grid;place-items:center}
    div{width:89%;height:89%;border-radius:21%;background:linear-gradient(#3b53f3,#151f80);display:grid;place-items:center}svg{height:66%}</style><div>${mark("#f8f9fb", "#2238d8")}</div>`);
  await page.screenshot({ path: `icon-${size}.png`, omitBackground: true });
}

const shot = async (width, height, scale, path) => {
  await page.setViewport({ width, height, deviceScaleFactor: scale });
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".diagram svg");
  await page.evaluate(() => document.fonts.ready);
  if (path) await page.screenshot({ path });
  return page.screenshot({ encoding: "base64" });
};
await shot(1280, 800, 2, "test/screenshot.png");

const app = await shot(1180, 780, 2);
const card = await browser.newPage();
await card.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
await card.setContent(`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wdth,wght@12..96,75..100,200..800&display=swap">
  <style>body{margin:0;height:630px;overflow:hidden;background:#2238d8;color:#fff;font-family:"Bricolage Grotesque";position:relative}
  svg{height:84px;margin-left:-6px}h1{font-size:104px;line-height:1;font-stretch:80%;font-weight:750;letter-spacing:-.03em;margin:14px 0 18px}
  p{font-size:31px;line-height:1.25;margin:0;width:390px}small{position:absolute;left:64px;bottom:56px;font-size:23px;line-height:1.3}
  main{position:absolute;left:64px;top:74px}img{position:absolute;left:500px;top:74px;width:980px;border-radius:14px;box-shadow:0 24px 70px rgba(8,12,50,.5)}</style>
  <main>${mark("#fff", "#2238d8")}<h1>Plumilla</h1><p>A quiet place to read and write Markdown</p></main>
  <small>Free and open source<br>Made by Raul Vecchione</small><img src="data:image/png;base64,${app}">`, { waitUntil: "load" });
await card.evaluate(() => document.fonts.ready);
await card.screenshot({ path: "og.png" });
await browser.close();
