import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const LOCAL_RUNTIME = readFileSync(join(ENTRY_ETS, "common/local-runtime.ets"), "utf8");
const LOCALE = readFileSync(join(ENTRY_ETS, "common/locale.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");

interface MockVmInfo {
	available: boolean;
	engine: string;
	arch: string;
	abi: string;
	running: boolean;
	booted: boolean;
	forwardPort: number;
	logCount: number;
}

interface MockVmExtractResult {
	ok: boolean;
	biosPath: string;
	kernelPath: string;
	rootfsPath: string;
	error: string;
}

interface MockVmStartResult {
	ok: boolean;
	running: boolean;
	forwardPort: number;
	error: string;
}

interface MockVmExecResult {
	ok: boolean;
	output: string;
	timedOut: boolean;
	error: string;
}

interface MockLinuxVmModule {
	isAvailable(): boolean;
	getEngineInfo(): MockVmInfo;
	extractDiskImage(archivePath: string, targetDir: string): Promise<MockVmExtractResult>;
	startVm(config: {
		biosPath: string;
		kernelPath: string;
		rootfsPath: string;
		memoryMb?: number;
		forwardPort?: number;
	}): MockVmStartResult;
	stopVm(): Promise<{ ok: boolean; stopped: boolean }>;
	writeConsole(text: string): boolean;
	readLogs(limit?: number): string[];
	execCommand(command: string, timeoutMs?: number): Promise<MockVmExecResult>;
}

interface LoadedLocalRuntimeVm {
	LOCAL_RUNTIME_VM_ARTIFACT: string;
	LOCAL_RUNTIME_VM_SHA256: string;
	LOCAL_RUNTIME_VM_TAR_SHA256: string;
	LOCAL_RUNTIME_VM_APPROX_BYTES: number;
	LOCAL_RUNTIME_VM_URL: string;
	LOCAL_RUNTIME_VM_DEFAULT_PORT: number;
	LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB: number;
	builtinVmDirOf(filesDir: string): string;
	expectedSha256ForVmUrl(imageUrl: string): string;
	isValidBuiltinVmSha256(actualSha256: string, imageUrl: string): boolean;
	formatDownloadError(err: object): string;
	buildBuiltinVmBootstrapSteps(port?: number): string[];
	buildBuiltinVmBootstrapCommand(port?: number): string;
	getBuiltinVmInfo(): MockVmInfo;
	readBuiltinVmMeta(filesDir: string): {
		artifactName: string;
		sourceUrl: string;
		archiveBytes: number;
		sha256: string;
		sha256Verified: boolean;
		biosPath: string;
		kernelPath: string;
		rootfsPath: string;
		installedAtMs: number;
	} | null;
	startBuiltinVm(filesDir: string, port?: number, memoryMb?: number): MockVmStartResult;
	bootstrapBuiltinVmGuest(port?: number): Promise<boolean>;
	stopBuiltinVm(): Promise<boolean>;
	readBuiltinVmLogs(limit?: number): string[];
	execInBuiltinVm(command: string, timeoutMs?: number): Promise<MockVmExecResult>;
	removeBuiltinVm(filesDir: string): Promise<boolean>;
}

interface LoadedLocaleVm {
	BUILTIN_VM_STRINGS_ZH: Record<string, string>;
	BUILTIN_VM_STRINGS_EN: Record<string, string>;
	getBuiltinVmStrings(localeCode: string): Record<string, string>;
}

function loadLocalRuntimeVm(
	mockVm: MockLinuxVmModule | undefined,
	mockFs: Record<string, unknown>,
): LoadedLocalRuntimeVm {
	const stripped = LOCAL_RUNTIME.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(
		/^export\s+/gm,
		"",
	);
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripped);
	const factory = new Function(
		"http",
		"fs",
		"cryptoFramework",
		"hilog",
		"linuxVm",
		"PrefsStore",
		`${js}
return {
	LOCAL_RUNTIME_VM_ARTIFACT,
	LOCAL_RUNTIME_VM_SHA256,
	LOCAL_RUNTIME_VM_TAR_SHA256,
	LOCAL_RUNTIME_VM_APPROX_BYTES,
	LOCAL_RUNTIME_VM_URL,
	LOCAL_RUNTIME_VM_DEFAULT_PORT,
	LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB,
	builtinVmDirOf,
	expectedSha256ForVmUrl,
	isValidBuiltinVmSha256,
	formatDownloadError,
	buildBuiltinVmBootstrapSteps,
	buildBuiltinVmBootstrapCommand,
	getBuiltinVmInfo,
	readBuiltinVmMeta,
	startBuiltinVm,
	bootstrapBuiltinVmGuest,
	stopBuiltinVm,
	readBuiltinVmLogs,
	execInBuiltinVm,
	removeBuiltinVm,
};`,
	) as (...args: unknown[]) => LoadedLocalRuntimeVm;
	return factory({}, mockFs, {}, { warn: () => {} }, mockVm, { get: () => "", set: () => {} });
}

function loadLocaleVm(): LoadedLocaleVm {
	const stripped = LOCALE.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+/gm, "");
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripped);
	const factory = new Function(
		"common",
		"i18n",
		"hilog",
		"PrefsStore",
		`${js}
return {
	BUILTIN_VM_STRINGS_ZH,
	BUILTIN_VM_STRINGS_EN,
	getBuiltinVmStrings,
};`,
	) as (...args: unknown[]) => LoadedLocaleVm;
	return factory({}, {}, { warn: () => {} }, { init: () => {}, get: () => "" });
}

describe("Wave-26 Stream 26B: TinyEMU RISC-V 64 VM constants & NAPI bridge contract", () => {
	test("pins official Bellard RISC-V 64 disk image artifact, URL, and SHA-256", () => {
		const mod = loadLocalRuntimeVm(undefined, {});
		expect(mod.LOCAL_RUNTIME_VM_ARTIFACT).toBe("diskimage-linux-riscv-2018-09-23.tar.gz");
		expect(mod.LOCAL_RUNTIME_VM_SHA256).toBe("808ecc1b32efdd76103172129b77b46002a616dff2270664207c291e4fde9e14");
		expect(mod.LOCAL_RUNTIME_VM_TAR_SHA256).toBe("69157a04d9effa27ecbee471bde678b6ecff20d295e72825d347eb68d33e7283");
		expect(mod.LOCAL_RUNTIME_VM_APPROX_BYTES).toBe(7969810);
		expect(mod.LOCAL_RUNTIME_VM_URL).toBe("https://bellard.org/tinyemu/diskimage-linux-riscv-2018-09-23.tar.gz");
		expect(mod.LOCAL_RUNTIME_VM_DEFAULT_PORT).toBe(3113);
		expect(mod.builtinVmDirOf("/data/app/files/")).toBe("/data/app/files/linux-runtime/vm");
		expect(mod.expectedSha256ForVmUrl(mod.LOCAL_RUNTIME_VM_URL)).toBe(mod.LOCAL_RUNTIME_VM_SHA256);
		expect(mod.expectedSha256ForVmUrl("https://mirror.example.com/diskimage-linux-riscv-2018-09-23.tar.gz")).toBe(
			mod.LOCAL_RUNTIME_VM_SHA256,
		);
		expect(mod.expectedSha256ForVmUrl("https://mirror.example.com/custom-riscv.tar.gz")).toBe("");
		expect(mod.isValidBuiltinVmSha256(mod.LOCAL_RUNTIME_VM_SHA256, mod.LOCAL_RUNTIME_VM_URL)).toBe(true);
		expect(mod.isValidBuiltinVmSha256(mod.LOCAL_RUNTIME_VM_TAR_SHA256, mod.LOCAL_RUNTIME_VM_URL)).toBe(true);
		expect(mod.isValidBuiltinVmSha256("0".repeat(64), mod.LOCAL_RUNTIME_VM_URL)).toBe(false);
		expect(mod.isValidBuiltinVmSha256("", mod.LOCAL_RUNTIME_VM_URL)).toBe(false);
		expect(mod.isValidBuiltinVmSha256("a".repeat(64), "https://mirror.example.com/custom-riscv.tar.gz")).toBe(true);
		expect(
			mod.formatDownloadError({
				code: 2300028,
				message: "Operation timeout",
				extendInfo: { dlSz: "2686976" },
			}),
		).toBe("Operation timeout (2300028)");
		expect(mod.formatDownloadError(new Error("disk full"))).toBe("disk full");
	});

	test("falls back safely when libmusepi_linux_vm.so is unavailable", async () => {
		const mod = loadLocalRuntimeVm(undefined, {});
		const info = mod.getBuiltinVmInfo();
		expect(info.available).toBe(false);
		expect(info.running).toBe(false);
		expect(info.arch).toBe("riscv64");
		expect(await mod.stopBuiltinVm()).toBe(false);
		expect(mod.readBuiltinVmLogs(50)).toEqual([]);
		const execRes = await mod.execInBuiltinVm("uname -a");
		expect(execRes.ok).toBe(false);
		expect(execRes.timedOut).toBe(false);
	});

	test("wires readBuiltinVmMeta, startBuiltinVm, bootstrapBuiltinVmGuest, execInBuiltinVm, readBuiltinVmLogs, stopBuiltinVm, and removeBuiltinVm", async () => {
		const files = new Map<string, string>();
		const vmDir = "/sandbox/files/linux-runtime/vm";
		const biosPath = `${vmDir}/bbl64.bin`;
		const kernelPath = `${vmDir}/kernel-riscv64.bin`;
		const rootfsPath = `${vmDir}/root-riscv64.bin`;
		const metaPath = `${vmDir}/vm-meta.json`;
		files.set(biosPath, "bios");
		files.set(kernelPath, "kernel");
		files.set(rootfsPath, "rootfs");
		files.set(
			metaPath,
			JSON.stringify({
				artifactName: "diskimage-linux-riscv-2018-09-23.tar.gz",
				sourceUrl: "https://bellard.org/tinyemu/diskimage-linux-riscv-2018-09-23.tar.gz",
				archiveBytes: 7969178,
				sha256: "808ecc1b32efdd76103172129b77b46002a616dff2270664207c291e4fde9e14",
				sha256Verified: true,
				biosPath,
				kernelPath,
				rootfsPath,
				installedAtMs: 123456,
			}),
		);

		const callOrder: string[] = [];
		const execCommands: string[] = [];
		let startedConfig: Record<string, unknown> | null = null;
		const mockVm: MockLinuxVmModule = {
			isAvailable: () => true,
			getEngineInfo: () => ({
				available: true,
				engine: "TinyEMU",
				arch: "riscv64",
				abi: "arm64-v8a",
				running: true,
				booted: true,
				forwardPort: 3113,
				logCount: 2,
			}),
			extractDiskImage: async () => ({
				ok: true,
				biosPath,
				kernelPath,
				rootfsPath,
				error: "",
			}),
			startVm: config => {
				callOrder.push("startVm");
				startedConfig = config as Record<string, unknown>;
				return { ok: true, running: true, forwardPort: config.forwardPort ?? 3113, error: "" };
			},
			stopVm: async () => {
				callOrder.push("stopVm");
				return { ok: true, stopped: true };
			},
			writeConsole: () => true,
			readLogs: limit => ["[vm] booting linux", `[vm] limit=${limit}`],
			execCommand: async command => {
				callOrder.push("execCommand");
				execCommands.push(command);
				if (command.includes("httpd -p 3113")) {
					return { ok: true, output: "MUSEPI_HEALTH_OK", timedOut: false, error: "" };
				}
				return { ok: true, output: "Linux localhost 4.15.0 riscv64\nuid=0(root)", timedOut: false, error: "" };
			},
		};
		const mockFs = {
			readTextSync: (path: string) => {
				const content = files.get(path);
				if (content === undefined) throw new Error(`ENOENT: ${path}`);
				return content;
			},
			statSync: (path: string) => {
				if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
				return { isFile: () => true, size: files.get(path)!.length };
			},
			unlinkSync: (path: string) => {
				callOrder.push(`unlink:${path.split("/").pop()}`);
				files.delete(path);
			},
			listFileSync: () => [...files.keys()].map(p => p.split("/").pop()!),
			rmdirSync: () => {
				callOrder.push("rmdirSync");
			},
		};

		const mod = loadLocalRuntimeVm(mockVm, mockFs);
		const info = mod.getBuiltinVmInfo();
		expect(info.available).toBe(true);
		expect(info.engine).toBe("TinyEMU");
		expect(info.arch).toBe("riscv64");
		expect(info.booted).toBe(true);

		const meta = mod.readBuiltinVmMeta("/sandbox/files");
		expect(meta).not.toBeNull();
		expect(meta!.sha256Verified).toBe(true);
		expect(meta!.biosPath).toBe(biosPath);

		const startRes = mod.startBuiltinVm("/sandbox/files", 3113, 256);
		expect(startRes.ok).toBe(true);
		expect(startRes.running).toBe(true);
		expect(startRes.forwardPort).toBe(3113);
		expect(startedConfig).toEqual({
			biosPath,
			kernelPath,
			rootfsPath,
			memoryMb: 256,
			forwardPort: 3113,
		});

		const steps = mod.buildBuiltinVmBootstrapSteps(3113);
		expect(steps.length).toBe(3);
		const combined = mod.buildBuiltinVmBootstrapCommand(3113);
		expect(combined).toContain("10.0.2.15/24");
		expect(combined).toContain("10.0.2.2");
		expect(combined).toContain("nameserver 10.0.2.3");
		expect(combined).toContain("httpd -p 3113");
		expect(combined).toContain("nc -l -p 3113");

		const bootOk = await mod.bootstrapBuiltinVmGuest(3113);
		expect(bootOk).toBe(true);
		expect(execCommands.length).toBe(3);
		expect(execCommands[0]).toContain("10.0.2.15/24");
		expect(execCommands[0]).toContain("10.0.2.2");
		expect(execCommands[0]).toContain("nameserver 10.0.2.3");
		expect(execCommands[2]).toContain("httpd -p 3113");

		expect(mod.readBuiltinVmLogs(80)).toEqual(["[vm] booting linux", "[vm] limit=80"]);

		const checkRes = await mod.execInBuiltinVm("uname -a && id");
		expect(checkRes.ok).toBe(true);
		expect(checkRes.output).toContain("riscv64");

		const removed = await mod.removeBuiltinVm("/sandbox/files");
		expect(removed).toBe(true);
		expect(callOrder.indexOf("stopVm")).toBeGreaterThan(-1);
		expect(callOrder.indexOf("stopVm")).toBeLessThan(callOrder.indexOf("rmdirSync"));
	});

	test("imports libmusepi_linux_vm.so in local-runtime.ets and avoids any/unknown", () => {
		expect(LOCAL_RUNTIME).toContain("import linuxVm from 'libmusepi_linux_vm.so';");
		expect(LOCAL_RUNTIME).toContain("export async function downloadAndExtractBuiltinVmImage(");
		expect(LOCAL_RUNTIME).toContain("linuxVm.extractDiskImage(");
		expect(LOCAL_RUNTIME).toContain("vm-meta.json");
		expect(LOCAL_RUNTIME).not.toMatch(/:\s*any\b|:\s*unknown\b/);
	});
});

describe("Wave-26 Stream 26B: Bilingual VM copy & MuseSettings UI controls", () => {
	test("maintains strict 1:1 zh-CN / en-US key parity in locale.ets", () => {
		const locale = loadLocaleVm();
		const zhKeys = Object.keys(locale.BUILTIN_VM_STRINGS_ZH).sort();
		const enKeys = Object.keys(locale.BUILTIN_VM_STRINGS_EN).sort();
		expect(zhKeys).toEqual(enKeys);
		for (const key of zhKeys) {
			expect(locale.BUILTIN_VM_STRINGS_ZH[key]!.trim().length, `zh empty ${key}`).toBeGreaterThan(0);
			expect(locale.BUILTIN_VM_STRINGS_EN[key]!.trim().length, `en empty ${key}`).toBeGreaterThan(0);
		}
		expect(locale.getBuiltinVmStrings("zh-CN").badgeReady).toContain("内置 Linux VM 引擎已就绪 · TinyEMU RISC-V 64");
		expect(locale.getBuiltinVmStrings("en-US").badgeReady).toContain("TinyEMU RISC-V 64");
		expect(locale.getBuiltinVmStrings("zh-CN").btnDownload).toContain("7.6 MB");
		expect(locale.getBuiltinVmStrings("zh-CN").btnSelfCheck).toContain("uname -a && id");
	});

	test("MuseSettings renders Built-in Linux VM card with lifecycle controls, visible-only log polling, and dual-edition order", () => {
		expect(SETTINGS).toContain("workbenchBuiltinVmCard()");
		expect(SETTINGS).toContain("this.workbenchBuiltinVmCard()");
		expect(SETTINGS).toContain(
			"if (this.isPcFormFactor()) {\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t\tthis.workbenchAlpineContainerCard()\n\t\t\t\t} else {\n\t\t\t\t\tthis.workbenchAlpineContainerCard()\n\t\t\t\t\tthis.workbenchOpenEulerCard()\n\t\t\t\t}",
		);
		expect(SETTINGS).toContain("startBuiltinVmDownload()");
		expect(SETTINGS).toContain("cancelBuiltinVmDownload()");
		expect(SETTINGS).toContain("handleStartBuiltinVm()");
		expect(SETTINGS).toContain("handleStopBuiltinVm()");
		expect(SETTINGS).toContain("handleBuiltinVmSelfCheck()");
		expect(SETTINGS).toContain("confirmUninstallBuiltinVm()");
		expect(SETTINGS).toContain("removeBuiltinVm(this.filesDir())");
		expect(SETTINGS).toContain("startVmLogPolling()");
		expect(SETTINGS).toContain("stopVmLogPolling()");
		expect(SETTINGS).toContain("if (!this.open || this.page !== 'workbench')");
		expect(SETTINGS).toContain("this.stopVmLogPolling();");
		expect(SETTINGS).toContain("LOCAL_RUNTIME_VM_SHA256");
		expect(SETTINGS).toContain("bootstrapBuiltinVmGuest(port)");
		expect(SETTINGS).not.toContain("sys.symbol.cpu_fill");
		expect(SETTINGS).not.toContain("sys.symbol.stop_fill");
	});
});
