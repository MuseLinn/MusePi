#!/usr/bin/env bun
/**
 * Package a compiled Linux coding-agent binary into `apps/desktop/vendor/wsl/`
 * so Windows desktop builds can stream it into WSL2 over `wsl.exe` stdin with
 * SHA-256 verification and zero network/npm dependency inside the distro.
 *
 * Usage:
 *   bun packages/coding-agent/scripts/stage-wsl-daemon.ts \
 *     --binary packages/coding-agent/dist/musepi-linux-x64 \
 *     --arch x64 [--version 0.8.6] [--out apps/desktop/vendor/wsl]
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

function arg(name: string): string | undefined {
	const idx = process.argv.indexOf(`--${name}`);
	return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const binaryArg = arg("binary");
const arch = (arg("arch") ?? "x64").trim().toLowerCase();
if (!binaryArg || (arch !== "x64" && arch !== "arm64")) {
	console.error("Usage: stage-wsl-daemon.ts --binary <path> --arch <x64|arm64> [--version <ver>] [--out <dir>]");
	process.exit(1);
}

const repoRoot = path.resolve(import.meta.dir, "../../..");
const binaryPath = path.resolve(binaryArg);
if (!fs.existsSync(binaryPath)) {
	console.error(`Linux daemon binary not found: ${binaryPath}`);
	process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "apps/desktop/package.json"), "utf8")) as {
	version: string;
};
const version = (arg("version") ?? pkg.version).trim();
const outDir = path.resolve(arg("out") ?? path.join(repoRoot, "apps/desktop/vendor/wsl"));
fs.mkdirSync(outDir, { recursive: true });

const filename = `musepi-linux-${arch}.tar.gz`;
const archivePath = path.join(outDir, filename);
const stageDir = fs.mkdtempSync(path.join(outDir, ".stage-"));
try {
	const destBin = path.join(stageDir, "musepi");
	fs.copyFileSync(binaryPath, destBin);
	fs.chmodSync(destBin, 0o755);
	const tar = Bun.spawnSync(["tar", "-czf", archivePath, "-C", stageDir, "musepi"], {
		stdout: "inherit",
		stderr: "inherit",
	});
	if (tar.exitCode !== 0) {
		throw new Error(`tar failed with exit code ${tar.exitCode}`);
	}
} finally {
	fs.rmSync(stageDir, { recursive: true, force: true });
}

const bytes = fs.readFileSync(archivePath);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const manifestPath = path.join(outDir, "manifest.json");
const existing = fs.existsSync(manifestPath)
	? (JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { artifacts?: Record<string, unknown> })
	: {};
const artifacts = {
	...(existing.artifacts && typeof existing.artifacts === "object" ? existing.artifacts : {}),
	[arch]: {
		version,
		arch,
		filename,
		binaryName: "musepi",
		sha256,
		size: bytes.byteLength,
	},
};
fs.writeFileSync(manifestPath, `${JSON.stringify({ artifacts }, null, 2)}\n`, "utf8");
console.log(`staged WSL daemon: ${archivePath} (${bytes.byteLength} bytes, sha256=${sha256.slice(0, 12)}...)`);
