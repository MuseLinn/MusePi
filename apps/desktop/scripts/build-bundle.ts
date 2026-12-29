#!/usr/bin/env bun
/**
 * Desktop renderer bundler.
 *
 * Replaces the bare `bun build` CLI call so we can strip Monaco's ESM CSS
 * imports and the lazy `gui-layout-onboarding.css` showcase sheet out of the
 * cold-boot `index.html` stylesheet.
 * - Monaco loads lazily via `loadMonaco()`, which injects
 *   `dist/monaco-workers/editor.main.css` (copied by `copy-monaco-workers.mjs`).
 * - Onboarding loads lazily via `OnboardingOverlay`, which injects
 *   `dist/onboarding/onboarding.css` (emitted below) once when opened.
 *   `gui.css` keeps `@import "./gui-layout-onboarding.css";` so Vite dev and
 *   `gui-probe.ts` continue to load the sheet inline.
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

const stripOnboardingCssPlugin: Bun.BunPlugin = {
	name: "strip-onboarding-css",
	setup(build) {
		build.onLoad({ filter: /[\\/]gui-layout-onboarding\.css$/ }, () => ({
			contents: "",
			loader: "css",
		}));
	},
};

// Desktop never mounts the mobile connect/radar screen, so keep its 42 KB /
// 143 color-mix() sheet out of the cold-boot desktop CSS bundle.
const stripMobileConnectCssPlugin: Bun.BunPlugin = {
	name: "strip-mobile-connect-css",
	setup(build) {
		build.onLoad({ filter: /[\\/]mobile-connect-polish\.css$/ }, () => ({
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
	plugins: [stripMonacoCssPlugin, stripOnboardingCssPlugin, stripMobileConnectCssPlugin],
});

if (!result.success) {
	for (const log of result.logs) console.error(log);
	process.exit(1);
}

const onboardingCssSrc = path.join(desktopDir, "src", "styles", "gui-layout-onboarding.css");
const onboardingOutDir = path.join(outDir, "onboarding");
fs.mkdirSync(onboardingOutDir, { recursive: true });
const onboardingResult = await Bun.build({
	entrypoints: [onboardingCssSrc],
	outdir: onboardingOutDir,
	minify: true,
	naming: "onboarding.[ext]",
});
if (!onboardingResult.success) {
	for (const log of onboardingResult.logs) console.error(log);
	process.exit(1);
}

console.log(`desktop bundle built: ${result.outputs.length} outputs (+ lazy onboarding.css)`);
