/**
 * Pure helpers for verbatim publication of signed Sagnis build manifests and channel pointers.
 *
 * Website never signs and never modifies/re-encodes signed envelope bytes. JSON.parse is used
 * ONLY to validate consistency and sequence/target policy; files are written from raw Buffers.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHANNELS, BASE_RE, compareBuildEntries } from './manual-feed.mjs';

export const SAGNIS_DEV_REPO = 'sagnis/sagnis-dev';
export const GITHUB_RELEASE_DOWNLOAD_BASE = `https://github.com/${SAGNIS_DEV_REPO}/releases/download/`;
export const METADATA_MIRROR_TAG = 'update-metadata';
export const METADATA_MIRROR_BASE = `${GITHUB_RELEASE_DOWNLOAD_BASE}${METADATA_MIRROR_TAG}/`;
export const WEBSITE_UPDATES_BUILD_BASE = 'https://sagnis.org/updates/builds/';

export const ARTIFACT_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-build\.\d{14})?$/;
export const POINTER_KEY_RE = /^(alpha|beta|stable)(?:-(\d+\.\d+))?$/;
export const MAX_ENVELOPE_BYTES = 65536;

export function isArtifactVersion(value) {
	return typeof value === 'string' && ARTIFACT_RE.test(value);
}

export function parsePointerKey(key) {
	assert.equal(typeof key, 'string', 'pointer key must be a string');
	const m = key.match(POINTER_KEY_RE);
	if (!m) throw new Error(`Invalid pointer key "${key}" (expected alpha, beta, stable, or stable-X.Y)`);
	if (m[2] && m[1] !== 'stable') throw new Error(`Line suffix only allowed on stable pointers (got ${key})`);
	return { channel: m[1], line: m[2] || null };
}

export function pointerKeyFromPayload(payload) {
	let key = String(payload?.channel || '');
	if (payload && payload.line !== undefined && payload.line !== null && payload.line !== '') {
		if (key !== 'stable') throw new Error('line field is only valid on stable channel pointers');
		if (!/^\d+\.\d+$/.test(String(payload.line))) throw new Error('Invalid pointer line format (expected X.Y)');
		key += `-${payload.line}`;
	}
	parsePointerKey(key); // validate strict shape
	return key;
}

/**
 * Parses raw envelope bytes for validation ONLY. Returns { envelope, payload }.
 */
export function parseEnvelopeForValidation(rawBytes, expectedType) {
	assert.ok(Buffer.isBuffer(rawBytes), 'Signed envelope input must be raw Buffer bytes');
	if (rawBytes.length === 0 || rawBytes.length > MAX_ENVELOPE_BYTES) {
		throw new Error(`Signed envelope byte length invalid (${rawBytes.length} bytes)`);
	}
	let env;
	try {
		env = JSON.parse(rawBytes.toString('utf8'));
	} catch {
		throw new Error('Signed asset is not valid JSON');
	}
	if (!env || typeof env !== 'object' || Array.isArray(env)) {
		throw new Error('Signed envelope must be a JSON object');
	}
	if (env.schema_version !== 1 || typeof env.key_id !== 'string' || env.key_id === '' || typeof env.signature !== 'string' || env.signature === '') {
		throw new Error('Signed envelope missing schema_version=1, key_id, or signature fields');
	}
	const payload = env.payload;
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw new Error('Signed envelope payload must be a JSON object');
	}
	if (expectedType && payload.type !== expectedType) {
		throw new Error(`Envelope payload.type is "${payload.type}", expected "${expectedType}"`);
	}
	return { envelope: env, payload };
}

/**
 * Validates manifest.json + channel-pointer.json consistency for a release/channel/checksum.
 * Never mutates or re-encodes rawBytes.
 */
export function validateReleaseSignedPair(manifestBytes, pointerBytes, expected) {
	const { version, artifactVersion, channel, checksumSha256, zipUrl } = expected;
	assert.ok(CHANNELS.includes(channel), `Invalid expected channel ${channel}`);
	if (!isArtifactVersion(artifactVersion)) throw new Error(`Invalid expected artifact_version ${artifactVersion}`);

	const { payload: m } = parseEnvelopeForValidation(manifestBytes, 'release_manifest');
	const { payload: p } = parseEnvelopeForValidation(pointerBytes, 'channel_pointer');

	if (m.version !== version || m.artifact_version !== artifactVersion) {
		throw new Error(`Manifest version/artifact_version mismatch (got ${m.version}/${m.artifact_version}, expected ${version}/${artifactVersion})`);
	}
	if (typeof m.build_id !== 'string' || !/^\d{14}$/.test(m.build_id)) {
		throw new Error('Manifest build_id must be a 14-digit string');
	}
	if (m.sha256 !== String(checksumSha256).toLowerCase() || !/^[a-f0-9]{64}$/.test(String(m.sha256 || ''))) {
		throw new Error('Manifest payload sha256 does not match .zip.sha256 checksum digest');
	}
	if (zipUrl && m.package_url !== zipUrl) {
		throw new Error('Manifest package_url does not match exact release ZIP download URL');
	}

	if (p.channel !== channel || p.stage !== channel || !CHANNELS.includes(p.channel)) {
		throw new Error(`Channel pointer channel/stage (${p.channel}/${p.stage}) does not match requested channel ${channel}`);
	}
	for (const field of ['version', 'artifact_version', 'build_id']) {
		if (p[field] !== m[field]) throw new Error(`Pointer and manifest disagree on ${field}`);
	}
	if (p.manifest_url !== `${WEBSITE_UPDATES_BUILD_BASE}${artifactVersion}.json`) {
		throw new Error('Pointer manifest_url is not canonical https://sagnis.org/updates/builds/<artifact_version>.json');
	}
	if (!Number.isInteger(p.sequence) || p.sequence <= 0) {
		throw new Error('Pointer sequence must be a positive integer');
	}
	if (!Array.isArray(p.yanked_builds)) {
		throw new Error('Pointer yanked_builds must be an array');
	}

	const pointerKey = pointerKeyFromPayload(p);
	return { manifestPayload: m, pointerPayload: p, pointerKey, pointerRelPath: `updates/channels/${pointerKey}.json` };
}

/**
 * Validates a standalone pointer envelope (for refresh/sync from mirror).
 */
export function validateMirrorPointer(rawBytes, expectedKey) {
	const { payload } = parseEnvelopeForValidation(rawBytes, 'channel_pointer');
	parsePointerKey(expectedKey);
	const actualKey = pointerKeyFromPayload(payload);
	if (actualKey !== expectedKey || payload.channel !== expectedKey.split('-')[0] || payload.stage !== payload.channel) {
		throw new Error(`Mirror pointer key/channel mismatch: expected ${expectedKey}, got ${actualKey} (${payload.channel}/${payload.stage})`);
	}
	if (!isArtifactVersion(payload.artifact_version) || !BASE_RE.test(String(payload.version || '')) || typeof payload.build_id !== 'string') {
		throw new Error('Mirror pointer target identifiers invalid');
	}
	if (payload.manifest_url !== `${WEBSITE_UPDATES_BUILD_BASE}${payload.artifact_version}.json`) {
		throw new Error('Mirror pointer manifest_url is not canonical build URL');
	}
	if (!Number.isInteger(payload.sequence) || payload.sequence <= 0 || !Array.isArray(payload.yanked_builds)) {
		throw new Error('Mirror pointer sequence or yanked_builds invalid');
	}
	return payload;
}

export function validateMirrorManifest(rawBytes, expectedArtifact) {
	if (!isArtifactVersion(expectedArtifact)) throw new Error(`Invalid artifact_version "${expectedArtifact}"`);
	const { payload } = parseEnvelopeForValidation(rawBytes, 'release_manifest');
	if (payload.artifact_version !== expectedArtifact || payload.version === undefined || !BASE_RE.test(String(payload.version))) {
		throw new Error(`Mirror manifest artifact_version mismatch (expected ${expectedArtifact}, got ${payload.artifact_version})`);
	}
	if (typeof payload.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(payload.sha256)) {
		throw new Error('Mirror manifest sha256 invalid');
	}
	return payload;
}

function existingPointerPayloadFromFile(filePath) {
	if (!fs.existsSync(filePath)) return null;
	const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
	if (parsed && typeof parsed === 'object' && parsed.payload && typeof parsed.payload === 'object') {
		return parsed.payload; // Existing signed envelope on disk.
	}
	return parsed; // Plain parsed pointer object fallback.
}

/**
 * Enforces sequence >= existing and no target version/build regression on the same pointer.
 */
export function assertPointerUpdateAllowed(existingFilePath, incomingPayload, { allowEqualSequenceSameTarget = true } = {}) {
	const existing = existingPointerPayloadFromFile(existingFilePath);
	if (!existing) return { updated: true };
	if (existing.channel !== incomingPayload.channel || String(existing.line || '') !== String(incomingPayload.line || '')) {
		throw new Error('Existing channel pointer file has mismatched channel/line policy');
	}
	const prevSeq = Number(existing.sequence);
	if (!Number.isInteger(prevSeq) || prevSeq <= 0) {
		throw new Error('Existing pointer file lacks a valid positive sequence');
	}
	if (incomingPayload.sequence < prevSeq) {
		throw new Error(`Refusing pointer sequence regression (${incomingPayload.sequence} < existing ${prevSeq})`);
	}
	const targetCmp = compareBuildEntries(
		{ version: incomingPayload.version, build_id: incomingPayload.build_id },
		{ version: existing.version, build_id: existing.build_id || '' },
	);
	if (targetCmp < 0) {
		throw new Error(`Refusing channel pointer target regression to ${incomingPayload.version}/${incomingPayload.build_id} from ${existing.version}/${existing.build_id || ''}`);
	}
	if (incomingPayload.sequence === prevSeq && !allowEqualSequenceSameTarget) {
		throw new Error(`Pointer sequence ${incomingPayload.sequence} is not strictly greater than existing sequence`);
	}
	if (incomingPayload.sequence === prevSeq && targetCmp !== 0) {
		throw new Error('Pointer sequence unchanged while target build changed; refusing overwrite');
	}
	return { updated: true };
}

/**
 * Plans an immutable write entry without touching disk. Returns null when already byte-identical.
 */
export function planImmutableWrite(outDir, relPath, rawBytes) {
	const absPath = path.resolve(outDir, relPath);
	const relCheck = path.relative(path.resolve(outDir), absPath);
	if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
		throw new Error('Refusing to write outside target website directory');
	}
	if (fs.existsSync(absPath)) {
		const current = fs.readFileSync(absPath);
		if (!current.equals(rawBytes)) {
			throw new Error(`Refusing to overwrite immutable file ${relPath} with different bytes`);
		}
		return null; // Identical bytes: idempotent no-op.
	}
	return { absPath, bytes: rawBytes };
}

/**
 * Plans a byte write only when target differs or does not exist (path-confined).
 */
export function planFileWriteIfChanged(outDir, relPath, rawBytes) {
	const absPath = path.resolve(outDir, relPath);
	const relCheck = path.relative(path.resolve(outDir), absPath);
	if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
		throw new Error('Refusing to write outside target website directory');
	}
	if (fs.existsSync(absPath) && fs.readFileSync(absPath).equals(rawBytes)) return null;
	return { absPath, bytes: Buffer.from(rawBytes) };
}

/**
 * Applies a list of planned writes after all checks have already succeeded.
 */
export function applyPlannedWrites(writes) {
	for (const w of writes) {
		fs.mkdirSync(path.dirname(w.absPath), { recursive: true });
		fs.writeFileSync(w.absPath, w.bytes); // Raw bytes written verbatim, never JSON.stringify.
	}
}
