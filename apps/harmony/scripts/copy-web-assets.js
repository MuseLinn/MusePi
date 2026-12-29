#!/usr/bin/env node
/**
 * Copy the client-core mobile bundle into the HarmonyOS rawfile directory.
 *
 * Usage: node scripts/copy-web-assets.js
 * Run after `bun run build` in packages/client-core. mobile.html becomes
 * rawfile/index.html (the shell loads $rawfile('index.html')); the hashed
 * asset files sit next to it so relative references resolve.
 *
 * The copy is incremental: files are overwritten, then only entries that no
 * longer exist in dist (or are desktop-only root assets referenced solely by
 * dist/index.html, or orphaned root stylesheets) are pruned. A full `rm -rf`
 * of the directory (what this used to do) is both slower and, on machines with
 * a delete guard, refused outright — which left rawfile half-deleted and the
 * next build failing with "No such 'index.html' resource in current module".
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ONLY_ROOT_FILES = ["mobile.html", "og-image.png", "robots.txt", "sitemap.xml", "sw.js"];

function extractRootRefs(html) {
	const refs = new Set();
	for (const match of html.matchAll(/\b(?:src|href)="\.?\/?([^/"?#]+\.[^"?#]+)"/g)) {
		refs.add(match[1]);
	}
	return refs;
}

const here = dirname(fileURLToPath(import.meta.url));
const harmonyRoot = join(here, "..");
// The bundle lives in packages/client-core (the old `peer-client` name is
// kept as a fallback so a stale checkout still resolves).
const distCandidates = ["client-core", "peer-client"].map(name =>
	join(harmonyRoot, "..", "..", "packages", name, "dist"),
);
const dist = distCandidates.find(candidate => existsSync(join(candidate, "mobile.html")));
const rawfile = join(harmonyRoot, "entry", "src", "main", "resources", "rawfile");

if (!dist) {
	console.error("[copy-web-assets] mobile bundle not found — run `bun run build` in packages/client-core first");
	process.exit(1);
}

/** Every file under `root`, as a posix-style relative path. */
function listFiles(root) {
	const out = [];
	const walk = dir => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else out.push(relative(root, full).split(sep).join("/"));
		}
	};
	if (existsSync(root)) walk(root);
	return out;
}

const desktopHtmlPath = join(dist, "index.html");
const desktopHtml = existsSync(desktopHtmlPath) ? readFileSync(desktopHtmlPath, "utf8") : "";
const mobileHtml = readFileSync(join(dist, "mobile.html"), "utf8");
const desktopRefs = extractRootRefs(desktopHtml);
const mobileRefs = extractRootRefs(mobileHtml);
const excluded = new Set(WEB_ONLY_ROOT_FILES);
for (const ref of desktopRefs) {
	if (!mobileRefs.has(ref)) excluded.add(ref);
}

// Bun --splitting can emit duplicate unreferenced CSS chunks alongside lazy panels.
const rootEntries = readdirSync(dist);
const cssCandidates = rootEntries.filter(name => name.endsWith(".css") && !mobileRefs.has(name));
if (cssCandidates.length > 0) {
	const jsContents = rootEntries.filter(name => name.endsWith(".js")).map(name => readFileSync(join(dist, name), "utf8"));
	for (const css of cssCandidates) {
		if (!jsContents.some(code => code.includes(css))) excluded.add(css);
	}
}

mkdirSync(rawfile, { recursive: true });
cpSync(dist, rawfile, { recursive: true });

// Promote the mobile entry over the desktop one: the shell loads index.html
// and the desktop entry would dead-end inside it.
writeFileSync(join(rawfile, "index.html"), mobileHtml);

// Prune excluded desktop-only/orphan files and anything this build no longer produces.
// Preserve bundled HarmonyOS native assets under `rawfile/vm/` (e.g. ARM64 UML rootfs seed).
const wanted = new Set(listFiles(dist));
for (const file of excluded) wanted.delete(file);
for (const file of listFiles(rawfile)) {
	if (file.startsWith("vm/")) continue;
	if (wanted.has(file)) continue;
	rmSync(join(rawfile, file), { force: true });
}

// Remove now-empty directories left behind by the prune (bottom-up).
const pruneEmptyDirs = dir => {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const full = join(dir, entry.name);
		pruneEmptyDirs(full);
		if (statSync(full).isDirectory() && readdirSync(full).length === 0) rmSync(full, { recursive: true, force: true });
	}
};
pruneEmptyDirs(rawfile);

console.log(`[copy-web-assets] rawfile ready (${rawfile}, pruned ${excluded.size} desktop-only/orphan entries)`);
