#!/usr/bin/env node
/**
 * Static verification for sagnis.org (zero external dependencies):
 * - Brand SVG copies byte-identical (SHA-256 pinned from branding/svg/).
 * - Favicon and og:image dimensions, ICO header, CNAME value.
 * - HTML semantics, OG metadata, internal fragment links, local asset existence.
 * - Public link allowlist (reviewed public URLs only, no dead '#' links).
 * - Zero external runtime dependencies and WCAG AA palette contrast checks.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const ok = (cond, msg) => {
	assert.ok(cond, msg);
	checks++;
};

function read(rel) {
	return fs.readFileSync(path.join(root, rel), 'utf8');
}

// 1. Brand exact-copy hash checks.
const brandHashes = JSON.parse(read('scripts/brand-hashes.json'));
for (const [rel, info] of Object.entries(brandHashes)) {
	const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
	ok(hash === info.sha256, `${rel} differs from canonical ${info.canonicalSource} (must be exact byte copy)`);
}

// 2. Binary dimensions / headers.
function pngSize(rel) {
	const buf = fs.readFileSync(path.join(root, rel));
	ok(buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `${rel} lacks PNG signature`);
	return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
ok(JSON.stringify(pngSize('assets/favicon-16.png')) === JSON.stringify([16, 16]), 'favicon-16.png must be 16x16');
ok(JSON.stringify(pngSize('assets/favicon-32.png')) === JSON.stringify([32, 32]), 'favicon-32.png must be 32x32');
ok(JSON.stringify(pngSize('assets/og-image.png')) === JSON.stringify([1200, 630]), 'og-image.png must be 1200x630');

const ico = fs.readFileSync(path.join(root, 'assets', 'favicon.ico'));
ok(ico.subarray(0, 4).toString('hex') === '00000100' && ico.readUInt16LE(4) >= 1, 'favicon.ico lacks valid ICO header');
ok(read('CNAME').trim() === 'sagnis.org', 'CNAME must contain sagnis.org');
ok(fs.existsSync(path.join(root, '.nojekyll')), '.nojekyll must exist');

// 3. WCAG contrast on palette token pairs used in CSS.
function luminance(hex) {
	const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
const pairs = [
	['#3D2D22', '#F5F1E8'],
	['#3D2D22', '#FFFFFF'],
	['#2F5D3A', '#F5F1E8'],
	['#2F5D3A', '#FFFFFF'],
	['#5A3E2B', '#F5F1E8'],
	['#5A3E2B', '#FFFFFF'],
	['#FFFFFF', '#2F5D3A'],
	['#F5F1E8', '#2F5D3A'],
	['#FFFFFF', '#254D2F'],
	['#F5F1E8', '#254D2F'],
	['#F5F1E8', '#3D2D22'],
	['#FFFFFF', '#3D2D22'],
	['#F5F1E8', '#241B15'],
	['#FFFFFF', '#241B15'],
	['#BFE3B5', '#241B15'],
	['#BFE3B5', '#3D2D22'],
	['#BFE3B5', '#4A372A'],
	['#BFE3B5', '#1B140F'],
];
for (const [fg, bg] of pairs) {
	ok(contrast(fg, bg) >= 4.5, `Palette pair ${fg} on ${bg} fails WCAG AA (${contrast(fg, bg).toFixed(2)}:1)`);
}

// 4. HTML structure, links, and runtime independence.
const ALLOWED_PUBLIC_LINKS = new Set([
	'https://sagnis.org/',
	'https://github.com/sagnis',
	'https://github.com/sagnis/website',
	'https://github.com/sagnis/website/issues',
	'https://github.com/sagnis/sagnis-dev',
	'https://github.com/sagnis/sagnis-dev/releases',
	'https://github.com/sagnis/sagnis-dev/issues',
	'https://github.com/sagnis/sagnis-dev/blob/main/SAGNIS.md',
	'https://github.com/sagnis/sagnis-dev/blob/main/SECURITY.md',
	'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
]);

for (const page of ['index.html', '404.html']) {
	const html = read(page);
	ok(/^<!doctype html>/i.test(html.trim()), `${page} lacks doctype`);
	ok(/<html lang="en">/.test(html), `${page} must declare lang="en"`);
	ok(/<meta name="viewport"/.test(html), `${page} lacks viewport meta`);
	ok(/<header\b/.test(html) && /<main\b/.test(html) && /<footer\b/.test(html), `${page} lacks semantic landmarks`);
	ok(!/<script\b/i.test(html), `${page} should contain no scripts (dependency-free static page)`);

	if (page === 'index.html') {
		ok((html.match(/<h1\b/g) || []).length === 1, 'index.html must have exactly one h1');
		ok(html.includes('rel="canonical" href="https://sagnis.org/"'), 'index.html canonical URL');
		for (const meta of ['og:title', 'og:description', 'og:image', 'og:url']) {
			ok(html.includes(`property="${meta}"`), `index.html missing ${meta}`);
		}
		ok(html.includes('https://sagnis.org/assets/og-image.png'), 'og:image must use absolute sagnis.org URL');
		ok(html.includes('class="skip-link" href="#content"'), 'index.html must have a working skip link');
	}

	// All id attributes and fragment links resolve.
	const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
	const links = [...html.matchAll(/\bhref="([^"]+)"/g)].map((m) => m[1]);
	ok(!links.includes('#'), `${page} contains bare '#' link`);

	for (const href of links) {
		if (href.startsWith('#')) {
			ok(ids.has(href.slice(1)), `${page} fragment ${href} targets a non-existent id`);
		} else if (href.startsWith('https://')) {
			ok(ALLOWED_PUBLIC_LINKS.has(href), `${page} links to unreviewed/unverified external URL: ${href}`);
		} else if (href.startsWith('/')) {
			const local = href.slice(1);
			ok(fs.existsSync(path.join(root, local)), `${page} local href ${href} missing on disk`);
		} else {
			ok(fs.existsSync(path.resolve(root, href)), `${page} local href ${href} missing on disk`);
		}
	}

	// All local img/script/stylesheet/icon asset references exist on disk.
	const srcs = [...html.matchAll(/\b(?:src|href|srcset)="([^"]+)"/g)].map((m) => m[1].split(/\s+/)[0]);
	for (const src of srcs) {
		if (/^(https?:|#|data:)/.test(src) || src === 'https://sagnis.org/') continue;
		const clean = src.replace(/^\//, '');
		ok(fs.existsSync(path.join(root, clean)), `${page} references missing local asset ${src}`);
	}

	// No external runtime CSS/JS/font/icon/image fetches (canonical/OG link metadata is fine).
	ok(!/<(?:script|img)\b[^>]*\bsrc="https?:\/\//i.test(html), `${page} has external script or image reference`);
	ok(!/<link\b[^>]*rel="(?:stylesheet|preload|prefetch|modulepreload|icon|alternate icon)"[^>]*href="https?:\/\//i.test(html), `${page} has external stylesheet/icon reference`);
}

console.log(`Static site verification passed (${checks} checks).`);
