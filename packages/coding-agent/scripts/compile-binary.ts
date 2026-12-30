import * as fs from "node:fs";
import * as path from "node:path";
import { buildDocsIndexPayload } from "./generate-docs-index";
import { createLegacyPiVirtualModulePlugin } from "./legacy-pi-virtual-module";

/** Native runtime dependencies always resolved from the on-demand install instead of embedded into compiled binaries. */
export const COMPILED_EXTERNAL_DEPENDENCIES: readonly string[] = Object.freeze(["fastembed", "onnxruntime-node"]);

/** Inputs shared by local and release coding-agent binary builds. */
export interface CodingAgentCompileOptions {
	/** Absolute repository root used for package resolution. */
	readonly repoRoot: string;
	/** Absolute CLI entrypoint. */
	readonly entrypoint: string;
	/** Absolute standalone executable output path. */
	readonly outfile: string;
	/** Concrete Transformers.js version baked into the tiny-model worker. */
	readonly transformersVersion: string;
	/** Optional cross-compilation runtime target. */
	readonly target?: Bun.Build.CompileTarget;
	/** Optional unmodified Bun executable used as the standalone runtime template. */
	readonly executablePath?: string;
	/** Match release builds that minify identifiers while retaining names. */
	readonly minifyIdentifiers?: boolean;
	/** Disable Bun's built-in Darwin signing before the caller re-signs. */
	readonly skipBuiltinCodesign?: boolean;
	/** Where the build metafile lands. Defaults beside `outfile` as
	 *  `<outfile sans extension>.metafile.json` (release builds therefore
	 *  write `binaries/<target>.metafile.json`, a gitignored process
	 *  artifact for `scripts/audit-binary-graph.ts`). */
	readonly metafilePath?: string;
	/** Opt into Bun 1.5 AOT compilation (`bun compile`). Host-native only:
	 *  cannot be combined with `target` or `executablePath`. */
	readonly aot?: boolean;
	/** Allow compiled AOT executables to load unbundled `.node` addons and
	 *  disk-based plugins/extensions at runtime. Defaults to `true` when
	 *  `aot` is enabled because MusePi extracts native addons to disk. */
	readonly aotAllowCodeFromDisk?: boolean;
	/** Opt into Bun 1.5 runtime API trimming (`--trim`) to shrink compiled binaries. */
	readonly trim?: boolean;
}

/** Bun 1.5 extends `CompileBuildOptions` with experimental AOT options not yet listed in `bun-types`. */
export interface CodingAgentCompileBuildOptions extends Bun.CompileBuildOptions {
	readonly aot?: boolean;
	readonly aotAllowCodeFromDisk?: boolean;
	readonly trim?: boolean;
}

/** Validate and construct the `compile` block passed to `Bun.build`. */
export function buildCompileConfig(options: CodingAgentCompileOptions): CodingAgentCompileBuildOptions {
	if (options.aot) {
		if (options.target || options.executablePath) {
			throw new Error(
				"Bun AOT compilation does not support cross-compilation (target or executablePath). Build on the target host without target.",
			);
		}
		return {
			outfile: options.outfile,
			aot: true,
			aotAllowCodeFromDisk: options.aotAllowCodeFromDisk ?? true,
			...(options.trim ? { trim: true } : {}),
			autoloadBunfig: false,
			autoloadDotenv: false,
			autoloadTsconfig: false,
			autoloadPackageJson: false,
		};
	}
	return {
		...(options.executablePath
			? { executablePath: options.executablePath }
			: options.target
				? { target: options.target }
				: {}),
		outfile: options.outfile,
		...(options.trim ? { trim: true } : {}),
		autoloadBunfig: false,
		autoloadDotenv: false,
		autoloadTsconfig: false,
		autoloadPackageJson: false,
	};
}

/** Default metafile path for a compile target outfile. */
function metafilePathForOutfile(outfile: string): string {
	const stem = outfile.replace(/\.exe$/i, "");
	return `${stem}.metafile.json`;
}

/**
 * Compile the coding-agent executable with its legacy Pi compatibility module
 * graph supplied by an in-memory build plugin rather than generated files.
 */
export async function compileCodingAgent(options: CodingAgentCompileOptions): Promise<void> {
	const compileConfig = buildCompileConfig(options);
	const previousCodesignSetting = Bun.env.BUN_NO_CODESIGN_MACHO_BINARY;
	if (options.skipBuiltinCodesign) {
		Bun.env.BUN_NO_CODESIGN_MACHO_BINARY = "1";
	}
	try {
		const output = await Bun.build({
			entrypoints: [options.entrypoint],
			metafile: true,
			// No `root`: a repo-root root makes Bun.build resolve @musepi/*
			// from the root node_modules, where bun never links workspace
			// packages (they live per-package) — subpath exports like
			// `@musepi/pi-tui/components/*` then fail to resolve. Without a
			// root, Bun resolves from the entrypoint upward through the
			// package's own node_modules, which has the workspace links.
			external: [...COMPILED_EXTERNAL_DEPENDENCIES],
			define: {
				"process.env.PI_COMPILED": JSON.stringify("true"),
				"process.env.PI_TINY_TRANSFORMERS_VERSION": JSON.stringify(options.transformersVersion),
				"process.env.PI_DOCS_EMBED": JSON.stringify((await buildDocsIndexPayload()).payload),
			},
			minify: {
				identifiers: options.minifyIdentifiers ?? false,
				keepNames: true,
			},
			plugins: [await createLegacyPiVirtualModulePlugin()],
			compile: compileConfig,
			throw: false,
		});
		if (!output.success) {
			throw new Error(`Coding-agent binary bundle failed:\n${output.logs.map(log => log.message).join("\n")}`);
		}
		// Audit artifact only: a metafile write failure must never fail the
		// release build itself — warn and move on.
		const metafile = (output as { metafile?: unknown }).metafile;
		if (metafile && typeof metafile === "object") {
			const metafilePath = options.metafilePath ?? metafilePathForOutfile(options.outfile);
			try {
				fs.mkdirSync(path.dirname(metafilePath), { recursive: true });
				fs.writeFileSync(metafilePath, JSON.stringify(metafile));
				console.log(`metafile: ${metafilePath}`);
			} catch (error) {
				console.warn(
					`warning: could not write build metafile ${metafilePath}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	} finally {
		if (previousCodesignSetting === undefined) {
			delete Bun.env.BUN_NO_CODESIGN_MACHO_BINARY;
		} else {
			Bun.env.BUN_NO_CODESIGN_MACHO_BINARY = previousCodesignSetting;
		}
	}
}
