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
const PLAYGROUND_CORS_PROXY = 'https://wordpress-playground-cors-proxy.net/';

export const UPDATE_MODES = ['manual', 'signed-native'];

/**
 * Effective per-artifact update mode. Default when `update_mode` is absent is
 * `'manual'` for legacy records (e.g. the first manual-only Alpha). Newer signed
 * builds set `update_mode: 'signed-native'` explicitly. Never inferred from base
 * version (two builds of 1.0.0 can differ in capability).
 */
export function effectiveUpdateMode(release) {
	const mode = release && release.update_mode !== undefined && release.update_mode !== null ? release.update_mode : 'manual';
	return mode === 'signed-native' ? 'signed-native' : 'manual';
}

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

export const SANDBOX_SITE_TITLE = 'Sagnis Playground Demo';

/**
 * Runs after Playground's stock WP install and Sagnis `unzip`: resets site identity and
 * sample rows so defaults are produced by Sagnis's active filters (matching a native install).
 */
export function buildSandboxReseedPhp(siteTitle = SANDBOX_SITE_TITLE) {
	// Escape for a PHP single-quoted string literal (default siteTitle is ASCII, custom values still escaped).
	const safeTitle = siteTitle.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
	return String.raw`<?php require_once '/wordpress/wp-load.php';
global $wpdb;
$old_pagenow = isset( $GLOBALS['pagenow'] ) ? (string) $GLOBALS['pagenow'] : '';
$GLOBALS['pagenow'] = 'install.php';
$old_installing = wp_installing( true );

// SQLite/Playground completes the first schema before network activation.
// Populate the one-site network now; Sagnis restores MULTISITE on the next request.
if ( ! is_multisite() && function_exists( 'install_network' ) && function_exists( 'populate_network' ) && ! get_option( 'sagnis_multisite_network', false ) ) {
	global $wpdb;
	if ( function_exists( 'sagnis_bind_network_tables' ) ) {
		sagnis_bind_network_tables();
	}
	$home = wp_parse_url( home_url( '/' ) );
	$domain = ! empty( $home['host'] ) ? $home['host'] : 'localhost';
	if ( ! empty( $home['port'] ) ) {
		$domain .= ':' . $home['port'];
	}
	$path = empty( $home['path'] ) ? '/' : trailingslashit( $home['path'] );
	$admins = get_users( array( 'role' => 'administrator', 'number' => 1, 'fields' => 'ID' ) );
	$network_admin_id = ! empty( $admins ) ? (int) $admins[0] : 1;
	$network_email = get_userdata( $network_admin_id )->user_email;
	install_network();
	$network = populate_network( 1, $domain, $network_email, get_option( 'blogname' ), $path, false );
	if ( is_wp_error( $network ) ) {
		wp_die( esc_html( $network->get_error_message() ) );
	}
	update_option( 'sagnis_multisite_network', array( 'domain' => $domain, 'path' => $path ), true );
}

$admins = get_users( array( 'role' => 'administrator', 'number' => 1, 'fields' => 'ID' ) );
$user_id = ! empty( $admins ) ? (int) $admins[0] : 1;

// Delete sample posts/pages (including draft Privacy Policy) and comments left by stock install; keep terms.
$post_ids = $wpdb->get_col( "SELECT ID FROM {$wpdb->posts} WHERE post_type IN ( 'post', 'page' )" );
foreach ( (array) $post_ids as $id ) {
	wp_delete_post( (int) $id, true );
}
$comment_ids = $wpdb->get_col( "SELECT comment_ID FROM {$wpdb->comments}" );
foreach ( (array) $comment_ids as $cid ) {
	wp_delete_comment( (int) $cid, true );
}

update_option( 'blogname', '${safeTitle}' );
update_option( 'blogdescription', 'Just another Sagnis site' );

$first_post_content = "<!-- wp:paragraph -->\n<p>" . __( 'Welcome to WordPress. This is your first post. Edit or delete it, then start writing!' ) . "</p>\n<!-- /wp:paragraph -->";
$post_id = wp_insert_post(
	array(
		'post_author'    => $user_id,
		'post_title'     => __( 'Hello world!' ),
		'post_name'      => sanitize_title( _x( 'hello-world', 'Default post slug' ) ),
		'post_content'   => $first_post_content,
		'post_status'    => 'publish',
		'post_type'      => 'post',
		'comment_status' => 'open',
	)
);

if ( $post_id && ! is_wp_error( $post_id ) ) {
	$first_comment = sprintf(
		__(
			'Hi, this is a comment.
To get started with moderating, editing, and deleting comments, please visit the Comments screen in the dashboard.
Commenter avatars come from <a href="%s">Gravatar</a>.'
		),
		esc_url( __( 'https://gravatar.com/' ) )
	);
	wp_insert_comment(
		array(
			'comment_post_ID'      => (int) $post_id,
			'comment_author'       => __( 'A WordPress Commenter' ),
			'comment_author_email' => apply_filters( 'sagnis.sample_comment_email', 'wapuu@wordpress.example' ),
			'comment_author_url'   => esc_url( __( 'https://wordpress.org/' ) ),
			'comment_content'      => $first_comment,
			'comment_type'         => 'comment',
			'comment_approved'     => '1',
		)
	);
}

$first_page = "<!-- wp:paragraph -->\n<p>";
$first_page .= __( "This is an example page. It's different from a blog post because it will stay in one place and will show up in your site navigation (in most themes). Most people start with an About page that introduces them to potential site visitors. It might say something like this:" );
$first_page .= "</p>\n<!-- /wp:paragraph -->\n\n";
$first_page .= "<!-- wp:quote -->\n<blockquote class=\"wp-block-quote\">\n<!-- wp:paragraph -->\n<p>";
$first_page .= __( "Hi there! I'm a bike messenger by day, aspiring actor by night, and this is my website. I live in Los Angeles, have a great dog named Jack, and I like pi&#241;a coladas. (And gettin' caught in the rain.)" );
$first_page .= "</p>\n<!-- /wp:paragraph -->\n</blockquote>\n<!-- /wp:quote -->\n\n";
$first_page .= "<!-- wp:paragraph -->\n<p>";
$first_page .= __( '...or something like this:' );
$first_page .= "</p>\n<!-- /wp:paragraph -->\n\n";
$first_page .= "<!-- wp:quote -->\n<blockquote class=\"wp-block-quote\">\n<!-- wp:paragraph -->\n<p>";
$first_page .= __( 'The XYZ Doohickey Company was founded in 1971, and has been providing quality doohickeys to the public ever since. Located in Gotham City, XYZ employs over 2,000 people and does all kinds of awesome things for the Gotham community.' );
$first_page .= "</p>\n<!-- /wp:paragraph -->\n</blockquote>\n<!-- /wp:quote -->\n\n";
$first_page .= "<!-- wp:paragraph -->\n<p>";
$first_page .= sprintf(
	__( 'As a new WordPress user, you should go to <a href="%s">your dashboard</a> to delete this page and create new pages for your content. Have fun!' ),
	admin_url()
);
$first_page .= "</p>\n<!-- /wp:paragraph -->";

$page_id = wp_insert_post(
	array(
		'post_author'    => $user_id,
		'post_title'     => __( 'Sample Page' ),
		'post_name'      => __( 'sample-page' ),
		'post_content'   => $first_page,
		'post_status'    => 'publish',
		'post_type'      => 'page',
		'comment_status' => 'closed',
	)
);
if ( $page_id && ! is_wp_error( $page_id ) ) {
	update_post_meta( $page_id, '_wp_page_template', 'default' );
}

if ( ! class_exists( 'WP_Privacy_Policy_Content' ) ) {
	require_once ABSPATH . 'wp-admin/includes/class-wp-privacy-policy-content.php';
}
$privacy_policy_content = WP_Privacy_Policy_Content::get_default_content();
if ( ! empty( $privacy_policy_content ) ) {
	$privacy_id = wp_insert_post(
		array(
			'post_author'    => $user_id,
			'post_title'     => __( 'Privacy Policy' ),
			'post_name'      => __( 'privacy-policy' ),
			'post_content'   => $privacy_policy_content,
			'post_status'    => 'draft',
			'post_type'      => 'page',
			'comment_status' => 'closed',
		)
	);
	if ( $privacy_id && ! is_wp_error( $privacy_id ) ) {
		update_post_meta( $privacy_id, '_wp_page_template', 'default' );
		update_option( 'wp_page_for_privacy_policy', (int) $privacy_id );
	}
}

$GLOBALS['pagenow'] = $old_pagenow;
wp_installing( $old_installing );
`;
}

/**
 * Builds the CORS-safe Playground Blueprint object for a Sagnis release ZIP.
 * Keeps stock WP 7.2 SQLite boot + CORS-proxied `unzip` (GitHub asset URLs lack CORS headers),
 * then re-seeds site title and sample content under Sagnis's loaded hooks.
 */
export function buildSandboxBlueprint(zipUrl, options = {}) {
	assertHttpsGithubUrl(zipUrl, 'zip_url');
	const title = typeof options.siteTitle === 'string' && options.siteTitle.trim() !== '' ? options.siteTitle : SANDBOX_SITE_TITLE;
	const landingPage = typeof options.landingPage === 'string' && options.landingPage.startsWith('/') ? options.landingPage : '/wp-admin/about.php';
	const playgroundZipUrl = PLAYGROUND_CORS_PROXY + zipUrl;
	return {
		$schema: 'https://playground.wordpress.net/blueprint-schema.json',
		preferredVersions: { wp: '7.2', php: '8.3' },
		login: true,
		landingPage,
		steps: [
			{
				step: 'unzip',
				zipFile: { resource: 'url', url: playgroundZipUrl },
				extractToPath: '/',
			},
			{
				step: 'runPHP',
				code: buildSandboxReseedPhp(title),
			},
		],
	};
}

/**
 * Builds a CORS-safe Playground Blueprint URL that boots Sagnis with Sagnis sample defaults.
 */
export function buildSandboxUrl(zipUrl) {
	const blueprint = buildSandboxBlueprint(zipUrl);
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
	if (release.update_mode !== undefined && release.update_mode !== null) {
		assert.ok(UPDATE_MODES.includes(release.update_mode), 'release.json update_mode must be manual or signed-native');
	}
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
	const ch = release.channel || (release.prerelease === false ? 'stable' : 'alpha');
	const label = esc(channelLabel(release));
	const wp = esc(release.wp_version || '7.2');
	const buttonLabel = ch === 'stable' ? `Download Sagnis ${v}` : `Download Sagnis ${v} ${label}`;
	const artifact = esc(release.artifact_version || release.version);
	const mode = effectiveUpdateMode(release);
	let stabilityNote;
	if (mode === 'signed-native') {
		stabilityNote = ch === 'stable'
			? `Stable release · WordPress <strong>${wp}</strong> compatibility · Signed native updates · manual ZIP fallback`
			: `<strong>${label} channel prerelease — not stable</strong> · Full build: <code style="overflow-wrap:anywhere">${artifact}</code> · WordPress <strong>${wp}</strong> compatibility · Signed native updates · manual ZIP fallback`;
	} else {
		stabilityNote = ch === 'stable'
			? `Stable release · WordPress <strong>${wp}</strong> compatibility`
			: `<strong>${label} channel prerelease — not stable</strong> · Full build: <code style="overflow-wrap:anywhere">${artifact}</code> · WordPress <strong>${wp}</strong> compatibility · Manual verified ZIP updates`;
	}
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
\t\t<h2 id="alpha-title">Alpha release unavailable</h2>
\t\t<span class="status-pill">Open development · pre-release</span>
\t</div>
\t<div class="status-grid">
\t\t<div>
\t\t\t<h3>Where to get Sagnis</h3>
\t\t\t<p>The Sagnis development repository is public on <a href="https://github.com/sagnis/sagnis-dev" rel="noopener">GitHub</a>. Check the Releases page for the latest official Alpha-channel build and checksum.</p>
\t\t\t<p>Build from source with the <a href="https://github.com/sagnis/sagnis-dev/blob/main/SAGNIS.md" rel="noopener">build guide</a> or browse the <a href="https://github.com/sagnis/sagnis-dev/releases" rel="noopener">Releases page</a>.</p>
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
\t\t\t<li><strong>Site structure:</strong> Alpha 8 ships a one-site Multisite foundation; native MySQL/MariaDB installs activate it during setup, while Playground/SQLite activate it after schema creation.</li>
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
	const ch = release.channel || (release.prerelease === false ? 'stable' : 'alpha');
	const heading = ch === 'stable' ? `Sagnis ${v} is available` : `Sagnis ${v} ${label} build ${artifact}`;
	const eyebrow = ch === 'stable' ? `${label} release` : `${label} channel · prerelease`;
	const mode = effectiveUpdateMode(release);
	const signedNative = mode === 'signed-native';
	const pill = ch === 'stable'
		? (signedNative ? 'Stable release · signed native updates' : 'Stable release · manual verified updates')
		: `${label} channel · not stable · ${signedNative ? 'signed native updates' : 'manual verified updates'}`;
	const updatesCardHtml = signedNative
		? `<p><strong>Signed native updates · manual ZIP fallback.</strong> Sites subscribe to their exact <code>${esc(ch)}</code> channel and receive Ed25519-signed channel pointers and release manifests, with native one-click updates after signature, sequence, yank, and SHA-256 checks. Manual verified ZIP install remains available.</p>
			<p>Sagnis automatic updates are <strong>opt-in and off by default</strong> (Stable auto-updates are patch-only on the same minor line). WordPress.org core packages cannot overwrite this installation, and plugin and theme updates stay independent.</p>
			<p style="overflow-wrap:anywhere"><code>shasum -a 256 -c ${esc(zipName)}.sha256</code></p>`
		: `<p>For these ${label} builds, updates use verified manual ZIPs from your selected channel. WordPress.org core packages cannot overwrite this installation.</p>
			<p style="overflow-wrap:anywhere"><code>shasum -a 256 -c ${esc(zipName)}.sha256</code></p>`;
	const policyItem = signedNative
		? '<li><strong>Policy:</strong> WordPress.org core replacement, wp.org core checks, and wp.org auto-updates are blocked; Sagnis auto-updates are opt-in and off by default; zero plugins are bundled.</li>'
		: '<li><strong>Policy:</strong> core auto-updates and WordPress.org core replacement are disabled; zero plugins are bundled.</li>';
	const requirementsLine = signedNative
		? `<p class="requirements"><strong>System requirements &amp; Sodium:</strong> PHP <strong>7.4</strong>+ and MySQL <strong>5.5.5</strong>+ (or compatible MariaDB) · WordPress <strong>${wp}</strong> compatibility · Native PHP <code>sodium</code> recommended for speed (~0.03 ms verify); WordPress bundled <code>sodium_compat</code> fallback is supported (~71 ms verify on Playground PHP.wasm), so signed updates also work in WordPress Playground. Verify SHA-256 before manual installs.</p>`
		: `<p class="requirements"><strong>Compatibility baseline:</strong> WordPress <strong>${wp}</strong> compatibility · verify the SHA-256 checksum before installing.</p>`;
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
\t\t\t${updatesCardHtml}
\t\t</div>
\t</div>
\t<div class="boundary-box">
\t\t<h3>Current boundaries</h3>
\t\t<ul>
\t\t\t<li><strong>Language:</strong> core language packs work via <code>default</code>-domain files; Sagnis domains <code>sagnis</code> and <code>sagnis-admin</code> use normal English source fallback without a Sagnis locale catalog.</li>
\t\t\t<li><strong>Site structure:</strong> Alpha 8 ships a one-site Multisite foundation with padded site tables, scoped activation policy, mixed-address routing, canonical URLs, redirects, and cookie isolation. Native MySQL/MariaDB activate it during setup; Playground/SQLite activate it after schema creation.</li>
\t\t\t${policyItem}
\t\t</ul>
\t</div>
\t${requirementsLine}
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
