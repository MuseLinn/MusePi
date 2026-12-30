import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { $ } from "bun";
import { resolveCrossBuild } from "../packages/coding-agent/scripts/build-binary";
import { buildCompileConfig } from "../packages/coding-agent/scripts/compile-binary";

const repoRoot = path.join(import.meta.dir, "..");

describe("Windows release binary target", () => {
	it("builds the generic Windows release asset", async () => {
		const result = await $`bun scripts/ci-release-build-binaries.ts --dry-run --targets win32-x64`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(result.exitCode).toBe(0);
		const output = result.text();

		expect(output).toContain("Building packages/coding-agent/binaries/musepi-windows-x64.exe...");
		expect(output).toContain(
			"DRY RUN Bun.build target=bun-windows-x64 outfile=packages/coding-agent/binaries/musepi-windows-x64.exe",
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

describe("Opt-in Bun 1.5 AOT compilation", () => {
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

	it("enables aotAllowCodeFromDisk by default when aot is true", () => {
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
		expect(hostOutput).toContain("DRY RUN Bun.build aot=true aotAllowCodeFromDisk=true");
		expect(hostOutput).not.toContain("target=");

		const nonHostId = hostId === "linux-x64" ? "win32-x64" : "linux-x64";
		const nonHostResult = await $`bun scripts/ci-release-build-binaries.ts --dry-run --aot --targets ${nonHostId}`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(nonHostResult.exitCode).not.toBe(0);
		expect(nonHostResult.stderr.toString()).toContain("matching host platform/arch");
	});

	it("forwards --trim in buildCompileConfig and dry-run output", async () => {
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
			target: "bun-windows-x64",
			outfile: "musepi.exe",
			trim: true,
		});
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
			trim: true,
		});

		const result = await $`bun scripts/ci-release-build-binaries.ts --dry-run --trim --targets win32-x64`
			.cwd(repoRoot)
			.quiet()
			.nothrow();
		expect(result.exitCode).toBe(0);
		expect(result.text()).toContain("DRY RUN Bun.build target=bun-windows-x64 trim=true");
	});
});
