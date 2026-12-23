#!/usr/bin/env node
/**
 * Updates release.json and the marked release blocks in index.html for a
 * published sagnis/sagnis-dev GitHub release.
 *
 * Usage:
 *   node scripts/update-release-links.mjs --version=1.0.0-alpha.1 [--tag=v1.0.0-alpha.1]
 *   node scripts/update-release-links.mjs --version=1.0.0-alpha.1 --out-dir=/tmp/site \
 *     --fixture-release=/tmp/release.json --fixture-checksum=/tmp/checksum.txt
 *
 * Safety rules:
 * - Fetches unauthenticated public release metadata from api.github.com.
 * - Fails unless `draft: false` (never links to a draft or unpublished release).
 * - Requires the exact assets `sagnis-<version>.zip` and `sagnis-<version>.zip.sha256`
 *   and fetches the checksum asset to populate `release.json.sha256`.
 * - Replaces only the deterministic marker blocks in index.html.
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyReleaseToHtml, buildSandboxUrl, validateReleaseRecord } from './release-markup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASES_API = 'https://api.github.com/repos/sagnis/sagnis-dev/releases/tags/';

function assertGithubDownloadUrl(url, label) {
	assert.equal(typeof url, 'string', `${label} must be a URL string`);
	const u = new URL(url);
	assert.equal(u.protocol, 'https:', `${label} must use https:`);
	assert.equal(u.host, 'github.com', `${label} must be on github.com`);
}

/**
 * Builds a verified release.json record from GitHub release metadata + checksum text.
 */
export function recordFromReleasePayload(payload, checksumText, version, tag) {
	assert.ok(payload && typeof payload === 'object', 'GitHub release payload must be an object');
	if (payload.draft !== false) {
		throw new Error(`Refusing to link a non-published release (draft=${JSON.stringify(payload.draft)}) for tag ${tag}.`);
	}
	if (payload.tag_name !== tag) {
		throw new Error(`Release tag_name (${payload.tag_name}) does not match expected tag ${tag}.`);
	}
	if (payload.html_url) {
		assert.equal(new URL(payload.html_url).host, 'github.com', 'Release html_url must be on github.com');
	}
	const expectedZipName = `sagnis-${version}.zip`;
	const expectedSumName = `${expectedZipName}.sha256`;
	const assets = Array.isArray(payload.assets) ? payload.assets : [];
	const zipAsset = assets.find((a) => a && a.name === expectedZipName);
	const sumAsset = assets.find((a) => a && a.name === expectedSumName);
	if (!zipAsset || !zipAsset.browser_download_url) {
		throw new Error(`Published release ${tag} is missing required asset ${expectedZipName}.`);
	}
	if (!sumAsset || !sumAsset.browser_download_url) {
		throw new Error(`Published release ${tag} is missing required asset ${expectedSumName}.`);
	}
	assertGithubDownloadUrl(zipAsset.browser_download_url, 'zip_url');
	assertGithubDownloadUrl(sumAsset.browser_download_url, 'checksum_url');
	assert.ok(zipAsset.browser_download_url.includes(`/releases/download/${tag}/`), 'zip_url is not under expected release tag path');

	const match = String(checksumText || '').match(/\b([a-f0-9]{64})\b/i);
	if (!match) {
		throw new Error(`Checksum asset ${expectedSumName} did not contain a valid 64-char SHA-256 digest.`);
	}
	const sha256 = match[1].toLowerCase();
	const notesUrl = typeof payload.html_url === 'string' && payload.html_url
		? payload.html_url
		: `https://github.com/sagnis/sagnis-dev/releases/tag/${encodeURIComponent(tag)}`;

	const record = {
		version,
		tag,
		released: true,
		zip_url: zipAsset.browser_download_url,
		sha256,
		checksum_url: sumAsset.browser_download_url,
		notes_url: notesUrl,
		sandbox_url: buildSandboxUrl(zipAsset.browser_download_url),
	};
	return validateReleaseRecord(record);
}

export async function fetchReleaseRecord(version, tag, fetchImpl = globalThis.fetch) {
	assert.match(version, /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/, `Invalid semver version "${version}"`);
	assert.equal(tag, `v${version}`, `Tag must be v<version> (got ${tag} for ${version})`);

	const headers = {
		Accept: 'application/vnd.github+json',
		'X-GitHub-Api-Version': '2022-11-28',
		'User-Agent': 'sagnis-website-release-links-updater',
	};

	const apiRes = await fetchImpl(`${RELEASES_API}${encodeURIComponent(tag)}`, { headers, signal: AbortSignal.timeout(30000) });
	if (!apiRes.ok) {
		throw new Error(`GitHub release API returned HTTP ${apiRes.status} for tag ${tag} (is it published and public?).`);
	}
	const payload = await apiRes.json();

	// Never fetch or link checksums before confirming draft === false.
	if (payload.draft !== false) {
		throw new Error(`Refusing to link a draft release (draft=${JSON.stringify(payload.draft)}) for tag ${tag}.`);
	}
	const sumAsset = Array.isArray(payload.assets)
		? payload.assets.find((a) => a && a.name === `sagnis-${version}.zip.sha256`)
		: null;
	assert.ok(sumAsset && sumAsset.browser_download_url, `Release ${tag} lacks asset sagnis-${version}.zip.sha256`);
	assertGithubDownloadUrl(sumAsset.browser_download_url, 'checksum_url');

	const sumRes = await fetchImpl(sumAsset.browser_download_url, {
		headers: { 'User-Agent': 'sagnis-website-release-links-updater' },
		signal: AbortSignal.timeout(30000),
	});
	if (!sumRes.ok) {
		throw new Error(`Fetching checksum asset returned HTTP ${sumRes.status} for ${tag}.`);
	}
	const checksumText = await sumRes.text();
	return recordFromReleasePayload(payload, checksumText, version, tag);
}

export function writeReleaseFiles(targetDir, release, sourceHtml) {
	validateReleaseRecord(release);
	const html = applyReleaseToHtml(sourceHtml, release);
	fs.mkdirSync(targetDir, { recursive: true });
	fs.writeFileSync(path.join(targetDir, 'release.json'), JSON.stringify(release, null, '\t') + '\n');
	fs.writeFileSync(path.join(targetDir, 'index.html'), html);
}

function parseArgs(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			if (eq !== -1) {
				opts[arg.slice(2, eq)] = arg.slice(eq + 1);
			} else {
				const key = arg.slice(2);
				const next = argv[i + 1];
				if (next && !next.startsWith('--')) {
					opts[key] = next;
					i++;
				} else {
					opts[key] = true;
				}
			}
		}
	}
	return opts;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const version = opts.version || process.env.VERSION || '';
	const tag = opts.tag || process.env.TAG || `v${version}`;
	assert.ok(version, 'Pass --version=<version> (without leading v)');

	let release;
	if (opts['fixture-release']) {
		const payload = JSON.parse(fs.readFileSync(opts['fixture-release'], 'utf8'));
		const checksumText = opts['fixture-checksum']
			? fs.readFileSync(opts['fixture-checksum'], 'utf8')
			: (() => {
					const sumAsset = (payload.assets || []).find((a) => a && a.name === `sagnis-${version}.zip.sha256`);
					return sumAsset ? String(sumAsset.checksum_text || '') : '';
				})();
		release = recordFromReleasePayload(payload, checksumText, version, tag);
	} else {
		release = await fetchReleaseRecord(version, tag);
	}

	const sourceHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
	const outDir = opts['out-dir'] ? path.resolve(opts['out-dir']) : root;
	writeReleaseFiles(outDir, release, sourceHtml);
	console.log(`Updated release.json (released=${release.released}, version=${release.version}) and index.html release blocks in ${outDir}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(`update-release-links failed: ${err.message || err}`);
		process.exit(1);
	});
}
