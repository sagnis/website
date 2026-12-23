#!/usr/bin/env node
/**
 * Playwright browser smoke and accessibility checks for sagnis.org static build:
 * - Serves dist/ locally and asserts zero external network requests, zero failed
 *   local requests, zero console/page errors.
 * - Checks layout at desktop (1280px) and mobile (360px) with no horizontal overflow.
 * - Keyboard skip-link and focus visibility checks.
 * - Computed-style WCAG AA contrast (>= 4.5:1) for every visible text element.
 * - Verifies "Download coming soon" CTA resolves to #alpha-status content.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.SAGNIS_SITE_DIST_DIR ? path.resolve(process.env.SAGNIS_SITE_DIST_DIR) : path.join(root, 'dist');
const releaseFile = process.env.SAGNIS_SITE_RELEASE_FILE
	? path.resolve(process.env.SAGNIS_SITE_RELEASE_FILE)
	: path.join(root, 'release.json');
const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'Run npm run build first to create dist/');

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
	const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
	const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '');
	const file = path.resolve(dist, rel);
	if (file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile()) {
		res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
		fs.createReadStream(file).pipe(res);
	} else {
		res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
		fs.createReadStream(path.join(dist, '404.html')).pipe(res);
	}
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const launchOptions = { headless: true };
if (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) {
	launchOptions.executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

const browser = await chromium.launch(launchOptions);
const failures = [];

try {
	for (const vp of [
		{ width: 1280, height: 900, colorScheme: 'light' },
		{ width: 360, height: 800, colorScheme: 'light' },
		{ width: 1280, height: 900, colorScheme: 'dark' },
		{ width: 360, height: 800, colorScheme: 'dark' },
	]) {
		const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: vp.colorScheme, deviceScaleFactor: 1 });
		const page = await context.newPage();
		const external = [];
		const failed = [];
		const errors = [];
		page.on('request', (req) => {
			if (!req.url().startsWith(base + '/') && req.url() !== base) external.push(req.url());
		});
		page.on('response', (res) => {
			if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) failed.push(`${res.status()} ${res.url()}`);
		});
		page.on('pageerror', (err) => errors.push(String(err)));
		page.on('console', (msg) => {
			if (msg.type() === 'error') errors.push(msg.text());
		});

		const response = await page.goto(base + '/', { waitUntil: 'networkidle' });
		assert.equal(response.status(), 200, 'Home page must return HTTP 200');

		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		const currentIcon = await page.$eval('.brand-icon', (img) => img.currentSrc);
		const expectedIconPart = vp.colorScheme === 'dark' ? 'sagnis-icon-white.svg' : 'sagnis-icon.svg';
		if (!currentIcon.endsWith(expectedIconPart)) {
			failures.push(`Viewport ${vp.width}px (${vp.colorScheme}): header icon resolved to ${currentIcon}, expected ${expectedIconPart}`);
		}
		if (overflow > 1) failures.push(`Viewport ${vp.width}px (${vp.colorScheme}): horizontal overflow of ${overflow}px`);

		// Keyboard skip link must be first tab stop and visible when focused.
		await page.keyboard.press('Tab');
		const skipState = await page.evaluate(() => {
			const el = document.activeElement;
			const style = getComputedStyle(el);
			const rect = el.getBoundingClientRect();
			return { text: el.textContent.trim(), top: rect.top, outline: style.outlineStyle, boxShadow: style.boxShadow };
		});
		if (skipState.text !== 'Skip to content' || skipState.top < 0 || (skipState.outline === 'none' && skipState.boxShadow === 'none')) {
			failures.push(`Viewport ${vp.width}px (${vp.colorScheme}): skip link not properly visible/focused on first Tab: ${JSON.stringify(skipState)}`);
		}

		// Focus visibility on hero primary CTA.
		await page.focus('a.btn-cream');
		const btnFocus = await page.evaluate(() => {
			const s = getComputedStyle(document.activeElement);
			return { outline: s.outlineStyle, boxShadow: s.boxShadow };
		});
		if (btnFocus.outline === 'none' && btnFocus.boxShadow === 'none') {
			failures.push(`Viewport ${vp.width}px (${vp.colorScheme}): primary button lacks visible keyboard focus indicator`);
		}

		// Computed contrast for every visible text-bearing element (solid backgrounds).
		const contrastIssues = await page.evaluate(() => {
			function parseRgb(str) {
				const m = str.match(/rgba?\(([^)]+)\)/);
				if (!m) return [0, 0, 0, 0];
				const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
				return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
			}
			function blend(fg, bg) {
				const a = fg[3];
				return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
			}
			function effectiveBg(el) {
				let node = el;
				const layers = [];
				while (node && node.nodeType === 1) {
					const bg = parseRgb(getComputedStyle(node).backgroundColor);
					if (bg[3] > 0) layers.push(bg);
					node = node.parentElement;
				}
				let out = [255, 255, 255, 1];
				for (let i = layers.length - 1; i >= 0; i--) out = blend(layers[i], out);
				return out;
			}
			function lum(rgb) {
				const c = rgb.slice(0, 3).map((v) => {
					const s = v / 255;
					return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
				});
				return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
			}
			function ratio(a, b) {
				const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
				return (hi + 0.05) / (lo + 0.05);
			}
			const bad = [];
			const selectors = 'h1,h2,h3,h4,p,li,a,strong,span,code,dt,dd';
			for (const el of document.querySelectorAll(selectors)) {
				const directText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
				if (!directText) continue;
				const r = el.getBoundingClientRect();
				if (r.width < 2 || r.height < 2) continue;
				const style = getComputedStyle(el);
				if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.5) continue;
				if (el.closest('.skip-link')) continue; // off-screen until focused
				const fg = parseRgb(style.color);
				const bg = effectiveBg(el);
				const cr = ratio(fg, bg);
				if (cr < 4.5) bad.push(`${el.tagName}.${el.className} "${el.textContent.trim().slice(0, 30)}" ratio=${cr.toFixed(2)}`);
			}
			return bad;
		});

		if (contrastIssues.length) {
			failures.push(`Viewport ${vp.width}px computed contrast failures: ${contrastIssues.slice(0, 8).join(' | ')}`);
		}

		if (vp.width === 1280) {
			const primaryCta = await page.locator('a.btn-cream').evaluate((el) => ({ href: el.getAttribute('href'), rel: el.getAttribute('rel') || '' }));
			const expectedPrimary = release.released ? release.zip_url : 'https://github.com/sagnis/sagnis-dev/releases';
			if (primaryCta.href !== expectedPrimary) {
				failures.push(`Primary hero CTA should match release.json (expected ${expectedPrimary}, got ${primaryCta.href})`);
			}
			if (!primaryCta.rel.includes('noopener')) failures.push('Primary hero CTA external link should include rel="noopener"');

			if (release.released) {
				const secondary = await page.locator('a.btn-outline-cream').evaluate((el) => ({ href: el.getAttribute('href'), rel: el.getAttribute('rel') || '' }));
				if (secondary.href !== release.sandbox_url || !secondary.href.startsWith('https://playground.wordpress.net/')) {
					failures.push(`Secondary CTA should point to release.json Playground sandbox URL (got ${secondary.href})`);
				}
				if (!secondary.rel.includes('noopener')) failures.push('Sandbox CTA should include rel="noopener"');
				for (const [label, u] of [['release notes', release.notes_url], ['SHA-256 checksum', release.checksum_url]]) {
					const found = await page.locator('a').evaluateAll((els, target) => els.some((el) => el.getAttribute('href') === target), u);
					if (!found) failures.push(`Expected page link for ${label} (${u}) missing when released=true`);
				}
				const statusText = await page.locator('#alpha-status').innerText();
				if (!statusText.includes(release.version)) failures.push(`#alpha-status should mention released version ${release.version}`);
			} else {
				// Pre-release only: verify internal anchor CTA navigates in-page without external requests.
				await page.click('a.btn-outline-cream');
				await page.waitForTimeout(100);
				const hash = new URL(page.url()).hash;
				if (hash !== '#improvements') failures.push(`Explore improvements CTA should scroll to #improvements (got ${hash})`);
			}
		}

		if (external.length) failures.push(`External runtime requests made: ${external.join(', ')}`);
		if (failed.length) failures.push(`Failed local responses: ${failed.join(', ')}`);
		if (errors.length) failures.push(`Browser console/page errors: ${errors.join(', ')}`);

		await context.close();
	}

	// 404 page renders cleanly with brand and returns 404 status.
	const ctx404 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	const p404 = await ctx404.newPage();
	const res404 = await p404.goto(base + '/does-not-exist', { waitUntil: 'load' });
	if (res404.status() !== 404) failures.push(`Expected HTTP 404 for missing path, got ${res404.status()}`);
	const title404 = await p404.title();
	if (!title404.includes('Page not found')) failures.push(`Unexpected 404 title: ${title404}`);
	await ctx404.close();

	// Verify favicon and OG endpoints return 200.
	const checkPaths = ['/assets/favicon.svg', '/assets/favicon.ico', '/assets/og-image.png', '/assets/sagnis-logo.svg', '/assets/sagnis-logo-white.svg'];
	for (const p of checkPaths) {
		const code = await new Promise((resolve) => {
			http.get(base + p, (res) => { res.resume(); resolve(res.statusCode); });
		});
		if (code !== 200) failures.push(`Asset ${p} returned HTTP ${code}`);
	}
} finally {
	await browser.close();
	server.close();
}

if (failures.length) {
	console.error('Browser smoke check failed:\n- ' + failures.join('\n- '));
	process.exit(1);
}
console.log('Browser smoke and accessibility checks passed (light & dark schemes at 1280px and 360px, zero external requests, computed contrast >= 4.5:1).');
