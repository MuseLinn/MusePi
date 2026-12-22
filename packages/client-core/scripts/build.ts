import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const distDir = resolve(root, "dist");
const publicDir = resolve(root, "public");

if (existsSync(distDir)) {
	rmSync(distDir, { recursive: true, force: true });
}
mkdirSync(distDir, { recursive: true });

const result = Bun.spawnSync(
	[
		"bun",
		"build",
		"./index.html",
		"./mobile.html",
		"--outdir=dist",
		"--production",
		"--splitting",
		"--entry-naming=[name]-[hash].[ext]",
		"--chunk-naming=[hash].[ext]",
		"--asset-naming=[hash].[ext]",
	],
	{
		cwd: root,
		stdio: ["inherit", "inherit", "inherit"],
	},
);

if (result.exitCode !== 0) {
	process.exit(result.exitCode ?? 1);
}

const files = readdirSync(distDir);
const indexEntry = files.find(f => /^index-.+\.html$/.test(f));
const mobileEntry = files.find(f => /^mobile-.+\.html$/.test(f));

if (!indexEntry || !mobileEntry) {
	console.error("Expected hashed index-*.html and mobile-*.html entries in dist/");
	process.exit(1);
}

renameSync(resolve(distDir, indexEntry), resolve(distDir, "index.html"));
renameSync(resolve(distDir, mobileEntry), resolve(distDir, "mobile.html"));

if (existsSync(publicDir)) {
	cpSync(publicDir, distDir, { recursive: true, force: true });
}

// Bun emits a hashed copy of favicon.svg referenced by both HTML entries; drop
// the unreferenced duplicate copied from public/ to save ~680 KB.
const dupFavicon = resolve(distDir, "favicon.svg");
if (existsSync(dupFavicon)) {
	rmSync(dupFavicon, { force: true });
}

console.log("Built client-core dist cleanly (cross-platform).");
