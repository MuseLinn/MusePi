/**
 * Confine zip/tar extracts used by pet and scrollbar-skin import.
 *
 * `tar -xf` is the platform unpacker (bsdtar on macOS/Windows). Even when the
 * unpacker rejects `..` member names, a zip can still plant a symlink that
 * later reads escape the destination. Callers must unpack through this helper
 * and resolve package-relative paths with `containedPath`.
 */
"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function isOutside(root, candidate) {
	const rel = path.relative(root, candidate);
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/** Resolve `relative` under `root`, or null when the real path escapes. */
function containedPath(root, relative) {
	if (typeof relative !== "string" || !relative.trim()) return null;
	const rootPath = path.resolve(root);
	const candidate = path.resolve(rootPath, relative);
	if (isOutside(rootPath, candidate)) return null;
	if (!fs.existsSync(candidate)) return null;
	const realRoot = fs.realpathSync(rootPath);
	const realCandidate = fs.realpathSync(candidate);
	if (isOutside(realRoot, realCandidate)) return null;
	return realCandidate;
}

function walkEscapes(root, current) {
	const entries = fs.readdirSync(current, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(current, entry.name);
		const stat = fs.lstatSync(full);
		if (stat.isSymbolicLink()) {
			let real;
			try {
				real = fs.realpathSync(full);
			} catch {
				throw new Error("archive contains a dangling symlink");
			}
			if (isOutside(root, real)) throw new Error("archive symlink escapes the extract directory");
			continue;
		}
		if (stat.isDirectory()) walkEscapes(root, full);
	}
}

function assertExtractedTreeInside(dest) {
	const root = fs.realpathSync(path.resolve(dest));
	walkEscapes(root, root);
}

function extractZip(zipPath, dest) {
	fs.mkdirSync(dest, { recursive: true });
	return new Promise((resolve, reject) => {
		execFile("tar", ["-xf", zipPath, "-C", dest], { windowsHide: true }, err => (err ? reject(err) : resolve()));
	}).then(() => {
		assertExtractedTreeInside(dest);
	});
}

module.exports = {
	assertExtractedTreeInside,
	containedPath,
	extractZip,
};
