#!/usr/bin/env node
/**
 * Verifies that a Playground sandbox URL actually boots Sagnis at https://playground.wordpress.net.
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

export async function verifyPlaygroundSandbox({ sandboxUrl, version, timeoutMs = 180000 }) {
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
		while (Date.now() < deadline) {
			for (const frame of page.frames()) {
				try {
					const h1s = await frame.locator('h1').allInnerTexts({ timeout: 2000 });
					if (!h1s.some((t) => t.trim() === 'About Sagnis')) continue;
					const bodyText = await frame.locator('body').innerText({ timeout: 3000 });
					const frameUrl = frame.url();
					if (bodyText.includes(version) && bodyText.includes('7.2')) {
						console.log(`Playground sandbox booted Sagnis ${version} at frame ${frameUrl}`);
						return { ok: true, frameUrl, version };
					}
					lastDiagnostic = `Found About Sagnis in frame ${frameUrl} but version ${version}/7.2 not found yet: ${bodyText.slice(0, 300)}`;
				} catch {
					// Frame navigating/detached — retry.
				}
			}
			await page.waitForTimeout(2000);
			const framesSummary = page.frames().map((f) => f.url()).join(' | ');
			lastDiagnostic = lastDiagnostic || `Frames: ${framesSummary}`;
		}
		const title = await page.title().catch(() => 'unknown');
		throw new Error(`Timed out after ${timeoutMs}ms waiting for Playground to boot Sagnis ${version}. Page title: ${title}. Last state: ${lastDiagnostic}`);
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
	verifyPlaygroundSandbox({ sandboxUrl, version, timeoutMs })
		.then(() => {
			console.log(`Sandbox verification passed for Sagnis ${version}.`);
		})
		.catch((err) => {
			console.error(`Sandbox verification failed: ${err.message || err}`);
			process.exit(1);
		});
}
