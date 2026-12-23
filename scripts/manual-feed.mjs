/**
 * Pure helpers for unsigned pre-#6 manual channel feeds.
 * Signed /updates/channels/ pointers are separate and never overwrite these URLs.
 */
import assert from 'node:assert/strict';

export const CHANNELS = ['alpha', 'beta', 'stable'];
export const BASE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isBaseVersion(value) {
	return typeof value === 'string' && BASE_RE.test(value);
}

export function assertChannel(channel) {
	assert.ok(CHANNELS.includes(channel), `Invalid release channel "${channel}" (expected alpha, beta, or stable)`);
	return channel;
}

export function artifactFromTag(version, tag) {
	assert.ok(isBaseVersion(version), `version must be base SemVer X.Y.Z (got ${version})`);
	assert.equal(typeof tag, 'string');
	assert.ok(tag.startsWith('v'), `tag must start with v (got ${tag})`);
	const artifact = tag.slice(1);
	if (artifact === version) return { artifact_version: artifact, build_id: '' };
	const prefix = `${version}-build.`;
	assert.ok(artifact.startsWith(prefix), `tag ${tag} must be v${version} or v${version}-build.<14-digit UTC>`);
	const buildId = artifact.slice(prefix.length);
	assert.match(buildId, /^\d{14}$/, `build suffix must be a 14-digit UTC timestamp (got ${buildId})`);
	return { artifact_version: artifact, build_id: buildId };
}

function compareNumericStrings(a, b) {
	const x = String(a).replace(/^0+/, '') || '0';
	const y = String(b).replace(/^0+/, '') || '0';
	return x.length === y.length ? (x === y ? 0 : x > y ? 1 : -1) : x.length > y.length ? 1 : -1;
}

export function compareBuildEntries(a, b) {
	const pa = String(a.version || '').split('.').map(Number);
	const pb = String(b.version || '').split('.').map(Number);
	for (let i = 0; i < 3; i++) {
		if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
	}
	const ab = a.build_id || '';
	const bb = b.build_id || '';
	if (!ab || !bb) return ab === bb ? 0 : ab ? 1 : -1;
	return compareNumericStrings(ab, bb);
}

/**
 * Merges a published build into one channel's bounded feed without cross-channel leakage.
 */
export function mergeManualFeed(existing, entry, now = new Date().toISOString()) {
	assert.ok(entry && typeof entry === 'object', 'entry required');
	assertChannel(entry.channel);
	const channel = entry.channel;
	const prior = existing && typeof existing === 'object' && Object.keys(existing).length ? existing : null;
	if (prior && prior.channel !== channel) {
		throw new Error(`Refusing to merge ${channel} entry into ${prior.channel} manual feed`);
	}
	const priorBuilds = Array.isArray(prior?.builds) ? prior.builds.filter((item) => item && item.tag !== entry.tag && (!item.channel || item.channel === channel)) : [];
	const builds = [entry, ...priorBuilds]
		.sort((a, b) => compareBuildEntries(b, a))
		.slice(0, 50);
	return {
		schema: 1,
		channel,
		updated_at: now,
		latest: builds[0],
		builds,
	};
}

/**
 * Default hero policy: stable updates Stable; prerelease updates never replace a Stable hero.
 */
/**
 * Default public download policy:
 * - Stable beats all prereleases once available (and remains default).
 * - Until Stable exists, Beta beats Alpha regardless of base version or event order.
 * - Within the selected channel, newest base SemVer then newest build wins.
 */
export function shouldUpdateDefaultRelease(currentRelease, entry) {
	assertChannel(entry.channel);
	if (!currentRelease || currentRelease.released !== true || !currentRelease.channel) return true;
	assertChannel(currentRelease.channel);
	const rank = { alpha: 1, beta: 2, stable: 3 };
	if (rank[entry.channel] !== rank[currentRelease.channel]) {
		return rank[entry.channel] > rank[currentRelease.channel];
	}
	const artifactSource = String(currentRelease.artifact_version || currentRelease.tag || '');
	const artifactMatch = artifactSource.match(/-build\.(\d{14})$/);
	const currentAsEntry = {
		version: currentRelease.version,
		build_id: currentRelease.build_id || (artifactMatch ? artifactMatch[1] : ''),
	};
	return compareBuildEntries(entry, currentAsEntry) > 0;
}
