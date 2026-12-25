#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const svgPath = join(root, "public", "og-card.svg");
const pngPath = join(root, "public", "og-card.png");
const svg = readFileSync(svgPath, "utf8");

let chromium = null;
try {
  ({ chromium } = require("playwright"));
} catch (error) {
  if (error?.code !== "MODULE_NOT_FOUND") throw error;
  console.warn("Playwright is not resolvable; using the local Chrome fallback.");
}

let renderer = "playwright";
if (chromium) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });
    await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;width:1200px;height:630px;overflow:hidden}svg{display:block}</style></head><body>${svg}</body></html>`, { waitUntil: "load" });
    await page.screenshot({ path: pngPath, type: "png", fullPage: false });
  } finally {
    await browser.close();
  }
} else {
  // This machine has Chrome but not the optional Playwright package. Keep all
  // browser state in the workspace rather than the read-only home config.
  renderer = "chrome-fallback";
  const chromeHome = join(root, ".task", "chrome-home");
  mkdirSync(join(chromeHome, "config"), { recursive: true });
  mkdirSync(join(chromeHome, "cache"), { recursive: true });
  mkdirSync(join(chromeHome, "profile"), { recursive: true });
  execFileSync("google-chrome", [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-crash-reporter",
    "--disable-breakpad",
    "--no-first-run",
    "--hide-scrollbars",
    "--window-size=1200,630",
    `--user-data-dir=${join(chromeHome, "profile")}`,
    `--screenshot=${pngPath}`,
    pathToFileURL(svgPath).href,
  ], {
    stdio: "ignore",
    env: {
      ...process.env,
      HOME: chromeHome,
      XDG_CONFIG_HOME: join(chromeHome, "config"),
      XDG_CACHE_HOME: join(chromeHome, "cache"),
    },
  });
}

const bytes = statSync(pngPath).size;
if (bytes >= 300 * 1024) throw new Error(`Social card is too large: ${bytes} bytes`);
console.log(JSON.stringify({ png: "public/og-card.png", width: 1200, height: 630, bytes, renderer }));
