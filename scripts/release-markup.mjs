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
	assert.ok(typeof release.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/.test(release.version), 'released release.json has invalid version');
	assertHttpsGithubUrl(release.zip_url, 'zip_url');
	assert.ok(release.zip_url.startsWith(GITHUB_RELEASES_BASE), 'zip_url must be a published sagnis-dev release asset');
	assert.ok(release.zip_url.endsWith(`/sagnis-${release.version}.zip`), 'zip_url must point to sagnis-<version>.zip');
	assertHttpsGithubUrl(release.checksum_url, 'checksum_url');
	assert.equal(release.checksum_url, `${release.zip_url}.sha256`, 'checksum_url must be the matching .zip.sha256 asset');
	assertHttpsGithubUrl(release.notes_url, 'notes_url');
	assert.equal(typeof release.sha256, 'string', 'released release.json must include sha256');
	assert.match(release.sha256, /^[a-f0-9]{64}$/, 'sha256 must be a 64-character lowercase hex digest');
	assert.ok(typeof release.sandbox_url === 'string' && release.sandbox_url.startsWith('https://playground.wordpress.net/#'), 'sandbox_url must be a Playground URL');
	return release;
}

function renderHeroInner(release) {
	if (!release || !release.released) {
		return `<div class="cta-row">
\t<a class="btn btn-cream" href="${GITHUB_RELEASES_URL}" rel="noopener">View releases on GitHub</a>
\t<a class="btn btn-outline-cream" href="#improvements">Explore improvements</a>
</div>
<p class="hero-note">
\tAlpha track starting at <strong>1.0.0-alpha.1</strong> · WordPress <strong>7.2</strong> compatibility baseline · Open source under GPL-2.0-or-later
</p>`;
	}
	validateReleaseRecord(release);
	const v = esc(release.version);
	return `<div class="cta-row">
\t<a class="btn btn-cream" href="${esc(release.zip_url)}" rel="noopener">Download Sagnis ${v}</a>
\t<a class="btn btn-outline-cream" href="${esc(release.sandbox_url)}" rel="noopener">Try in Playground</a>
</div>
<p class="hero-release-links">
\t<a href="${esc(release.notes_url)}" rel="noopener">Release notes</a> · <a href="${esc(release.checksum_url)}" rel="noopener">SHA-256 checksum</a>
</p>
<p class="hero-note">
\tSagnis <strong>${v}</strong> alpha prerelease · WordPress <strong>7.2</strong> compatibility baseline · Manual core updates — verify SHA-256 before installing
</p>`;
}

function renderStatusInner(release) {
	if (!release || !release.released) {
		return `<div class="status-panel">
\t<div class="status-heading">
\t\t<p class="eyebrow">Alpha status</p>
\t\t<h2 id="alpha-title">Early alpha — public downloads coming soon</h2>
\t\t<span class="status-pill">Open development · pre-release</span>
\t</div>
\t<div class="status-grid">
\t\t<div>
\t\t\t<h3>Where to get Sagnis</h3>
\t\t\t<p>
\t\t\t\tThe main Sagnis development repository, <a href="https://github.com/sagnis/sagnis-dev" rel="noopener">sagnis-dev</a>, is now public. Pre-built official release ZIP downloads are <strong>coming soon</strong> — they will be published on the <a href="https://github.com/sagnis/sagnis-dev/releases" rel="noopener">Releases page</a> once public releases are tagged. Until then, complete source code and build instructions are available to build from source.
\t\t\t</p>
\t\t\t<p>
\t\t\t\tWant to watch progress or build an early test package? See the <a href="https://github.com/sagnis/sagnis-dev/blob/main/SAGNIS.md" rel="noopener">build and packaging guide</a>, follow the <a href="#roadmap">roadmap below</a>, or browse the <a href="https://github.com/sagnis" rel="noopener">GitHub organization page</a>.
\t\t\t</p>
\t\t</div>
\t\t<div>
\t\t\t<h3>How alpha updates work</h3>
\t\t\t<p>
\t\t\t\tSagnis alpha core updates are manual on purpose so upstream WordPress.org cannot overwrite Sagnis. When public builds are available, you download a Sagnis release ZIP and its <code>.sha256</code> file, verify the checksum, and replace core files while keeping <code>wp-content/</code> and <code>wp-config.php</code>.
\t\t\t</p>
\t\t\t<pre aria-label="Checksum verification command example"><code>shasum -a 256 -c sagnis-&lt;version&gt;.zip.sha256</code></pre>
\t\t</div>
\t</div>
\t<div class="boundary-box">
\t\t<h3>Today’s early-alpha boundaries</h3>
\t\t<ul>
\t\t\t<li><strong>Language:</strong> English (<code>en_US</code>) only in early alpha builds. Native WordPress interface language packs are temporarily disabled in early alpha; restoring stock WordPress localization parity is planned for beta.1.</li>
\t\t\t<li><strong>Site structure:</strong> single-site installation by default in early alpha builds.</li>
\t\t\t<li><strong>Manual core updates:</strong> core auto-updates are off and upstream core replacement is disabled by design. Plugin and theme manual updates from WordPress.org remain enabled.</li>
\t\t</ul>
\t</div>
\t<p class="requirements">
\t\t<strong>System requirements:</strong> standard WordPress hosting — PHP <strong>7.4</strong> or greater, and MySQL <strong>5.5.5</strong> or greater (or compatible MariaDB).
\t</p>
</div>`;
	}
	validateReleaseRecord(release);
	const v = esc(release.version);
	const zipName = `sagnis-${v}.zip`;
	return `<div class="status-panel">
\t<div class="status-heading">
\t\t<p class="eyebrow">Alpha status</p>
\t\t<h2 id="alpha-title">Sagnis ${v} alpha prerelease is available</h2>
\t\t<span class="status-pill">Prerelease · manual verified updates</span>
\t</div>
\t<div class="status-grid">
\t\t<div>
\t\t\t<h3>Download Sagnis ${v}</h3>
\t\t\t<p>
\t\t\t\tDownload the release archive <a href="${esc(release.zip_url)}" rel="noopener"><code>${zipName}</code></a> together with its <a href="${esc(release.checksum_url)}" rel="noopener">SHA-256 checksum file</a>, and read the <a href="${esc(release.notes_url)}" rel="noopener">release notes</a> before installing.
\t\t\t</p>
\t\t\t<p>
\t\t\t\tWant to test first without installing? <a href="${esc(release.sandbox_url)}" rel="noopener">Try Sagnis ${v} in Playground</a> in your browser, or browse all builds on the <a href="${GITHUB_RELEASES_URL}" rel="noopener">Releases page</a>.
\t\t\t</p>
\t\t</div>
\t\t<div>
\t\t\t<h3>How alpha updates work</h3>
\t\t\t<p>
\t\t\t\tSagnis alpha core updates are manual on purpose so upstream WordPress.org cannot overwrite Sagnis. Download the Sagnis release ZIP and its <code>.sha256</code> file, verify the checksum, and replace core files while keeping <code>wp-content/</code> and <code>wp-config.php</code>.
\t\t\t</p>
\t\t\t<pre aria-label="Checksum verification command example"><code>shasum -a 256 -c ${zipName}.sha256</code></pre>
\t\t</div>
\t</div>
\t<div class="boundary-box">
\t\t<h3>Today’s early-alpha boundaries</h3>
\t\t<ul>
\t\t\t<li><strong>Language:</strong> English (<code>en_US</code>) only in early alpha builds. Native WordPress interface language packs are temporarily disabled in early alpha; restoring stock WordPress localization parity is planned for beta.1.</li>
\t\t\t<li><strong>Site structure:</strong> single-site installation by default in early alpha builds.</li>
\t\t\t<li><strong>Manual core updates:</strong> core auto-updates are off and upstream core replacement is disabled by design. Plugin and theme manual updates from WordPress.org remain enabled.</li>
\t\t</ul>
\t</div>
\t<p class="requirements">
\t\t<strong>System requirements:</strong> standard WordPress hosting — PHP <strong>7.4</strong> or greater, and MySQL <strong>5.5.5</strong> or greater (or compatible MariaDB).
\t</p>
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
