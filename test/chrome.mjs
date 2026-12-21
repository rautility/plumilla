// Where Chrome lives. Set CHROME to use another copy.
import { existsSync } from "node:fs";
export const chrome = process.env.CHROME || [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find(existsSync);
