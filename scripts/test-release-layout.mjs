#!/usr/bin/env node
/**
 * Per-artifact update_mode and channel-derived label fixtures across Alpha, Beta,
 * and Stable (signed-native and manual) rendered at mobile/desktop viewports in a
 * real browser to prove long X.Y.Z-build.<UTC> strings wrap with zero overflow.
 * Uses temporary directories only — never mutates committed release.json/index.html.
 */
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { applyReleaseToHtml, validateReleaseRecord, effectiveUpdateMode } from './release-markup.mjs';
import { entryFromReleaseRecord } from './update-release-links.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagnis-release-layout-test-'));
const rootHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function makeRelease({ version = '1.0.0', buildId = null, channel = 'alpha', omitChannel = false, signed = true }) {
	const artifact = buildId ? `${version}-build.${buildId}` : version;
	const tag = `v${artifact}`;
	const zipUrl = `https://github.com/sagnis/sagnis-dev/releases/download/${tag}/sagnis-${artifact}.zip`;
	const prerelease = channel !== 'stable';
	const rec = {
		version,
		artifact_version: artifact,
		build_id: buildId || '',
		tag,
		...(omitChannel ? {} : { channel }),
		prerelease,
		released: true,
		update_mode: signed ? 'signed-native' : 'manual',
		zip_url: zipUrl,
		sha256: crypto.createHash('sha256').update(artifact).digest('hex'),
		checksum_url: `${zipUrl}.sha256`,
		notes_url: `https://github.com/sagnis/sagnis-dev/releases/tag/${tag}`,
		sandbox_url: 'https://playground.wordpress.net/#fixture-layout-test',
		wp_version: '7.2',
		published_at: '2026-12-24T00:00:00Z',
	};
	if (!buildId) {
		// Stable uses plain X.Y.Z version/asset naming.
		rec.zip_url = `https://github.com/sagnis/sagnis-dev/releases/download/${tag}/sagnis-${version}.zip`;
		rec.checksum_url = `${rec.zip_url}.sha256`;
	}
	return rec;
}

const cases = [
	{ name: 'alpha-manual-default', expectedChannel: 'alpha', label: 'Alpha', rec: (() => { const r = makeRelease({ channel: 'alpha', buildId: '20261224235959', signed: false }); delete r.update_mode; return r; })() },
	{ name: 'alpha-signed-native', expectedChannel: 'alpha', label: 'Alpha', rec: makeRelease({ channel: 'alpha', buildId: '20261225235959', signed: true }) },
	{ name: 'beta-signed-native', expectedChannel: 'beta', label: 'Beta', rec: makeRelease({ channel: 'beta', buildId: '20261226235959', signed: true }) },
	{ name: 'beta-manual', expectedChannel: 'beta', label: 'Beta', rec: makeRelease({ channel: 'beta', buildId: '20261227235959', signed: false }) },
	{ name: 'stable-signed-native', expectedChannel: 'stable', label: 'Stable', rec: makeRelease({ channel: 'stable', signed: true }) },
	{ name: 'stable-implicit-channel-from-prerelease-false', expectedChannel: 'stable', label: 'Stable', rec: (() => { const r = makeRelease({ channel: 'stable', omitChannel: true, signed: true }); return r; })() },
];

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

const rendered = [];
for (const c of cases) {
	const rec = validateReleaseRecord(c.rec);
	const mode = effectiveUpdateMode(rec);
	ok(effectiveUpdateMode(rec) === mode && ['manual', 'signed-native'].includes(mode), `${c.name}: valid effective update_mode`);
	const entry = entryFromReleaseRecord(rec);
	ok(entry.channel === c.expectedChannel && entry.prerelease === (c.expectedChannel !== 'stable') && entry.update_mode === mode, `${c.name}: feed entry channel=${entry.channel} and update_mode=${entry.update_mode} derive from channel/metadata`);
	ok(entry.artifact_version === rec.artifact_version && entry.version === '1.0.0' && entry.tag === rec.tag, `${c.name}: feed entry preserves exact full artifact_version/base/tag`);

	const html = applyReleaseToHtml(rootHtml, rec);
	const cta = html.match(/<!-- release-cta:start -->([\s\S]*?)<!-- release-cta:end -->/)[1];
	const status = html.match(/<!-- release-status:start -->([\s\S]*?)<!-- release-status:end -->/)[1];

	const expectedBtn = c.expectedChannel === 'stable' ? `Download Sagnis ${rec.version}` : `Download Sagnis ${rec.version} ${c.label}`;
	ok(cta.includes(`>${expectedBtn}</a>`), `${c.name}: compact CTA label is "${expectedBtn}"`);
	const btnText = (cta.match(/<a class="btn btn-cream"[^>]*>([^<]*)<\/a>/) || [])[1] || '';
	ok(btnText === expectedBtn && !btnText.includes(rec.build_id || '---none---'), `${c.name}: hero CTA uses compact base+channel badge without long build ID`);

	if (c.expectedChannel === 'stable') {
		ok(!cta.includes('not stable') && !status.includes('not stable'), `${c.name}: Stable never renders "not stable"`);
		ok(status.includes(`Sagnis ${rec.version} is available`) && !status.includes(`${rec.version} Stable build`), `${c.name}: Stable status heading has no Stable build suffix label`);
	} else {
		ok(cta.includes(`${c.label} channel prerelease — not stable`), `${c.name}: hero note derives ${c.label} not-stable label from channel`);
		ok(!cta.includes('Alpha channel prerelease') || c.expectedChannel === 'alpha', `${c.name}: prerelease label is not hardcoded to Alpha`);
		ok(status.includes(`${c.label} channel · not stable · ${mode === 'signed-native' ? 'signed native updates' : 'manual verified updates'}`), `${c.name}: status pill derives channel and update_mode`);
	}
	ok(html.includes(rec.artifact_version), `${c.name}: full artifact identifier rendered`);

	if (mode === 'signed-native') {
		ok(cta.includes('Signed native updates · manual ZIP fallback') && !cta.includes('Manual verified ZIP updates'), `${c.name}: signed-native hero labels`);
		ok(status.includes(`exact <code>${c.expectedChannel}</code> channel`) && !status.includes('updates use verified manual ZIPs'), `${c.name}: signed-native status references exact channel slug`);
	} else {
		ok(cta.includes('Manual verified ZIP updates') && !cta.includes('Signed native updates'), `${c.name}: manual hero labels`);
		ok(status.includes(`For these ${c.label} builds, updates use verified manual ZIPs`), `${c.name}: manual status copy derives channel label (no generic Alpha/Beta hardcode)`);
	}

	// Full static site verifier must accept each rendered release fixture.
	const caseDir = path.join(tmp, c.name);
	fs.mkdirSync(caseDir, { recursive: true });
	const indexFile = path.join(caseDir, 'index.html');
	const releaseFile = path.join(caseDir, 'release.json');
	fs.writeFileSync(indexFile, html);
	fs.writeFileSync(releaseFile, JSON.stringify(rec, null, '\t') + '\n');

	const verifyRun = spawnSync(process.execPath, [path.join(root, 'scripts/verify-site.mjs')], {
		cwd: root,
		encoding: 'utf8',
		env: { ...process.env, SAGNIS_SITE_RELEASE_FILE: releaseFile, SAGNIS_SITE_INDEX_FILE: indexFile },
	});
	ok(verifyRun.status === 0, `${c.name}: passes verify-site.mjs static verification (${verifyRun.stderr || verifyRun.stdout.slice(0, 300)})`);
	rendered.push({ name: c.name, caseDir, expectedBtn, rec, label: c.label, expectedChannel: c.expectedChannel, mode });
}

// Shared static assets served from temp root (/styles.css, /assets/...) for all cases.
fs.cpSync(path.join(root, 'styles.css'), path.join(tmp, 'styles.css'));
fs.cpSync(path.join(root, 'assets'), path.join(tmp, 'assets'), { recursive: true });

// Serve all rendered fixtures from one local server and check layout in Chromium.
const caseNames = new Set(cases.map((c) => c.name));
const server = http.createServer((req, res) => {
	const cleanPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname).replace(/^\/+/, '');
	const seg = cleanPath.split('/');
	const inCase = caseNames.has(seg[0]);
	const fsRel = inCase ? (seg.length === 1 || seg[1] === '' ? `${seg[0]}/index.html` : seg.slice(1).join('/')) : cleanPath;
	const full = path.resolve(tmp, fsRel || 'index.html');
	if (!full.startsWith(tmp + path.sep)) { res.writeHead(403); res.end(); return; }
	if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end(); return; }
	const ext = path.extname(full);
	const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.ico' ? 'image/x-icon' : 'application/octet-stream';
	res.writeHead(200, { 'Content-Type': type });
	fs.createReadStream(full).pipe(res);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const chromeMac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browser;
try {
	browser = await chromium.launch({ executablePath: fs.existsSync(chromeMac) ? chromeMac : undefined, headless: true });
	const viewports = [
		{ width: 360, height: 800, colorScheme: 'light' },
		{ width: 360, height: 800, colorScheme: 'dark' },
		{ width: 1280, height: 900, colorScheme: 'light' },
	];
	const page = await browser.newPage();
	const pageErrors = [];
	page.on('pageerror', (err) => pageErrors.push(String(err)));
	// Never allow external network requests during fixture layout tests.
	await page.route('**/*', (route) => {
		const u = route.request().url();
		if (u.startsWith(`http://127.0.0.1:${port}/`)) return route.continue();
		return route.abort();
	});

	for (const item of rendered) {
		for (const vp of viewports) {
			await page.setViewportSize({ width: vp.width, height: vp.height });
			await page.emulateMedia({ colorScheme: vp.colorScheme });
			await page.goto(`http://127.0.0.1:${port}/${item.name}/`, { waitUntil: 'load' });
			const layout = await page.evaluate(({ expectedBtn }) => {
				const vw = window.innerWidth;
				const selectors = ['.cta-row', '.hero-note', '#alpha-status', '#alpha-title', '.status-pill', '.status-grid', '.status-grid code'];
				const overflowing = [];
				for (const sel of selectors) {
					for (const el of document.querySelectorAll(sel)) {
						const r = el.getBoundingClientRect();
						if (r.width === 0 && r.height === 0) continue;
						if (r.right > vw + 1 || r.left < -1 || el.scrollWidth > el.clientWidth + 1) {
							overflowing.push({ sel, text: (el.textContent || '').slice(0, 60), right: Math.round(r.right), width: Math.round(r.width), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, vw });
						}
					}
				}
				const heroBtn = document.querySelector('.release-cta a.btn-cream, a.btn-cream');
				return {
					styleSheets: document.styleSheets.length,
					styled: getComputedStyle(document.body).fontFamily !== '',
					docOverflow: document.documentElement.scrollWidth - vw,
					overflowing,
					heroBtnText: heroBtn ? heroBtn.textContent.trim() : null,
				};
			}, { expectedBtn: item.expectedBtn });
			ok(layout.styleSheets >= 1, `${item.name} @${vp.width}px: stylesheet loaded`);
			ok(layout.docOverflow <= 1, `${item.name} @${vp.width}px/${vp.colorScheme}: zero document horizontal overflow (got ${layout.docOverflow})`);
			ok(layout.overflowing.length === 0, `${item.name} @${vp.width}px/${vp.colorScheme}: no release block text/code overflows viewport or its box: ${JSON.stringify(layout.overflowing.slice(0, 3))}`);
			ok(layout.heroBtnText === item.expectedBtn, `${item.name} @${vp.width}px/${vp.colorScheme}: hero CTA text renders exactly "${item.expectedBtn}"`);
		}
	}
	ok(pageErrors.length === 0, `zero uncaught page errors (${JSON.stringify(pageErrors)})`);
} finally {
	if (browser) await browser.close();
	server.close();
	fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`Responsive release layout tests passed (${checks} assertions across ${cases.length} release fixtures and 3 viewports).`);
