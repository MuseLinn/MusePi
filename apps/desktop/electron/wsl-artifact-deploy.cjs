/**
 * Offline WSL daemon tarball staging & streaming deployer (Orca parity).
 *
 * When a build bundles `apps/desktop/vendor/wsl/musepi-linux-<arch>.tar.gz`
 * plus `manifest.json`, `deployWslArtifact` streams the archive directly over
 * `wsl.exe --exec sh -c` stdin into `$HOME/.musepi/wsl-runtime/<ver>-<sha8>/`
 * with SHA-256 verification and atomic rename — zero dependency on Linux
 * Node/npm/Bun or internet inside the distribution.
 *
 * Pure Node — no electron import — so unit tests and real-WSL2 probes run
 * directly against any staged archive.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn: defaultSpawn } = require("node:child_process");

const DEFAULT_VENDOR_DIR = path.resolve(__dirname, "..", "vendor", "wsl");

function normalizeWslArch(rawArch) {
	const value = String(rawArch ?? "").trim().toLowerCase();
	if (value === "x86_64" || value === "amd64" || value === "x64") return "x64";
	if (value === "aarch64" || value === "arm64") return "arm64";
	return null;
}

function defaultManifestPath(vendorDir = DEFAULT_VENDOR_DIR) {
	return path.join(vendorDir, "manifest.json");
}

function sha256File(filePath) {
	const hash = crypto.createHash("sha256");
	hash.update(fs.readFileSync(filePath));
	return hash.digest("hex");
}

/**
 * Inspect whether a staged Linux daemon archive exists locally for `arch`.
 *
 * Supports either a single-entry manifest `{ version, arch, filename, sha256, size }`
 * or `{ artifacts: { [arch]: { version, filename, sha256, size } } }`.
 */
function readStagedWslArtifact(options = {}) {
	const vendorDir = options.vendorDir ?? DEFAULT_VENDOR_DIR;
	const arch = normalizeWslArch(options.arch ?? "x64");
	if (!arch) return { available: false, reason: "unsupported-arch" };
	const manifestPath = defaultManifestPath(vendorDir);
	if (!fs.existsSync(manifestPath)) return { available: false, reason: "artifact-not-bundled" };
	let manifest;
	try {
		manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
	} catch (err) {
		return {
			available: false,
			reason: "invalid-manifest",
			error: err instanceof Error ? err.message : String(err),
		};
	}
	const entry =
		manifest?.artifacts && typeof manifest.artifacts === "object"
			? manifest.artifacts[arch]
			: normalizeWslArch(manifest?.arch) === arch
				? manifest
				: null;
	if (!entry || typeof entry !== "object") return { available: false, reason: "arch-not-bundled", arch };
	const filename = typeof entry.filename === "string" ? path.basename(entry.filename) : "";
	const version = typeof entry.version === "string" ? entry.version.trim() : "";
	const sha256 = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
	const binaryName =
		typeof entry.binaryName === "string" && /^[A-Za-z0-9._-]+$/.test(entry.binaryName)
			? entry.binaryName
			: "musepi";
	if (!filename || !version || !/^[0-9a-f]{64}$/.test(sha256)) {
		return { available: false, reason: "invalid-manifest", arch };
	}
	const archivePath = path.join(vendorDir, filename);
	if (!fs.existsSync(archivePath)) return { available: false, reason: "archive-missing", arch, filename };
	const actualSha = sha256File(archivePath);
	if (actualSha !== sha256) {
		return { available: false, reason: "sha256-mismatch", arch, expected: sha256, actual: actualSha };
	}
	const size = fs.statSync(archivePath).size;
	const slot = `${version.replace(/[^A-Za-z0-9._-]/g, "_")}-${sha256.slice(0, 8)}`;
	return {
		available: true,
		arch,
		version,
		filename,
		archivePath,
		sha256,
		size,
		binaryName,
		slot,
	};
}

function runWslExec(wslCommand, args, { stdinFilePath, timeoutMs = 120_000, spawnImpl = defaultSpawn } = {}) {
	return new Promise(resolve => {
		let settled = false;
		let stdout = "";
		let stderr = "";
		let timer;
		let child;
		const finish = result => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		try {
			child = spawnImpl(wslCommand, args, {
				stdio: [stdinFilePath ? "pipe" : "ignore", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (err) {
			finish({ ok: false, code: null, stdout: "", stderr: err instanceof Error ? err.message : String(err) });
			return;
		}
		timer = setTimeout(() => {
			try {
				child.kill("SIGTERM");
			} catch {}
			finish({ ok: false, code: null, stdout, stderr: `${stderr}\ntimed out after ${timeoutMs}ms`.trim() });
		}, timeoutMs);
		child.stdout?.on("data", chunk => (stdout += chunk.toString("utf8")));
		child.stderr?.on("data", chunk => (stderr += chunk.toString("utf8")));
		child.once("error", err => finish({ ok: false, code: null, stdout, stderr: err.message }));
		child.once("exit", code => finish({ ok: code === 0, code, stdout, stderr }));
		if (stdinFilePath && child.stdin) {
			const rs = fs.createReadStream(stdinFilePath);
			rs.on("error", err => {
				try {
					child.stdin.destroy(err);
				} catch {}
			});
			child.stdin.on("error", () => {
				rs.destroy();
			});
			rs.pipe(child.stdin);
		}
	});
}

async function probeWslArch(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const res = await runWslExec(
		options.wslCommand ?? "wsl.exe",
		["-d", distro, "--exec", "uname", "-m"],
		{ timeoutMs: options.timeoutMs ?? 20_000, spawnImpl: options.spawnImpl },
	);
	if (!res.ok) {
		return { ok: false, reason: "probe-failed", error: (res.stderr || res.stdout).trim() || "uname failed" };
	}
	const arch = normalizeWslArch(res.stdout);
	if (!arch) return { ok: false, reason: "unsupported-arch", rawArch: res.stdout.trim() };
	return { ok: true, arch, rawArch: res.stdout.trim() };
}

/** Build POSIX deploy script draining stdin safely on cache hit and atomically moving on install. */
function buildPosixArtifactDeployScript(installRoot, defaultRootExpr = '"$HOME/.musepi/wsl-runtime"') {
	const rootExpr = installRoot ? '"$1"' : defaultRootExpr;
	return [
		"set -eu",
		`root=${rootExpr}`,
		'slot="$2"; expected_sha="$3"; bin_name="$4"',
		'dest="$root/$slot"',
		'if [ -x "$dest/$bin_name" ]; then echo "deployed=$dest/$bin_name:cached"; cat >/dev/null; exit 0; fi',
		'mkdir -p "$root"',
		'tmp_tar="$root/.upload-$$.tar.gz"',
		'tmp_dir="$root/.stage-$$"',
		'cleanup() { rm -rf "$tmp_tar" "$tmp_dir"; }',
		"trap cleanup EXIT INT TERM",
		'cat > "$tmp_tar"',
		'actual_sha="$(sha256sum "$tmp_tar" | cut -d" " -f1)"',
		'if [ "$actual_sha" != "$expected_sha" ]; then echo "sha256_mismatch:$actual_sha" >&2; exit 70; fi',
		'mkdir -p "$tmp_dir"',
		'tar -xzf "$tmp_tar" -C "$tmp_dir"',
		'if [ ! -f "$tmp_dir/$bin_name" ]; then echo "binary_missing:$bin_name" >&2; exit 71; fi',
		'chmod +x "$tmp_dir/$bin_name"',
		'rm -rf "$dest"',
		'mv "$tmp_dir" "$dest"',
		'echo "deployed=$dest/$bin_name:installed"',
	].join("\n");
}

function parseDeployMarker(stdout, staged) {
	const line = String(stdout ?? "")
		.split(/\r?\n/)
		.map(entry => entry.trim())
		.find(entry => entry.startsWith("deployed="));
	if (!line) {
		return { ok: false, reason: "deploy-failed", error: String(stdout ?? "").trim() || "missing deploy marker" };
	}
	const rest = line.slice("deployed=".length);
	const sep = rest.lastIndexOf(":");
	const binaryPath = sep >= 0 ? rest.slice(0, sep) : rest;
	const state = sep >= 0 ? rest.slice(sep + 1) : "installed";
	return {
		ok: true,
		path: binaryPath,
		version: staged.version,
		arch: staged.arch,
		slot: staged.slot,
		cached: state === "cached",
		sha256: staged.sha256,
	};
}

/**
 * Stream a staged Linux daemon archive into WSL over stdin with SHA-256 verification.
 *
 * `options.installRoot` defaults to `"$HOME/.musepi/wsl-runtime"` (relative to
 * the distro user's `$HOME`; tests may pass an explicit `/tmp/...` path).
 */
async function deployWslArtifact(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	if (!distro || distro.startsWith("-")) return { ok: false, reason: "invalid-distro" };
	const wslCommand = options.wslCommand ?? "wsl.exe";
	const spawnImpl = options.spawnImpl ?? defaultSpawn;

	let arch = options.arch ? normalizeWslArch(options.arch) : null;
	if (!arch) {
		const probedArch = await probeWslArch({ distro, wslCommand, spawnImpl, timeoutMs: options.timeoutMs });
		if (!probedArch.ok) return probedArch;
		arch = probedArch.arch;
	}

	const staged = readStagedWslArtifact({ vendorDir: options.vendorDir, arch });
	if (!staged.available) {
		return {
			ok: false,
			reason: staged.reason,
			arch,
			...(staged.error ? { error: staged.error } : {}),
		};
	}

	const installRoot =
		typeof options.installRoot === "string" && options.installRoot.startsWith("/") && !/[\r\n\0]/.test(options.installRoot)
			? options.installRoot
			: "";
	// Uses positional parameters (`$1`..`$4`) so values never interpolate into shell syntax.
	const script = buildPosixArtifactDeployScript(installRoot, '"$HOME/.musepi/wsl-runtime"');

	const res = await runWslExec(
		wslCommand,
		["-d", distro, "--exec", "sh", "-c", script, "--", installRoot, staged.slot, staged.sha256, staged.binaryName],
		{ stdinFilePath: staged.archivePath, timeoutMs: options.timeoutMs ?? 120_000, spawnImpl },
	);
	if (!res.ok) {
		return {
			ok: false,
			reason: res.code === 70 ? "sha256-mismatch" : res.code === 71 ? "binary-missing" : "deploy-failed",
			error: (res.stderr || res.stdout).trim() || "WSL artifact deploy failed",
		};
	}
	return parseDeployMarker(res.stdout, staged);
}

module.exports = {
	DEFAULT_VENDOR_DIR,
	buildPosixArtifactDeployScript,
	deployWslArtifact,
	normalizeWslArch,
	parseDeployMarker,
	probeWslArch,
	readStagedWslArtifact,
	runWslExec,
};
