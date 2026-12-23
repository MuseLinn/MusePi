/**
 * Confine `gui-read-file-data-url` to authorized image roots.
 *
 * The renderer can ask for any path. Extension and size checks alone still
 * let a compromised page read every image the user can read. Resolve the
 * real path, then require it to stay inside a workspace, the data root,
 * the daemon directory, temp, or a path the user picked in a native dialog.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const IMAGE_EXT_MIME = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	ico: "image/x-icon",
};
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

const pickedPaths = new Set();

function isOutside(root, candidate) {
	const rel = path.relative(root, candidate);
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function realExisting(target) {
	try {
		return fs.realpathSync(target);
	} catch {
		return null;
	}
}

/** Remember a native-dialog pick so later image reads of that tree succeed. */
function rememberPickedPath(picked) {
	if (typeof picked !== "string" || !picked.trim()) return;
	const resolved = path.resolve(picked);
	pickedPaths.add(resolved);
	try {
		if (fs.statSync(resolved).isFile()) pickedPaths.add(path.dirname(resolved));
	} catch {
		// The pick can disappear before the next read; the recorded path still
		// confines later requests if the file returns.
	}
}

function workspaceRootsFromRegistry(configRoot) {
	const roots = [];
	try {
		const raw = JSON.parse(fs.readFileSync(path.join(configRoot, "projects.json"), "utf8"));
		const projects = Array.isArray(raw?.projects) ? raw.projects : [];
		for (const project of projects) {
			if (typeof project?.root === "string" && project.root) roots.push(project.root);
			if (!Array.isArray(project?.additionalDirs)) continue;
			for (const extra of project.additionalDirs) {
				if (typeof extra === "string" && extra) roots.push(extra);
			}
		}
	} catch {
		// A missing or malformed registry just means no workspace roots yet.
	}
	return roots;
}

function defaultAllowedRoots(options = {}) {
	const configRoot = options.configRoot || process.env.PI_CONFIG_DIR || path.join(os.homedir(), ".musepi");
	const daemonDir = options.daemonDir || process.env.MUSEPI_DAEMON_DIR || path.join(os.tmpdir(), "musepi-daemon");
	const roots = [configRoot, daemonDir];
	if (options.userDataDir) roots.push(options.userDataDir);
	roots.push(...workspaceRootsFromRegistry(configRoot));
	roots.push(...pickedPaths);
	return roots;
}

function isInsideAllowedRoot(realFile, roots) {
	for (const root of roots) {
		const realRoot = realExisting(path.resolve(root));
		if (!realRoot) continue;
		if (realFile === realRoot || !isOutside(realRoot, realFile)) return true;
	}
	return false;
}

/**
 * Read an image as a data URL when the canonical path stays inside an
 * authorized root. Returns `{ dataUrl }` or `{ error }`.
 */
async function readFileDataUrl(filePath, options = {}) {
	try {
		if (typeof filePath !== "string" || filePath === "") return { error: "empty path" };
		const expanded = filePath.startsWith("~/") ? path.join(os.homedir(), filePath.slice(2)) : filePath;
		const ext = path.extname(expanded).slice(1).toLowerCase();
		const mime = IMAGE_EXT_MIME[ext];
		if (!mime) return { error: "unsupported type" };
		const resolved = path.resolve(expanded);
		const realFile = realExisting(resolved);
		if (!realFile) return { error: "not a file" };
		const st = await fs.promises.stat(realFile);
		if (!st.isFile()) return { error: "not a file" };
		if (st.size > IMAGE_MAX_BYTES) return { error: "too large" };
		const roots = options.allowedRoots ?? defaultAllowedRoots(options);
		if (!isInsideAllowedRoot(realFile, roots)) return { error: "forbidden" };
		const buf = await fs.promises.readFile(realFile);
		return { dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}

function resetPickedPathsForTests() {
	pickedPaths.clear();
}

module.exports = {
	IMAGE_EXT_MIME,
	IMAGE_MAX_BYTES,
	rememberPickedPath,
	readFileDataUrl,
	resetPickedPathsForTests,
	workspaceRootsFromRegistry,
};
