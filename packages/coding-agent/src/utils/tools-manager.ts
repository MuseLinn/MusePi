import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { $which, getToolsDir, logger, ptree, TempDir, USER_AGENT } from "@musepi/pi-utils";
import { extractArchive } from "@musepi/pi-utils/ar";
import { extractWindowsMsiZipBinary } from "./windows-msi-extract";

const TOOLS_DIR = getToolsDir();
const TOOL_DOWNLOAD_TIMEOUT_MS = 120_000;
const TOOL_METADATA_TIMEOUT_MS = 5000;

type BodyReadResult = Bun.ReadableStreamDefaultReadResult<Uint8Array>;
type BodyReader = {
	read(): Promise<BodyReadResult>;
	cancel(reason?: unknown): Promise<void>;
};

function isAbortLikeError(error: unknown): boolean {
	return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

async function readBodyChunk(reader: BodyReader, signal: AbortSignal | undefined): Promise<BodyReadResult> {
	if (!signal) return await reader.read();
	if (signal.aborted) throw abortReason(signal);

	const abort = Promise.withResolvers<BodyReadResult>();
	const onAbort = () => abort.reject(abortReason(signal));
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		return await Promise.race([reader.read(), abort.promise]);
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

async function writeResponseBody(
	dest: string,
	body: NonNullable<Response["body"]>,
	signal?: AbortSignal,
): Promise<void> {
	const reader = body.getReader();
	const sink = Bun.file(dest).writer();
	let completed = false;

	try {
		while (true) {
			const { done, value } = await readBodyChunk(reader, signal);
			if (done) break;
			if (value) {
				await sink.write(value);
			}
		}
		await sink.end();
		completed = true;
	} finally {
		if (!completed) {
			await reader.cancel().catch(() => {});
			await Promise.resolve(sink.end()).catch(() => {});
			await fs.promises.rm(dest, { force: true }).catch(() => {});
		}
	}
}

interface DirectDownloadSpec {
	url: string;
	assetName: string;
	isDirectBinary?: boolean;
	archiveKind?: "standard" | "msi-zip";
	downloadBytes?: number;
	downloadSha256?: string;
	executableBytes?: number;
	executableSha256?: string;
}

interface ToolConfig {
	name: string;
	repo?: string; // GitHub repo (e.g., "sharkdp/fd")
	binaryName: string; // Name of the binary inside the archive
	tagPrefix?: string; // Prefix for tags (e.g., "v" for v1.0.0, "" for 1.0.0)
	isDirectBinary?: boolean; // If true, asset is a direct binary (not an archive)
	getAssetName?: (version: string, plat: string, architecture: string) => string | null;
	getDirectDownload?: (plat: string, architecture: string) => DirectDownloadSpec | null;
}

const TOOLS: Record<string, ToolConfig> = {
	sd: {
		name: "sd",
		repo: "chmln/sd",
		binaryName: "sd",
		tagPrefix: "v",
		getAssetName: (version, plat, architecture) => {
			if (plat === "darwin") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `sd-v${version}-${archStr}-apple-darwin.tar.gz`;
			} else if (plat === "linux") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `sd-v${version}-${archStr}-unknown-linux-musl.tar.gz`;
			} else if (plat === "win32") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `sd-v${version}-${archStr}-pc-windows-msvc.zip`;
			}
			return null;
		},
	},
	sg: {
		name: "ast-grep",
		repo: "ast-grep/ast-grep",
		binaryName: "sg",
		tagPrefix: "",
		getAssetName: (_version, plat, architecture) => {
			if (plat === "darwin") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `ast-grep-${archStr}-apple-darwin.zip`;
			} else if (plat === "linux") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `ast-grep-${archStr}-unknown-linux-gnu.zip`;
			} else if (plat === "win32") {
				const archStr = architecture === "arm64" ? "aarch64" : "x86_64";
				return `ast-grep-${archStr}-pc-windows-msvc.zip`;
			}
			return null;
		},
	},
	"yt-dlp": {
		name: "yt-dlp",
		repo: "yt-dlp/yt-dlp",
		binaryName: "yt-dlp",
		tagPrefix: "",
		isDirectBinary: true,
		getAssetName: (_version, plat, architecture) => {
			if (plat === "darwin") {
				return "yt-dlp_macos"; // Universal binary
			} else if (plat === "linux") {
				return architecture === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
			} else if (plat === "win32") {
				return architecture === "arm64" ? "yt-dlp_arm64.exe" : "yt-dlp.exe";
			}
			return null;
		},
	},
	cpolar: {
		name: "cpolar",
		binaryName: "cpolar",
		getDirectDownload: (plat, architecture) => {
			const version = "3.3.18";
			const base = `https://www.cpolar.com/static/downloads/releases/${version}`;
			if (plat === "win32" && architecture === "x64") {
				const assetName = "cpolar-stable-windows-amd64-setup.zip";
				return {
					url: `${base}/${assetName}`,
					assetName,
					archiveKind: "msi-zip",
					downloadBytes: 7_603_505,
					downloadSha256: "fb8cf60289058ee26079f995d2eeea0b21768a742d90c93015afe96e83428830",
					executableBytes: 19_637_680,
					executableSha256: "b2d865ee505e842d22ceca5493a872efa893a79b079a7a8ee2bd3aa5343a5c41",
				};
			}
			if (plat === "darwin" && architecture === "arm64") {
				const assetName = "cpolar-stable-darwin-arm64.tar.gz";
				return {
					url: `${base}/${assetName}`,
					assetName,
					downloadBytes: 7_224_329,
					downloadSha256: "08a5f5e708b01576efa453419d0844cbe7fd8ffd4cd9d515edc654defffd19b9",
					executableBytes: 19_764_592,
					executableSha256: "77bb1442b74840e071fd9ac66436a47869ef9b385216a075687f5d5cac6d41d3",
				};
			}
			if (plat === "darwin" && architecture === "x64") {
				const assetName = "cpolar-stable-darwin-amd64.tar.gz";
				return {
					url: `${base}/${assetName}`,
					assetName,
					downloadBytes: 7_520_764,
					downloadSha256: "66b4f20558de0de6fe9c2c9c0495aecb71dcbbf73ed830021a3adc0a89120b0c",
					executableBytes: 19_379_664,
					executableSha256: "64889b816d82b98953d88bcce4e9056791d291ca7b07db819f4c5f1ee3f9a32d",
				};
			}
			if (plat === "linux" && architecture === "arm64") {
				const assetName = "cpolar-stable-linux-arm64.tar.gz";
				return {
					url: `${base}/${assetName}`,
					assetName,
					downloadBytes: 6_855_666,
					downloadSha256: "8a61a97983f18ae5ffb4b8bac4c9b3d8e2399a6ee101844e7b0b30d7f326157c",
					executableBytes: 19_017_169,
					executableSha256: "8d76a1b7e518df45f387f107c7a428079c67ecd9b971a2915c53b947ea9b443a",
				};
			}
			if (plat === "linux" && architecture === "x64") {
				const assetName = "cpolar-stable-linux-amd64.tar.gz";
				return {
					url: `${base}/${assetName}`,
					assetName,
					downloadBytes: 7_404_781,
					downloadSha256: "5cd3320c4369928ccb509c4f5fa2ec3b86151ead77e1b77c1694aa64c43e32e7",
					executableBytes: 19_328_632,
					executableSha256: "c076e1109372a3f88031841c5989030e49b6871b54aee3260c796da9122dec05",
				};
			}
			return null;
		},
	},
	cloudflared: {
		name: "cloudflared",
		repo: "cloudflare/cloudflared",
		binaryName: "cloudflared",
		tagPrefix: "",
		getAssetName: (_version, plat, architecture) => {
			if (plat === "win32") {
				return architecture === "ia32" ? "cloudflared-windows-386.exe" : "cloudflared-windows-amd64.exe";
			}
			if (plat === "darwin") {
				return architecture === "arm64" ? "cloudflared-darwin-arm64.tgz" : "cloudflared-darwin-amd64.tgz";
			}
			if (plat === "linux") {
				return architecture === "arm64" ? "cloudflared-linux-arm64" : "cloudflared-linux-amd64";
			}
			return null;
		},
	},
	ngrok: {
		name: "ngrok",
		binaryName: "ngrok",
		getDirectDownload: (plat, architecture) => {
			if (plat === "win32") {
				const assetName = "ngrok-v3-stable-windows-amd64.zip";
				return { url: `https://bin.equinox.io/c/bNyj1mQVY4c/${assetName}`, assetName };
			}
			if (plat === "darwin") {
				const archStr = architecture === "arm64" ? "arm64" : "amd64";
				const assetName = `ngrok-v3-stable-darwin-${archStr}.zip`;
				return { url: `https://bin.equinox.io/c/bNyj1mQVY4c/${assetName}`, assetName };
			}
			if (plat === "linux") {
				const archStr = architecture === "arm64" ? "arm64" : "amd64";
				const assetName = `ngrok-v3-stable-linux-${archStr}.tgz`;
				return { url: `https://bin.equinox.io/c/bNyj1mQVY4c/${assetName}`, assetName };
			}
			return null;
		},
	},
};

// CLI packages installed via uv/pip
interface PythonPackageToolConfig {
	name: string;
	package: string; // PyPI package name
	binaryName: string; // CLI command name after install
}

const PYTHON_TOOLS: Record<string, PythonPackageToolConfig> = {
	trafilatura: {
		name: "trafilatura",
		package: "trafilatura",
		binaryName: "trafilatura",
	},
};

export type ToolName = "sd" | "sg" | "yt-dlp" | "trafilatura" | "cpolar" | "cloudflared" | "ngrok";

// Get the path to a tool (system-wide or in our tools dir)
export function getToolPath(tool: ToolName): string | null {
	// Check uv/pip-installed CLI packages first
	const pythonConfig = PYTHON_TOOLS[tool];
	if (pythonConfig) {
		return $which(pythonConfig.binaryName);
	}

	const config = TOOLS[tool];
	if (!config) return null;

	// Check our tools directory first
	const localPath = path.join(TOOLS_DIR, config.binaryName + (os.platform() === "win32" ? ".exe" : ""));
	if (fs.existsSync(localPath)) {
		return localPath;
	}

	// Check system PATH
	return $which(config.binaryName);
}

// Fetch latest release version from GitHub
async function getLatestVersion(repo: string, signal?: AbortSignal): Promise<string> {
	let response: Response;
	try {
		response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
			headers: { "User-Agent": USER_AGENT },
			signal: ptree.combineSignals(signal, TOOL_METADATA_TIMEOUT_MS),
		});
	} catch (err) {
		if (err instanceof Error && err.name === "AbortError") {
			throw new Error("GitHub API request timed out");
		}
		throw err;
	}

	if (!response.ok) {
		throw new Error(`GitHub API error: ${response.status}`);
	}

	const data = (await response.json()) as { tag_name: string };
	return data.tag_name.replace(/^v/, "");
}

/** Download a tool asset without handing the streaming Response to Bun.write. */
export async function downloadFile(url: string, dest: string, signal?: AbortSignal): Promise<void> {
	const downloadSignal = ptree.combineSignals(signal, TOOL_DOWNLOAD_TIMEOUT_MS);
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { "User-Agent": USER_AGENT },
			signal: downloadSignal,
		});
		if (!response.ok) {
			throw new Error(`Failed to download: ${response.status}`);
		} else if (!response.body) {
			throw new Error("No response body");
		}
		await writeResponseBody(dest, response.body, downloadSignal);
	} catch (err) {
		if (isAbortLikeError(err)) {
			throw new Error(`Download timed out: ${url}`);
		}
		throw err;
	}
}

/** Return true if a MusePi-managed binary for `tool` exists in TOOLS_DIR. */
export function isManagedToolInstalled(tool: ToolName): boolean {
	const config = TOOLS[tool];
	if (!config) return false;
	const localPath = path.join(TOOLS_DIR, config.binaryName + (os.platform() === "win32" ? ".exe" : ""));
	return fs.existsSync(localPath);
}

/** Remove a MusePi-managed binary from TOOLS_DIR (never touches system PATH). */
export async function removeManagedTool(tool: ToolName): Promise<boolean> {
	const config = TOOLS[tool];
	if (!config) return false;
	const localPath = path.join(TOOLS_DIR, config.binaryName + (os.platform() === "win32" ? ".exe" : ""));
	if (!fs.existsSync(localPath)) return false;
	await fs.promises.rm(localPath, { force: true });
	return true;
}

function findExtractedBinary(rootDir: string, targetFilename: string): string | null {
	const lowerTarget = targetFilename.toLowerCase();
	const queue: string[] = [rootDir];
	while (queue.length > 0) {
		const current = queue.shift()!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				queue.push(full);
			} else if (entry.name.toLowerCase() === lowerTarget) {
				return full;
			}
		}
	}
	return null;
}

async function verifyFileIntegrity(
	filePath: string,
	label: string,
	expectedBytes?: number,
	expectedSha256?: string,
): Promise<void> {
	if (expectedBytes === undefined && expectedSha256 === undefined) return;
	const data = await fs.promises.readFile(filePath);
	if (expectedBytes !== undefined && data.byteLength !== expectedBytes) {
		throw new Error(`${label} size mismatch: expected ${expectedBytes} bytes, got ${data.byteLength}`);
	}
	if (expectedSha256 !== undefined) {
		const actualSha = crypto.createHash("sha256").update(data).digest("hex");
		if (actualSha !== expectedSha256.toLowerCase()) {
			throw new Error(`${label} SHA-256 verification failed`);
		}
	}
}

// Download and install a tool
async function downloadTool(tool: ToolName, signal?: AbortSignal): Promise<string> {
	const config = TOOLS[tool];
	if (!config) throw new Error(`Unknown tool: ${tool}`);

	const plat = os.platform();
	const architecture = os.arch();

	let downloadUrl: string;
	let assetName: string;
	let isDirectBinary = Boolean(config.isDirectBinary);
	let archiveKind: "standard" | "msi-zip" = "standard";
	let downloadBytes: number | undefined;
	let downloadSha256: string | undefined;
	let executableBytes: number | undefined;
	let executableSha256: string | undefined;

	if (config.getDirectDownload) {
		const spec = config.getDirectDownload(plat, architecture);
		if (!spec) {
			throw new Error(`Unsupported platform: ${plat}/${architecture}`);
		}
		downloadUrl = spec.url;
		assetName = spec.assetName;
		if (spec.isDirectBinary !== undefined) isDirectBinary = spec.isDirectBinary;
		if (spec.archiveKind) archiveKind = spec.archiveKind;
		downloadBytes = spec.downloadBytes;
		downloadSha256 = spec.downloadSha256;
		executableBytes = spec.executableBytes;
		executableSha256 = spec.executableSha256;
	} else if (config.repo && config.getAssetName) {
		const version = await getLatestVersion(config.repo, signal);
		const resolvedAsset = config.getAssetName(version, plat, architecture);
		if (!resolvedAsset) {
			throw new Error(`Unsupported platform: ${plat}/${architecture}`);
		}
		assetName = resolvedAsset;
		downloadUrl = `https://github.com/${config.repo}/releases/download/${config.tagPrefix ?? ""}${version}/${assetName}`;
	} else {
		throw new Error(`Tool ${tool} has no download source configured`);
	}

	// Create tools directory
	await fs.promises.mkdir(TOOLS_DIR, { recursive: true });

	const binaryExt = plat === "win32" ? ".exe" : "";
	const binaryPath = path.join(TOOLS_DIR, config.binaryName + binaryExt);
	const isArchive = /\.(tar\.gz|tgz|zip)$/i.test(assetName);

	// Handle direct binary downloads (no archive extraction needed)
	if (isDirectBinary || !isArchive) {
		await downloadFile(downloadUrl, binaryPath, signal);
		try {
			await verifyFileIntegrity(
				binaryPath,
				assetName,
				executableBytes ?? downloadBytes,
				executableSha256 ?? downloadSha256,
			);
		} catch (err) {
			await fs.promises.rm(binaryPath, { force: true }).catch(() => {});
			throw err;
		}
		if (plat !== "win32") {
			await fs.promises.chmod(binaryPath, 0o755);
		}
		return binaryPath;
	}

	// Download archive
	const archivePath = path.join(TOOLS_DIR, assetName);
	await downloadFile(downloadUrl, archivePath, signal);

	// Extract
	const tmp = await TempDir.create("@omp-tools-extract-");

	try {
		await verifyFileIntegrity(archivePath, assetName, downloadBytes, downloadSha256);

		const expectedName = config.binaryName + binaryExt;
		let extractedBinary: string | null = null;
		if (archiveKind === "msi-zip") {
			if (executableBytes === undefined) {
				throw new Error(`Missing expected binary size for MSI archive ${assetName}`);
			}
			extractedBinary = await extractWindowsMsiZipBinary(archivePath, tmp.path(), expectedName, executableBytes);
		} else {
			try {
				await extractArchive(archivePath, tmp.path());
			} catch (err) {
				throw new Error(`Failed to extract ${assetName}: ${err instanceof Error ? err.message : String(err)}`);
			}
			extractedBinary = findExtractedBinary(tmp.path(), expectedName);
		}

		if (!extractedBinary) {
			throw new Error(`Binary ${expectedName} not found in archive ${assetName}`);
		}

		await verifyFileIntegrity(extractedBinary, expectedName, executableBytes, executableSha256);
		await fs.promises.rm(binaryPath, { force: true }).catch(() => {});
		try {
			await fs.promises.rename(extractedBinary, binaryPath);
		} catch {
			// Cross-device rename fallback (e.g. /tmp on a different mount).
			await fs.promises.copyFile(extractedBinary, binaryPath);
		}

		// Make executable (Unix only)
		if (plat !== "win32") {
			await fs.promises.chmod(binaryPath, 0o755);
		}
	} finally {
		// Cleanup — antivirus scanners on Windows can briefly hold staging files;
		// never let a cleanup EPERM mask a successful install or the original error.
		try {
			await tmp.remove();
		} catch (err) {
			logger.warn(`Failed to clean up tool staging dir for ${tool}`, {
				error: err instanceof Error ? err.message : String(err),
			});
		}
		await fs.promises.rm(archivePath, { force: true }).catch(() => {});
	}

	return binaryPath;
}

/** Explicitly download and install a managed tool, throwing on error. */
export async function installTool(tool: ToolName, signal?: AbortSignal): Promise<string> {
	return await downloadTool(tool, signal);
}

// Install a Python package via uv (preferred) or pip
async function installPythonPackage(pkg: string, signal?: AbortSignal): Promise<boolean> {
	try {
		// Try uv first (faster, better isolation)
		const uv = $which("uv");
		if (uv) {
			const result = await ptree.exec([uv, "tool", "install", pkg], {
				signal,
				allowNonZero: true,
				allowAbort: true,
				stderr: "full",
			});
			if (result.exitCode === 0) return true;
		}

		// Fall back to pip
		const pip = $which("pip3") || $which("pip");
		if (pip) {
			const result = await ptree.exec([pip, "install", "--user", pkg], {
				signal,
				allowNonZero: true,
				allowAbort: true,
				stderr: "full",
			});
			return result.exitCode === 0;
		}

		return false;
	} catch (error) {
		logger.warn(`Failed to install Python package ${pkg}`, {
			error: error instanceof Error ? error.message : String(error),
		});
		return false;
	}
}

// Termux package names for tools
const TERMUX_PACKAGES: Partial<Record<ToolName, string>> = {
	sd: "sd",
	sg: "ast-grep",
};

// Ensure a tool is available, downloading if necessary
// Returns the path to the tool, or null if unavailable
type EnsureToolOptions = {
	signal?: AbortSignal;
	silent?: boolean;
	notify?: (message: string) => void;
};

export async function ensureTool(tool: ToolName, silentOrOptions?: EnsureToolOptions): Promise<string | undefined> {
	const { signal, silent = false, notify } = silentOrOptions ?? {};
	const existingPath = getToolPath(tool);
	if (existingPath) {
		return existingPath;
	}

	// On Android/Termux, Linux binaries don't work due to Bionic libc incompatibility.
	// Users must install via pkg.
	if (os.platform() === "android") {
		const pkgName = TERMUX_PACKAGES[tool] ?? tool;
		if (!silent) {
			logger.warn(`${TOOLS[tool]?.name ?? tool} not found. Install with: pkg install ${pkgName}`);
		}
		return undefined;
	}

	// Handle uv/pip-installed CLI packages
	const pythonConfig = PYTHON_TOOLS[tool];
	if (pythonConfig) {
		if (!silent) {
			logger.debug(`${pythonConfig.name} not found. Installing via uv/pip...`);
		}
		notify?.(`Installing ${pythonConfig.name}…`);
		const success = await installPythonPackage(pythonConfig.package, signal);
		if (success) {
			// Re-check for the command after installation
			const path = $which(pythonConfig.binaryName);
			if (path) {
				if (!silent) {
					logger.debug(`${pythonConfig.name} installed successfully`);
				}
				return path;
			}
		}
		if (!silent) {
			logger.warn(`Failed to install ${pythonConfig.name}`);
		}
		return undefined;
	}

	const config = TOOLS[tool];
	if (!config) return undefined;

	// Tool not found - download it
	if (!silent) {
		logger.debug(`${config.name} not found. Downloading...`);
	}
	notify?.(`Downloading ${config.name}…`);

	try {
		const path = await downloadTool(tool, signal);
		if (!silent) {
			logger.debug(`${config.name} installed to ${path}`);
		}
		return path;
	} catch (e) {
		if (!silent) {
			logger.warn(`Failed to download ${config.name}`, {
				error: e instanceof Error ? e.message : String(e),
			});
		}
		return undefined;
	}
}
