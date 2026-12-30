#!/usr/bin/env bun

import { createRequire } from "node:module";
import * as path from "node:path";
import { compileCodingAgent } from "./compile-binary";

const packageDir = path.join(import.meta.dir, "..");
const repoRoot = path.join(packageDir, "..", "..");

/** Binary cross-compilation settings selected by `CROSS_TARGET`. */
export interface CrossBuild {
	readonly id: string;
	readonly platform: string;
	readonly arch: string;
	readonly target: Bun.Build.CompileTarget;
}

/** Resolves a CROSS_TARGET value to the Bun compile target used by local binary builds. */
export function resolveCrossBuild(value: string | undefined): CrossBuild | null {
	switch (value) {
		case undefined:
		case "":
			return null;
		case "darwin-arm64":
			return { id: value, platform: "darwin", arch: "arm64", target: "bun-darwin-arm64" };
		case "darwin-x64":
			return { id: value, platform: "darwin", arch: "x64", target: "bun-darwin-x64" };
		case "linux-arm64":
			return { id: value, platform: "linux", arch: "arm64", target: "bun-linux-arm64" };
		case "linux-x64":
			return { id: value, platform: "linux", arch: "x64", target: "bun-linux-x64" };
		case "win32-x64":
		case "windows-x64":
			return { id: value, platform: "win32", arch: "x64", target: "bun-windows-x64" };
		case "win32-arm64":
		case "windows-arm64":
			return { id: value, platform: "win32", arch: "arm64", target: "bun-windows-arm64" };
		default:
			throw new Error(`Unsupported CROSS_TARGET: ${value}`);
	}
}

// Transformers.js is an optional, native-heavy dependency that is never bundled
// into the binary; the tiny-model worker `bun install`s it into a runtime cache
// on first use. The `catalog:` spec cannot be resolved from inside the compiled
// bunfs (issue #1763), so embed the concrete installed version here for the
// worker to pin its runtime install against.
const transformersManifest: unknown = createRequire(import.meta.url)("@huggingface/transformers/package.json");
if (
	typeof transformersManifest !== "object" ||
	transformersManifest === null ||
	!("version" in transformersManifest) ||
	typeof transformersManifest.version !== "string"
) {
	throw new Error("@huggingface/transformers package manifest has no string version");
}
const transformersVersion = transformersManifest.version;

async function runCommand(
	command: string[],
	env: NodeJS.ProcessEnv = Bun.env,
	cwd: string = packageDir,
): Promise<void> {
	const proc = Bun.spawn(command, {
		cwd,
		env,
		stdout: "inherit",
		stderr: "inherit",
	});
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		throw new Error(`Command failed with exit code ${exitCode}: ${command.join(" ")}`);
	}
}

function parseBytecodeDepth(value: string | undefined): number {
	if (value === undefined || value === "") return 0;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 0) {
		throw new Error(`Invalid MUSEPI_COMPILE_BYTECODE_DEPTH: ${value}`);
	}
	return parsed;
}

function parseListOption(value: string | undefined): string[] | undefined {
	if (!value) return undefined;
	const items = value
		.split(",")
		.map(item => item.trim())
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
}

async function main(): Promise<void> {
	const crossBuild = resolveCrossBuild(Bun.env.CROSS_TARGET);
	const useAot = Bun.env.MUSEPI_COMPILE_AOT === "1";
	const trim = useAot
		? Bun.env.MUSEPI_COMPILE_TRIM === "1"
			? true
			: undefined
		: Bun.env.MUSEPI_COMPILE_TRIM === "0"
			? false
			: undefined;
	const bytecode = useAot ? false : Bun.env.MUSEPI_COMPILE_BYTECODE !== "0";
	const bytecodeDepth = parseBytecodeDepth(Bun.env.MUSEPI_COMPILE_BYTECODE_DEPTH);
	const bytecodeOrder = parseListOption(Bun.env.MUSEPI_COMPILE_BYTECODE_ORDER);
	const functionSource = useAot ? Bun.env.MUSEPI_COMPILE_KEEP_FUNCTION_SOURCE === "1" : undefined;
	const aotOrder = useAot ? parseListOption(Bun.env.MUSEPI_COMPILE_AOT_ORDER) : undefined;
	const aotRecordOrder = useAot && Bun.env.MUSEPI_COMPILE_AOT_RECORD_ORDER === "1";
	const explain = useAot ? parseListOption(Bun.env.MUSEPI_COMPILE_EXPLAIN) : undefined;
	if (useAot && crossBuild) {
		throw new Error("MUSEPI_COMPILE_AOT=1 cannot be combined with CROSS_TARGET. Build on the target host instead.");
	}
	const shouldAdhocSign = process.platform === "darwin" && !crossBuild && Bun.env.BUN_NO_CODESIGN_MACHO_BINARY !== "1";
	const outName = crossBuild ? `musepi-${crossBuild.id}` : "musepi";
	const outputPath = path.join(packageDir, "dist", outName);
	// Generate inside the try so the finally always restores the empty checked-in
	// placeholders (stats client archive, docs index) even on failure.
	try {
		await runCommand(["bun", "--cwd=../stats", "run", "gen:stats"]);
		// The in-memory legacy Pi virtual module reaches the coding-agent
		// `export/html` subpath, whose source imports `tool-views.generated.js`.
		// Rebuild it before compilation so clean checkouts that skipped install
		// hooks still contain that generated bundle.
		await runCommand(["bun", "--cwd=../client-core", "run", "gen:tool-views"]);
		await runCommand(
			["bun", "--cwd=../natives", "run", "gen:native"],
			crossBuild ? { ...Bun.env, TARGET_PLATFORM: crossBuild.platform, TARGET_ARCH: crossBuild.arch } : Bun.env,
		);
		try {
			await compileCodingAgent({
				repoRoot,
				entrypoint: path.join(packageDir, "src", "cli.ts"),
				outfile: outputPath,
				transformersVersion,
				target: crossBuild?.target,
				executablePath: Bun.env.BUN_COMPILE_EXECUTABLE_PATH || undefined,
				aot: useAot,
				trim,
				bytecode,
				bytecodeDepth,
				bytecodeOrder,
				functionSource,
				aotOrder,
				aotRecordOrder,
				explain,
				skipBuiltinCodesign: shouldAdhocSign,
			});

			if (shouldAdhocSign) {
				await runCommand(["codesign", "--force", "--sign", "-", outputPath]);
			}
		} finally {
			await runCommand(["bun", "--cwd=../natives", "run", "gen:native:reset"]);
		}
	} finally {
		await runCommand(["bun", "--cwd=../stats", "run", "gen:stats:reset"]);
	}
}

if (import.meta.main) await main();
