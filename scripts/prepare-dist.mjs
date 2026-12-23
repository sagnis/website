#!/usr/bin/env node
/**
 * Copies only public static deployables into dist/ for GitHub Pages upload.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.SAGNIS_SITE_SOURCE_DIR
	? path.resolve(process.env.SAGNIS_SITE_SOURCE_DIR)
	: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.SAGNIS_SITE_DIST_DIR
	? path.resolve(process.env.SAGNIS_SITE_DIST_DIR)
	: path.join(root, 'dist');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

for (const file of ['index.html', '404.html', 'styles.css', 'CNAME', '.nojekyll', 'release.json']) {
	const from = path.join(root, file);
	if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dist, file));
}
fs.cpSync(path.join(root, 'assets'), path.join(dist, 'assets'), { recursive: true });
if (fs.existsSync(path.join(root, 'updates'))) {
	fs.cpSync(path.join(root, 'updates'), path.join(dist, 'updates'), { recursive: true });
}

console.log('Prepared dist/ for GitHub Pages deployment.');
