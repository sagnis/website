#!/usr/bin/env node
/**
 * Verifies that a Playground sandbox URL actually boots Sagnis at https://playground.wordpress.net
 * AND that site title and sample post/page/comment content come from Sagnis's filters (not stock WP).
 *
 * Usage:
 *   node scripts/verify-sandbox.mjs [--release-file=release.json] [--timeout-ms=180000]
 *   node scripts/verify-sandbox.mjs --url="https://playground.wordpress.net/#..." --version=1.0.0-alpha.1
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { SANDBOX_SITE_TITLE } from './release-markup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Asserts that sandbox sample content and site title were produced by Sagnis's filters,
 * not Playground's pre-unzip stock WordPress install (#131).
 */
export async function verifySandboxSampleDefaults(frame, expectedTitle = SANDBOX_SITE_TITLE) {
	const data = await frame.evaluate(async (title) => {
		const getJson = async (p) => {
			const r = await fetch(p, { credentials: 'same-origin' });
			return { status: r.status, data: await r.json() };
		};
		const [posts, pages, comments] = await Promise.all([
			getJson('/index.php?rest_route=/wp/v2/posts&per_page=20'),
			getJson('/index.php?rest_route=/wp/v2/pages&per_page=20'),
			getJson('/index.php?rest_route=/wp/v2/comments&per_page=20'),
		]);
		// Browser Playground serves admin under a /scope:.../ prefix on wpsandbox.wordpress.net.
		// Use the already-loaded admin page title/body for blogname assertions (avoids
		// front-end canonical-redirect rewrites) and scope-aware URLs for admin checks.
		const scopeBase = location.pathname.replace(/\/wp-admin\/[^/]*$/, '');
		const addSiteRes = await fetch(location.origin + scopeBase + '/wp-admin/network/site-new.php', { credentials: 'same-origin' });
		const addSiteHtml = await addSiteRes.text();
		const titleTag = document.title || '';
		const homeText = document.body.textContent || '';
		const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => ({
			href: l.href,
			loaded: !!l.sheet,
		}));
		const scripts = Array.from(document.querySelectorAll('script[src]')).map((s) => s.src);
		const scopedOrigin = location.origin + scopeBase;
		const badAssetUrls = [
			...styles.map((s) => s.href),
			...scripts,
		].filter((u) => !u.startsWith(scopedOrigin + '/') && !u.startsWith('https://playground.wordpress.net/') && !u.startsWith(location.origin + '/releases/'));
		return {
			posts, pages, comments, titleTag,
			hasMyWpWebsite: titleTag.includes('My WordPress Website') || homeText.includes('My WordPress Website'),
			expectedTitle: title,
			addSiteStatus: addSiteRes.status,
			addSiteUrl: addSiteRes.url,
			addSiteDisabledMsg: addSiteHtml.includes('Multisite support is not enabled'),
			hasAddSiteForm: addSiteHtml.includes('id="site-address"') || addSiteHtml.includes("name='blog[domain]'") || addSiteHtml.includes('name="blog[domain]"'),
			stylesTotal: styles.length,
			stylesLoaded: styles.filter((s) => s.loaded).length,
			badAssetUrls: badAssetUrls.slice(0, 5),
		};
	}, expectedTitle);

	assert.ok(data.stylesTotal >= 3, `Expected admin stylesheets on About page, found ${data.stylesTotal}`);
	assert.equal(data.stylesLoaded, data.stylesTotal, `Failed to load ${data.stylesTotal - data.stylesLoaded} CSS stylesheets (demo is unstyled)`);
	assert.equal(data.badAssetUrls.length, 0, `CSS/JS asset URLs point outside the Playground scope (e.g. internal loopback): ${JSON.stringify(data.badAssetUrls)}`);

	assert.ok(!data.addSiteDisabledMsg, 'Sandbox reported "Multisite support is not enabled"');
	assert.equal(data.addSiteStatus, 200, `Network Admin Add Site returned HTTP ${data.addSiteStatus} (sandbox is not booting as Multisite)`);
	assert.ok(!data.addSiteUrl.includes('wp-login.php'), `Add Site redirected to login instead of Network Admin (${data.addSiteUrl})`);
	assert.ok(data.hasAddSiteForm, 'Add Site form is missing — sandbox is not running as Multisite with a super-admin session');
	assert.equal(data.hasMyWpWebsite, false, `Sandbox shows Playground default "My WordPress Website" (title tag: ${data.titleTag})`);
	assert.ok(data.titleTag.includes(expectedTitle), `Front page <title> should include "${expectedTitle}" (got "${data.titleTag}")`);

	assert.equal(data.posts.status, 200, `REST posts returned HTTP ${data.posts.status}`);
	assert.ok(Array.isArray(data.posts.data) && data.posts.data.length === 1, `Expected exactly 1 published sample post, got ${data.posts.data?.length}`);
	const postHtml = data.posts.data[0].content?.rendered || '';
	assert.ok(!postHtml.includes('Welcome to WordPress'), `Sample post still has stock WordPress copy: ${postHtml}`);
	assert.ok(postHtml.includes('Sagnis'), `Sample post is missing Sagnis branding: ${postHtml}`);

	assert.equal(data.pages.status, 200, `REST pages returned HTTP ${data.pages.status}`);
	const publishedSlugs = data.pages.data.map((p) => p.slug);
	assert.deepEqual(publishedSlugs, ['sample-page'], `Expected only published sample-page (Privacy Policy stays draft), got ${JSON.stringify(publishedSlugs)}`);
	const pageHtml = data.pages.data[0].content?.rendered || '';
	assert.ok(!pageHtml.includes('As a new WordPress user') && pageHtml.includes('As a new Sagnis user'), `Sample Page CTA not Sagnis-branded: ${pageHtml.slice(-400)}`);

	assert.equal(data.comments.status, 200, `REST comments returned HTTP ${data.comments.status}`);
	assert.ok(Array.isArray(data.comments.data) && data.comments.data.length === 1, `Expected exactly 1 approved comment, got ${data.comments.data?.length}`);
	const c = data.comments.data[0];
	assert.equal(c.author_name, 'A Sagnis Commenter', `Comment author mismatch: ${c.author_name}`);
	assert.equal(c.author_url, 'https://sagnis.dev/', `Comment author URL mismatch: ${c.author_url}`);

	return { blogname: expectedTitle, postSlug: data.posts.data[0].slug, commentAuthor: c.author_name };
}

function parseArgs(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			if (eq !== -1) opts[arg.slice(2, eq)] = arg.slice(eq + 1);
			else opts[arg.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
		}
	}
	return opts;
}

export async function verifyPlaygroundSandbox({ sandboxUrl, version, timeoutMs = 180000, expectedTitle = SANDBOX_SITE_TITLE }) {
	const launchOptions = { headless: true };
	const chromeMac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	const browser = await (async () => {
		try {
			return await chromium.launch(launchOptions);
		} catch (err) {
			if (fs.existsSync(chromeMac)) return chromium.launch({ ...launchOptions, executablePath: chromeMac });
			throw err;
		}
	})();

	try {
		const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
		await page.goto(sandboxUrl, { timeout: 90000, waitUntil: 'domcontentloaded' });

		const deadline = Date.now() + timeoutMs;
		let lastDiagnostic = '';
		let bootFrame = null;
		let bootFrameUrl = '';
		while (Date.now() < deadline && !bootFrame) {
			for (const frame of page.frames()) {
				try {
					const h1s = await frame.locator('h1').allInnerTexts({ timeout: 2000 });
					if (!h1s.some((t) => t.trim() === 'About Sagnis')) continue;
					const bodyText = await frame.locator('body').innerText({ timeout: 3000 });
					if (bodyText.includes(version) && bodyText.includes('7.2')) {
						bootFrame = frame;
						bootFrameUrl = frame.url();
						break;
					}
					lastDiagnostic = `Found About Sagnis in frame ${frame.url()} but version ${version}/7.2 not found yet: ${bodyText.slice(0, 300)}`;
				} catch {
					// Frame navigating/detached — retry.
				}
			}
			if (!bootFrame) {
				await page.waitForTimeout(2000);
				if (!lastDiagnostic) lastDiagnostic = `Frames: ${page.frames().map((f) => f.url()).join(' | ')}`;
			}
		}
		if (!bootFrame) {
			const title = await page.title().catch(() => 'unknown');
			throw new Error(`Timed out after ${timeoutMs}ms waiting for Playground to boot Sagnis ${version}. Page title: ${title}. Last state: ${lastDiagnostic}`);
		}
		console.log(`Playground sandbox booted Sagnis ${version} at frame ${bootFrameUrl}`);
		// Outside retry catch: sample/title mismatches fail fast with explicit assertion errors.
		const defaults = await verifySandboxSampleDefaults(bootFrame, expectedTitle);
		console.log(`Sandbox sample defaults verified: title="${defaults.blogname}", comment author="${defaults.commentAuthor}"`);
		return { ok: true, frameUrl: bootFrameUrl, version, defaults };
	} finally {
		await browser.close();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	const opts = parseArgs(process.argv.slice(2));
	const releaseFile = opts['release-file'] ? path.resolve(opts['release-file']) : path.join(root, 'release.json');
	const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
	const sandboxUrl = opts.url || release.sandbox_url;
	const version = opts.version || release.version;
	assert.ok(sandboxUrl && version, 'release.json must have released sandbox_url and version (or pass --url and --version)');
	const timeoutMs = Number(opts['timeout-ms'] || 180000);
	const expectedTitle = typeof opts['expected-title'] === 'string' ? opts['expected-title'] : SANDBOX_SITE_TITLE;
	verifyPlaygroundSandbox({ sandboxUrl, version, timeoutMs, expectedTitle })
		.then(() => {
			console.log(`Sandbox verification passed for Sagnis ${version}.`);
		})
		.catch((err) => {
			console.error(`Sandbox verification failed: ${err.message || err}`);
			process.exit(1);
		});
}
