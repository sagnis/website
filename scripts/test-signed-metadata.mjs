#!/usr/bin/env node
/**
 * Unit and fixture tests for signed build manifest / channel pointer publication (#93).
 * Self-contained: uses Node crypto Ed25519 test keypairs and mock fetch implementations.
 * Website never modifies signed bytes — tests assert exact byte-for-byte preservation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyReleaseToHtml, validateReleaseRecord, effectiveUpdateMode } from './release-markup.mjs';
import { runReleaseMode, runBackfillMode, runRefreshMode, recordFromReleasePayload, entryFromReleaseRecord } from './update-release-links.mjs';
import { METADATA_MIRROR_BASE } from './signed-metadata.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagnis-signed-meta-test-'));
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// Throwaway test Ed25519 keypair (never production keys).
const { privateKey } = crypto.generateKeyPairSync('ed25519');

function canonicalize(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

function signEnvelope(payload, spacing = 'compact') {
	const canonical = Buffer.from(canonicalize(payload), 'utf8');
	const signature = crypto.sign(null, canonical, privateKey).toString('base64');
	const env = { schema_version: 1, key_id: 'test-website-fixture', payload, signature };
	if (spacing === 'weird') {
		// Non-standard whitespace formatting proves bytes are copied verbatim, never re-stringified.
		return Buffer.from(JSON.stringify(env, null, 4) + '\n\n   \n', 'utf8');
	}
	return Buffer.from(JSON.stringify(env, null, 2) + '\n', 'utf8');
}

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeBuildFixtures({ version = '1.0.0', artifact = `${version}-build.20261223203000`, buildId = '20261223203000', tag = `v${version}`, channel = 'alpha', sequence = 1800000001, zipBytes = Buffer.from('fake-zip-content-1') } = {}) {
	if (channel === 'alpha' || channel === 'beta') {
		if (!tag.includes('-build.')) tag = `v${artifact}`;
	} else if (tag !== `v${version}`) {
		tag = `v${artifact}`;
	}
	const sha256 = sha256Hex(zipBytes);
	const zipUrl = `https://github.com/sagnis/sagnis-dev/releases/download/${tag}/sagnis-${artifact}.zip`;
	const sumUrl = `${zipUrl}.sha256`;
	const notesUrl = `https://github.com/sagnis/sagnis-dev/releases/tag/${tag}`;
	const manifestPayload = {
		type: 'release_manifest',
		version,
		artifact_version: artifact,
		build_id: buildId,
		sequence,
		issued_at: '2026-12-23T20:30:00Z',
		source_commit: 'a'.repeat(40),
		wp_compat: '7.2',
		wp_version: '7.2',
		wp_source_tag: '7.2.0',
		wp_source_commit: 'b'.repeat(40),
		gutenberg_commit: 'c'.repeat(40),
		gutenberg_digest: 'sha256:' + 'd'.repeat(64),
		wp_db_version: 64486,
		requires_php: '7.4',
		change: { sagnis: 'patch', wordpress: 'none', gutenberg: 'none' },
		package_url: zipUrl,
		sha256,
		size: zipBytes.length,
		notes_url: notesUrl,
	};
	const manifestBytes = signEnvelope(manifestPayload, 'weird');
	const pointerPayload = {
		type: 'channel_pointer',
		channel,
		stage: channel,
		version,
		artifact_version: artifact,
		build_id: buildId,
		manifest_url: `https://sagnis.org/updates/builds/${artifact}.json`,
		sequence: sequence + 100,
		issued_at: '2026-12-23T20:30:01Z',
		expires_at: '2027-01-06T20:30:01Z',
		minimum_safe_sequence: 0,
		yanked_builds: [],
	};
	const pointerBytes = signEnvelope(pointerPayload, 'weird');
	const releasePayload = {
		tag_name: tag,
		draft: false,
		prerelease: channel !== 'stable',
		html_url: notesUrl,
		published_at: '2026-12-23T20:35:00Z',
		assets: [
			{ name: `sagnis-${artifact}.zip`, browser_download_url: zipUrl },
			{ name: `sagnis-${artifact}.zip.sha256`, browser_download_url: sumUrl },
			{ name: 'manifest.json', browser_download_url: `${GITHUB_RELEASE_DOWNLOAD(tag)}/manifest.json` },
			{ name: 'channel-pointer.json', browser_download_url: `${GITHUB_RELEASE_DOWNLOAD(tag)}/channel-pointer.json` },
		],
	};
	const checksumText = `${sha256}  sagnis-${artifact}.zip\n`;
	return { version, artifact, buildId, tag, channel, sha256, zipUrl, sumUrl, notesUrl, manifestPayload, pointerPayload, manifestBytes, pointerBytes, releasePayload, checksumText };
}

function GITHUB_RELEASE_DOWNLOAD(tag) {
	return `https://github.com/sagnis/sagnis-dev/releases/download/${tag}`;
}

function makeMockFetch(routes, calls = []) {
	return async (url) => {
		calls.push(url);
		if (!routes.has(url)) {
			return new Response('not found', { status: 404 });
		}
		const val = routes.get(url);
		if (val instanceof Uint8Array || typeof val === 'string') return new Response(val, { status: 200 });
		if (typeof val === 'object' && val.status) return new Response(val.body ?? '', { status: val.status });
		return new Response(JSON.stringify(val), { status: 200, headers: { 'content-type': 'application/json' } });
	};
}

function routesForRelease(fx, overrides = {}) {
	const map = new Map();
	map.set(`https://api.github.com/repos/sagnis/sagnis-dev/releases/tags/${fx.tag}`, overrides.releaseMeta || fx.releasePayload);
	map.set(fx.sumUrl, overrides.checksumText || fx.checksumText);
	if (overrides.omitManifest !== true) map.set(`${fx.zipUrl.replace(/\/[^/]+$/, '')}/manifest.json`, overrides.manifestBytes || fx.manifestBytes);
	if (overrides.omitPointer !== true) map.set(`${fx.zipUrl.replace(/\/[^/]+$/, '')}/channel-pointer.json`, overrides.pointerBytes || fx.pointerBytes);
	return map;
}

function seedSite(dir, currentRelease = null) {
	fs.mkdirSync(dir, { recursive: true });
	const initialRelease = currentRelease || JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8'));
	fs.copyFileSync(path.join(root, 'index.html'), path.join(dir, 'index.html'));
	fs.copyFileSync(path.join(root, '.nojekyll'), path.join(dir, '.nojekyll'));
	if (!fs.existsSync(path.join(dir, 'assets'))) fs.cpSync(path.join(root, 'assets'), path.join(dir, 'assets'), { recursive: true });
	const html = applyReleaseToHtml(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), initialRelease);
	fs.writeFileSync(path.join(dir, 'index.html'), html);
	fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify(initialRelease, null, '\t') + '\n');
}

const preReleaseInitial = { version: null, tag: null, released: false, zip_url: null, sha256: null, checksum_url: null, notes_url: null, sandbox_url: null };

try {
	// 1. Verbatim bytes preserved + manual feed updated + hero CTA fields from signed release.
	{
		const fx = makeBuildFixtures();
		const site = path.join(tmp, 'case1');
		seedSite(site, preReleaseInitial);
		const res = await runReleaseMode({ version: fx.version, tag: fx.tag, channel: 'alpha', outDir: site, requireSigned: true, fetchImpl: makeMockFetch(routesForRelease(fx)) });
		ok(res.signed_deployed && res.pointer_key === 'alpha', 'signed assets detected and deployed');
		const diskManifest = fs.readFileSync(path.join(site, 'updates/builds', `${fx.artifact}.json`));
		const diskPointer = fs.readFileSync(path.join(site, 'updates/channels/alpha.json'));
		ok(diskManifest.equals(fx.manifestBytes), 'manifest.json copied byte-for-byte verbatim (including unusual whitespace)');
		ok(diskPointer.equals(fx.pointerBytes), 'channel-pointer.json copied byte-for-byte verbatim');
		ok(fs.existsSync(path.join(site, 'updates/builds', `${fx.artifact}.json`)) && !fs.existsSync(path.join(site, 'updates/channels/manifest.json')), 'correct directory placement of build manifest and pointer');

		const manual = JSON.parse(fs.readFileSync(path.join(site, 'updates/manual/alpha.json'), 'utf8'));
		ok(manual.channel === 'alpha' && manual.latest.artifact_version === fx.artifact && manual.latest.sha256 === fx.sha256 && manual.latest.channel === 'alpha', 'unsigned manual feed still updated with expected fields');
		ok(!('schema_version' in manual.latest) && manual.latest.zip_url === fx.zipUrl, 'manual feed never receives signed envelope');

		const hero = JSON.parse(fs.readFileSync(path.join(site, 'release.json'), 'utf8'));
		ok(hero.version === '1.0.0' && hero.artifact_version === fx.artifact && hero.build_id === fx.buildId && hero.channel === 'alpha' && hero.prerelease === true, 'hero release.json carries base version, artifact_version, build_id, channel, prerelease');
		const html = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
		ok(html.includes('Alpha') && html.includes('not stable') && html.includes(fx.artifact), 'hero markup keeps Alpha not-stable and full build labels (#9)');

		// Idempotent identical rerun.
		const res2 = await runReleaseMode({ version: fx.version, tag: fx.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fx)) });
		ok(res2.signed_deployed, 'idempotent rerun with identical bytes succeeds');

		// prepare-dist copies updates/builds and updates/channels and .nojekyll.
		const distDir = path.join(site, 'dist-test');
		const { spawnSync: sp } = await import('node:child_process');
		const prep = sp(process.execPath, [path.join(root, 'scripts/prepare-dist.mjs')], { cwd: root, env: { ...process.env, SAGNIS_SITE_SOURCE_DIR: site, SAGNIS_SITE_DIST_DIR: distDir }, stdio: 'pipe' });
		ok(prep.status === 0, 'prepare-dist exited 0 on simulated signed release site');
		ok(fs.readFileSync(path.join(distDir, 'updates/builds', `${fx.artifact}.json`)).equals(fx.manifestBytes), 'prepare-dist copies verbatim build manifest into dist/updates/builds');
		ok(fs.readFileSync(path.join(distDir, 'updates/channels/alpha.json')).equals(fx.pointerBytes) && fs.existsSync(path.join(distDir, '.nojekyll')), 'prepare-dist copies verbatim pointer and .nojekyll into dist');
	}

	// 2. Immutable conflict refusal (and no partial writes to channel pointers or manual feeds).
	{
		const fx = makeBuildFixtures();
		const site = path.join(tmp, 'case2');
		seedSite(site, preReleaseInitial);
		fs.mkdirSync(path.join(site, 'updates/builds'), { recursive: true });
		fs.writeFileSync(path.join(site, 'updates/builds', `${fx.artifact}.json`), Buffer.from('{"different":true}'));
		const beforeHero = fs.readFileSync(path.join(site, 'release.json'), 'utf8');
		await assert.rejects(
			() => runReleaseMode({ version: fx.version, tag: fx.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fx)) }),
			/immutable.*different bytes/i,
		);
		ok(fs.readFileSync(path.join(site, 'updates/builds', `${fx.artifact}.json`), 'utf8') === '{"different":true}', 'immutable build manifest conflict leaves original bytes untouched');
		ok(!fs.existsSync(path.join(site, 'updates/channels/alpha.json')) && !fs.existsSync(path.join(site, 'updates/manual/alpha.json')), 'immutable conflict produces zero partial pointer or manual feed writes');
		ok(fs.readFileSync(path.join(site, 'release.json'), 'utf8') === beforeHero, 'immutable conflict leaves hero release.json untouched');
	}

	// 3. Sequence and target regression refusal.
	{
		const fxOld = makeBuildFixtures({ sequence: 1800000500 });
		const site = path.join(tmp, 'case3');
		seedSite(site, preReleaseInitial);
		await runReleaseMode({ version: fxOld.version, tag: fxOld.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fxOld)) });
		const priorPointerBytes = fs.readFileSync(path.join(site, 'updates/channels/alpha.json'));

		// Lower sequence from a different artifact (so immutable build conflict is not the cause).
		const fxLowerSeq = makeBuildFixtures({ artifact: '1.0.0-build.20261223210000', buildId: '20261223210000', sequence: 1800000001 });
		await assert.rejects(
			() => runReleaseMode({ version: fxLowerSeq.version, tag: fxLowerSeq.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fxLowerSeq)) }),
			/sequence regression/i,
		);
		ok(fs.readFileSync(path.join(site, 'updates/channels/alpha.json')).equals(priorPointerBytes), 'lower sequence pointer refused and old pointer untouched');

		// Higher sequence but regressed target version on ordinary release update.
		const fxLowerTarget = makeBuildFixtures({ version: '0.9.0', artifact: '0.9.0-build.20261223220000', buildId: '20261223220000', sequence: 1800000600 });
		fxLowerTarget.pointerPayload.sequence = fxOld.pointerPayload.sequence + 50;
		fxLowerTarget.pointerPayload.version = '0.9.0';
		fxLowerTarget.pointerPayload.artifact_version = '0.9.0-build.20261223220000';
		fxLowerTarget.pointerPayload.build_id = '20261223220000';
		fxLowerTarget.pointerPayload.manifest_url = 'https://sagnis.org/updates/builds/0.9.0-build.20261223220000.json';
		fxLowerTarget.pointerBytes = signEnvelope(fxLowerTarget.pointerPayload, 'weird');
		fxLowerTarget.manifestPayload.version = '0.9.0';
		fxLowerTarget.manifestPayload.artifact_version = '0.9.0-build.20261223220000';
		fxLowerTarget.manifestPayload.build_id = '20261223220000';
		fxLowerTarget.manifestPayload.package_url = 'https://github.com/sagnis/sagnis-dev/releases/download/v0.9.0-build.20261223220000/sagnis-0.9.0-build.20261223220000.zip';
		fxLowerTarget.manifestBytes = signEnvelope(fxLowerTarget.manifestPayload, 'weird');
		await assert.rejects(
			() => runReleaseMode({ version: '0.9.0', tag: 'v0.9.0-build.20261223220000', channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fxLowerTarget)) }),
			/target regression/i,
		);
		ok(fs.readFileSync(path.join(site, 'updates/channels/alpha.json')).equals(priorPointerBytes), 'target version regression refused even with higher sequence');
	}

	// 4. Channel/stage mismatch, build mismatch, checksum mismatch, missing signed assets, draft refusal.
	{
		const fx = makeBuildFixtures();
		const badCases = [];
		// Channel mismatch in pointer.
		{
			const p = { ...fx.pointerPayload, channel: 'beta', stage: 'beta' };
			badCases.push({ name: 'channel mismatch', pointerBytes: signEnvelope(p) });
		}
		// Stage mismatch (rc removed).
		{
			const p = { ...fx.pointerPayload, stage: 'rc' };
			badCases.push({ name: 'stage mismatch', pointerBytes: signEnvelope(p) });
		}
		// build_id mismatch between manifest and pointer.
		{
			const p = { ...fx.pointerPayload, build_id: '20261223209999' };
			badCases.push({ name: 'build mismatch', pointerBytes: signEnvelope(p) });
		}
		// sha256 mismatch against checksum.
		{
			const m = { ...fx.manifestPayload, sha256: '0'.repeat(64) };
			badCases.push({ name: 'checksum mismatch', manifestBytes: signEnvelope(m) });
		}
		// Partial signed assets on release (only manifest.json).
		badCases.push({ name: 'partial signed assets', omitPointer: true });
		// Draft release metadata.
		badCases.push({ name: 'draft release', releaseMeta: { ...fx.releasePayload, draft: true } });

		for (const bc of badCases) {
			const site = path.join(tmp, `neg-${bc.name.replace(/\s+/g, '-')}`);
			seedSite(site, preReleaseInitial);
			const opts = { version: fx.version, tag: fx.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fx, bc)) };
			await assert.rejects(() => runReleaseMode(opts), undefined, `expected refusal for ${bc.name}`);
			checks++;
			ok(!fs.existsSync(path.join(site, 'updates/channels')) && !fs.existsSync(path.join(site, 'updates/manual')) && !fs.existsSync(path.join(site, 'updates/builds')), `no files written on ${bc.name} refusal`);
		}

		// Signed mode explicitly requested but release has no signed assets.
		const legacyMeta = { ...fx.releasePayload, assets: fx.releasePayload.assets.filter((a) => a.name.endsWith('.zip') || a.name.endsWith('.sha256')) };
		const siteLegacy = path.join(tmp, 'legacy-require-signed');
		seedSite(siteLegacy, preReleaseInitial);
		await assert.rejects(
			() => runReleaseMode({ version: fx.version, tag: fx.tag, channel: 'alpha', outDir: siteLegacy, requireSigned: true, fetchImpl: makeMockFetch(routesForRelease(fx, { releaseMeta: legacyMeta, omitManifest: true, omitPointer: true })) }),
			/missing required signed assets/i,
		);
		ok(!fs.existsSync(path.join(siteLegacy, 'updates/manual')), 'missing signed assets in require-signed mode fails cleanly without manual feed writes');

		// Unsigned-only release without require-signed still updates manual feed and hero (legacy behavior).
		const siteLegacyOk = path.join(tmp, 'legacy-unsigned-ok');
		seedSite(siteLegacyOk, preReleaseInitial);
		const legacyRes = await runReleaseMode({ version: fx.version, tag: fx.tag, channel: 'alpha', outDir: siteLegacyOk, upstream: { wp_version: '7.2', wp_source_tag: '7.2.0' }, fetchImpl: makeMockFetch(routesForRelease(fx, { releaseMeta: legacyMeta, omitManifest: true, omitPointer: true })) });
		ok(legacyRes.signed_deployed === false && fs.existsSync(path.join(siteLegacyOk, 'updates/manual/alpha.json')) && !fs.existsSync(path.join(siteLegacyOk, 'updates/channels')), 'unsigned-only release keeps legacy manual feed path working');
	}

	// 5. Default CTA priority Stable > Beta > Alpha and prerelease derivation preserved with signed assets.
	{
		const fxStable = makeBuildFixtures({ version: '1.0.0', artifact: '1.0.0', buildId: '20261224090000', tag: 'v1.0.0', channel: 'stable' });
		const site = path.join(tmp, 'case5-priority');
		seedSite(site, preReleaseInitial);
		await runReleaseMode({ version: '1.0.0', tag: 'v1.0.0', channel: 'stable', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fxStable)) });
		const stableHero = fs.readFileSync(path.join(site, 'release.json'), 'utf8');
		const stableParsed = JSON.parse(stableHero);
		ok(stableParsed.prerelease === false && stableParsed.channel === 'stable', 'Stable hero sets prerelease=false derived from channel');

		// Alpha signed update must not replace Stable hero, but its own pointer and manual feed update.
		const fxAlpha = makeBuildFixtures({ version: '2.0.0', artifact: '2.0.0-build.20261224100000', buildId: '20261224100000' });
		await runReleaseMode({ version: '2.0.0', tag: fxAlpha.tag, channel: 'alpha', outDir: site, fetchImpl: makeMockFetch(routesForRelease(fxAlpha)) });
		ok(fs.readFileSync(path.join(site, 'release.json'), 'utf8') === stableHero, 'later/higher Alpha never replaces Stable default CTA');
		ok(fs.existsSync(path.join(site, 'updates/channels/alpha.json')) && fs.existsSync(path.join(site, 'updates/channels/stable.json')), 'channel pointers tracked independently per channel');

		// Fresh non-stable default: Alpha then Beta updates hero (Beta > Alpha even with lower base).
		const site2 = path.join(tmp, 'case5-beta-over-alpha');
		seedSite(site2, preReleaseInitial);
		await runReleaseMode({ version: '2.0.0', tag: fxAlpha.tag, channel: 'alpha', outDir: site2, fetchImpl: makeMockFetch(routesForRelease(fxAlpha)) });
		const fxBeta = makeBuildFixtures({ version: '1.9.0', artifact: '1.9.0-build.20261224110000', buildId: '20261224110000', channel: 'beta' });
		await runReleaseMode({ version: '1.9.0', tag: fxBeta.tag, channel: 'beta', outDir: site2, fetchImpl: makeMockFetch(routesForRelease(fxBeta)) });
		const betaHero = JSON.parse(fs.readFileSync(path.join(site2, 'release.json'), 'utf8'));
		ok(betaHero.channel === 'beta' && betaHero.prerelease === true && betaHero.artifact_version === fxBeta.artifact, 'Beta replaces Alpha default CTA (Strict Stable > Beta > Alpha) with prerelease=true');
	}

	// 6. Backfill mode from exact update-metadata URL fixtures — verbatim, no pointer/CTA/manual changes.
	{
		const bfArtifact = '1.0.0-build.20261223202905';
		const fxBf = makeBuildFixtures({ artifact: bfArtifact, buildId: '20261223202905' });
		// Adjust fixture manifest version/package_url consistency via validateMirrorManifest checks (artifact matches).
		const url = `${METADATA_MIRROR_BASE}${bfArtifact}.json`;
		ok(url === `https://github.com/sagnis/sagnis-dev/releases/download/update-metadata/${bfArtifact}.json`, 'mirror URL matches exact contract URL pattern');

		const site = path.join(tmp, 'case6-backfill');
		seedSite(site, preReleaseInitial);
		fs.mkdirSync(path.join(site, 'updates/channels'), { recursive: true });
		fs.writeFileSync(path.join(site, 'updates/channels/alpha.json'), 'sentinel-existing-channel-pointer');
		fs.mkdirSync(path.join(site, 'updates/manual'), { recursive: true });
		fs.writeFileSync(path.join(site, 'updates/manual/alpha.json'), 'sentinel-manual-feed');
		const calls = [];
		const heroBefore = fs.readFileSync(path.join(site, 'release.json'), 'utf8');
		const res = await runBackfillMode({ artifactVersion: bfArtifact, outDir: site, fetchImpl: makeMockFetch(new Map([[url, fxBf.manifestBytes]]), calls) });
		ok(res.verbatim === true && calls.length === 1 && calls[0] === url, 'backfill fetched exact update-metadata mirror URL once');
		ok(fs.readFileSync(path.join(site, 'updates/builds', `${bfArtifact}.json`)).equals(fxBf.manifestBytes), 'backfill copied mirror manifest bytes verbatim to updates/builds/<artifact>.json');
		ok(fs.readFileSync(path.join(site, 'updates/channels/alpha.json'), 'utf8') === 'sentinel-existing-channel-pointer', 'backfill did not touch channel pointers');
		ok(fs.readFileSync(path.join(site, 'updates/manual/alpha.json'), 'utf8') === 'sentinel-manual-feed' && !fs.existsSync(path.join(site, 'updates/latest.json')), 'backfill left manual feeds untouched and created no latest.json');
		ok(fs.readFileSync(path.join(site, 'release.json'), 'utf8') === heroBefore, 'backfill left default CTA release.json untouched');

		// Backfill conflict refusal.
		fs.writeFileSync(path.join(site, 'updates/builds', `${bfArtifact}.json`), Buffer.from('{"conflicting":1}'));
		await assert.rejects(() => runBackfillMode({ artifactVersion: bfArtifact, outDir: site, fetchImpl: makeMockFetch(new Map([[url, fxBf.manifestBytes]])) }), /immutable.*different bytes/i);
		ok(fs.readFileSync(path.join(site, 'updates/builds', `${bfArtifact}.json`), 'utf8') === '{"conflicting":1}', 'backfill immutable conflict refused without overwrite');
	}

	// 7. Refresh/sync mode from update-metadata pointer mirror URLs, including maintenance line pointers.
	{
		const ptrA = makeBuildFixtures({ sequence: 1800000700 }).pointerBytes;
		const stableLinePayload = { ...makeBuildFixtures({ version: '1.0.0', artifact: '1.0.0', buildId: '20261223090000', channel: 'stable', sequence: 1800000800 }).pointerPayload, line: '1.0' };
		stableLinePayload.manifest_url = `https://sagnis.org/updates/builds/${stableLinePayload.artifact_version}.json`;
		const ptrLine = signEnvelope(stableLinePayload);
		const alphaUrl = `${METADATA_MIRROR_BASE}alpha-latest.json`;
		const lineUrl = `${METADATA_MIRROR_BASE}stable-1.0-latest.json`;
		const site = path.join(tmp, 'case7-refresh');
		seedSite(site, preReleaseInitial);
		const heroBefore = fs.readFileSync(path.join(site, 'release.json'), 'utf8');
		const routes = new Map([[alphaUrl, ptrA], [lineUrl, ptrLine]]);
		const res = await runRefreshMode({ pointerKeys: ['alpha', 'stable-1.0'], outDir: site, fetchImpl: makeMockFetch(routes) });
		ok(res.pointers.length === 2, 'refresh mode synced alpha and maintenance-line stable-1.0 pointers');
		ok(fs.readFileSync(path.join(site, 'updates/channels/alpha.json')).equals(ptrA) && fs.readFileSync(path.join(site, 'updates/channels/stable-1.0.json')).equals(ptrLine), 'refresh pointers copied verbatim to updates/channels/<pointer-key>.json');
		ok(fs.readFileSync(path.join(site, 'release.json'), 'utf8') === heroBefore && !fs.existsSync(path.join(site, 'updates/manual')), 'refresh mode never modifies hero CTA or manual feeds');

		// Refresh regression refusal (lower sequence from mirror).
		const olderPtr = makeBuildFixtures({ sequence: 1800000100 }).pointerBytes;
		await assert.rejects(() => runRefreshMode({ pointerKeys: ['alpha'], outDir: site, fetchImpl: makeMockFetch(new Map([[alphaUrl, olderPtr]])) }), /sequence regression/i);
		ok(fs.readFileSync(path.join(site, 'updates/channels/alpha.json')).equals(ptrA), 'refresh refuses lower-sequence mirror pointer overwrite');

		// Alias mode `sync` via CLI on fixture-dir.
		const fixtureDir = path.join(tmp, 'fixture-mirror-dir');
		fs.mkdirSync(fixtureDir, { recursive: true });
		fs.writeFileSync(path.join(fixtureDir, 'alpha-latest.json'), ptrA);
		const siteCliSync = path.join(tmp, 'case7-cli-sync');
		seedSite(siteCliSync, preReleaseInitial);
		const cliSync = spawnSync(process.execPath, [path.join(root, 'scripts/update-release-links.mjs'), '--mode=sync', '--channels=alpha', `--fixture-dir=${fixtureDir}`, `--out-dir=${siteCliSync}`], { cwd: root, encoding: 'utf8' });
		ok(cliSync.status === 0 && fs.readFileSync(path.join(siteCliSync, 'updates/channels/alpha.json')).equals(ptrA), 'CLI --mode=sync alias works and copies verbatim bytes');
	}

	// 8. CLI subprocess integration tests for signed release and backfill fixture flags.
	{
		const fx = makeBuildFixtures();
		const fxRelPath = path.join(tmp, 'fx-release.json');
		const fxSumPath = path.join(tmp, 'fx-checksum.txt');
		const fxManifestPath = path.join(tmp, 'fx-manifest.json');
		const fxPointerPath = path.join(tmp, 'fx-pointer.json');
		fs.writeFileSync(fxRelPath, JSON.stringify(fx.releasePayload));
		fs.writeFileSync(fxSumPath, fx.checksumText);
		fs.writeFileSync(fxManifestPath, fx.manifestBytes);
		fs.writeFileSync(fxPointerPath, fx.pointerBytes);

		const siteCli = path.join(tmp, 'case8-cli-release');
		seedSite(siteCli, preReleaseInitial);
		const cliRun = spawnSync(process.execPath, [
			path.join(root, 'scripts/update-release-links.mjs'),
			`--mode=release`, `--version=${fx.version}`, `--tag=${fx.tag}`, '--channel=alpha',
			`--fixture-release=${fxRelPath}`, `--fixture-checksum=${fxSumPath}`,
			`--fixture-manifest=${fxManifestPath}`, `--fixture-pointer=${fxPointerPath}`, '--require-signed',
			`--out-dir=${siteCli}`,
		], { cwd: root, encoding: 'utf8' });
		ok(cliRun.status === 0 && fs.readFileSync(path.join(siteCli, 'updates/channels/alpha.json')).equals(fx.pointerBytes), `CLI signed release fixture run succeeds (${cliRun.stderr})`);

		const siteCliBf = path.join(tmp, 'case8-cli-bf');
		seedSite(siteCliBf, preReleaseInitial);
		const cliBf = spawnSync(process.execPath, [
			path.join(root, 'scripts/update-release-links.mjs'),
			`--mode=backfill`, `--artifact-version=${fx.artifact}`,
			`--fixture-manifest=${fxManifestPath}`, `--out-dir=${siteCliBf}`,
		], { cwd: root, encoding: 'utf8' });
		ok(cliBf.status === 0 && fs.readFileSync(path.join(siteCliBf, 'updates/builds', `${fx.artifact}.json`)).equals(fx.manifestBytes) && !fs.existsSync(path.join(siteCliBf, 'updates/channels')), `CLI backfill fixture mode succeeds (${cliBf.stderr})`);
	}

	// 9. Per-artifact update_mode: manual first build vs signed-native later build on same base 1.0.0 (#96).
	{
		const rootHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
		const committedRelease = JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8'));

		// Committed release.json and index.html must stay internally consistent in either mode (manual or signed-native).
		validateReleaseRecord(committedRelease);
		const committedMode = effectiveUpdateMode(committedRelease);
		ok(committedMode === 'manual' || committedMode === 'signed-native', `committed release.json has valid effective update_mode (${committedMode})`);
		const committedRendered = applyReleaseToHtml(rootHtml, committedRelease);
		ok(committedRendered === rootHtml, 'applyReleaseToHtml on committed release.json is byte-identical to committed index.html');
		ok(committedRendered.includes(committedRelease.artifact_version), 'committed index.html renders its exact full build');
		if (committedMode === 'manual') {
			ok(committedRendered.includes('Manual verified ZIP updates') && !committedRendered.includes('Signed native updates'), 'committed manual build renders manual wording without signed-native claim');
		} else {
			ok(committedRendered.includes('Signed native updates · manual ZIP fallback') && !committedRendered.includes('Manual verified ZIP updates'), 'committed signed-native build renders signed-native wording without manual-only claim');
		}

		// Absent update_mode on a legacy record defaults to manual regardless of which build is currently committed.
		const legacyManual = { ...committedRelease };
		delete legacyManual.update_mode;
		ok(effectiveUpdateMode(legacyManual) === 'manual', 'absent update_mode defaults to manual');
		const legacyManualHtml = applyReleaseToHtml(rootHtml, legacyManual);
		ok(legacyManualHtml.includes('Manual verified ZIP updates') && !legacyManualHtml.includes('Signed native updates'), 'legacy manual record (absent update_mode) renders manual wording from any committed markup');
		const explicitManualHtml = applyReleaseToHtml(rootHtml, { ...legacyManual, update_mode: 'manual' });
		ok(explicitManualHtml === legacyManualHtml, 'explicit update_mode=manual renders identically to absent update_mode');

		// Same base 1.0.0, unsigned-only release payload -> record and feed entry update_mode manual.
		const fxOld = makeBuildFixtures({ version: '1.0.0', artifact: '1.0.0-build.20261223202905', buildId: '20261223202905', channel: 'alpha' });
		const manualPayloadOnly = {
			...fxOld.releasePayload,
			assets: fxOld.releasePayload.assets.filter((a) => a.name !== 'manifest.json' && a.name !== 'channel-pointer.json'),
		};
		const manualRec = recordFromReleasePayload(manualPayloadOnly, fxOld.checksumText, '1.0.0', fxOld.tag, 'alpha');
		ok(manualRec.update_mode === 'manual' && entryFromReleaseRecord(manualRec).update_mode === 'manual', 'recordFromReleasePayload and entryFromReleaseRecord derive manual from unsigned-only assets');

		// Later signed build on same base 1.0.0 -> signed-native in record and feed entry.
		const fxNew = makeBuildFixtures({ version: '1.0.0', artifact: '1.0.0-build.20261225120000', buildId: '20261225120000', channel: 'alpha' });
		const nativeRec = recordFromReleasePayload(fxNew.releasePayload, fxNew.checksumText, '1.0.0', fxNew.tag, 'alpha', { wp_version: '7.3' });
		ok(nativeRec.update_mode === 'signed-native' && entryFromReleaseRecord(nativeRec).update_mode === 'signed-native', 'signed asset pair derives update_mode signed-native in record and feed entry');
		ok(nativeRec.update_mode !== manualRec.update_mode && nativeRec.version === manualRec.version, 'two artifacts sharing base 1.0.0 have different update_mode (never inferred from base version)');

		const nativeHtml = applyReleaseToHtml(rootHtml, nativeRec);
		ok(nativeHtml.includes('Signed native updates · manual ZIP fallback'), 'signed-native hero and status include exact Signed native updates · manual ZIP fallback label');
		ok(nativeHtml.includes('<strong>Alpha channel prerelease — not stable</strong>') && nativeHtml.includes('Full build:') && nativeHtml.includes(fxNew.artifact), 'signed-native prerelease keeps exact Alpha not-stable label and full build');
		ok(nativeHtml.includes('WordPress <strong>7.3</strong>'), 'signed-native markup renders dynamic WordPress version from release record');
		ok(nativeHtml.includes('opt-in and off by default') && nativeHtml.includes('sodium_compat') && nativeHtml.includes('Playground') && nativeHtml.includes('sodium'), 'signed-native copy covers opt-in auto updates off default and sodium/sodium_compat + Playground support');
		ok(!nativeHtml.includes('Manual verified ZIP updates') && !nativeHtml.includes('updates use verified manual ZIPs') && !nativeHtml.includes('manual verified updates'), 'signed-native markup never claims manual-only updates');

		// Full runReleaseMode simulation writes release.json/index.html that pass static site verification (links non-404).
		const siteSn = path.join(tmp, 'case9-signed-native');
		seedSite(siteSn, preReleaseInitial);
		const snRes = await runReleaseMode({ version: fxNew.version, tag: fxNew.tag, channel: 'alpha', outDir: siteSn, fetchImpl: makeMockFetch(routesForRelease(fxNew)) });
		ok(snRes.signed_deployed, 'signed-native simulation runReleaseMode deploys signed bytes');
		const snRelease = JSON.parse(fs.readFileSync(path.join(siteSn, 'release.json'), 'utf8'));
		const snFeed = JSON.parse(fs.readFileSync(path.join(siteSn, 'updates/manual/alpha.json'), 'utf8'));
		ok(snRelease.update_mode === 'signed-native' && snFeed.latest.update_mode === 'signed-native', 'runReleaseMode persists update_mode signed-native to release.json and manual channel feed entry');
		const verifyRun = spawnSync(process.execPath, [path.join(root, 'scripts/verify-site.mjs')], {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, SAGNIS_SITE_RELEASE_FILE: path.join(siteSn, 'release.json'), SAGNIS_SITE_INDEX_FILE: path.join(siteSn, 'index.html') },
		});
		ok(verifyRun.status === 0, `simulated signed-native site passes full static link/content verification (no 404/unreviewed links): ${verifyRun.stderr}`);

		// Legacy unsigned runReleaseMode still writes update_mode manual.
		const siteMan = path.join(tmp, 'case9-manual-run');
		seedSite(siteMan, preReleaseInitial);
		const manRes = await runReleaseMode({ version: fxOld.version, tag: fxOld.tag, channel: 'alpha', outDir: siteMan, fixtureRelease: (() => { const p = path.join(tmp, 'fx-old-release.json'); fs.writeFileSync(p, JSON.stringify(manualPayloadOnly)); return p; })(), fixtureChecksum: (() => { const p = path.join(tmp, 'fx-old-sum.txt'); fs.writeFileSync(p, fxOld.checksumText); return p; })() });
		const manRelease = JSON.parse(fs.readFileSync(path.join(siteMan, 'release.json'), 'utf8'));
		ok(manRes.signed_deployed === false && manRelease.update_mode === 'manual', 'unsigned runReleaseMode sets update_mode manual');

		assert.throws(() => validateReleaseRecord({ ...nativeRec, update_mode: 'bogus-mode' }), /update_mode/);
		ok(true, 'validateReleaseRecord rejects unknown update_mode value');
	}

	console.log(`Signed metadata publication tests passed (${checks} assertions).`);
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
