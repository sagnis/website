#!/usr/bin/env node
/**
 * Updates channel feeds, signed build/pointer metadata, and (when policy allows) default
 * release CTAs from PUBLISHED sagnis/sagnis-dev releases or the update-metadata mirror.
 *
 * Modes:
 *   release (default): updates unsigned manual channel feed + eligible default hero CTA, and
 *     when the release has signed assets (or --require-signed is set) copies manifest.json
 *     and channel-pointer.json raw bytes verbatim into updates/builds/ and updates/channels/.
 *   backfill: copies a signed build manifest from the update-metadata mirror verbatim into
 *     updates/builds/<artifact_version>.json (immutable; never touches pointers, manual feeds, or hero CTA).
 *   refresh (alias sync): copies signed pointer mirrors <key>-latest.json verbatim into
 *     updates/channels/<key>.json (with sequence/target non-regression checks), plus optional
 *     immutable manifests via --manifests=...
 *
 * Usage:
 *   node scripts/update-release-links.mjs --version=1.0.0 --tag=v1.0.0-build.20261223142500 --channel=alpha
 *   node scripts/update-release-links.mjs --mode=backfill --artifact-version=1.0.0-build.20261223202905
 *   node scripts/update-release-links.mjs --mode=refresh --channels=alpha,beta,stable
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyReleaseToHtml, buildSandboxUrl, validateReleaseRecord } from './release-markup.mjs';
import { artifactFromTag, isBaseVersion, mergeManualFeed, shouldUpdateDefaultRelease, assertChannel, CHANNELS } from './manual-feed.mjs';
import {
	METADATA_MIRROR_BASE,
	parsePointerKey,
	isArtifactVersion,
	validateReleaseSignedPair,
	validateMirrorPointer,
	validateMirrorManifest,
	assertPointerUpdateAllowed,
	planImmutableWrite,
	planFileWriteIfChanged,
	applyPlannedWrites,
} from './signed-metadata.mjs';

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
	const manifestAsset = findAssetByName(payload, 'manifest.json');
	const pointerAsset = findAssetByName(payload, 'channel-pointer.json');
	// update_mode is per release artifact, never inferred from base version.
	// Explicit upstream.update_mode (from runReleaseMode's verified signed-pair flow) wins;
	// otherwise derive from whether both signed assets exist on the release payload.
	const updateMode = upstream.update_mode || (manifestAsset && pointerAsset ? 'signed-native' : 'manual');

	const record = {
		version,
		artifact_version,
		build_id,
		tag,
		channel,
		prerelease: expectedPrerelease,
		update_mode: updateMode,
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
	const ch = record.channel || (record.prerelease === false ? 'stable' : 'alpha');
	return {
		channel: ch,
		version: record.version,
		artifact_version: record.artifact_version || record.version,
		build_id: record.build_id || '',
		tag: record.tag,
		zip_url: record.zip_url,
		checksum_url: record.checksum_url,
		sha256: record.sha256,
		notes_url: record.notes_url,
		prerelease: ch !== 'stable',
		update_mode: record.update_mode || 'manual',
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

export async function fetchBytes(url, label, fetchImpl = globalThis.fetch) {
	const res = await fetchImpl(url, { headers: { Accept: 'application/octet-stream', 'User-Agent': 'sagnis-website-release-links-updater' }, signal: AbortSignal.timeout(30000) });
	if (!res.ok) throw new Error(`Fetching ${label} failed with HTTP ${res.status} (${url})`);
	return Buffer.from(await res.arrayBuffer());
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

async function fetchPublishedReleasePayload(tag, fetchImpl) {
	return JSON.parse(await fetchText(`${RELEASES_API}${encodeURIComponent(tag)}`, 'release API metadata', fetchImpl, 'application/vnd.github+json'));
}

export async function fetchReleaseRecord(version, tag, channel, fetchImpl = globalThis.fetch) {
	assert.ok(isBaseVersion(version), `Invalid base version "${version}"`);
	assertChannel(channel);
	artifactFromTag(version, tag);
	const payload = await fetchPublishedReleasePayload(tag, fetchImpl);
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

function readJsonFile(filePath, label) {
	return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findAssetByName(payload, name) {
	return (Array.isArray(payload.assets) ? payload.assets : []).find((a) => a && a.name === name) || null;
}

/**
 * Mode: release. Validates EVERYTHING (signed pairs, immutable conflicts, pointer
 * non-regression, manual feed, default CTA policy) before writing a single file.
 */
export async function runReleaseMode(opts) {
	const { version, tag, channel, outDir, fetchImpl = globalThis.fetch } = opts;
	assert.ok(isBaseVersion(version), `Invalid base version "${version}"`);
	assertChannel(channel);
	artifactFromTag(version, tag);

	const payload = opts.fixtureRelease
		? readJsonFile(opts.fixtureRelease, 'fixture release')
		: await fetchPublishedReleasePayload(tag, fetchImpl);
	if (payload?.draft !== false) {
		throw new Error(`Refusing to link a non-published release (draft=${JSON.stringify(payload?.draft)}) for tag ${tag}.`);
	}

	const artifactVersion = tag.startsWith('v') ? tag.slice(1) : '';
	const manifestAsset = findAssetByName(payload, 'manifest.json');
	const pointerAsset = findAssetByName(payload, 'channel-pointer.json');
	if (Boolean(manifestAsset) !== Boolean(pointerAsset) && !(opts.fixtureManifest || opts.fixturePointer)) {
		throw new Error('Incomplete signed asset set on release: both manifest.json and channel-pointer.json are required together.');
	}
	const requireSigned = Boolean(opts.requireSigned || opts.fixtureManifest || opts.fixturePointer);
	if (requireSigned && !opts.fixtureManifest && !opts.fixturePointer && !(manifestAsset && pointerAsset)) {
		throw new Error(`Signed mode requested but published release ${tag} is missing required signed assets (manifest.json and/or channel-pointer.json).`);
	}
	if (Boolean(opts.fixtureManifest) !== Boolean(opts.fixturePointer)) {
		throw new Error('Both --fixture-manifest and --fixture-pointer are required together for fixture signed mode.');
	}
	const hasSigned = Boolean(manifestAsset && pointerAsset) || Boolean(opts.fixtureManifest && opts.fixturePointer);

	let checksumText;
	if (opts.fixtureChecksum) {
		checksumText = fs.readFileSync(opts.fixtureChecksum, 'utf8');
	} else {
		const sumAsset = findAssetByName(payload, `sagnis-${artifactVersion}.zip.sha256`);
		if (!sumAsset?.browser_download_url) throw new Error(`Published release ${tag} lacks checksum asset.`);
		checksumText = await fetchText(sumAsset.browser_download_url, 'checksum asset', fetchImpl, 'text/plain');
	}

	// Validate ZIP/checksum/tag/channel facts first (upstream placeholders filled once source is chosen).
	let release = recordFromReleasePayload(payload, checksumText, version, tag, channel, {});

	let plannedSigned = [];
	let manifestPayload = null;
	let pointerKey = null;
	if (hasSigned) {
		let manifestBytes;
		let pointerBytes;
		if (opts.fixtureManifest && opts.fixturePointer) {
			manifestBytes = fs.readFileSync(opts.fixtureManifest);
			pointerBytes = fs.readFileSync(opts.fixturePointer);
		} else {
			const expectedManifestUrl = `${GITHUB_RELEASES_BASE}${tag}/manifest.json`;
			const expectedPointerUrl = `${GITHUB_RELEASES_BASE}${tag}/channel-pointer.json`;
			if (manifestAsset.browser_download_url !== expectedManifestUrl || pointerAsset.browser_download_url !== expectedPointerUrl) {
				throw new Error('Signed release assets have unexpected browser_download_url values.');
			}
			assertGithubUrl(manifestAsset.browser_download_url, 'manifest_url');
			assertGithubUrl(pointerAsset.browser_download_url, 'pointer_url');
			manifestBytes = await fetchBytes(manifestAsset.browser_download_url, 'manifest.json', fetchImpl);
			pointerBytes = await fetchBytes(pointerAsset.browser_download_url, 'channel-pointer.json', fetchImpl);
		}

		const validated = validateReleaseSignedPair(manifestBytes, pointerBytes, {
			version,
			artifactVersion,
			channel,
			checksumSha256: release.sha256,
			zipUrl: release.zip_url,
		});
		manifestPayload = validated.manifestPayload;
		pointerKey = validated.pointerKey;

		// Check non-regression and immutable conflicts BEFORE planning any writes.
		const pointerAbsPath = path.join(outDir, validated.pointerRelPath);
		assertPointerUpdateAllowed(pointerAbsPath, validated.pointerPayload);
		const buildPlan = planImmutableWrite(outDir, `updates/builds/${artifactVersion}.json`, manifestBytes);
		if (buildPlan) plannedSigned.push(buildPlan);
		const pointerPlan = planFileWriteIfChanged(outDir, validated.pointerRelPath, pointerBytes);
		if (pointerPlan) plannedSigned.push(pointerPlan);

		// Populate CTA/feed upstream facts from the signed manifest payload (no raw branch fetch needed).
		release = recordFromReleasePayload(payload, checksumText, version, tag, channel, {
			update_mode: 'signed-native',
			wp_version: manifestPayload.wp_version || manifestPayload.wp_compat || '7.2',
			wp_source_tag: manifestPayload.wp_source_tag || '',
			wp_source_commit: manifestPayload.wp_source_commit || '',
			gutenberg_commit: manifestPayload.gutenberg_commit || '',
			gutenberg_digest: manifestPayload.gutenberg_digest || '',
		});
		release.build_id = manifestPayload.build_id;
		validateReleaseRecord(release);
	} else {
		const defaultUpstream = {
			wp_version: '7.2', wp_source_tag: '7.2.0',
			wp_source_commit: '790d8bafc313b3d151e7bb8f0e87749a56c2038e',
			gutenberg_commit: '616b106293ce00eda335743991c001e58e8f3db3',
			gutenberg_digest: 'sha256:2e154b7bbd746924678ca38aba4428b1caab61c9d6df7a444d4cc71abb73887c',
		};
		const upstream = opts.upstream ? opts.upstream : (opts.fixtureUpstream ? readJsonFile(opts.fixtureUpstream, 'fixture upstream') : (opts.fixtureRelease ? defaultUpstream : await fetchUpstreamLocks(tag, fetchImpl)));
		release = recordFromReleasePayload(payload, checksumText, version, tag, channel, { ...upstream, update_mode: 'manual' });
	}

	const entry = entryFromReleaseRecord(release);
	const feedRelPath = `updates/manual/${channel}.json`;
	const feedPath = path.join(outDir, feedRelPath);
	const priorFeed = fs.existsSync(feedPath) ? readJsonFile(feedPath, 'prior manual feed') : null;
	const feed = mergeManualFeed(priorFeed, entry);

	const defaultReleasePath = path.join(outDir, 'release.json');
	const currentDefault = fs.existsSync(defaultReleasePath) ? readJsonFile(defaultReleasePath, 'current release.json') : { released: false };
	const writes = [...plannedSigned];
	const heroUpdated = shouldUpdateDefaultRelease(currentDefault, entry);
	if (heroUpdated) {
		const htmlPath = path.join(outDir, 'index.html');
		const sourceHtml = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : null;
		if (sourceHtml !== null) {
			const nextHtml = applyReleaseToHtml(sourceHtml, release); // validates record consistency.
			const relWrite = planFileWriteIfChanged(outDir, 'release.json', Buffer.from(JSON.stringify(release, null, '\t') + '\n', 'utf8'));
			const htmlWrite = planFileWriteIfChanged(outDir, 'index.html', Buffer.from(nextHtml, 'utf8'));
			if (relWrite) writes.push(relWrite);
			if (htmlWrite) writes.push(htmlWrite);
		} else {
			const relWrite = planFileWriteIfChanged(outDir, 'release.json', Buffer.from(JSON.stringify(release, null, '\t') + '\n', 'utf8'));
			if (relWrite) writes.push(relWrite);
		}
	}
	const feedWrite = planFileWriteIfChanged(outDir, feedRelPath, Buffer.from(JSON.stringify(feed, null, '\t') + '\n', 'utf8'));
	if (feedWrite) writes.push(feedWrite);

	applyPlannedWrites(writes);

	return {
		artifact_version: release.artifact_version,
		channel,
		signed_deployed: hasSigned,
		pointer_key: pointerKey,
		manifest_artifact: manifestPayload?.artifact_version || null,
		hero_updated: heroUpdated && sourceHtmlExists(outDir),
		wrote_files: writes.map((w) => path.relative(outDir, w.absPath)),
	};
}

function sourceHtmlExists(dir) {
	return fs.existsSync(path.join(dir, 'index.html'));
}

/**
 * Mode: backfill. Copies <artifact_version>.json from the update-metadata mirror verbatim
 * into updates/builds/<artifact_version>.json ONLY (immutable; no pointer or hero changes).
 */
export async function runBackfillMode(opts) {
	const outDir = opts.outDir;
	const artifactVersion = opts.artifactVersion;
	if (!isArtifactVersion(artifactVersion)) throw new Error(`Invalid artifact_version "${artifactVersion}" for backfill mode.`);

	let rawBytes;
	if (opts.fixtureManifest) {
		rawBytes = fs.readFileSync(opts.fixtureManifest);
	} else {
		const base = opts.mirrorBase || METADATA_MIRROR_BASE;
		const url = `${base.replace(/\/$/, '')}/${artifactVersion}.json`;
		rawBytes = await fetchBytes(url, `mirror build manifest ${artifactVersion}`, opts.fetchImpl || globalThis.fetch);
	}
	validateMirrorManifest(rawBytes, artifactVersion);

	const relPath = `updates/builds/${artifactVersion}.json`;
	const w = planImmutableWrite(outDir, relPath, rawBytes);
	applyPlannedWrites(w ? [w] : []);
	return { mode: 'backfill', artifact_version: artifactVersion, path: relPath, uploaded_or_written: Boolean(w), verbatim: true };
}

/**
 * Mode: refresh (alias sync). Copies <pointer-key>-latest.json from public mirror verbatim
 * into updates/channels/<pointer-key>.json (never regressing sequence or target), and optional
 * immutable mirror manifests via `manifests`. Never touches hero CTA or manual feeds.
 */
export async function runRefreshMode(opts) {
	const outDir = opts.outDir;
	const keys = opts.pointerKeys && opts.pointerKeys.length ? opts.pointerKeys : ['alpha', 'beta', 'stable'];
	const manifests = opts.manifests || [];
	const base = opts.mirrorBase || METADATA_MIRROR_BASE;
	const fetchImpl = opts.fetchImpl || globalThis.fetch;

	const writes = [];
	const syncedPointers = [];
	for (const key of keys) {
		parsePointerKey(key);
		let rawBytes;
		if (opts.fixtureDir) {
			const fp = path.join(opts.fixtureDir, `${key}-latest.json`);
			if (!fs.existsSync(fp)) throw new Error(`Fixture pointer mirror missing: ${key}-latest.json`);
			rawBytes = fs.readFileSync(fp);
		} else {
			rawBytes = await fetchBytes(`${base.replace(/\/$/, '')}/${key}-latest.json`, `mirror pointer ${key}-latest.json`, fetchImpl);
		}
		const payload = validateMirrorPointer(rawBytes, key);
		assertPointerUpdateAllowed(path.join(outDir, 'updates', 'channels', `${key}.json`), payload);
		const w = planFileWriteIfChanged(outDir, `updates/channels/${key}.json`, rawBytes);
		if (w) writes.push(w);
		syncedPointers.push({ key, sequence: payload.sequence, artifact_version: payload.artifact_version });
	}

	const syncedManifests = [];
	for (const artifact of manifests) {
		if (!isArtifactVersion(artifact)) throw new Error(`Invalid manifest artifact version in --manifests: "${artifact}"`);
		let rawBytes;
		if (opts.fixtureDir) {
			rawBytes = fs.readFileSync(path.join(opts.fixtureDir, `${artifact}.json`));
		} else {
			rawBytes = await fetchBytes(`${base.replace(/\/$/, '')}/${artifact}.json`, `mirror build manifest ${artifact}`, fetchImpl);
		}
		validateMirrorManifest(rawBytes, artifact);
		const w = planImmutableWrite(outDir, `updates/builds/${artifact}.json`, rawBytes);
		if (w) writes.push(w);
		syncedManifests.push(artifact);
	}

	applyPlannedWrites(writes);
	return { mode: 'refresh', pointers: syncedPointers, manifests: syncedManifests, wrote_files: writes.map((w) => path.relative(outDir, w.absPath)) };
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
	const mode = opts.mode || process.env.MODE || 'release';
	const outDir = opts['out-dir'] ? path.resolve(opts['out-dir']) : root;

	if (mode === 'backfill') {
		let artifactVersion = opts['artifact-version'] || opts.artifact_version || process.env.ARTIFACT_VERSION || '';
		const tag = opts.tag || '';
		if (!artifactVersion && tag.startsWith('v')) artifactVersion = tag.slice(1);
		const res = await runBackfillMode({
			artifactVersion,
			outDir,
			mirrorBase: opts['mirror-base'],
			fixtureManifest: opts['fixture-manifest'],
		});
		console.log(`Backfill mode: copied signed manifest verbatim to ${res.path} (wrote=${res.uploaded_or_written}); pointers, manual feeds, and default CTA unchanged.`);
		return;
	}

	if (mode === 'refresh' || mode === 'sync') {
		const channelsRaw = opts.channels || opts.channel || process.env.CHANNELS || 'alpha,beta,stable';
		const pointerKeys = String(channelsRaw).split(',').map((s) => s.trim()).filter(Boolean);
		const manifests = opts.manifests ? String(opts.manifests).split(',').map((s) => s.trim()).filter(Boolean) : [];
		const res = await runRefreshMode({
			pointerKeys,
			manifests,
			outDir,
			mirrorBase: opts['mirror-base'],
			fixtureDir: opts['fixture-dir'],
		});
		console.log(`Refresh mode (${mode}): synced ${res.pointers.map((p) => p.key).join(', ') || 'none'} verbatim from mirror; ${res.manifests.length} build manifest(s); default CTA and manual feeds unchanged.`);
		return;
	}

	if (mode !== 'release') {
		throw new Error(`Unknown mode "${mode}" (expected release, backfill, refresh, or sync).`);
	}

	const version = opts.version || process.env.VERSION || '';
	const channel = opts.channel || process.env.CHANNEL || '';
	const tag = opts.tag || process.env.TAG || `v${version}`;
	assert.ok(version, 'Pass --version=<base version>');
	assertChannel(channel);

	const requireSigned = Boolean(opts['require-signed'] || opts.require_signed || opts.signed === 'true');
	const res = await runReleaseMode({
		version,
		tag,
		channel,
		outDir,
		requireSigned,
		fixtureRelease: opts['fixture-release'],
		fixtureChecksum: opts['fixture-checksum'],
		fixtureUpstream: opts['fixture-upstream'],
		fixtureManifest: opts['fixture-manifest'],
		fixturePointer: opts['fixture-pointer'],
	});
	if (res.signed_deployed) {
		console.log(`Updated ${channel} manual feed and deployed signed bytes verbatim to updates/builds/${res.artifact_version}.json and updates/channels/${res.pointer_key}.json${res.hero_updated ? '; updated default release CTA' : '; kept existing default release CTA unchanged'}.`);
	} else {
		console.log(`Updated ${channel} manual feed for ${res.artifact_version} (unsigned release assets only; no signed manifest deployed).`);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(`update-release-links failed: ${err.message || err}`);
		process.exit(1);
	});
}
