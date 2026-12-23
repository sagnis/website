#!/usr/bin/env node
/**
 * Verifies release-link generation and BOTH release layouts without publishing anything:
 * - pre-release (committed release.json, released: false) idempotency;
 * - simulated released alpha.1 fixture through update-release-links.mjs CLI,
 *   verify-site.mjs, prepare-dist.mjs, and real Playwright browser-smoke.mjs;
 * - strict refusal of draft releases, missing assets, and bad checksum payloads.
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

const run = (script, args = [], env = {}) => {
	execFileSync(process.execPath, [path.join(root, script), ...args], {
		cwd: root,
		stdio: 'inherit',
		env: { ...process.env, ...env },
	});
};

try {
	// 1. Committed pre-release state is canonical and idempotent.
	const initialRelease = JSON.parse(fs.readFileSync(path.join(root, 'release.json'), 'utf8'));
	assert.equal(initialRelease.released, false, 'committed release.json must start unreleased (released: false)');
	const rootHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
	assert.equal(applyReleaseToHtml(rootHtml, initialRelease), rootHtml, 'applyReleaseToHtml on committed unreleased release.json must be byte-identical to committed index.html');

	// 2. Build simulated released site fixture.
	fs.mkdirSync(siteDir, { recursive: true });
	for (const f of ['404.html', 'styles.css', 'CNAME', '.nojekyll']) {
		fs.copyFileSync(path.join(root, f), path.join(siteDir, f));
	}
	fs.cpSync(path.join(root, 'assets'), path.join(siteDir, 'assets'), { recursive: true });

	const version = '1.0.0-alpha.1';
	const tag = `v${version}`;
	const zipUrl = `https://github.com/sagnis/sagnis-dev/releases/download/${tag}/sagnis-${version}.zip`;
	const sumUrl = `${zipUrl}.sha256`;
	const notesUrl = `https://github.com/sagnis/sagnis-dev/releases/tag/${tag}`;
	const expectedSha = crypto.createHash('sha256').update('simulated-sagnis-release-zip').digest('hex');

	const fixturePayload = {
		tag_name: tag,
		draft: false,
		prerelease: true,
		html_url: notesUrl,
		assets: [
			{ name: `sagnis-${version}.zip`, browser_download_url: zipUrl },
			{ name: `sagnis-${version}.zip.sha256`, browser_download_url: sumUrl },
		],
	};
	const fixtureReleasePath = path.join(tmp, 'fixture-release.json');
	const fixtureSumPath = path.join(tmp, 'fixture-checksum.txt');
	fs.writeFileSync(fixtureReleasePath, JSON.stringify(fixturePayload));
	fs.writeFileSync(fixtureSumPath, `${expectedSha}  sagnis-${version}.zip\n`);

	run('scripts/update-release-links.mjs', [
		`--version=${version}`,
		`--fixture-release=${fixtureReleasePath}`,
		`--fixture-checksum=${fixtureSumPath}`,
		`--out-dir=${siteDir}`,
	]);

	const simRelease = JSON.parse(fs.readFileSync(path.join(siteDir, 'release.json'), 'utf8'));
	assert.equal(simRelease.released, true);
	assert.equal(simRelease.version, version);
	assert.equal(simRelease.zip_url, zipUrl);
	assert.equal(simRelease.checksum_url, sumUrl);
	assert.equal(simRelease.notes_url, notesUrl);
	assert.equal(simRelease.sha256, expectedSha);

	// Validate CORS-safe Blueprint structure embedded in sandbox_url.
	assert.ok(simRelease.sandbox_url.startsWith('https://playground.wordpress.net/#'));
	const blueprint = JSON.parse(decodeURIComponent(simRelease.sandbox_url.split('#')[1]));
	assert.equal(blueprint.preferredVersions.wp, '7.2');
	assert.equal(blueprint.preferredVersions.php, '8.3');
	assert.equal(blueprint.login, true);
	assert.equal(blueprint.landingPage, '/wp-admin/about.php');
	const unzipStep = blueprint.steps.find((s) => s.step === 'unzip');
	assert.ok(unzipStep, 'Blueprint must contain an unzip step');
	assert.equal(unzipStep.extractToPath, '/');
	assert.equal(unzipStep.zipFile.resource, 'url');
	assert.equal(unzipStep.zipFile.url, zipUrl);

	// Static verification in simulated released state.
	run('scripts/verify-site.mjs', [], {
		SAGNIS_SITE_RELEASE_FILE: path.join(siteDir, 'release.json'),
		SAGNIS_SITE_INDEX_FILE: path.join(siteDir, 'index.html'),
	});

	// Build simulated dist and run real Playwright smoke checks on released layout.
	run('scripts/prepare-dist.mjs', [], {
		SAGNIS_SITE_SOURCE_DIR: siteDir,
		SAGNIS_SITE_DIST_DIR: distDir,
	});
	run('scripts/browser-smoke.mjs', [], {
		SAGNIS_SITE_RELEASE_FILE: path.join(siteDir, 'release.json'),
		SAGNIS_SITE_DIST_DIR: distDir,
	});

	// 3. Negative safety cases: never link drafts or malformed releases.
	const draftPath = path.join(tmp, 'draft-release.json');
	fs.writeFileSync(draftPath, JSON.stringify({ ...fixturePayload, draft: true }));
	const draftCli = spawnSync(process.execPath, [
		path.join(root, 'scripts/update-release-links.mjs'),
		`--version=${version}`,
		`--fixture-release=${draftPath}`,
		`--fixture-checksum=${fixtureSumPath}`,
		`--out-dir=${path.join(tmp, 'draft-out')}`,
	], { cwd: root, encoding: 'utf8' });
	assert.notEqual(draftCli.status, 0, 'update-release-links.mjs must exit non-zero for draft release payload');
	assert.match(draftCli.stderr, /draft/i, 'draft rejection error message must mention draft');
	assert.ok(!fs.existsSync(path.join(tmp, 'draft-out', 'release.json')), 'draft failure must not write release.json');

	assert.throws(
		() => recordFromReleasePayload({ ...fixturePayload, assets: [] }, expectedSha, version, tag),
		/missing required asset/,
		'missing ZIP asset must be rejected',
	);
	assert.throws(
		() => recordFromReleasePayload(fixturePayload, 'not-a-checksum', version, tag),
		/SHA-256/,
		'invalid checksum body must be rejected',
	);

	console.log('Release-link fixture tests passed (unreleased idempotency, simulated alpha.1 release layout in Playwright, draft/asset/checksum refusals).');
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
