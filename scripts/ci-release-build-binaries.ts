#!/usr/bin/env bun

import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";
import {
	type BunCompileTrimOption,
	compileCodingAgent,
	COMPILED_EXTERNAL_DEPENDENCIES,
	resolveCompileTrim,
} from "../packages/coding-agent/scripts/compile-binary";

interface BinaryTarget {
	id: string;
	platform: string;
	arch: string;
	target: Bun.Build.CompileTarget;
	outfile: string;
}

const repoRoot = path.join(import.meta.dir, "..");
const binariesDir = path.join(repoRoot, "packages", "coding-agent", "binaries");
const entrypoint = path.join(repoRoot, "packages", "coding-agent", "src", "cli.ts");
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

function flagValue(name: string): string | undefined {
	const prefix = `${name}=`;
	const inline = process.argv.find(arg => arg.startsWith(prefix));
	if (inline) return inline.slice(prefix.length);
	const idx = process.argv.indexOf(name);
	if (idx >= 0) return process.argv[idx + 1];
	return undefined;
}

function parseListOption(value: string | undefined): string[] | undefined {
	if (!value) return undefined;
	const items = value
		.split(",")
		.map(item => item.trim())
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
}

function parseBytecodeDepth(value: string | undefined): number {
	if (value === undefined || value === "") return 0;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 0) {
		throw new Error(`Invalid bytecode depth: ${value}`);
	}
	return parsed;
}

// Worker threads re-enter the binary's single CLI host entry.
const isDryRun = process.argv.includes("--dry-run");
const useAot = process.argv.includes("--aot") || Bun.env.MUSEPI_COMPILE_AOT === "1";
const disableTrim = process.argv.includes("--no-trim") || Bun.env.MUSEPI_COMPILE_TRIM === "0";
const forceTrim = process.argv.includes("--trim") || Bun.env.MUSEPI_COMPILE_TRIM === "1";
const trimOption: BunCompileTrimOption | undefined = useAot
	? forceTrim
		? true
		: undefined
	: disableTrim
		? false
		: undefined;
const bytecodeEnabled = useAot
	? false
	: !(process.argv.includes("--no-bytecode") || Bun.env.MUSEPI_COMPILE_BYTECODE === "0");
const bytecodeDepth = parseBytecodeDepth(flagValue("--bytecode-depth") ?? Bun.env.MUSEPI_COMPILE_BYTECODE_DEPTH);
const bytecodeOrder = parseListOption(flagValue("--bytecode-order") ?? Bun.env.MUSEPI_COMPILE_BYTECODE_ORDER);
const keepFunctionSource =
	process.argv.includes("--keep-function-source") || Bun.env.MUSEPI_COMPILE_KEEP_FUNCTION_SOURCE === "1";
const functionSource = useAot ? keepFunctionSource : undefined;
const aotOrder = useAot ? parseListOption(flagValue("--aot-order") ?? Bun.env.MUSEPI_COMPILE_AOT_ORDER) : undefined;
const aotRecordOrder =
	useAot && (process.argv.includes("--aot-record-order") || Bun.env.MUSEPI_COMPILE_AOT_RECORD_ORDER === "1");
const explain = useAot ? parseListOption(flagValue("--explain") ?? Bun.env.MUSEPI_COMPILE_EXPLAIN) : undefined;
const aotAllowCodeFromDisk = !process.argv.includes("--no-aot-allow-code-from-disk");

/**
 * Release binaries, one per platform and architecture.
 *
 * The x64 targets carry no `-baseline` / `-modern` suffix, and that is not an
 * oversight. Bun's x64 binary targets Nehalem (SSE4.2) and selects AVX2/AVX-512
 * code paths at runtime, so a single binary serves old and new CPUs alike; the
 * suffixes are accepted only for backward compatibility and resolve to the same
 * file. Naming one of them here invites the belief that there is a variant to
 * choose between — the question came up once already, since this list was copied
 * from the upstream project during the fork and carried its older spelling.
 *
 * The native addons are a different story: `crates/pi-natives` is built twice
 * (baseline and modern) and the loader picks by runtime AVX2 detection. That work
 * lives in the Bazel/CI targets, not here.
 */
const targets: BinaryTarget[] = [
	{
		id: "darwin-arm64",
		platform: "darwin",
		arch: "arm64",
		target: "bun-darwin-arm64",
		outfile: "packages/coding-agent/binaries/musepi-darwin-arm64",
	},
	{
		id: "linux-x64",
		platform: "linux",
		arch: "x64",
		target: "bun-linux-x64",
		outfile: "packages/coding-agent/binaries/musepi-linux-x64",
	},
	{
		id: "linux-arm64",
		platform: "linux",
		arch: "arm64",
		target: "bun-linux-arm64",
		outfile: "packages/coding-agent/binaries/musepi-linux-arm64",
	},
	{
		id: "linux-musl-x64",
		platform: "linux",
		arch: "x64",
		target: "bun-linux-x64-musl",
		outfile: "packages/coding-agent/binaries/musepi-linux-musl-x64",
	},
	{
		id: "linux-musl-arm64",
		platform: "linux",
		arch: "arm64",
		target: "bun-linux-arm64-musl",
		outfile: "packages/coding-agent/binaries/musepi-linux-musl-arm64",
	},
	{
		id: "win32-x64",
		platform: "win32",
		arch: "x64",
		target: "bun-windows-x64",
		outfile: "packages/coding-agent/binaries/musepi-windows-x64.exe",
	},
];

function parseRequestedTargets(): Set<string> | null {
	const flagIndex = process.argv.indexOf("--targets");
	const flagValue =
		flagIndex >= 0
			? process.argv[flagIndex + 1]
			: (process.argv.find(arg => arg.startsWith("--targets="))?.split("=", 2)[1] ?? Bun.env.RELEASE_TARGETS);

	if (!flagValue) {
		return null;
	}

	return new Set(
		flagValue
			.split(",")
			.map(value => value.trim())
			.filter(Boolean),
	);
}

function shouldAdhocSignDarwinBinary(target: BinaryTarget): boolean {
	return target.platform === "darwin" && process.platform === "darwin";
}

function isHostNativeTarget(target: BinaryTarget): boolean {
	return target.platform === process.platform && target.arch === process.arch && !target.id.includes("musl");
}

async function runCommand(command: string[], cwd: string, env: NodeJS.ProcessEnv = Bun.env): Promise<void> {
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

async function embedNative(target: BinaryTarget): Promise<void> {
	if (isDryRun) {
		console.log(`DRY RUN bun run gen:native [${target.platform}/${target.arch}]`);
		return;
	}

	await runCommand(["bun", "run", "gen:native"], repoRoot, {
		...Bun.env,
		TARGET_PLATFORM: target.platform,
		TARGET_ARCH: target.arch,
	});
}

async function buildBinary(target: BinaryTarget): Promise<void> {
	console.log(`Building ${target.outfile}...`);
	if (useAot && !isHostNativeTarget(target)) {
		throw new Error(
			`AOT builds must run on the matching host platform/arch (got target=${target.id} on ${process.platform}-${process.arch}).`,
		);
	}
	await embedNative(target);
	if (isDryRun) {
		const resolvedTrim = resolveCompileTrim({ aot: useAot, trim: trimOption });
		const trimLabel =
			resolvedTrim === undefined
				? "false"
				: resolvedTrim === true
					? "true"
					: `allow:${resolvedTrim.allow?.join(",") ?? ""}|remove:${resolvedTrim.remove?.join(",") ?? ""}`;
		const trimSuffix = ` trim=${trimLabel}`;
		if (useAot) {
			console.log(
				`DRY RUN Bun.build aot=true aotAllowCodeFromDisk=${aotAllowCodeFromDisk} functionSource=${functionSource ?? false}${trimSuffix} outfile=${target.outfile} external=${COMPILED_EXTERNAL_DEPENDENCIES.join(",")}`,
			);
		} else {
			const bytecodeLabel = bytecodeEnabled ? `esm:depth=${bytecodeDepth}` : "false";
			console.log(
				`DRY RUN Bun.build target=${target.target} bytecode=${bytecodeLabel}${trimSuffix} outfile=${target.outfile} external=${COMPILED_EXTERNAL_DEPENDENCIES.join(",")}`,
			);
		}
		return;
	}

	await compileCodingAgent({
		repoRoot,
		entrypoint,
		outfile: path.join(repoRoot, target.outfile),
		transformersVersion,
		target: useAot ? undefined : target.target,
		aot: useAot,
		trim: trimOption,
		bytecode: bytecodeEnabled,
		bytecodeDepth,
		bytecodeOrder,
		functionSource,
		aotOrder,
		aotRecordOrder,
		explain,
		aotAllowCodeFromDisk: useAot ? aotAllowCodeFromDisk : undefined,
		minifyIdentifiers: true,
		skipBuiltinCodesign: shouldAdhocSignDarwinBinary(target),
	});
	// Bun 1.3.12 emits a truncated Mach-O signature on darwin builds.
	if (shouldAdhocSignDarwinBinary(target)) {
		await runCommand(["codesign", "--force", "--sign", "-", path.join(repoRoot, target.outfile)], repoRoot);
	}
}

async function generateBundle(): Promise<void> {
	if (isDryRun) {
		console.log("DRY RUN bun run gen:stats");
		console.log("DRY RUN bun --cwd=packages/client-core run gen:tool-views");
		return;
	}
	await runCommand(["bun", "run", "gen:stats"], repoRoot);
	await runCommand(["bun", "--cwd=packages/client-core", "run", "gen:tool-views"], repoRoot);
}

async function resetArtifacts(): Promise<void> {
	if (isDryRun) {
		console.log("DRY RUN bun run gen:native:reset");
		console.log("DRY RUN bun run gen:stats:reset");
		return;
	}
	await runCommand(["bun", "run", "gen:native:reset"], repoRoot);
	await runCommand(["bun", "run", "gen:stats:reset"], repoRoot);
}

async function main(): Promise<void> {
	const requestedTargets = parseRequestedTargets();
	const selectedTargets = requestedTargets ? targets.filter(target => requestedTargets.has(target.id)) : targets;

	if (requestedTargets) {
		const unknownTargets = [...requestedTargets].filter(
			requestedTarget => !targets.some(target => target.id === requestedTarget),
		);
		if (unknownTargets.length > 0) {
			throw new Error(`Unknown release target(s): ${unknownTargets.join(", ")}`);
		}
	}

	if (selectedTargets.length === 0) {
		throw new Error("No release targets selected.");
	}

	await fs.mkdir(binariesDir, { recursive: true });
	// Generate inside the try so resetArtifacts() always restores the empty
	// checked-in placeholders, even if a generate or build step throws.
	try {
		await generateBundle();
		for (const target of selectedTargets) {
			await buildBinary(target);
		}
	} finally {
		await resetArtifacts();
	}
}

await main();
