#!/usr/bin/env bun
/**
 * Desktop renderer bundler.
 *
 * Replaces the bare `bun build` CLI call so we can strip Monaco's ESM CSS
 * imports out of the cold-boot `index.html` stylesheet. Monaco loads lazily
 * via `loadMonaco()`, which injects `dist/monaco-workers/editor.main.css`
 * (copied by `copy-monaco-workers.mjs`) once on demand.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const desktopDir = path.resolve(import.meta.dir, "..");
const outDir = path.join(desktopDir, "dist");

const entrypoints = [
	"./index.html",
	"./pet.html",
	"./bubbles.html",
	"./pin.html",
	"./tray-menu.html",
	"./dictation.html",
	"./app-window.html",
].map(entry => path.resolve(desktopDir, entry));

const stripMonacoCssPlugin: Bun.BunPlugin = {
	name: "strip-monaco-css",
	setup(build) {
		build.onLoad({ filter: /[\\/]monaco-editor[\\/]esm[\\/].*\.css$/ }, () => ({
			contents: "",
			loader: "css",
		}));
	},
};

fs.rmSync(outDir, { recursive: true, force: true });

const result = await Bun.build({
	entrypoints,
	outdir: outDir,
	target: "browser",
	minify: true,
	splitting: true,
	define: {
		"process.env.NODE_ENV": JSON.stringify("production"),
	},
	naming: {
		entry: "[name].[ext]",
		chunk: "[hash].[ext]",
		asset: "[hash].[ext]",
	},
	plugins: [stripMonacoCssPlugin],
});

if (!result.success) {
	for (const log of result.logs) console.error(log);
	process.exit(1);
}

console.log(`desktop bundle built: ${result.outputs.length} outputs`);
