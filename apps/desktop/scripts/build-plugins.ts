/**
 * Build-time compilation of the app's own plugin components.
 *
 * The daemon can compile a plugin's `page.tsx` on demand, but for the app's
 * *first-party* plugins that is the wrong moment: they are part of this bundle's
 * source, so compiling them at boot duplicates their dependencies into every
 * artifact and puts a multi-second build in front of the first window. The app
 * builds them here instead, with the very configuration the daemon uses
 * (`componentBuildConfig`), and the daemon serves the result from the manifest
 * (`MUSEPI_PLUGIN_ARTIFACTS`) while falling back to an on-demand compile for
 * anything this pass did not cover.
 *
 * `splitting` stays off: each artifact is delivered as one module over the
 * artifact origin, so a relative chunk import would resolve against that origin
 * rather than the build directory. Sharing chunks is the next step, not a
 * property of this pass.
 *
 * `buildPlugins` is exported and takes its three directories, so a test can run
 * the real pass over a fixture and assert on the manifest it writes — the file
 * the daemon actually reads. Asserting on the pieces instead would leave the
 * assembly unproven, and a surface missing from the manifest never mounts and
 * never errors.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import {
	componentBuildConfig,
	sourceStamp,
} from "../../../packages/coding-agent/src/daemon/extension-artifact-compiler";
import {
	type DeclaredSlot,
	declaresSurface,
	type ManifestDeclaration,
	type ManifestDestination,
	mergeDeclarations,
	parseDeclaredDestinations,
	parseDeclaredSlots,
} from "./plugin-manifest";

export interface BuildPluginsOptions {
	/** The app's own plugin directories (`src/plugins/<name>/index.ts`). */
	pluginsDir: string;
	/** Workspace packages that declare themselves plugins via a `musepi` manifest. */
	packagePluginsDir: string;
	/** The host's bundled tree; may be absent in a fixture or a trimmed checkout. */
	bundledDir: string;
	/** Where the compiled artifacts and `manifest.json` are written. */
	outDir: string;
}

/**
 * Every plugin entry directory the build can see. Used both to find component
 * entrypoints and to record what each plugin entry declares — including the
 * ones that declare no UI at all, so the daemon's prebuilt path knows they
 * have nothing to load and never imports their module graph at boot.
 */
async function pluginRoots(pluginsDir: string, bundledDir: string, packagePluginsDir: string): Promise<string[]> {
	const roots = new Set<string>();
	const addDir = async (dir: string): Promise<void> => {
		if (await Bun.file(path.join(dir, "index.ts")).exists()) roots.add(dir);
	};
	for (const dir of await readdir(pluginsDir, { withFileTypes: true }).catch(() => [])) {
		if (dir.isDirectory()) await addDir(path.join(pluginsDir, dir.name));
	}
	// First-party plugins live in two places: the app's own `src/plugins/<name>`
	// tree, and workspace packages under `packages/client/`. A package is a
	// plugin when its manifest carries the `musepi` block — the same declaration
	// the app's plugins use, which is what keeps one plugin's identity in one
	// place regardless of where its source sits.
	const packageDirs = await readdir(packagePluginsDir, { withFileTypes: true }).catch(() => []);
	for (const dir of packageDirs) {
		if (!dir.isDirectory()) continue;
		const candidate = path.join(packagePluginsDir, dir.name);
		let manifest: { musepi?: unknown };
		try {
			manifest = (await Bun.file(path.join(candidate, "package.json")).json()) as { musepi?: unknown };
		} catch {
			continue;
		}
		if (manifest.musepi) await addDir(candidate);
	}
	// The host's plugin tree groups packages by domain
	// (`plugins/<domain>/<package>`), so a package is any directory holding a
	// `package.json`; a domain is a directory that holds those.
	const bundled = await readdir(bundledDir, { withFileTypes: true }).catch(() => []);
	for (const dir of bundled) {
		if (!dir.isDirectory()) continue;
		const candidate = path.join(bundledDir, dir.name);
		if (await Bun.file(path.join(candidate, "package.json")).exists()) {
			await addDir(candidate);
			continue;
		}
		for (const nested of await readdir(candidate, { withFileTypes: true }).catch(() => [])) {
			if (nested.isDirectory()) await addDir(path.join(candidate, nested.name));
		}
	}
	return [...roots].sort();
}

/** Every compiled component entry this app can serve.
 *
 *  A plugin declares its surfaces as `moduleUrl: "./<file>"` in its own entry
 *  module, and the name is not always `page.tsx` (`rail.tsx`, `settings.tsx`,
 *  `host.tsx`), so the declaration is what this scan follows instead of a file
 *  naming convention — a convention silently misses surfaces, and a missed
 *  surface is compiled again on the daemon's first boot. */
async function entrypoints(
	pluginsDir: string,
	bundledDir: string,
	packagePluginsDir: string,
): Promise<{ entries: string[]; known: string[] }> {
	const found = new Set<string>();
	const roots = await pluginRoots(pluginsDir, bundledDir, packagePluginsDir);
	const known = roots.map(root => path.resolve(root, "index.ts"));
	for (const dir of roots) {
		const text = await Bun.file(path.join(dir, "index.ts"))
			.text()
			.catch(() => "");
		for (const match of text.matchAll(/moduleUrl:\s*"\.\/([^"]+)"/g)) {
			const file = path.resolve(dir, match[1] ?? "");
			if (await Bun.file(file).exists()) found.add(file);
		}
	}
	return { entries: [...found].sort(), known: [...known].sort() };
}

/** Slot declarations a plugin's entry module makes, read from disk.
 *
 *  Parsing lives in `./plugin-manifest` so the accumulation rule has one home
 *  that a test can exercise without running a build. */
async function declaredSlots(dir: string): Promise<DeclaredSlot[] | undefined> {
	let text: string;
	try {
		text = await Bun.file(path.join(dir, "index.ts")).text();
	} catch {
		return undefined;
	}
	return parseDeclaredSlots(text);
}

/** Compile every declared component and write `manifest.json`. Throws on a
 *  component that fails to compile: one broken artifact must stop the pass, not
 *  ship a manifest that silently omits it. */
export async function buildPlugins(options: BuildPluginsOptions): Promise<{ artifacts: number; manifestPath: string }> {
	const { pluginsDir, bundledDir, packagePluginsDir, outDir } = options;
	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });

	const { entries, known } = await entrypoints(pluginsDir, bundledDir, packagePluginsDir);
	const entriesOut: Record<string, { file: string; css?: string; mtimeMs: number; size: number }> = {};
	// Slot declarations per plugin entry module, keyed the same way as `entries`.
	const declarations: Record<string, ManifestDeclaration[]> = {};
	// Which optional surfaces a plugin declares at all. A collector that asks for
	// one of these can skip mounting the plugin when the build says it has none —
	// enumerating an empty set was costing a full module-graph load per plugin.
	const surfaces: Record<
		string,
		{
			toolViews?: boolean;
			widgets?: boolean;
			markdownBlocks?: boolean;
			statusBar?: boolean;
			skins?: boolean;
			uiThemes?: boolean;
			destinations?: boolean;
		}
	> = {};
	// Rail destinations per plugin entry module, lifted from the literal
	// `destinations.register({...})` call so the daemon's light nav response
	// never mounts a plugin just to read its destination descriptor.
	const destinations: Record<string, ManifestDestination[]> = {};
	let stamp = 0;

	for (const entry of entries) {
		const info = await Bun.file(entry).stat();
		stamp = Math.max(stamp, sourceStamp(entry));
		let result: Awaited<ReturnType<typeof Bun.build>>;
		try {
			result = await Bun.build(componentBuildConfig([entry]));
		} catch (error) {
			// Bun.build throws an AggregateError ("Bundle failed") for resolve
			// failures instead of returning success=false; unwrap its inner
			// messages or the pass dies with no entry or reason attached.
			const details =
				error instanceof AggregateError
					? error.errors.map(inner => (inner instanceof Error ? inner.message : String(inner))).join("\n")
					: error instanceof Error
						? error.message
						: String(error);
			throw new Error(`build:plugins — ${entry} failed:\n${details}`);
		}
		if (!result.success || result.outputs.length === 0) {
			throw new Error(`build:plugins — ${entry} failed:\n${result.logs.map(log => log.message).join("\n")}`);
		}
		const codeOutput = result.outputs.find(output => output.path.endsWith(".js"));
		if (!codeOutput) throw new Error(`build:plugins — ${entry} produced no JavaScript output`);
		// A plugin can declare several surfaces; the artifact key is the plugin
		// directory plus the declared file, so no two entries can claim one name.
		const pluginDir = path.basename(path.dirname(entry));
		const name = `${pluginDir}-${path.basename(entry, ".tsx")}`;
		const codeFile = `${name}.js`;
		await writeFile(path.join(outDir, codeFile), await codeOutput.text());
		const cssOutput = result.outputs.find(output => output.path.endsWith(".css"));
		const cssText = cssOutput ? await cssOutput.text() : "";
		let cssFile: string | undefined;
		if (cssText.trim().length > 0) {
			cssFile = `${name}.css`;
			await writeFile(path.join(outDir, cssFile), cssText);
		}
		entriesOut[entry.replace(/\\/g, "/")] = {
			file: codeFile,
			...(cssFile ? { css: cssFile } : {}),
			mtimeMs: info.mtimeMs,
			size: info.size,
		};
		// A bundled plugin keeps its surfaces under `ui/`, one level below the entry
		// module that declares them.
		const pluginRoot = entry.includes(`${path.sep}ui${path.sep}`)
			? path.dirname(path.dirname(entry))
			: path.dirname(entry);
		const declared = await declaredSlots(pluginRoot);
		if (declared !== undefined) {
			const relative = path.relative(pluginRoot, entry).split(path.sep).join("/");
			const entryKey = path.join(pluginRoot, "index.ts").split(path.sep).join("/");
			const source = await Bun.file(path.join(pluginRoot, "index.ts"))
				.text()
				.catch(() => "");
			const declaredDestinations = parseDeclaredDestinations(source);
			if (declaredDestinations.length > 0) destinations[entryKey] = declaredDestinations;
			surfaces[entryKey] = {
				toolViews: declaresSurface(source, "registerToolView"),
				widgets: declaresSurface(source, "registerWidget"),
				markdownBlocks: declaresSurface(source, "registerMarkdownBlock"),
				statusBar: declaresSurface(source, "registerStatusBarSegment"),
				skins: declaresSurface(source, "registerScrollbarSkin"),
				uiThemes: declaresSurface(source, "registerUiTheme"),
				destinations: declaresSurface(source, "registerDestination"),
			};
			declarations[entryKey] = mergeDeclarations(declarations[entryKey], declared, {
				relative,
				file: codeFile,
				...(cssFile ? { css: cssFile } : {}),
			});
		}
	}

	// First-party plugin entries the build scanned that declare no UI component
	// module: record their (empty) declarations/surfaces rows too, so the
	// daemon's prebuilt path treats an explicit empty row as "known to
	// contribute nothing here" and skips mounting the plugin's module graph.
	// A plugin the manifest never saw (a third-party install) still keeps the
	// daemon's load path.
	for (const entry of known) {
		const entryKey = path.resolve(entry).replaceAll("\\", "/");
		if (!(entryKey in declarations)) declarations[entryKey] = [];
		if (surfaces[entryKey]) continue;
		const source = await Bun.file(entry)
			.text()
			.catch(() => "");
		surfaces[entryKey] = {
			toolViews: declaresSurface(source, "registerToolView"),
			widgets: declaresSurface(source, "registerWidget"),
			markdownBlocks: declaresSurface(source, "registerMarkdownBlock"),
			statusBar: declaresSurface(source, "registerStatusBarSegment"),
			skins: declaresSurface(source, "registerScrollbarSkin"),
			uiThemes: declaresSurface(source, "registerUiTheme"),
			destinations: declaresSurface(source, "registerDestination"),
		};
	}
	const manifestPath = path.join(outDir, "manifest.json");
	await writeFile(
		manifestPath,
		`${JSON.stringify({ stamp, entries: entriesOut, declarations, destinations, surfaces }, null, "\t")}\n`,
	);
	return { artifacts: entries.length, manifestPath };
}

if (import.meta.main) {
	const pkgDir = path.resolve(import.meta.dir, "..");
	const repoRoot = path.resolve(pkgDir, "..", "..");
	try {
		const { artifacts, manifestPath } = await buildPlugins({
			pluginsDir: path.join(pkgDir, "src", "plugins"),
			packagePluginsDir: path.join(repoRoot, "packages", "client"),
			bundledDir: path.join(repoRoot, "packages", "coding-agent", "src", "plugins"),
			outDir: path.join(pkgDir, "dist", "plugins"),
		});
		console.log(`build:plugins — ${artifacts} artifacts, ${manifestPath}`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
