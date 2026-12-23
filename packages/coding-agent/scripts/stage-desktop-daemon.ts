#!/usr/bin/env bun
/** Stage the desktop daemon and self-contained first-party plugin packages. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parsePluginComponents } from "@musepi/pi-wire";
import { compileComponentModule } from "../src/daemon/extension-artifact-compiler";
import { collectBundledPiEntries } from "./legacy-pi-virtual-module";
import { pluginPackageDirs } from "./plugin-package-dirs";

export interface StageDaemonOptions {
	readonly binaryPath: string;
	readonly repoRoot: string;
	readonly outputDir: string;
}

/** Maintainer-only files that stay in the source package and never ship. */
const DEV_ONLY_PLUGIN_FILES: Record<string, readonly string[]> = {
	"product-skills": ["skills/ui-ux-pro-max/scripts/validate_data.py"],
};

/** Artifacts that must never reach a staged plugin tree. */
const FORBIDDEN_STAGED_ARTIFACTS: readonly RegExp[] = [
	/(^|[/])node_modules[/]/i,
	/\.(?:test|spec)\.[cm]?[jt]sx?$/i,
	/\.map$/i,
	/\.tsbuildinfo$/i,
	/\.d\.ts$/i,
];

interface PluginManifest {
	readonly musepi?: { extensions?: unknown; components?: unknown };
	readonly [key: string]: unknown;
}

async function readManifest(packageDir: string): Promise<PluginManifest> {
	return (await Bun.file(path.join(packageDir, "package.json")).json()) as PluginManifest;
}

function declaredEntries(manifest: PluginManifest, name: string): string[] {
	const declared = manifest.musepi?.extensions;
	if (!Array.isArray(declared) || declared.length === 0) {
		throw new Error(`Bundled plugin ${name} has no musepi.extensions entries`);
	}
	for (const entry of declared) {
		if (typeof entry !== "string" || entry.length === 0) {
			throw new Error(`Bundled plugin ${name} has an invalid extension entry`);
		}
	}
	return declared as string[];
}

/** Flatten the per-module reasons Bun buries inside an AggregateError. */
function buildErrorDetail(error: unknown): string {
	const nested = (error as { errors?: unknown[] }).errors;
	if (Array.isArray(nested) && nested.length > 0) {
		return nested.map(entry => (entry instanceof Error ? entry.message : String(entry))).join("; ");
	}
	return error instanceof Error ? error.message : String(error);
}

async function bundleEntry(source: string, destination: string): Promise<void> {
	await fs.stat(source);
	let result: Awaited<ReturnType<typeof Bun.build>>;
	try {
		result = await Bun.build({
			entrypoints: [source],
			target: "bun",
			format: "esm",
			// Plain JavaScript dependencies must travel with each staged plugin:
			// the installed vendor directory has no repository node_modules above
			// it. Only native/heavy runtimes stay external to the desktop package.
			//
			// `@musepi/pi-coding-agent` is external for a different reason, and it
			// is a startup-cost one (0.8.0 regression): a plugin imports five host
			// subpaths (`config/settings`, the hook bridge, its scanner, the row
			// config, the type module), and inlining those dragged the whole host
			// behind them — the model catalog, 43 theme palettes, protobuf
			// descriptors, every prompt template. Each plugin became a 5.3 MB
			// single file, and the daemon's legacy-plugin compat layer then had to
			// Babel-parse and re-walk ~1 M AST nodes per plugin before it could
			// bind: 9.1 s each, eight such plugins mounted serially, 68 s to
			// startup.
			//
			// Externalising the host package makes the same plugin 2 KB, and the
			// host modules it names are already served by the compiled daemon's
			// `omp-legacy-pi-modules` registry (1519 entries generated from the
			// package's own `exports`). The compat snapshot then has nothing to
			// rewrite and costs ~0 ms instead of ~9 s.
			external: [
				"@musepi/pi-coding-agent",
				"@musepi/pi-natives",
				"@huggingface/transformers",
				"bun-pty",
				"fastembed",
				"node-pty",
				"omp-legacy-pi-modules",
				"onnxruntime-node",
				"puppeteer-core",
				"sherpa-onnx-node",
			],
			minify: true,
			plugins: [
				{
					name: "musepi-first-party-host-modules",
					setup(build) {
						// Explicitly externalise both bare and subpath imports of the host package
						// so no Bun version can inline models.json/themes/templates (5.2 MB per plugin).
						build.onResolve({ filter: /^@musepi\/pi-coding-agent(?:\/|$)/ }, args => ({
							path: args.path,
							external: true,
						}));
						build.onResolve({ filter: /^\.\.\/\.\.\/modes\/(orchestrate|ultrathink|workflow)$/ }, args => ({
							path: `@musepi/pi-coding-agent/modes/${args.path.split("/").at(-1)}`,
							external: true,
						}));
					},
				},
			],
		});
	} catch (error) {
		// Bun throws an AggregateError whose message is only "Bundle failed";
		// the per-module reasons live in `errors`. Stage failures are what the
		// desktop release dies on, so surface them instead of the wrapper text.
		throw new Error(`Failed to bundle ${source}: ${buildErrorDetail(error)}`);
	}
	const output = result.outputs.find(candidate => candidate.kind === "entry-point");
	if (!result.success || !output) {
		throw new Error(`Failed to bundle ${source}: ${result.logs.map(log => log.message).join("; ")}`);
	}
	let code = await output.text();
	for (const match of (await Bun.file(source).text()).matchAll(
		/moduleUrl\s*:\s*["'](\.[^"']+\.(?:tsx|jsx|ts))["']/g,
	)) {
		const compiled = match[1].replace(/\.(?:tsx|jsx|ts)$/, ".js");
		code = code.replaceAll(`"${match[1]}"`, `"${compiled}"`).replaceAll(`'${match[1]}'`, `'${compiled}'`);
	}
	await Bun.write(destination, code);
}

function javascriptEntry(entry: string): string {
	return entry.replace(/\.(?:tsx|jsx|ts)$/, ".js");
}

async function stagePlugin(sourceDir: string, destinationDir: string): Promise<void> {
	const name = path.basename(sourceDir);
	const manifest = await readManifest(sourceDir);
	// File skills are runtime resources, not imports in the bundled entry.
	// Ship the complete skill directories so staged discovery matches dev.
	const skillsSource = path.join(sourceDir, "skills");
	const skillsStat = await fs.stat(skillsSource).catch(() => null);
	if (skillsStat?.isDirectory()) {
		await fs.cp(skillsSource, path.join(destinationDir, "skills"), { recursive: true });
	}
	// Markdown slash commands (`commands/*.md`) are also runtime resources read
	// from disk by the `musepi-plugins` discovery provider.
	const commandsSource = path.join(sourceDir, "commands");
	const commandsStat = await fs.stat(commandsSource).catch(() => null);
	if (commandsStat?.isDirectory()) {
		await fs.cp(commandsSource, path.join(destinationDir, "commands"), { recursive: true });
	}
	// `locale/<tag>.json` is read from disk by `readExtensionPluginMeta` when
	// discovery walks the staged tree — it is data, not an import, so bundling
	// the entry would not carry it. Ship it whole or every plugin falls back to
	// its single manifest label in the packaged build.
	const localeSource = path.join(sourceDir, "locale");
	const localeStat = await fs.stat(localeSource).catch(() => null);
	if (localeStat?.isDirectory()) {
		await fs.cp(localeSource, path.join(destinationDir, "locale"), { recursive: true });
	}
	for (const relative of DEV_ONLY_PLUGIN_FILES[name] ?? []) {
		await fs.rm(path.join(destinationDir, relative), { force: true });
	}
	const entries = declaredEntries(manifest, name);
	const declaredComponents = parsePluginComponents(manifest.musepi?.components).components;
	const entryFiles = new Set([
		...entries,
		...declaredComponents.flatMap(component => (component.entry ? [component.entry] : [])),
	]);
	const rendererModules = new Set<string>();
	for (const entry of entryFiles) {
		const source = path.resolve(sourceDir, entry);
		const destination = path.resolve(destinationDir, javascriptEntry(entry));
		await bundleEntry(source, destination);
		const sourceText = await Bun.file(source).text();
		for (const match of sourceText.matchAll(/moduleUrl\s*:\s*["'](\.[^"']+\.(?:tsx|jsx|ts))["']/g)) {
			// Paths in the entry are relative to that file, not the package root.
			// session-info's plugins/entry.ts and agents/entry.ts both say
			// `./page.tsx`; resolving those from the package root misses the
			// file and would also collapse the two pages into one destination.
			rendererModules.add(path.resolve(path.dirname(source), match[1]));
		}
	}
	for (const source of rendererModules) {
		const relative = path.relative(sourceDir, source);
		if (relative.startsWith("..") || path.isAbsolute(relative)) {
			throw new Error(`moduleUrl escapes the plugin package: ${source}`);
		}
		const destination = path.resolve(destinationDir, javascriptEntry(relative));
		let compiled: Awaited<ReturnType<typeof compileComponentModule>>;
		try {
			compiled = await compileComponentModule(source);
		} catch (error) {
			throw new Error(`Failed to compile component ${relative}: ${buildErrorDetail(error)}`);
		}
		await fs.mkdir(path.dirname(destination), { recursive: true });
		await Bun.write(destination, compiled.code);
		if (compiled.css) await Bun.write(destination.replace(/\.js$/, ".css"), compiled.css);
	}
	const stagedManifest = {
		...manifest,
		// The built entry: staged plugins are bundled JavaScript, so the manifest
		// points at the compiled file the way a published package points at
		// `lib/index.js`, instead of at a TypeScript source that only the source
		// tree can load.
		main: typeof manifest.main === "string" ? javascriptEntry(manifest.main) : undefined,
		types: undefined,
		musepi: {
			...manifest.musepi,
			extensions: entries.map(entry => `./${javascriptEntry(entry).replace(/^\.\//, "")}`),
			components: Array.isArray(manifest.musepi?.components)
				? manifest.musepi.components.map((component: unknown) => {
						if (!component || typeof component !== "object" || Array.isArray(component)) return component;
						const entry = (component as { entry?: unknown }).entry;
						return typeof entry === "string" ? { ...component, entry: javascriptEntry(entry) } : component;
					})
				: manifest.musepi?.components,
		},
	};
	await Bun.write(path.join(destinationDir, "package.json"), `${JSON.stringify(stagedManifest, null, 2)}\n`);
}

/** Copy the exact runtime layout consumed by MUSEPI_BUNDLED_PLUGIN_ROOTS. */
export async function stageDaemon(options: StageDaemonOptions): Promise<void> {
	const codingAgentRoot = path.join(options.repoRoot, "packages", "coding-agent");
	const packageRoot = path.join(options.repoRoot, "apps", "desktop");
	// Derived from the shared root list so a promoted package ships with the rest.
	// Promoted packages keep their own workspace packages, so their tree stages as
	// an additional `desktop-plugins` source rather than into the daemon tree.
	const pluginTrees = [
		{
			source: path.join(codingAgentRoot, "src", "plugins"),
			destination: path.join(options.outputDir, "plugins"),
		},
		{
			source: path.join(packageRoot, "src", "plugins"),
			destination: path.join(options.outputDir, "desktop-plugins"),
		},
		{
			source: path.join(options.repoRoot, "packages", "client"),
			destination: path.join(options.outputDir, "desktop-plugins"),
		},
	];
	await fs.mkdir(options.outputDir, { recursive: true });
	// Prune obsolete legacy flat dir (`bundled-plugins/` was replaced by `plugins/` + `desktop-plugins/`).
	await fs.rm(path.join(options.outputDir, "bundled-plugins"), { recursive: true, force: true });
	const clearedDestinations = new Set<string>();
	await fs.copyFile(options.binaryPath, path.join(options.outputDir, path.basename(options.binaryPath)));
	for (const tree of pluginTrees) {
		// Staged trees are flat (`<destination>/<package>`): the runtime discovers
		// packages by their `package.json`, and a staged release should not carry
		// the source tree's domain grouping into every install. Domains stay a
		// source-layout concern, which is where they carry meaning.
		// Only packages that declare themselves plugins via a `musepi` manifest
		// stage as plugins (same filter build-plugins applies). The client tree
		// also holds library packages bundled into the host itself; staging one
		// would fail its missing extensions declaration.
		const packages = [];
		for (const entry of pluginPackageDirs(tree.source)) {
			const manifest = await readManifest(entry.dir);
			if (manifest.musepi) packages.push(entry);
		}
		if (packages.length === 0) throw new Error(`No bundled plugin packages found in ${tree.source}`);
		// Two source trees stage into `desktop-plugins`; clearing per tree
		// would wipe the previous tree's packages. Clear each destination once.
		if (!clearedDestinations.has(tree.destination)) {
			await fs.rm(tree.destination, { recursive: true, force: true });
			clearedDestinations.add(tree.destination);
		}
		for (const entry of packages) {
			await stagePlugin(entry.dir, path.join(tree.destination, entry.name));
		}
	}
	const hostPrebuildPrefix = `${process.platform}-`;
	for (const packageName of ["bun-pty", "node-pty"]) {
		const sourceDir = path.dirname(Bun.resolveSync(`${packageName}/package.json`, codingAgentRoot));
		const destinationDir = path.join(options.outputDir, "node_modules", packageName);
		await fs.rm(destinationDir, { recursive: true, force: true });
		await fs.cp(sourceDir, destinationDir, {
			recursive: true,
			filter: src => {
				const rel = path.relative(sourceDir, src).replaceAll("\\", "/");
				if (!rel) return true;
				if (/\.pdb$/i.test(rel) || /\.map$/i.test(rel)) return false;
				// Drop foreign OS prebuilds (keep current platform's arch binaries only).
				const prebuildMatch = /^prebuilds\/([^/]+)(?:\/|$)/.exec(rel);
				if (prebuildMatch && !prebuildMatch[1].startsWith(hostPrebuildPrefix)) return false;
				if (
					packageName === "node-pty" &&
					prebuildMatch &&
					prebuildMatch[1] !== `${process.platform}-${process.arch}`
				) {
					return false;
				}
				return true;
			},
		});
	}
	const bridgeDestination = path.join(options.outputDir, "plugins", "terminal", "pty-bridge.cjs");
	await fs.mkdir(path.dirname(bridgeDestination), { recursive: true });
	await fs.copyFile(path.join(codingAgentRoot, "src", "daemon", "pty-bridge.cjs"), bridgeDestination);
	// Stage built peer web client (client-core/dist) so packaged desktop LAN/tunnel
	// shares serve the full browser UI instead of returning HTTP 426.
	const peerWebSource = path.join(options.repoRoot, "packages", "client-core", "dist");
	const peerWebIndex = path.join(peerWebSource, "index.html");
	const peerWebDest = path.join(options.outputDir, "peer-web");
	if (
		await fs
			.stat(peerWebIndex)
			.then(s => s.isFile())
			.catch(() => false)
	) {
		await fs.rm(peerWebDest, { recursive: true, force: true });
		await fs.cp(peerWebSource, peerWebDest, { recursive: true });
	}
	await assertStagedPluginLayout(options.outputDir);
	await assertStagedPluginHostImports(path.join(options.outputDir, "plugins"));
}

/**
 * Release gate: every externalized `@musepi/pi-*` JS import inside staged
 * daemon plugins must exist in `collectBundledPiEntries()` (the compiled
 * binary's `omp-legacy-pi-modules` registry). Otherwise a plugin builds green
 * and fails with "Cannot find package '@musepi/pi-coding-agent'" at runtime.
 */
export async function assertStagedPluginHostImports(pluginsRoot: string): Promise<void> {
	const stat = await fs.stat(pluginsRoot).catch(() => null);
	if (!stat?.isDirectory()) return;
	const bundledKeys = new Set((await collectBundledPiEntries()).map(entry => entry.key));
	const missing: string[] = [];
	const importRe = /(?:from|import)\s*\(?["'](@musepi\/pi-coding-agent(?:\/[^"'`]+)?)["']/g;
	const glob = new Bun.Glob("**/*.js");
	for await (const rel of glob.scan({ cwd: pluginsRoot, onlyFiles: true })) {
		const source = await Bun.file(path.join(pluginsRoot, rel)).text();
		for (const match of source.matchAll(importRe)) {
			const spec = match[1];
			if (!spec || bundledKeys.has(spec)) continue;
			missing.push(`${rel} -> ${spec}`);
		}
	}
	if (missing.length > 0) {
		throw new Error(
			`Staged daemon plugins import host modules missing from omp-legacy-pi-modules:\n  ${missing.sort().join("\n  ")}`,
		);
	}
}

/**
 * Release gate: a staged plugin tree is runtime content, not a source checkout.
 * Test files, source maps, declaration files and nested `node_modules` here mean
 * the staging pass copied something it should have bundled or dropped, and the
 * release would ship maintainer files to every user. Fail the build instead.
 */
export async function assertStagedPluginLayout(root: string): Promise<void> {
	const violations: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			const relative = path.relative(root, full).replaceAll("\\", "/");
			if (entry.isDirectory()) {
				if (entry.name === "node_modules") {
					violations.push(`${relative}/`);
					continue;
				}
				await walk(full);
				continue;
			}
			if (FORBIDDEN_STAGED_ARTIFACTS.some(pattern => pattern.test(relative))) {
				violations.push(relative);
			}
		}
	};
	for (const tree of ["plugins", "desktop-plugins"]) {
		const dir = path.join(root, tree);
		const stat = await fs.stat(dir).catch(() => null);
		if (stat?.isDirectory()) await walk(dir);
	}
	if (violations.length > 0) {
		throw new Error(`Staged plugin layout contains development artifacts: ${violations.sort().join(", ")}`);
	}
}

async function main(): Promise<void> {
	const repoRoot = path.resolve(import.meta.dir, "../../..");
	const binaryFlag = process.argv.indexOf("--binary");
	const outputFlag = process.argv.indexOf("--out");
	if (binaryFlag < 0 || !process.argv[binaryFlag + 1]) {
		throw new Error("Usage: bun scripts/stage-desktop-daemon.ts --binary <path> [--out <directory>]");
	}
	const outputDir = outputFlag >= 0 ? process.argv[outputFlag + 1] : undefined;
	await stageDaemon({
		binaryPath: path.resolve(process.argv[binaryFlag + 1]),
		repoRoot,
		outputDir: outputDir ? path.resolve(outputDir) : path.join(repoRoot, "apps", "desktop", "vendor", "daemon"),
	});
	process.stdout.write("Staged daemon with plugins and desktop-plugins\n");
}

if (import.meta.main) await main();
