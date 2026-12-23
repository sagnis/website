#!/usr/bin/env node
/**
 * Builds assets/favicon.ico from the micro-mark PNG favicons using a minimal
 * multi-image ICO container (PNG-compressed icon entries, supported by modern
 * browsers). Deterministic and zero-dependency.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const png16 = fs.readFileSync(path.join(root, 'assets', 'favicon-16.png'));
const png32 = fs.readFileSync(path.join(root, 'assets', 'favicon-32.png'));

const entries = [
	{ size: 16, data: png16 },
	{ size: 32, data: png32 },
];

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // ICO type
header.writeUInt16LE(entries.length, 4); // image count

const dir = Buffer.alloc(16 * entries.length);
let offset = 6 + dir.length;
entries.forEach((entry, i) => {
	const base = i * 16;
	dir[base] = entry.size === 256 ? 0 : entry.size;
	dir[base + 1] = entry.size === 256 ? 0 : entry.size;
	dir[base + 2] = 0; // palette colors (truecolor)
	dir[base + 3] = 0; // reserved
	dir.writeUInt16LE(1, base + 4); // color planes
	dir.writeUInt16LE(32, base + 6); // bits per pixel
	dir.writeUInt32LE(entry.data.length, base + 8);
	dir.writeUInt32LE(offset, base + 12);
	offset += entry.data.length;
});

const ico = Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
fs.writeFileSync(path.join(root, 'assets', 'favicon.ico'), ico);
console.log('Wrote assets/favicon.ico (' + ico.length + ' bytes, 16px + 32px entries).');
