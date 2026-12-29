#!/usr/bin/env node
/**
 * Tests unreleased idempotency, simulated Alpha build channel feed + hero, Stable hero
 * protection from later Alpha builds, simulated Beta feed, and negative refusals.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyReleaseToHtml } from './release-markup.mjs';
import { recordFromReleasePayload } from './update-release-links.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sagnis-site-release-test-'));
const siteDir = path.join(tmp, 'site');
const distDir = path.join(siteDir, 'dist');
const run = (script, args = [], env = {}) => execFileSync(process.execPath, [path.join(root, script), ...args], {
	cwd: root, stdio: 'inherit', env: { ...process.env, ...env },
});

try {
	const initialRelease = JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8'));
	assert.equal(typeof initialRelease.released, 'boolean');
	const rootHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
	assert.equal(applyReleaseToHtml(rootHtml, initialRelease), rootHtml, 'committed index matches release.json state');

	fs.mkdirSync(siteDir, { recursive: true });
	for (const f of ['index.html', 'release.json', '404.html', 'styles.css', 'CNAME', '.nojekyll']) fs.copyFileSync(path.join(root, f), path.join(siteDir, f));
	fs.cpSync(path.join(root, 'assets'), path.join(siteDir, 'assets'), { recursive: true });
	// Simulate an explicit unreleased starting state regardless of what release.json
	// root/main currently holds (updater workflow runs tests AFTER real update).
	const cleanInitial = { version: null, tag: null, released: false, zip_url: null, sha256: null, checksum_url: null, notes_url: null, sandbox_url: null };
	fs.writeFileSync(path.join(siteDir, 'release.json'), JSON.stringify(cleanInitial, null, '\t') + '\n');
	fs.writeFileSync(path.join(siteDir, 'index.html'), applyReleaseToHtml(rootHtml, cleanInitial));

	const version = '1.0.0';
	const artifact = '1.0.0-build.20261223142500';
	const tag = `v${artifact}`;
	const zipUrl = `https://github.com/sagnis/sagnis-dev/releases/download/${tag}/sagnis-${artifact}.zip`;
	const sumUrl = `${zipUrl}.sha256`;
	const notesUrl = `https://github.com/sagnis/sagnis-dev/releases/tag/${tag}`;
	const expectedSha = crypto.createHash('sha256').update('simulated-sagnis-release-zip').digest('hex');
	const fixturePayload = {
		tag_name: tag, draft: false, prerelease: true, html_url: notesUrl, published_at: '2026-12-23T14:25:00Z',
		assets: [
			{ name: `sagnis-${artifact}.zip`, browser_download_url: zipUrl },
			{ name: `sagnis-${artifact}.zip.sha256`, browser_download_url: sumUrl },
		],
	};
	const fixtureReleasePath = path.join(tmp, 'fixture-release.json');
	const fixtureSumPath = path.join(tmp, 'fixture-checksum.txt');
	fs.writeFileSync(fixtureReleasePath, JSON.stringify(fixturePayload));
	fs.writeFileSync(fixtureSumPath, `${expectedSha}  sagnis-${artifact}.zip\n`);

	const cliArgs = (out, releasePath = fixtureReleasePath) => [
		`--version=${version}`, `--tag=${tag}`, '--channel=alpha',
		`--fixture-release=${releasePath}`, `--fixture-checksum=${fixtureSumPath}`, `--out-dir=${out}`,
	];
	run('scripts/update-release-links.mjs', cliArgs(siteDir));

	const simRelease = JSON.parse(fs.readFileSync(path.join(siteDir, 'release.json'), 'utf8'));
	assert.equal(simRelease.released, true);
	assert.equal(simRelease.version, version);
	assert.equal(simRelease.artifact_version, artifact);
	assert.equal(simRelease.channel, 'alpha');
assert.ok(fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8').includes('Alpha channel prerelease — not stable'), 'hero explicitly says Alpha prerelease not stable');
assert.ok(fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8').includes(`Full build:`), 'hero shows full build label');
	assert.equal(simRelease.zip_url, zipUrl);
	assert.equal(simRelease.sha256, expectedSha);

	const alphaFeed = JSON.parse(fs.readFileSync(path.join(siteDir, 'updates/manual/alpha.json'), 'utf8'));
	assert.equal(alphaFeed.channel, 'alpha');
	assert.equal(alphaFeed.latest.artifact_version, artifact);
	assert.equal(alphaFeed.latest.sha256, expectedSha);
	assert.ok(!fs.existsSync(path.join(siteDir, 'updates/manual/beta.json')));

	const blueprint = JSON.parse(decodeURIComponent(simRelease.sandbox_url.split('#')[1]));
	assert.equal(blueprint.preferredVersions.wp, '7.2');
	assert.equal(blueprint.landingPage, '/wp-admin/about.php');
	assert.equal(blueprint.steps[0].step, 'unzip');
	assert.equal(blueprint.steps[0].zipFile.url, `https://wordpress-playground-cors-proxy.net/${zipUrl}`);
	assert.equal(blueprint.steps.length, 2, 'Blueprint unzips Sagnis then re-seeds sample defaults under Sagnis hooks');
	assert.equal(blueprint.steps[1].step, 'runPHP');
	assert.ok(blueprint.steps[1].code.includes("update_option( 'blogname', 'Sagnis Playground Demo' )"), 'Reseed step sets Sagnis blogname, not My WordPress Website');
	assert.ok(blueprint.steps[1].code.includes("'sagnis.sample_comment_email'"), 'Reseed step uses Sagnis sample comment email hook');
	assert.ok(blueprint.steps[1].code.includes('wp_installing( true )'), 'Reseed step runs in installer context for Sagnis comment URL rule');
	assert.ok(blueprint.steps[1].code.includes('sagnis_initialize_multisite_on_install'), 'Playground reseed activates the one-site network via Sagnis installer function');
assert.ok(!blueprint.steps[1].code.includes('populate_network( 1,'), 'Playground reseed does not hand-roll populate_network()');
assert.ok(fs.readFileSync(path.join(root, 'scripts/verify-sandbox.mjs'), 'utf8').includes('/wp-admin/network/site-new.php'), 'Sandbox verifier checks Network Admin Add Site access');
	assert.ok(!blueprint.steps[1].code.includes("'term_id'"), 'Reseed step never uses hardcoded term_id inserts that collide with existing categories');

	// Verifier must reject pre-fix stock sample data and accept Sagnis-branded data.
	const { verifySandboxSampleDefaults } = await import('./verify-sandbox.mjs');
	const goodSampleData = {
		posts: { status: 200, data: [{ slug: 'hello-world', content: { rendered: '<p>Welcome to Sagnis. This is your first post.</p>' } }] },
		pages: { status: 200, data: [{ slug: 'sample-page', content: { rendered: 'As a new Sagnis user...' } }] },
		comments: { status: 200, data: [{ author_name: 'A Sagnis Commenter', author_url: 'https://sagnis.dev/' }] },
		titleTag: 'Sagnis Playground Demo – Just another Sagnis site',
		hasMyWpWebsite: false,
		addSiteStatus: 200,
		addSiteUrl: 'https://playground.wordpress.net/wp-admin/network/site-new.php',
		hasAddSiteForm: true,
		stylesTotal: 8,
		stylesLoaded: 8,
		badAssetUrls: [],
	};
	const awaitVerifier = (payload) => verifySandboxSampleDefaults({ evaluate: async () => payload });
	await awaitVerifier(goodSampleData);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, addSiteStatus: 404, hasAddSiteForm: false }), /not booting as Multisite/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, addSiteUrl: 'https://playground.wordpress.net/wp-login.php?redirect_to=/wp-admin/network/site-new.php' }), /redirected to login/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, hasAddSiteForm: false }), /Add Site form is missing/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, stylesLoaded: 0 }), /Failed to load/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, badAssetUrls: ['https://127.0.0.1:32815/wp-admin/css/common.css'] }), /outside the Playground scope/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, titleTag: 'My WordPress Website – Just another WordPress site', hasMyWpWebsite: true }), /My WordPress Website/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, posts: { status: 200, data: [{ slug: 'hello-world', content: { rendered: 'Welcome to WordPress. This is your first post.' } }] } }), /stock WordPress copy/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, comments: { status: 200, data: [{ author_name: 'A WordPress Commenter', author_url: 'https://wordpress.org/' }] } }), /Comment author mismatch/);
	await assert.rejects(() => awaitVerifier({ ...goodSampleData, pages: { status: 200, data: [{ slug: 'sample-page' }, { slug: 'privacy-policy' }] } }), /Privacy Policy stays draft/);

	run('scripts/verify-site.mjs', [], {
		SAGNIS_SITE_RELEASE_FILE: path.join(siteDir, 'release.json'),
		SAGNIS_SITE_INDEX_FILE: path.join(siteDir, 'index.html'),
	});
	run('scripts/prepare-dist.mjs', [], { SAGNIS_SITE_SOURCE_DIR: siteDir, SAGNIS_SITE_DIST_DIR: distDir });
	assert.ok(fs.existsSync(path.join(distDir, 'updates/manual/alpha.json')), 'prepare-dist copies manual channel feed into dist');
	run('scripts/browser-smoke.mjs', [], { SAGNIS_SITE_RELEASE_FILE: path.join(siteDir, 'release.json'), SAGNIS_SITE_DIST_DIR: distDir });

	// Stable hero cannot be replaced by a later Alpha feed update.
	const stableRecord = {
		...simRelease, version: '1.1.0', artifact_version: '1.1.0', build_id: '', tag: 'v1.1.0', channel: 'stable',
		zip_url: 'https://github.com/sagnis/sagnis-dev/releases/download/v1.1.0/sagnis-1.1.0.zip',
		notes_url: 'https://github.com/sagnis/sagnis-dev/releases/tag/v1.1.0',
	};
	stableRecord.checksum_url = `${stableRecord.zip_url}.sha256`;
	stableRecord.sandbox_url = simRelease.sandbox_url; // schema-only fixture URL below updated to match zip
	const { buildSandboxUrl } = await import('./release-markup.mjs');
	stableRecord.sandbox_url = buildSandboxUrl(stableRecord.zip_url);
	fs.writeFileSync(path.join(siteDir, 'release.json'), JSON.stringify(stableRecord, null, '\t') + '\n');
	// Keep HTML consistent with stable release before running second update.
	fs.writeFileSync(path.join(siteDir, 'index.html'), applyReleaseToHtml(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), stableRecord));
	const beforeHero = fs.readFileSync(path.join(siteDir, 'release.json'), 'utf8');
	run('scripts/update-release-links.mjs', cliArgs(siteDir));
	assert.equal(fs.readFileSync(path.join(siteDir, 'release.json'), 'utf8'), beforeHero, 'Alpha update leaves Stable hero release.json unchanged');
	assert.ok(fs.existsSync(path.join(siteDir, 'updates/manual/alpha.json')));

	// Negative draft, prerelease/channel mismatch, missing asset, checksum errors.
	const draftPath = path.join(tmp, 'draft-release.json');
	fs.writeFileSync(draftPath, JSON.stringify({ ...fixturePayload, draft: true }));
	const draftOut = path.join(tmp, 'draft-out');
	const draftCli = spawnSync(process.execPath, [path.join(root, 'scripts/update-release-links.mjs'), ...cliArgs(draftOut, draftPath)], { cwd: root, encoding: 'utf8' });
	assert.notEqual(draftCli.status, 0);
	assert.match(draftCli.stderr, /draft/i);
	assert.ok(!fs.existsSync(path.join(draftOut, 'updates/manual/alpha.json')));

	assert.throws(() => recordFromReleasePayload({ ...fixturePayload, assets: [] }, expectedSha, version, tag, 'alpha'), /missing required asset/);
	assert.throws(() => recordFromReleasePayload(fixturePayload, 'not-a-checksum', version, tag, 'alpha'), /SHA-256/);
	assert.throws(() => recordFromReleasePayload({ ...fixturePayload, prerelease: false }, expectedSha, version, tag, 'alpha'), /prerelease/i);
	assert.throws(() => recordFromReleasePayload(fixturePayload, expectedSha, version, tag, 'stable'), /tag|prerelease/i);

	console.log('Release-link fixture tests passed (unreleased state, Alpha feed+hero, Stable hero protection, draft/field refusals).');
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
