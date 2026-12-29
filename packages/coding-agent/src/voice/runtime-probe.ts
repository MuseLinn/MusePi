import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { $env, getTinyModelsCacheDir } from "@musepi/pi-utils";
import type { VoiceGpuInfo, VoiceRuntimeStatusResponse } from "@musepi/pi-wire";
import { normalizeTinyModelDevice, type TinyModelDevice } from "../tiny/device";

export interface VoiceRuntimeSettingsInput {
	device?: string;
	cpuThreads?: number;
	dmlDeviceId?: number;
	sherpaRuntimeDir?: string;
}

export interface ProbeVoiceRuntimeOptions {
	forceRefresh?: boolean;
	settings?: VoiceRuntimeSettingsInput;
	hasGeminiCredentials?: boolean;
}

interface CachedHardwareProbe {
	platform: string;
	arch: string;
	cpu: { model: string; logicalCores: number };
	gpus: VoiceGpuInfo[];
	cuda: { detected: boolean; toolkitPath?: string; version?: string };
	onnxCompiledProviders: string[];
}

const VIRTUAL_ADAPTER_RE =
	/microsoft basic display|basic render|virtual|parsec|oray|sunlogin|todesk|rdp|citrix|vmware|hyper-v|remote desktop|spacedesk|iddsample/i;

const CACHE_TTL_MS = 30_000;
let cachedHardware: { at: number; value: CachedHardwareProbe } | null = null;

/** Resolve the default side-install directory for an optional external Sherpa CUDA runtime. */
export function defaultExternalSherpaCudaDir(): string {
	return path.join(path.dirname(getTinyModelsCacheDir()), "stt-runtime", "sherpa-cuda");
}

function hasNativeSherpaBinary(dir: string): boolean {
	try {
		if (!fs.statSync(dir).isDirectory()) return false;
		const candidates = [
			"sherpa-onnx.node",
			"sherpa-onnx-c-api.dll",
			"libsherpa-onnx-c-api.so",
			"libsherpa-onnx-c-api.dylib",
			path.join("lib", "sherpa-onnx-c-api.dll"),
			path.join("lib", "libsherpa-onnx-c-api.so"),
		];
		return candidates.some(rel => fs.existsSync(path.join(dir, rel)));
	} catch {
		return false;
	}
}

/**
 * Resolve an optional external sherpa-onnx runtime directory (e.g. a k2-fsa
 * Windows CUDA release). Precedence: explicit override -> `PI_SHERPA_RUNTIME_DIR`
 * -> default `<tinyCacheParent>/stt-runtime/sherpa-cuda` when populated.
 */
export function resolveExternalSherpaRuntimeDir(overrideDir?: string): string | undefined {
	const explicit = (overrideDir ?? $env.PI_SHERPA_RUNTIME_DIR)?.trim();
	if (explicit) return hasNativeSherpaBinary(explicit) ? explicit : undefined;
	const autoDir = defaultExternalSherpaCudaDir();
	return hasNativeSherpaBinary(autoDir) ? autoDir : undefined;
}

/**
 * Classify GPU vendor and whether it is a discrete adapter.
 * Pure for unit testing.
 */
export function classifyGpuAdapter(name: string): {
	vendor: VoiceGpuInfo["vendor"];
	discrete: boolean;
} {
	const lower = name.toLowerCase();
	if (lower.includes("apple")) return { vendor: "apple", discrete: false };
	if (/\b(nvidia|geforce|rtx|gtx|quadro|tesla|titan)\b/.test(lower)) {
		return { vendor: "nvidia", discrete: true };
	}
	if (/\b(amd|radeon|rx\s*\d|firepro)\b/.test(lower)) {
		// Common Radeon integrated names (e.g. Radeon(TM) Graphics, 680M/780M/890M).
		const integrated = /\bradeon\s*\(tm\)\s*graphics\b|\b\d{3}m\b|\bvega\s*\d{1,2}\b/.test(lower);
		return { vendor: "amd", discrete: !integrated };
	}
	if (/\b(intel|uhd|iris|arc)\b/.test(lower)) {
		// Laptop/desktop Intel Arc A-series/B-series dGPUs vs "Intel(R) Arc(TM) Graphics" iGPU.
		const arcDiscrete = /\barc\s*(?:\(tm\)\s*)?[ab]\d{3}\b/.test(lower);
		return { vendor: "intel", discrete: arcDiscrete };
	}
	return { vendor: "other", discrete: false };
}

/**
 * Parse Windows `Get-CimInstance Win32_VideoController | ConvertTo-Json` output
 * merged with optional `nvidia-smi` CSV lines (for VRAM > 4 GB since AdapterRAM
 * is capped at uint32 4096 MB). Pure for unit testing.
 */
export function parseWindowsGpus(cimJson: string, nvidiaSmiCsv = ""): VoiceGpuInfo[] {
	const nvidiaMap = new Map<string, { vramMb?: number; driverVersion?: string }>();
	for (const line of nvidiaSmiCsv.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const [name, memRaw, driver] = trimmed.split(",").map(s => s.trim());
		if (!name) continue;
		const mem = memRaw ? Number.parseInt(memRaw, 10) : Number.NaN;
		nvidiaMap.set(name.toLowerCase(), {
			...(Number.isFinite(mem) && mem > 0 ? { vramMb: mem } : {}),
			...(driver ? { driverVersion: driver } : {}),
		});
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(cimJson);
	} catch {
		parsed = [];
	}
	const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
	const candidates: Array<{
		name: string;
		vendor: VoiceGpuInfo["vendor"];
		discrete: boolean;
		vramMb?: number;
		driverVersion?: string;
		displayAttached: boolean;
	}> = [];

	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const entry = row as {
			Name?: unknown;
			AdapterRAM?: unknown;
			DriverVersion?: unknown;
			CurrentHorizontalResolution?: unknown;
		};
		const name = typeof entry.Name === "string" ? entry.Name.trim() : "";
		if (!name || VIRTUAL_ADAPTER_RE.test(name)) continue;
		const { vendor, discrete } = classifyGpuAdapter(name);
		const ramBytes = typeof entry.AdapterRAM === "number" ? entry.AdapterRAM : Number(entry.AdapterRAM);
		let vramMb = Number.isFinite(ramBytes) && ramBytes > 0 ? Math.round(ramBytes / (1024 * 1024)) : undefined;
		let driverVersion = typeof entry.DriverVersion === "string" ? entry.DriverVersion.trim() || undefined : undefined;
		const smi = nvidiaMap.get(name.toLowerCase());
		if (smi) {
			if (smi.vramMb !== undefined) vramMb = smi.vramMb;
			if (smi.driverVersion !== undefined) driverVersion = smi.driverVersion;
		}
		const hRes = Number(entry.CurrentHorizontalResolution);
		candidates.push({
			name,
			vendor,
			discrete,
			...(vramMb !== undefined ? { vramMb } : {}),
			...(driverVersion !== undefined ? { driverVersion } : {}),
			displayAttached: Number.isFinite(hRes) && hRes > 0,
		});
	}

	// Match Windows DXGI EnumAdapters1 ordering: display-attached adapter(s) first.
	candidates.sort((a, b) => Number(b.displayAttached) - Number(a.displayAttached));
	const gpus: VoiceGpuInfo[] = candidates.map((item, idx) => ({
		name: item.name,
		vendor: item.vendor,
		discrete: item.discrete,
		...(item.vramMb !== undefined ? { vramMb: item.vramMb } : {}),
		...(item.driverVersion !== undefined ? { driverVersion: item.driverVersion } : {}),
		dmlDeviceId: idx,
	}));

	if (gpus.length === 0 && nvidiaMap.size > 0) {
		let idx = 0;
		for (const [key, info] of nvidiaMap) {
			gpus.push({
				name: key.toUpperCase(),
				vendor: "nvidia",
				discrete: true,
				...(info.vramMb !== undefined ? { vramMb: info.vramMb } : {}),
				...(info.driverVersion !== undefined ? { driverVersion: info.driverVersion } : {}),
				dmlDeviceId: idx++,
			});
		}
	}
	return gpus;
}

/** Pick the best DirectML adapter index (preferring the first discrete GPU). */
export function recommendDmlDeviceId(gpus: readonly VoiceGpuInfo[]): number | undefined {
	if (gpus.length === 0) return undefined;
	const discrete = gpus.find(gpu => gpu.discrete && typeof gpu.dmlDeviceId === "number");
	if (discrete) return discrete.dmlDeviceId;
	const first = gpus.find(gpu => typeof gpu.dmlDeviceId === "number");
	return first?.dmlDeviceId;
}

/** Parse a non-negative integer DirectML device id from env/settings. */
export function resolveDmlDeviceIdFromEnv(
	envValue: string | undefined = $env.PI_VOICE_DML_DEVICE_ID,
): number | undefined {
	if (!envValue?.trim()) return undefined;
	const parsed = Number.parseInt(envValue.trim(), 10);
	if (!Number.isFinite(parsed) || parsed < 0) return undefined;
	return parsed;
}

/**
 * Resolve Sherpa-ONNX CPU thread count.
 * On multi-core hosts (`>= 2` logical cores), enforces a minimum of `2` threads:
 * single-threaded `kokoro-int8` under Bun on Windows segfaults inside `onnxruntime.dll`.
 */
export function resolveSherpaNumThreads(
	envValue: string | number | undefined = $env.PI_VOICE_CPU_THREADS,
	logicalCores = os.availableParallelism(),
): number {
	const cores = Math.max(1, Math.floor(logicalCores || 1));
	const floor = cores >= 2 ? 2 : 1;
	const max = Math.max(floor, cores);
	const raw =
		typeof envValue === "number" ? envValue : envValue?.trim() ? Number.parseInt(envValue.trim(), 10) : Number.NaN;
	if (!Number.isFinite(raw) || raw <= 0) {
		return Math.max(floor, Math.min(4, cores));
	}
	return Math.max(floor, Math.min(max, Math.floor(raw)));
}

/**
 * Ordered list of Sherpa-ONNX execution providers to attempt, deduplicated and
 * always terminating with `"cpu"`. Only GPU providers actually compiled into the
 * loaded binary are included so Sherpa never prints misleading fallback warnings.
 */
export function resolveSherpaProviderOrder(
	devicePref: TinyModelDevice,
	compiledProviders: readonly string[],
	platform: NodeJS.Platform = process.platform,
): string[] {
	const available = new Set(compiledProviders.map(p => p.toLowerCase()));
	const order: string[] = [];
	const pushIfAvailable = (provider: string): void => {
		if (available.has(provider) && !order.includes(provider)) order.push(provider);
	};
	switch (devicePref) {
		case "cpu":
		case "wasm":
			break;
		case "cuda":
			pushIfAvailable("cuda");
			break;
		case "dml":
			pushIfAvailable("directml");
			break;
		case "coreml":
			pushIfAvailable("coreml");
			break;
		case "gpu":
		case "auto":
		case "webgpu":
		case "webnn":
		case "webnn-gpu":
		case "webnn-npu":
		case "webnn-cpu":
			if (platform === "darwin") pushIfAvailable("coreml");
			else {
				pushIfAvailable("cuda");
				pushIfAvailable("directml");
			}
			break;
	}
	if (!order.includes("cpu")) order.push("cpu");
	return order;
}

function runTextCommand(cmd: string, args: string[], timeoutMs: number): string {
	try {
		const res = spawnSync(cmd, args, {
			encoding: "utf8",
			timeout: timeoutMs,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		if (res.status !== 0 || typeof res.stdout !== "string") return "";
		return res.stdout;
	} catch {
		return "";
	}
}

function detectHostGpus(platform: NodeJS.Platform): VoiceGpuInfo[] {
	if (platform === "win32") {
		const cimJson = runTextCommand(
			"powershell",
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,CurrentHorizontalResolution | ConvertTo-Json -Compress",
			],
			3_000,
		);
		const nvidiaCsv = runTextCommand(
			"nvidia-smi",
			["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
			2_000,
		);
		return parseWindowsGpus(cimJson, nvidiaCsv);
	}
	if (platform === "darwin") {
		if (process.arch === "arm64") {
			return [{ name: "Apple Silicon GPU", vendor: "apple", discrete: false }];
		}
		return [];
	}
	if (platform === "linux") {
		const nvidiaCsv = runTextCommand(
			"nvidia-smi",
			["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
			2_000,
		);
		return parseWindowsGpus("[]", nvidiaCsv);
	}
	return [];
}

function findMatchingFile(dir: string, matcher: (name: string) => boolean): boolean {
	try {
		return fs.readdirSync(dir).some(matcher);
	} catch {
		return false;
	}
}

function detectCudaToolkit(platform: NodeJS.Platform): { detected: boolean; toolkitPath?: string; version?: string } {
	const envRoots = [$env.CUDA_PATH, $env.CUDA_HOME].filter((v): v is string => Boolean(v?.trim()));
	const roots: string[] = [...envRoots];
	if (platform === "win32") {
		const base = "C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA";
		try {
			const versions = fs
				.readdirSync(base)
				.filter(name => /^v\d+/i.test(name))
				.sort()
				.reverse();
			for (const v of versions) roots.push(path.join(base, v));
		} catch {
			// No CUDA Toolkit directory installed.
		}
	} else if (platform === "linux") {
		roots.push("/usr/local/cuda");
	}
	for (const root of roots) {
		const libDir = platform === "win32" ? path.join(root, "bin") : path.join(root, "lib64");
		const hasRuntime =
			platform === "win32"
				? findMatchingFile(libDir, name => /^cudart64_\d+\.dll$/i.test(name))
				: findMatchingFile(libDir, name => /^libcudart\.so/i.test(name));
		if (hasRuntime) {
			const versionMatch = /v?(\d+\.\d+)/.exec(path.basename(root));
			return {
				detected: true,
				toolkitPath: root,
				...(versionMatch ? { version: versionMatch[1] } : {}),
			};
		}
	}
	return { detected: false };
}

function collectSherpaSearchDirs(platform: NodeJS.Platform, arch: string, runtimeDir?: string): string[] {
	const dirs: string[] = [];
	if (runtimeDir) {
		dirs.push(runtimeDir, path.join(runtimeDir, "lib"), path.join(runtimeDir, "node_modules"));
	}
	const platformPkg = `sherpa-onnx-${platform === "win32" ? "win" : platform}-${arch}`;
	try {
		const req = createRequire(import.meta.url);
		const pkgJsonPath = req.resolve(`${platformPkg}/package.json`);
		dirs.push(path.dirname(pkgJsonPath));
	} catch {
		// Platform package may be absent or located in side runtime dir.
	}
	return dirs;
}

/**
 * Inspect compiled execution providers inside a sherpa-onnx runtime directory
 * purely via filesystem checks — NEVER loads native DLLs so it cannot collide
 * with `onnxruntime-node` in the daemon process.
 */
export function detectSherpaCompiledProviders(options?: {
	platform?: NodeJS.Platform;
	arch?: string;
	runtimeDir?: string;
}): string[] {
	const platform = options?.platform ?? process.platform;
	const arch = options?.arch ?? os.arch();
	const dirs = collectSherpaSearchDirs(platform, arch, options?.runtimeDir);
	return detectProvidersFromDirs(dirs, platform, "directml");
}

function detectProvidersFromDirs(
	dirs: readonly string[],
	platform: NodeJS.Platform,
	dmlName: "directml" | "dml",
): string[] {
	const providers = new Set<string>(["cpu"]);
	for (const dir of dirs) {
		const hasCuda =
			platform === "win32"
				? fs.existsSync(path.join(dir, "onnxruntime_providers_cuda.dll"))
				: fs.existsSync(path.join(dir, "libonnxruntime_providers_cuda.so"));
		if (hasCuda) providers.add("cuda");
		if (platform === "win32" && fs.existsSync(path.join(dir, "DirectML.dll"))) {
			providers.add(dmlName);
		}
	}
	if (platform === "darwin") providers.add("coreml");
	return [...providers];
}

/**
 * Inspect bundled `onnxruntime-node` providers purely via filesystem checks —
 * NEVER calls `require("onnxruntime-node")` in the daemon process (which loads
 * ORT API 26 and conflicts with `sherpa-onnx-node` ORT API 28 on Windows).
 */
export function detectOnnxCompiledProviders(platform: NodeJS.Platform = process.platform, arch = os.arch()): string[] {
	const dirs: string[] = [];
	try {
		const req = createRequire(import.meta.url);
		const pkgRoot = path.dirname(req.resolve("onnxruntime-node/package.json"));
		const binRoot = path.join(pkgRoot, "bin");
		if (fs.existsSync(binRoot)) {
			for (const napiDir of fs.readdirSync(binRoot)) {
				dirs.push(path.join(binRoot, napiDir, platform, arch));
			}
		}
	} catch {
		// onnxruntime-node may not be resolvable in minimal environments.
	}
	return detectProvidersFromDirs(dirs, platform, "dml");
}

function collectHardwareProbe(forceRefresh: boolean): CachedHardwareProbe {
	const now = Date.now();
	if (!forceRefresh && cachedHardware && now - cachedHardware.at < CACHE_TTL_MS) {
		return cachedHardware.value;
	}
	const platform = process.platform;
	const arch = os.arch();
	const value: CachedHardwareProbe = {
		platform,
		arch,
		cpu: {
			model: os.cpus()[0]?.model?.trim() || arch,
			logicalCores: Math.max(1, os.availableParallelism()),
		},
		gpus: detectHostGpus(platform),
		cuda: detectCudaToolkit(platform),
		onnxCompiledProviders: detectOnnxCompiledProviders(platform, arch),
	};
	cachedHardware = { at: now, value };
	return value;
}

/** Pure builder for `VoiceRuntimeStatusResponse`, exported for unit tests. */
export function buildVoiceRuntimeStatus(args: {
	hardware: CachedHardwareProbe;
	sherpaRuntimeDir?: string;
	sherpaRuntimeSource: "bundled" | "external";
	sherpaCompiledProviders: string[];
	settings: { device: string; cpuThreads: number; dmlDeviceId: number; sherpaRuntimeDir: string };
	geminiConfigured: boolean;
}): VoiceRuntimeStatusResponse {
	const { hardware, settings } = args;
	let devicePref: TinyModelDevice = "cpu";
	try {
		devicePref = normalizeTinyModelDevice(settings.device) ?? "cpu";
	} catch {
		devicePref = "cpu";
	}
	const numThreads = resolveSherpaNumThreads(
		settings.cpuThreads > 0 ? settings.cpuThreads : undefined,
		hardware.cpu.logicalCores,
	);
	const sherpaOrder = resolveSherpaProviderOrder(
		devicePref,
		args.sherpaCompiledProviders,
		hardware.platform as NodeJS.Platform,
	);
	const sherpaActive = sherpaOrder[0] ?? "cpu";
	const hasDiscreteGpu = hardware.gpus.some(gpu => gpu.discrete);
	const wantsAcceleration = devicePref !== "cpu" && devicePref !== "wasm" && devicePref !== "auto";

	let sherpaFallbackReason: string | undefined;
	if (sherpaActive === "cpu" && hasDiscreteGpu && !args.sherpaCompiledProviders.includes("cuda")) {
		sherpaFallbackReason = hardware.cuda.detected ? "bundled_cpu_only_cuda_ready" : "bundled_cpu_only_no_cuda";
	} else if (wantsAcceleration && sherpaActive === "cpu" && !args.sherpaCompiledProviders.some(p => p !== "cpu")) {
		sherpaFallbackReason = "bundled_cpu_only";
	}

	const recommendedDmlDeviceId = hardware.platform === "win32" ? recommendDmlDeviceId(hardware.gpus) : undefined;
	const selectedDmlDeviceId =
		hardware.platform === "win32"
			? settings.dmlDeviceId >= 0
				? settings.dmlDeviceId
				: recommendedDmlDeviceId
			: undefined;

	let onnxActive = "cpu";
	let onnxFallbackReason: string | undefined;
	if (wantsAcceleration) {
		if (hardware.platform === "win32" && hardware.onnxCompiledProviders.includes("dml")) {
			onnxActive = "dml";
		} else if (hardware.platform === "darwin" && hardware.onnxCompiledProviders.includes("coreml")) {
			onnxActive = "coreml";
		} else if (hardware.onnxCompiledProviders.includes("cuda")) {
			onnxActive = "cuda";
		} else {
			onnxFallbackReason = "onnx_cpu_only";
		}
	}

	return {
		platform: hardware.platform,
		arch: hardware.arch,
		cpu: hardware.cpu,
		gpus: hardware.gpus,
		cuda: hardware.cuda,
		sherpa: {
			runtimeSource: args.sherpaRuntimeSource,
			...(args.sherpaRuntimeDir ? { runtimeDir: args.sherpaRuntimeDir } : {}),
			compiledProviders: args.sherpaCompiledProviders,
			activeProvider: sherpaActive,
			numThreads,
			...(sherpaFallbackReason ? { fallbackReason: sherpaFallbackReason } : {}),
		},
		onnx: {
			compiledProviders: hardware.onnxCompiledProviders,
			activeProvider: onnxActive,
			...(recommendedDmlDeviceId !== undefined ? { recommendedDmlDeviceId } : {}),
			...(selectedDmlDeviceId !== undefined ? { selectedDmlDeviceId } : {}),
			...(onnxFallbackReason ? { fallbackReason: onnxFallbackReason } : {}),
		},
		settings,
		cloud: {
			edgeAvailable: true,
			geminiConfigured: args.geminiConfigured,
		},
	};
}

/** Clear cached hardware probe results (called on `voice.runtimeRestart` or tests). */
export function clearVoiceRuntimeProbeCache(): void {
	cachedHardware = null;
}

/** Probe host CPU/GPU, CUDA Toolkit, Sherpa-ONNX & ONNX Runtime provider capabilities. */
export function probeVoiceRuntime(options: ProbeVoiceRuntimeOptions = {}): VoiceRuntimeStatusResponse {
	const hardware = collectHardwareProbe(options.forceRefresh === true);
	const deviceSetting = options.settings?.device?.trim() || "default";
	const cpuThreadsSetting =
		typeof options.settings?.cpuThreads === "number" && Number.isFinite(options.settings.cpuThreads)
			? Math.max(0, Math.floor(options.settings.cpuThreads))
			: 0;
	const dmlDeviceIdSetting =
		typeof options.settings?.dmlDeviceId === "number" && Number.isFinite(options.settings.dmlDeviceId)
			? Math.max(-1, Math.floor(options.settings.dmlDeviceId))
			: -1;
	const sherpaRuntimeDirSetting = options.settings?.sherpaRuntimeDir?.trim() || "";

	const externalDir = resolveExternalSherpaRuntimeDir(sherpaRuntimeDirSetting || undefined);
	const sherpaRuntimeSource: "bundled" | "external" = externalDir ? "external" : "bundled";
	const sherpaCompiledProviders = detectSherpaCompiledProviders({
		platform: hardware.platform as NodeJS.Platform,
		arch: hardware.arch,
		...(externalDir ? { runtimeDir: externalDir } : {}),
	});

	return buildVoiceRuntimeStatus({
		hardware,
		...(externalDir ? { sherpaRuntimeDir: externalDir } : {}),
		sherpaRuntimeSource,
		sherpaCompiledProviders,
		settings: {
			device: deviceSetting,
			cpuThreads: cpuThreadsSetting,
			dmlDeviceId: dmlDeviceIdSetting,
			sherpaRuntimeDir: sherpaRuntimeDirSetting,
		},
		geminiConfigured: options.hasGeminiCredentials === true,
	});
}
