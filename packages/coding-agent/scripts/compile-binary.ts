import * as fs from "node:fs";
import * as path from "node:path";
import { buildDocsIndexPayload } from "./generate-docs-index";
import { createLegacyPiVirtualModulePlugin } from "./legacy-pi-virtual-module";

/** Native runtime dependencies always resolved from the on-demand install instead of embedded into compiled binaries. */
export const COMPILED_EXTERNAL_DEPENDENCIES: readonly string[] = Object.freeze(["fastembed", "onnxruntime-node"]);

/** Bun 1.5 `compile.trim` configuration: boolean or explicit feature allow/remove lists. */
export type BunCompileTrimOption =
	| boolean
	| {
			readonly allow?: readonly string[];
			readonly remove?: readonly string[];
	  };

/**
 * Safe non-AOT trim profile for MusePi's standalone CLI binary: keeps the `bun`
 * CLI runtime surface required by `BUN_BE_BUN=1` (`install`, script execution,
 * runtime `Bun.build()`) while stripping heavy unused CLI subcommands.
 */
export const SAFE_COMPILED_CLI_TRIM: { readonly allow: readonly string[]; readonly remove: readonly string[] } =
	Object.freeze({
		allow: Object.freeze(["cli"]),
		remove: Object.freeze(["lint", "fmt", "check", "aot", "test", "repl", "create", "upgrade"]),
	});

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
	/** Bun 1.5 runtime API trimming (`--trim`). Non-AOT builds default to
	 *  `SAFE_COMPILED_CLI_TRIM` (keeping `cli` for `BUN_BE_BUN=1`); `false`
	 *  disables trimming; `true` in non-AOT normalizes to `SAFE_COMPILED_CLI_TRIM`. */
	readonly trim?: BunCompileTrimOption;
	/** Non-AOT bytecode caching (`format: "esm"`). Defaults to `true`. */
	readonly bytecode?: boolean;
	/** Nesting depth for bytecode caching. Defaults to `0` when bytecode is on. */
	readonly bytecodeDepth?: number;
	/** Optional profile-guided bytecode order file(s). */
	readonly bytecodeOrder?: string | readonly string[];
	/** With AOT: embed function source code for `fn.toString()`. Defaults to `false`. */
	readonly functionSource?: boolean;
	/** With AOT: profile-guided order file(s) from `--aot-record-order`. */
	readonly aotOrder?: string | readonly string[];
	/** With AOT: build an executable that writes an order profile when run. */
	readonly aotRecordOrder?: boolean;
	/** With AOT: diagnostic report kinds (e.g. `"trim"`, `"guards"`, `"json"`). */
	readonly explain?: string | readonly string[];
}

/** Bun 1.5 extends `CompileBuildOptions` with experimental options; omit narrowed base fields so readonly tuples and string flags typecheck cleanly under Bun's built-in definitions. */
export interface CodingAgentCompileBuildOptions extends Omit<
	Bun.CompileBuildOptions,
	"trim" | "bytecodeOrder" | "aotOrder" | "explain"
> {
	readonly aot?: boolean;
	readonly aotAllowCodeFromDisk?: boolean;
	readonly trim?: BunCompileTrimOption;
	readonly functionSource?: boolean;
	readonly bytecodeOrder?: string | readonly string[];
	readonly aotOrder?: string | readonly string[];
	readonly aotRecordOrder?: boolean;
	readonly explain?: string | readonly string[];
}

/** Resolve the effective trim option for a build (non-AOT keeps `cli` unless explicitly overridden). */
export function resolveCompileTrim(
	options: Pick<CodingAgentCompileOptions, "aot" | "trim">,
): BunCompileTrimOption | undefined {
	if (options.aot) {
		return options.trim ? options.trim : undefined;
	}
	if (options.trim === false) {
		return undefined;
	}
	if (options.trim === undefined || options.trim === true) {
		return SAFE_COMPILED_CLI_TRIM;
	}
	return options.trim;
}

/** Validate and construct the `compile` block passed to `Bun.build`. */
export function buildCompileConfig(options: CodingAgentCompileOptions): CodingAgentCompileBuildOptions {
	if (options.aot) {
		if (options.target || options.executablePath) {
			throw new Error(
				"Bun AOT compilation does not support cross-compilation (target or executablePath). Build on the target host without target.",
			);
		}
		const resolvedTrim = resolveCompileTrim(options);
		return {
			outfile: options.outfile,
			aot: true,
			aotAllowCodeFromDisk: options.aotAllowCodeFromDisk ?? true,
			functionSource: options.functionSource ?? false,
			...(resolvedTrim ? { trim: resolvedTrim } : {}),
			...(options.aotOrder ? { aotOrder: options.aotOrder } : {}),
			...(options.aotRecordOrder ? { aotRecordOrder: true } : {}),
			...(options.explain ? { explain: options.explain } : {}),
			autoloadBunfig: false,
			autoloadDotenv: false,
			autoloadTsconfig: false,
			autoloadPackageJson: false,
		};
	}
	const resolvedTrim = resolveCompileTrim(options);
	const bytecodeEnabled = options.bytecode ?? true;
	// Bun 1.5's trimmer strips runtime package.json/tsconfig.json loading unless
	// autoload is enabled, which breaks `BUN_BE_BUN=1 <exe> <script.js>` with exit 70.
	const needsRuntimeConfigLoad = Boolean(resolvedTrim);
	return {
		...(options.executablePath
			? { executablePath: options.executablePath }
			: options.target
				? { target: options.target }
				: {}),
		outfile: options.outfile,
		...(resolvedTrim ? { trim: resolvedTrim } : {}),
		...(bytecodeEnabled && options.bytecodeOrder ? { bytecodeOrder: options.bytecodeOrder } : {}),
		autoloadBunfig: false,
		autoloadDotenv: false,
		autoloadTsconfig: needsRuntimeConfigLoad,
		autoloadPackageJson: needsRuntimeConfigLoad,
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
	const bytecodeEnabled = !options.aot && (options.bytecode ?? true);
	const previousCodesignSetting = Bun.env.BUN_NO_CODESIGN_MACHO_BINARY;
	if (options.skipBuiltinCodesign) {
		Bun.env.BUN_NO_CODESIGN_MACHO_BINARY = "1";
	}
	try {
		const buildConfig: Bun.BuildConfig = {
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
				whitespace: true,
				syntax: true,
				keepNames: true,
			},
			// Explicit `format: "esm"` is mandatory with `bytecode: true`; omitting it
			// makes Bun silently fall back to CJS bytecode.
			...(bytecodeEnabled
				? {
						format: "esm" as const,
						bytecode: true,
						bytecodeDepth: options.bytecodeDepth ?? 0,
					}
				: {}),
			plugins: [await createLegacyPiVirtualModulePlugin()],
			compile: compileConfig as Bun.CompileBuildOptions,
			throw: false,
		};
		const output = await Bun.build(buildConfig);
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
