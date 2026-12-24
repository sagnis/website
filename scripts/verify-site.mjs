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
	'https://github.com/sponsors/sagnis',
	'https://github.com/sagnis/sagnis-dev/releases',
	'https://github.com/sagnis/sagnis-dev/issues',
	'https://github.com/sagnis/sagnis-dev/blob/main/SAGNIS.md',
	'https://github.com/sagnis/sagnis-dev/blob/main/SECURITY.md',
	'https://github.com/sagnis/sagnis-dev/blob/main/docs/funding.md',
	'https://github.com/sagnis/sagnis-dev/blob/main/docs/sponsorship-readiness.md',
	'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html',
]);

// Release-driven links and CTA assertions from release.json (or SAGNIS_SITE_RELEASE_FILE override).
const releaseFile = process.env.SAGNIS_SITE_RELEASE_FILE
	? path.resolve(process.env.SAGNIS_SITE_RELEASE_FILE)
	: path.join(root, 'release.json');
const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
const allowedLinks = new Set(ALLOWED_PUBLIC_LINKS);
for (const key of ['zip_url', 'checksum_url', 'notes_url', 'sandbox_url']) {
	const u = release[key];
	if (u === null || u === undefined) continue;
	ok(typeof u === 'string' && u.startsWith('https://'), `release.json ${key} must be an https URL`);
	const host = new URL(u).host;
	ok(host === 'github.com' || host === 'playground.wordpress.net', `release.json ${key} host must be github.com or playground.wordpress.net (got ${host})`);
	allowedLinks.add(u);
}
if (release.released) {
	ok(typeof release.version === 'string' && release.version.length > 0, 'released release.json must specify version');
	ok(typeof release.sha256 === 'string' && /^[a-f0-9]{64}$/.test(release.sha256), 'released release.json sha256 must be 64 lowercase hex chars');
	ok(typeof release.tag === 'string' && release.tag === `v${release.artifact_version || release.version}`, 'released release.json tag must be v<version>');
} else {
	ok(release.released === false, 'release.json.released must be boolean true or false');
}

const indexFileOverride = process.env.SAGNIS_SITE_INDEX_FILE
	? path.resolve(process.env.SAGNIS_SITE_INDEX_FILE)
	: null;

for (const page of ['index.html', '404.html']) {
	const html = page === 'index.html' && indexFileOverride
		? fs.readFileSync(indexFileOverride, 'utf8')
		: read(page);
	ok(/^<!doctype html>/i.test(html.trim()), `${page} lacks doctype`);
	ok(/<html lang="en">/.test(html), `${page} must declare lang="en"`);
	ok(/<meta name="viewport"/.test(html), `${page} lacks viewport meta`);
	ok(/<header\b/.test(html) && /<main\b/.test(html) && /<footer\b/.test(html), `${page} lacks semantic landmarks`);
	ok(!/<script\b/i.test(html), `${page} should contain no scripts (dependency-free static page)`);
	ok((html.match(/<div\b/g) || []).length === (html.match(/<\/div>/g) || []).length, `${page} has unbalanced <div> tags`);
	ok((html.match(/<p\b/g) || []).length === (html.match(/<\/p>/g) || []).length, `${page} has unbalanced <p> tags`);
	ok((html.match(/<section\b/g) || []).length === (html.match(/<\/section>/g) || []).length, `${page} has unbalanced <section> tags`);

	if (page === 'index.html') {
		ok((html.match(/<h1\b/g) || []).length === 1, 'index.html must have exactly one h1');
		ok(html.includes('rel="canonical" href="https://sagnis.org/"'), 'index.html canonical URL');
		for (const meta of ['og:title', 'og:description', 'og:image', 'og:url']) {
			ok(html.includes(`property="${meta}"`), `index.html missing ${meta}`);
		}
		ok(html.includes('https://sagnis.org/assets/og-image.png'), 'og:image must use absolute sagnis.org URL');
		ok(html.includes('class="skip-link" href="#content"'), 'index.html must have a working skip link');

		// Release CTA / status block consistency with release.json.
		const ctaMatch = html.match(/<!-- release-cta:start -->([\s\S]*?)<!-- release-cta:end -->/);
		const statusMatch = html.match(/<!-- release-status:start -->([\s\S]*?)<!-- release-status:end -->/);
		ok(Boolean(ctaMatch) && Boolean(statusMatch), 'index.html must contain release-cta and release-status marker pairs');
		if (ctaMatch && statusMatch) {
			const ctaBlock = ctaMatch[1];
			const statusBlock = statusMatch[1];
			if (release.released) {
				const relChannel = release.channel || (release.prerelease === false ? 'stable' : 'alpha');
				ok(ctaBlock.includes(`href="${release.zip_url}"`), 'Hero primary CTA must link directly to release.json zip_url');
				ok(ctaBlock.includes(relChannel === 'stable' ? `Download Sagnis ${release.version}` : `Download Sagnis ${release.version} ${relChannel === 'alpha' ? 'Alpha' : relChannel === 'beta' ? 'Beta' : ''}`), 'Hero primary CTA label includes base version and channel for prereleases');
				ok(ctaBlock.includes(`href="${release.sandbox_url}"`), 'Hero block must include Try in Playground sandbox link from release.json');
				ok(ctaBlock.includes(`href="${release.notes_url}"`), 'Hero block must include release notes link from release.json');
				ok(ctaBlock.includes(`href="${release.checksum_url}"`), 'Hero block must include SHA-256 checksum link from release.json');
				for (const key of ['zip_url', 'checksum_url', 'notes_url', 'sandbox_url']) {
					ok(html.includes(release[key]), `index.html must reference release.json ${key}`);
				}
				ok(statusBlock.includes(release.version), '#alpha-status release block must display the released version');
				ok(ctaBlock.includes(release.artifact_version || release.version) && statusBlock.includes(release.artifact_version || release.version), 'Hero/status blocks display specific full build identifier');
				if (relChannel !== 'stable') ok(statusBlock.includes('not stable') && ctaBlock.includes('not stable'), 'Prerelease hero/status explicitly say not stable');
				ok(statusBlock.includes(`shasum -a 256 -c sagnis-${release.artifact_version || release.version}.zip.sha256`), '#alpha-status checksum example must use exact versioned filename');
			} else {
				ok(ctaBlock.includes('href="https://github.com/sagnis/sagnis-dev/releases"'), 'Pre-release hero CTA must point to public Releases page');
				ok(ctaBlock.includes('href="#improvements"'), 'Pre-release secondary CTA must point to #improvements');
				ok(!html.includes('sagnis-dev/releases/download/'), 'Pre-release index.html must not contain direct release download URLs');
			}
		}
	}

	// All id attributes and fragment links resolve.
	const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
	const links = [...html.matchAll(/\bhref="([^"]+)"/g)].map((m) => m[1]);
	ok(!links.includes('#'), `${page} contains bare '#' link`);

	for (const href of links) {
		if (href.startsWith('#')) {
			ok(ids.has(href.slice(1)), `${page} fragment ${href} targets a non-existent id`);
		} else if (href.startsWith('https://')) {
			ok(allowedLinks.has(href), `${page} links to unreviewed/unverified external URL: ${href}`);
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
