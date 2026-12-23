#!/usr/bin/env node
/**
 * Updates unsigned channel manual feeds and (when policy allows) default release CTAs
 * from a PUBLISHED sagnis/sagnis-dev GitHub release.
 *
 * Usage:
 *   node scripts/update-release-links.mjs --version=1.0.0 --tag=v1.0.0-build.20261223142500 --channel=alpha
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyReleaseToHtml, buildSandboxUrl, validateReleaseRecord } from './release-markup.mjs';
import { artifactFromTag, isBaseVersion, mergeManualFeed, shouldUpdateDefaultRelease, assertChannel } from './manual-feed.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASES_API = 'https://api.github.com/repos/sagnis/sagnis-dev/releases/tags/';
const GITHUB_RELEASES_BASE = 'https://github.com/sagnis/sagnis-dev/releases/download/';

function assertGithubUrl(url, label) {
	assert.equal(typeof url, 'string', `${label} must be a URL string`);
	const u = new URL(url);
	assert.equal(u.protocol, 'https:', `${label} must use https:`);
	assert.equal(u.host, 'github.com', `${label} must be on github.com`);
	assert.ok(u.pathname.startsWith('/sagnis/sagnis-dev/releases/'), `${label} must belong to sagnis/sagnis-dev releases`);
}

export function recordFromReleasePayload(payload, checksumText, version, tag, channel = null, upstream = {}) {
	assertChannel(channel || (payload?.prerelease === false ? 'stable' : 'alpha'));
	channel = channel || (payload.prerelease === false ? 'stable' : 'alpha');
	assert.ok(payload && typeof payload === 'object', 'GitHub release payload must be an object');
	if (payload.draft !== false) {
		throw new Error(`Refusing to link a non-published release (draft=${JSON.stringify(payload.draft)}) for tag ${tag}.`);
	}
	assert.equal(payload.tag_name, tag, `Release tag_name (${payload.tag_name}) does not match expected tag ${tag}.`);
	const { artifact_version, build_id } = artifactFromTag(version, tag);
	const expectedPrerelease = channel !== 'stable';
	assert.equal(Boolean(payload.prerelease), expectedPrerelease, `GitHub prerelease=${payload.prerelease} does not match channel ${channel}.`);
	if (channel === 'stable' && artifact_version !== version) {
		throw new Error('Stable channel requires a plain artifact version without build suffix.');
	}
	if (channel !== 'stable' && artifact_version === version) {
		throw new Error('Alpha/Beta channels require a full <base>-build.<UTC> tag.');
	}
	if (payload.html_url) assertGithubUrl(payload.html_url, 'html_url');

	const expectedZipName = `sagnis-${artifact_version}.zip`;
	const expectedSumName = `${expectedZipName}.sha256`;
	const assets = Array.isArray(payload.assets) ? payload.assets : [];
	const zipAsset = assets.find((a) => a && a.name === expectedZipName);
	const sumAsset = assets.find((a) => a && a.name === expectedSumName);
	if (!zipAsset || !zipAsset.browser_download_url) throw new Error(`Published release ${tag} is missing required asset ${expectedZipName}.`);
	if (!sumAsset || !sumAsset.browser_download_url) throw new Error(`Published release ${tag} is missing required asset ${expectedSumName}.`);
	assertGithubUrl(zipAsset.browser_download_url, 'zip_url');
	assertGithubUrl(sumAsset.browser_download_url, 'checksum_url');
	assert.equal(new URL(zipAsset.browser_download_url).pathname, `/sagnis/sagnis-dev/releases/download/${tag}/${expectedZipName}`, 'zip_url is not under expected tag/artifact path');
	assert.equal(zipAsset.browser_download_url, `${GITHUB_RELEASES_BASE}${tag}/${expectedZipName}`, 'zip_url differs from canonical GitHub download URL');
	assert.equal(sumAsset.browser_download_url, `${zipAsset.browser_download_url}.sha256`, 'checksum_url must be ZIP URL + .sha256');

	const match = String(checksumText || '').match(/\b([a-f0-9]{64})\b/i);
	if (!match) throw new Error(`Checksum asset ${expectedSumName} did not contain a valid 64-char SHA-256 digest.`);
	const sha256 = match[1].toLowerCase();
	const notesUrl = payload.html_url || `https://github.com/sagnis/sagnis-dev/releases/tag/${encodeURIComponent(tag)}`;

	const record = {
		version,
		artifact_version,
		build_id,
		tag,
		channel,
		released: true,
		zip_url: zipAsset.browser_download_url,
		sha256,
		checksum_url: sumAsset.browser_download_url,
		notes_url: notesUrl,
		sandbox_url: buildSandboxUrl(zipAsset.browser_download_url),
		wp_version: upstream.wp_version || '7.2',
		wp_source_tag: upstream.wp_source_tag || upstream.tag || '7.2.0',
		wp_source_commit: upstream.wp_source_commit || upstream.commit || '',
		gutenberg_commit: upstream.gutenberg_commit || '',
		gutenberg_digest: upstream.gutenberg_digest || '',
		published_at: payload.published_at || '',
	};
	return validateReleaseRecord(record);
}

export function entryFromReleaseRecord(record) {
	return {
		channel: record.channel,
		version: record.version,
		artifact_version: record.artifact_version || record.version,
		build_id: record.build_id || '',
		tag: record.tag,
		zip_url: record.zip_url,
		checksum_url: record.checksum_url,
		sha256: record.sha256,
		notes_url: record.notes_url,
		prerelease: record.channel !== 'stable',
		wp_version: record.wp_version || '7.2',
		wp_source_tag: record.wp_source_tag || '',
		wp_source_commit: record.wp_source_commit || '',
		gutenberg_commit: record.gutenberg_commit || '',
		gutenberg_digest: record.gutenberg_digest || '',
		published_at: record.published_at || '',
	};
}

async function fetchText(url, label, fetchImpl = globalThis.fetch, accept = '*/*') {
	const headers = { Accept: accept, 'User-Agent': 'sagnis-website-release-links-updater' };
	if (url.includes('api.github.com')) headers['X-GitHub-Api-Version'] = '2022-11-28';
	const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30000) });
	if (!res.ok) throw new Error(`Fetching ${label} failed with HTTP ${res.status} (${url})`);
	return res.text();
}

export async function fetchUpstreamLocks(tag, fetchImpl = globalThis.fetch) {
	const baseUrl = `https://raw.githubusercontent.com/sagnis/sagnis-dev/${encodeURIComponent(tag)}`;
	const baseline = JSON.parse(await fetchText(`${baseUrl}/wordpress-baseline.json`, 'baseline JSON', fetchImpl, 'application/json'));
	const pkg = JSON.parse(await fetchText(`${baseUrl}/package.json`, 'package.json', fetchImpl, 'application/json'));
	assert.ok(baseline && typeof baseline.tag === 'string' && typeof baseline.version === 'string' && /^[0-9a-f]{40}$/.test(baseline.commit), 'Invalid baseline metadata in tag');
	assert.ok(pkg?.gutenberg?.sha && pkg?.gutenberg?.digest, 'Missing Gutenberg lock in package.json');
	return {
		wp_version: baseline.version,
		wp_source_tag: baseline.tag,
		wp_source_commit: baseline.commit,
		gutenberg_commit: pkg.gutenberg.sha,
		gutenberg_digest: pkg.gutenberg.digest,
	};
}

export async function fetchReleaseRecord(version, tag, channel, fetchImpl = globalThis.fetch) {
	assert.ok(isBaseVersion(version), `Invalid base version "${version}"`);
	assertChannel(channel);
	artifactFromTag(version, tag);
	const payload = JSON.parse(await fetchText(`${RELEASES_API}${encodeURIComponent(tag)}`, 'release API metadata', fetchImpl, 'application/vnd.github+json'));
	if (payload.draft !== false) throw new Error(`Refusing draft release ${tag}.`);
	const { artifact_version } = artifactFromTag(version, tag);
	const sumAsset = Array.isArray(payload.assets) ? payload.assets.find((a) => a && a.name === `sagnis-${artifact_version}.zip.sha256`) : null;
	assert.ok(sumAsset?.browser_download_url, `Release lacks checksum asset for ${artifact_version}`);
	assertGithubUrl(sumAsset.browser_download_url, 'checksum_url');
	const checksumText = await fetchText(sumAsset.browser_download_url, 'checksum asset', fetchImpl, 'text/plain');
	const upstream = await fetchUpstreamLocks(tag, fetchImpl);
	return recordFromReleasePayload(payload, checksumText, version, tag, channel, upstream);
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
			if (eq !== -1) opts[arg.slice(2, eq)] = arg.slice(eq + 1);
			else opts[arg.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
		}
	}
	return opts;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const version = opts.version || process.env.VERSION || '';
	const channel = opts.channel || process.env.CHANNEL || '';
	const tag = opts.tag || process.env.TAG || `v${version}`;
	assert.ok(version, 'Pass --version=<base version>');
	assertChannel(channel);

	let release;
	let upstream;
	if (opts['fixture-release']) {
		const payload = JSON.parse(fs.readFileSync(opts['fixture-release'], 'utf8'));
		const checksumText = fs.readFileSync(opts['fixture-checksum'], 'utf8');
		upstream = opts['fixture-upstream']
			? JSON.parse(fs.readFileSync(opts['fixture-upstream'], 'utf8'))
			: { wp_version: '7.2', wp_source_tag: '7.2.0', wp_source_commit: '790d8bafc313b3d151e7bb8f0e87749a56c2038e', gutenberg_commit: '616b106293ce00eda335743991c001e58e8f3db3', gutenberg_digest: 'sha256:2e154b7bbd746924678ca38aba4428b1caab61c9d6df7a444d4cc71abb73887c' };
		release = recordFromReleasePayload(payload, checksumText, version, tag, channel, upstream);
	} else {
		release = await fetchReleaseRecord(version, tag, channel);
	}

	const outDir = opts['out-dir'] ? path.resolve(opts['out-dir']) : root;
	const entry = entryFromReleaseRecord(release);
	const feedPath = path.join(outDir, 'updates', 'manual', `${channel}.json`);
	const priorFeed = fs.existsSync(feedPath) ? JSON.parse(fs.readFileSync(feedPath, 'utf8')) : null;
	const feed = mergeManualFeed(priorFeed, entry);
	fs.mkdirSync(path.dirname(feedPath), { recursive: true });
	fs.writeFileSync(feedPath, JSON.stringify(feed, null, '\t') + '\n');

	const defaultReleasePath = path.join(outDir, 'release.json');
	const currentDefault = fs.existsSync(defaultReleasePath) ? JSON.parse(fs.readFileSync(defaultReleasePath, 'utf8')) : { released: false };
	if (shouldUpdateDefaultRelease(currentDefault, entry)) {
		const sourceHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
		writeReleaseFiles(outDir, release, sourceHtml);
		console.log(`Updated ${channel} manual feed and default release.json/CTA for ${release.artifact_version}.`);
	} else {
		console.log(`Updated ${channel} manual feed for ${release.artifact_version}; kept existing default release CTA unchanged.`);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(`update-release-links failed: ${err.message || err}`);
		process.exit(1);
	});
}
