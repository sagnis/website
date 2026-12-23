#!/usr/bin/env node
/**
 * Generates the 1200x630 social sharing card (assets/og-image.png) in the Sagnis
 * Earth palette with the exact unmodified white logo trace. Reproducible via
 * Playwright (uses bundled Chromium when installed, or local Chrome fallback).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logoB64 = fs.readFileSync(path.join(root, 'assets', 'sagnis-logo-white.svg')).toString('base64');

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body {
    background: linear-gradient(150deg, #2F5D3A 0%, #254D2F 100%);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    color: #FFFFFF;
    display: flex;
    align-items: center;
  }
  .wrap { padding: 64px 84px; width: 100%; }
  img.logo { width: 320px; height: auto; display: block; margin-bottom: 34px; }
  .tagline { font-size: 54px; font-weight: 700; line-height: 1.14; letter-spacing: -0.02em; margin: 0 0 20px; color: #FFFFFF; max-width: 1000px; }
  .sub { font-size: 27px; color: #F5F1E8; margin: 0; font-weight: 400; }
  .url { margin-top: 28px; font-size: 24px; color: #F5F1E8; font-weight: 600; letter-spacing: 0.02em; }
</style></head>
<body><div class="wrap">
  <img class="logo" src="data:image/svg+xml;base64,${logoB64}" alt="">
  <p class="tagline">An enhancement layer on top of WordPress Core.</p>
  <p class="sub">Improving WordPress in ways hooks and filters alone cannot reach.</p>
  <p class="url">sagnis.org</p>
</div></body></html>`;

const launchOptions = {};
if (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) {
	launchOptions.executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

const browser = await chromium.launch(launchOptions);
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
	await page.setContent(html, { waitUntil: 'load' });
	await page.screenshot({ path: path.join(root, 'assets', 'og-image.png'), type: 'png' });
	console.log('Generated assets/og-image.png (1200x630).');
} finally {
	await browser.close();
}
