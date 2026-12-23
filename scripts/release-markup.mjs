/**
 * Deterministic release CTA / status markup templates and Blueprint builder.
 *
 * `index.html` contains two explicit marker pairs that only this module (via
 * `update-release-links.mjs`) replaces:
 *   <!-- release-cta:start --> ... <!-- release-cta:end -->
 *   <!-- release-status:start --> ... <!-- release-status:end -->
 */
import assert from 'node:assert/strict';

export const CTA_START = '<!-- release-cta:start -->';
export const CTA_END = '<!-- release-cta:end -->';
export const STATUS_START = '<!-- release-status:start -->';
export const STATUS_END = '<!-- release-status:end -->';

const GITHUB_RELEASES_URL = 'https://github.com/sagnis/sagnis-dev/releases';
const GITHUB_RELEASES_BASE = 'https://github.com/sagnis/sagnis-dev/releases/download/';

/**
 * Escapes a string for safe insertion into an HTML text/attribute context.
 */
function esc(value) {
	return String(value)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function assertHttpsGithubUrl(url, label) {
	assert.equal(typeof url, 'string', `${label} must be a string URL`);
	const u = new URL(url);
	assert.equal(u.protocol, 'https:', `${label} must use https://`);
	assert.equal(u.host, 'github.com', `${label} must be hosted on github.com`);
}

/**
 * Builds a CORS-safe Playground Blueprint URL that boots WP 7.2 and unzips the
 * published Sagnis release ZIP over `/` (ZIP root `wordpress/` -> `/wordpress`).
 */
export function buildSandboxUrl(zipUrl) {
	assertHttpsGithubUrl(zipUrl, 'zip_url');
	const blueprint = {
		$schema: 'https://playground.wordpress.net/blueprint-schema.json',
		preferredVersions: { wp: '7.2', php: '8.3' },
		login: true,
		landingPage: '/wp-admin/about.php',
		steps: [
			{
				step: 'unzip',
				zipFile: { resource: 'url', url: zipUrl },
				extractToPath: '/',
			},
		],
	};
	return 'https://playground.wordpress.net/#' + encodeURIComponent(JSON.stringify(blueprint));
}

/**
 * Validates internal consistency of a release.json record.
 */
export function validateReleaseRecord(release) {
	assert.ok(release && typeof release === 'object', 'release.json must be an object');
	if (!release.released) {
		assert.equal(release.released, false, 'released must be boolean');
		return release;
	}
	assert.ok(typeof release.version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.version), 'released release.json must have base X.Y.Z version');
	const channel = release.channel || (release.prerelease === false ? 'stable' : 'alpha');
	assert.ok(['alpha', 'beta', 'stable'].includes(channel), 'released release.json has invalid channel');
	const artifact = release.artifact_version || release.version;
	assert.ok(artifact === release.version || new RegExp('^' + release.version.replaceAll('.', '\\.') + '-build\\.\\d{14}$').test(artifact), 'artifact_version does not match base');
	assert.ok(release.tag === `v${artifact}`, 'released release.json tag must be v<artifact_version>');
	assertHttpsGithubUrl(release.zip_url, 'zip_url');
	assert.ok(release.zip_url.startsWith(GITHUB_RELEASES_BASE), 'zip_url must be a published sagnis-dev release asset');
	assert.ok(release.zip_url.endsWith(`/sagnis-${artifact}.zip`), 'zip_url must point to artifact ZIP');
	assertHttpsGithubUrl(release.checksum_url, 'checksum_url');
	assert.equal(release.checksum_url, `${release.zip_url}.sha256`, 'checksum_url must be matching .zip.sha256');
	assertHttpsGithubUrl(release.notes_url, 'notes_url');
	assert.equal(typeof release.sha256, 'string', 'released release.json must include sha256');
	assert.match(release.sha256, /^[a-f0-9]{64}$/, 'sha256 must be lowercase 64-char hex');
	assert.ok(typeof release.sandbox_url === 'string' && release.sandbox_url.startsWith('https://playground.wordpress.net/#'), 'sandbox_url must be Playground URL');
	return release;
}

function channelLabel(release) {
	const c = release.channel || (release.prerelease === false ? 'stable' : 'alpha');
	return c === 'alpha' ? 'Alpha' : c === 'beta' ? 'Beta' : 'Stable';
}

function renderHeroInner(release) {
	if (!release || !release.released) {
		return `<div class="cta-row">
\t<a class="btn btn-cream" href="${GITHUB_RELEASES_URL}" rel="noopener">View releases on GitHub</a>
\t<a class="btn btn-outline-cream" href="#improvements">Explore improvements</a>
</div>
<p class="hero-note">
\tAlpha track starting with product <strong>1.0.0</strong> builds · WordPress <strong>7.2</strong> compatibility baseline · Open source under GPL-2.0-or-later
</p>`;
	}
	validateReleaseRecord(release);
	const v = esc(release.version);
	const label = esc(channelLabel(release));
	const wp = esc(release.wp_version || '7.2');
	const buttonLabel = release.channel === 'stable' ? `Download Sagnis ${v}` : `Download Sagnis ${v} ${label}`;
	const artifact = esc(release.artifact_version || release.version);
	const stabilityNote = release.channel === 'stable'
		? `Stable release · WordPress <strong>${wp}</strong> compatibility`
		: `<strong>${label} channel prerelease — not stable</strong> · Full build: <code style="overflow-wrap:anywhere">${artifact}</code> · WordPress <strong>${wp}</strong> compatibility · Manual verified ZIP updates`;
	return `<div class="cta-row">
\t<a class="btn btn-cream" href="${esc(release.zip_url)}" rel="noopener">${buttonLabel}</a>
\t<a class="btn btn-outline-cream" href="${esc(release.sandbox_url)}" rel="noopener">Try in Playground</a>
</div>
<p class="hero-release-links">
\t<a href="${esc(release.notes_url)}" rel="noopener">Release notes</a> · <a href="${esc(release.checksum_url)}" rel="noopener">SHA-256 checksum</a>
</p>
<p class="hero-note" style="overflow-wrap:anywhere; font-weight:600">
\t${stabilityNote}
</p>`;
}

function renderStatusInner(release) {
	if (!release || !release.released) {
		return `<div class="status-panel">
\t<div class="status-heading">
\t\t<p class="eyebrow">Alpha status</p>
\t\t<h2 id="alpha-title">Early alpha — first build coming soon</h2>
\t\t<span class="status-pill">Open development · pre-release</span>
\t</div>
\t<div class="status-grid">
\t\t<div>
\t\t\t<h3>Where to get Sagnis</h3>
\t\t\t<p>The Sagnis development repository is public on <a href="https://github.com/sagnis/sagnis-dev" rel="noopener">GitHub</a>. The first official Alpha-channel build will be linked here after publication and public checksum verification.</p>
\t\t\t<p>Until then, build from source with the <a href="https://github.com/sagnis/sagnis-dev/blob/main/SAGNIS.md" rel="noopener">build guide</a> or browse the <a href="https://github.com/sagnis/sagnis-dev/releases" rel="noopener">Releases page</a>.</p>
\t\t</div>
\t\t<div>
\t\t\t<h3>How Alpha updates work</h3>
\t\t\t<p>In the first Alpha builds, updates are manual verified ZIPs from your selected channel feed. Verify SHA-256 and keep <code>wp-config.php</code> and <code>wp-content/</code> intact.</p>
\t\t\t<pre aria-label="Checksum verification command example"><code>shasum -a 256 -c sagnis-&lt;artifact-version&gt;.zip.sha256</code></pre>
\t\t</div>
\t</div>
\t<div class="boundary-box">
\t\t<h3>Early-Alpha boundaries</h3>
\t\t<ul>
\t\t\t<li><strong>Language:</strong> standard WordPress core language packs are available; Sagnis strings use the <code>sagnis</code> and <code>sagnis-admin</code> domains and fall back to English source strings when a Sagnis catalog is absent.</li>
\t\t\t<li><strong>Site structure:</strong> single-site by default (<code>en_US</code> preselected, language selectable).</li>
\t\t\t<li><strong>Core updates:</strong> WordPress.org core replacement is blocked and automatic core updates are off; plugin and theme updates from WordPress.org remain enabled.</li>
\t\t</ul>
\t</div>
\t<p class="requirements"><strong>System requirements:</strong> standard WordPress hosting — PHP <strong>7.4</strong> or greater, and MySQL <strong>5.5.5</strong> or greater (or compatible MariaDB).</p>
</div>`;
	}
	validateReleaseRecord(release);
	const v = esc(release.version);
	const artifact = esc(release.artifact_version || release.version);
	const label = esc(channelLabel(release));
	const wp = esc(release.wp_version || '7.2');
	const zipName = `sagnis-${release.artifact_version || release.version}.zip`;
	const heading = release.channel === 'stable' ? `Sagnis ${v} is available` : `Sagnis ${v} ${label} build ${artifact}`;
	const eyebrow = release.channel === 'stable' ? `${label} release` : `${label} channel · prerelease`;
	const pill = release.channel === 'stable' ? 'Stable release · manual verified updates' : `${label} channel · not stable · manual verified updates`;
	return `<div class="status-panel">
\t<div class="status-heading">
\t\t<p class="eyebrow">${eyebrow}</p>
\t\t<h2 id="alpha-title" style="overflow-wrap:anywhere">${heading}</h2>
\t\t<span class="status-pill">${pill}</span>
\t</div>
\t<div class="status-grid">
\t\t<div>
\t\t\t<h3>Download Sagnis ${v}</h3>
\t\t\t<p style="overflow-wrap:anywhere">Build <code>${artifact}</code> · <a href="${esc(release.zip_url)}" rel="noopener"><code>${esc(zipName)}</code></a> · <a href="${esc(release.checksum_url)}" rel="noopener">SHA-256 checksum</a> · <a href="${esc(release.notes_url)}" rel="noopener">release notes</a>.</p>
\t\t\t<p>Test in your browser with <a href="${esc(release.sandbox_url)}" rel="noopener">Try in Playground</a>, or browse <a href="${GITHUB_RELEASES_URL}" rel="noopener">all releases on GitHub</a>.</p>
\t\t</div>
\t\t<div>
\t\t\t<h3>How updates work on ${label}</h3>
\t\t\t<p>For these Alpha/Beta builds, updates use verified manual ZIPs from your selected channel. WordPress.org core packages cannot overwrite this installation.</p>
\t\t\t<p style="overflow-wrap:anywhere"><code>shasum -a 256 -c ${esc(zipName)}.sha256</code></p>
\t\t</div>
\t</div>
\t<div class="boundary-box">
\t\t<h3>Current boundaries</h3>
\t\t<ul>
\t\t\t<li><strong>Language:</strong> core language packs work via <code>default</code>-domain files; Sagnis domains <code>sagnis</code> and <code>sagnis-admin</code> use normal English source fallback without a Sagnis locale catalog.</li>
\t\t\t<li><strong>Site structure:</strong> single-site by default; standard plugins and themes from WordPress.org keep working with their own branding.</li>
\t\t\t<li><strong>Policy:</strong> core auto-updates and WordPress.org core replacement are disabled; zero plugins are bundled.</li>
\t\t</ul>
\t</div>
\t<p class="requirements"><strong>Compatibility baseline:</strong> WordPress <strong>${wp}</strong> compatibility · verify the SHA-256 checksum before installing.</p>
</div>`;
}

function replaceMarkedBlock(html, startMarker, endMarker, innerHtml) {
	const firstStart = html.indexOf(startMarker);
	assert.ok(firstStart !== -1, `Missing marker ${startMarker} in index.html`);
	assert.equal(html.indexOf(startMarker, firstStart + startMarker.length), -1, `Duplicate marker ${startMarker} in index.html`);
	const endIdx = html.indexOf(endMarker, firstStart + startMarker.length);
	assert.ok(endIdx !== -1, `Missing marker ${endMarker} after ${startMarker}`);

	const lineStart = html.lastIndexOf('\n', firstStart) + 1;
	const indentMatch = html.slice(lineStart, firstStart).match(/^[ \t]*/);
	const indent = indentMatch ? indentMatch[0] : '';
	assert.equal(html.slice(lineStart, firstStart), indent, `Marker ${startMarker} must be on its own line`);
	assert.equal(html[endIdx + endMarker.length], '\n', `Marker ${endMarker} must end with a newline`);
	const indentedInner = innerHtml
		.split('\n')
		.map((line) => (line.length ? indent + line : ''))
		.join('\n');

	return html.slice(0, lineStart) + indent + startMarker + '\n' + indentedInner + '\n' + indent + endMarker + html.slice(endIdx + endMarker.length);
}

/**
 * Applies release.json state to the marked regions of index.html deterministically.
 */
export function applyReleaseToHtml(html, release) {
	validateReleaseRecord(release);
	let next = replaceMarkedBlock(html, CTA_START, CTA_END, renderHeroInner(release));
	next = replaceMarkedBlock(next, STATUS_START, STATUS_END, renderStatusInner(release));
	return next;
}

export function extractMarkedBlock(html, startMarker, endMarker) {
	const s = html.indexOf(startMarker);
	assert.ok(s !== -1, `Missing ${startMarker}`);
	const e = html.indexOf(endMarker, s + startMarker.length);
	assert.ok(e !== -1, `Missing ${endMarker}`);
	return html.slice(s + startMarker.length, e);
}
