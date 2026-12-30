import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { $ } from "bun";
import { resolveCrossBuild } from "../packages/coding-agent/scripts/build-binary";
import { buildCompileConfig, SAFE_COMPILED_CLI_TRIM } from "../packages/coding-agent/scripts/compile-binary";

const repoRoot = path.join(import.meta.dir, "..");

describe("Windows release binary target", () => {
	it("builds the generic Windows release asset with safe CLI trim and depth-0 ESM bytecode", async () => {
		const result = await $`bun scripts/ci-release-build-binaries.ts --dry-run --targets win32-x64`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(result.exitCode).toBe(0);
		const output = result.text();

		expect(output).toContain("Building packages/coding-agent/binaries/musepi-windows-x64.exe...");
		expect(output).toContain(
			"DRY RUN Bun.build target=bun-windows-x64 bytecode=esm:depth=0 trim=allow:cli|remove:lint,fmt,check,aot,test,repl,create,upgrade outfile=packages/coding-agent/binaries/musepi-windows-x64.exe",
		);
		expect(output).toContain("external=fastembed,onnxruntime-node");
		expect(output).not.toContain("bun-windows-x64-modern");
	});

	it("uses the x64 runtime for local Windows cross-build aliases", () => {
		expect(resolveCrossBuild("win32-x64")).toEqual({
			id: "win32-x64",
			platform: "win32",
			arch: "x64",
			target: "bun-windows-x64",
		});
		expect(resolveCrossBuild("windows-x64")).toEqual({
			id: "windows-x64",
			platform: "win32",
			arch: "x64",
			target: "bun-windows-x64",
		});
	});

	it("builds arm64 Windows cross-builds with the arm64 runtime", () => {
		expect(resolveCrossBuild("win32-arm64")).toEqual({
			id: "win32-arm64",
			platform: "win32",
			arch: "arm64",
			target: "bun-windows-arm64",
		});
		expect(resolveCrossBuild("windows-arm64")).toEqual({
			id: "windows-arm64",
			platform: "win32",
			arch: "arm64",
			target: "bun-windows-arm64",
		});
	});
});

describe("Opt-in Bun 1.5 AOT compilation and safe CLI trim", () => {
	it("rejects combining aot with cross-compilation target or executablePath", () => {
		expect(() =>
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				target: "bun-linux-x64",
				aot: true,
			}),
		).toThrow(/cross-compilation/);
		expect(() =>
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				executablePath: "/tmp/bun",
				aot: true,
			}),
		).toThrow(/cross-compilation/);
	});

	it("enables aotAllowCodeFromDisk and disables functionSource by default when aot is true", () => {
		expect(
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				aot: true,
			}),
		).toMatchObject({
			outfile: "musepi.exe",
			aot: true,
			aotAllowCodeFromDisk: true,
			functionSource: false,
		});
		expect(
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				aot: true,
				functionSource: true,
			}),
		).toMatchObject({
			aot: true,
			aotAllowCodeFromDisk: true,
			functionSource: true,
		});
	});

	it("supports --aot dry-run on the host target and rejects non-host targets", async () => {
		const hostId = `${process.platform}-${process.arch}`;
		const hostResult = await $`bun scripts/ci-release-build-binaries.ts --dry-run --aot --targets ${hostId}`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(hostResult.exitCode).toBe(0);
		const hostOutput = hostResult.text();
		expect(hostOutput).toContain(
			"DRY RUN Bun.build aot=true aotAllowCodeFromDisk=true functionSource=false trim=false",
		);
		expect(hostOutput).not.toContain("target=");

		const keepSourceResult =
			await $`bun scripts/ci-release-build-binaries.ts --dry-run --aot --keep-function-source --targets ${hostId}`
				.cwd(repoRoot)
				.quiet()
				.nothrow();
		expect(keepSourceResult.exitCode).toBe(0);
		expect(keepSourceResult.text()).toContain("functionSource=true");

		const nonHostId = hostId === "linux-x64" ? "win32-x64" : "linux-x64";
		const nonHostResult = await $`bun scripts/ci-release-build-binaries.ts --dry-run --aot --targets ${nonHostId}`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(nonHostResult.exitCode).not.toBe(0);
		expect(nonHostResult.stderr.toString()).toContain("matching host platform/arch");
	});

	it("uses SAFE_COMPILED_CLI_TRIM with runtime config autoload by default in non-AOT builds", async () => {
		const defaultCfg = buildCompileConfig({
			repoRoot,
			entrypoint: "cli.ts",
			outfile: "musepi.exe",
			transformersVersion: "4.2.0",
			target: "bun-windows-x64",
		});
		expect(defaultCfg).toMatchObject({
			target: "bun-windows-x64",
			outfile: "musepi.exe",
			trim: SAFE_COMPILED_CLI_TRIM,
			autoloadTsconfig: true,
			autoloadPackageJson: true,
			autoloadBunfig: false,
			autoloadDotenv: false,
		});

		// `trim: true` in non-AOT must still normalize to SAFE_COMPILED_CLI_TRIM so
		// `BUN_BE_BUN=1` never loses the `cli` surface silently.
		expect(
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				target: "bun-windows-x64",
				trim: true,
			}),
		).toMatchObject({
			trim: SAFE_COMPILED_CLI_TRIM,
			autoloadTsconfig: true,
			autoloadPackageJson: true,
		});

		const disabledCfg = buildCompileConfig({
			repoRoot,
			entrypoint: "cli.ts",
			outfile: "musepi.exe",
			transformersVersion: "4.2.0",
			target: "bun-windows-x64",
			trim: false,
			bytecode: false,
		});
		expect(disabledCfg.trim).toBeUndefined();
		expect(disabledCfg.autoloadTsconfig).toBe(false);
		expect(disabledCfg.autoloadPackageJson).toBe(false);

		expect(
			buildCompileConfig({
				repoRoot,
				entrypoint: "cli.ts",
				outfile: "musepi.exe",
				transformersVersion: "4.2.0",
				aot: true,
				trim: true,
			}),
		).toMatchObject({
			aot: true,
			aotAllowCodeFromDisk: true,
			functionSource: false,
			trim: true,
		});

		const result =
			await $`bun scripts/ci-release-build-binaries.ts --dry-run --no-trim --no-bytecode --targets win32-x64`
				.cwd(repoRoot)
				.quiet()
				.nothrow();
		expect(result.exitCode).toBe(0);
		expect(result.text()).toContain("DRY RUN Bun.build target=bun-windows-x64 bytecode=false trim=false");
	});
});
