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
	cpuCount: number;
	memoryMb: number;
	error: string;
}

interface MockVmPrepareResult {
	ok: boolean;
	diskPath: string;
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
	prepareDisk(seedPath: string, diskDir: string, diskName: string, diskBytes?: number): Promise<MockVmPrepareResult>;
	startVm(config: {
		diskPath: string;
		cacheDir: string;
		managementDir: string;
		memoryMb?: number;
		cpuCount?: number;
		forwardPort?: number;
		init?: string;
	}): MockVmStartResult;
	stopVm(): Promise<{ ok: boolean; stopped: boolean }>;
	writeConsole(text: string): boolean;
	readLogs(limit?: number): string[];
	execCommand(command: string, timeoutMs?: number): Promise<MockVmExecResult>;
}

interface LoadedLocalRuntimeVm {
	LOCAL_RUNTIME_UML_RAWFILE_PATH: string;
	LOCAL_RUNTIME_UML_SEED_SHA256: string;
	LOCAL_RUNTIME_UML_SEED_BYTES: number;
	LOCAL_RUNTIME_UML_DEFAULT_PORT: number;
	LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB: number;
	LOCAL_RUNTIME_UML_DEFAULT_CPUS: number;
	LOCAL_RUNTIME_HISHELL_BUNDLE: string;
	builtinVmDirOf(filesDir: string): string;
	builtinVmDiskBytes(filesDir: string): number;
	getBuiltinVmInfo(): MockVmInfo;
	readBuiltinVmMeta(filesDir: string): {
		diskPath: string;
		seedPath: string;
		seedBytes: number;
		seedSha256: string;
		distro: string;
		arch: string;
		installedAtMs: number;
	} | null;
	startBuiltinVm(filesDir: string, port?: number, memoryMb?: number, cpuCount?: number): MockVmStartResult;
	buildBuiltinVmBootstrapSteps(port?: number): string[];
	buildBuiltinVmDaemonSetupSteps(port?: number, downloadUrl?: string): string[];
	buildBuiltinVmNodeSetupSteps(port?: number): string[];
	bootstrapBuiltinVmGuest(port?: number): Promise<boolean>;
	installNodeInBuiltinVm(port?: number): Promise<MockVmExecResult>;
	stopBuiltinVm(): Promise<boolean>;
	readBuiltinVmLogs(limit?: number): string[];
	execInBuiltinVm(command: string, timeoutMs?: number): Promise<MockVmExecResult>;
	resetBuiltinVmDisk(filesDir: string): Promise<boolean>;
	launchOpenEulerTerminal(context: unknown): Promise<boolean>;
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
		"common",
		"http",
		"fs",
		"hilog",
		"linuxVm",
		"PrefsStore",
		`${js}
return {
	LOCAL_RUNTIME_UML_RAWFILE_PATH,
	LOCAL_RUNTIME_UML_SEED_SHA256,
	LOCAL_RUNTIME_UML_SEED_BYTES,
	LOCAL_RUNTIME_UML_DEFAULT_PORT,
	LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB,
	LOCAL_RUNTIME_UML_DEFAULT_CPUS,
	LOCAL_RUNTIME_HISHELL_BUNDLE,
	builtinVmDirOf,
	builtinVmDiskBytes,
	getBuiltinVmInfo,
	readBuiltinVmMeta,
	startBuiltinVm,
	buildBuiltinVmBootstrapSteps,
	buildBuiltinVmDaemonSetupSteps,
	buildBuiltinVmNodeSetupSteps,
	bootstrapBuiltinVmGuest,
	installNodeInBuiltinVm,
	stopBuiltinVm,
	readBuiltinVmLogs,
	execInBuiltinVm,
	resetBuiltinVmDisk,
	launchOpenEulerTerminal,
};`,
	) as (...args: unknown[]) => LoadedLocalRuntimeVm;
	return factory({}, {}, mockFs, { warn: () => {}, error: () => {} }, mockVm, { get: () => "", set: () => {} });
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

describe("Wave-27: ARM64 UML 6.18 runtime constants & NAPI bridge contract", () => {
	test("pins bundled Alpine 3.24.4 ARM64 sparse seed metadata and defaults", () => {
		const mod = loadLocalRuntimeVm(undefined, {});
		expect(mod.LOCAL_RUNTIME_UML_RAWFILE_PATH).toBe("vm/musepi-alpine-arm64.extents.gz");
		expect(mod.LOCAL_RUNTIME_UML_SEED_SHA256).toBe(
			"da848292db7bf97af5998b3e8f5f8e80624fc9b8395c0f9c6eac9a07026cecc9",
		);
		expect(mod.LOCAL_RUNTIME_UML_SEED_BYTES).toBe(4736581);
		expect(mod.LOCAL_RUNTIME_UML_DEFAULT_PORT).toBe(3113);
		expect(mod.LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB).toBe(1024);
		expect(mod.LOCAL_RUNTIME_UML_DEFAULT_CPUS).toBe(2);
		expect(mod.LOCAL_RUNTIME_HISHELL_BUNDLE).toBe("com.huawei.hmos.hishell");
		expect(mod.builtinVmDirOf("/data/app/files/")).toBe("/data/app/files/linux-runtime/uml");
	});

	test("falls back safely when libmusepi_linux_vm.so is unavailable", async () => {
		const mod = loadLocalRuntimeVm(undefined, {});
		const info = mod.getBuiltinVmInfo();
		expect(info.available).toBe(false);
		expect(info.running).toBe(false);
		expect(info.engine).toBe("UML 6.18");
		expect(info.arch).toBe("arm64");
		expect(await mod.stopBuiltinVm()).toBe(false);
		expect(mod.readBuiltinVmLogs(50)).toEqual([]);
		const execRes = await mod.execInBuiltinVm("uname -a");
		expect(execRes.ok).toBe(false);
		expect(execRes.timedOut).toBe(false);
		expect(await mod.launchOpenEulerTerminal(undefined)).toBe(false);
	});

	test("wires readBuiltinVmMeta, startBuiltinVm, eth0 UP bootstrap, persistent Node /root/musepi-health.js, resetBuiltinVmDisk, and HiShell launch", async () => {
		const files = new Map<string, string>();
		const umlDir = "/sandbox/files/linux-runtime/uml";
		const diskPath = `${umlDir}/rootfs.img`;
		const seedPath = `${umlDir}/seed.extents.gz`;
		const metaPath = `${umlDir}/uml-meta.json`;
		files.set(diskPath, "sparse-ext4");
		files.set(seedPath, "seed-bytes");
		files.set(
			metaPath,
			JSON.stringify({
				diskPath,
				seedPath,
				seedBytes: 4736581,
				seedSha256: "da848292db7bf97af5998b3e8f5f8e80624fc9b8395c0f9c6eac9a07026cecc9",
				distro: "Alpine 3.24.4",
				arch: "arm64",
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
				engine: "UML 6.18",
				arch: "arm64",
				abi: "arm64-v8a",
				running: true,
				booted: true,
				forwardPort: 3113,
				logCount: 2,
				cpuCount: 2,
				memoryMb: 1024,
				error: "",
			}),
			prepareDisk: async () => ({ ok: true, diskPath, error: "" }),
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
			readLogs: limit => ["[vm] Linux 6.18.67 UML", `[vm] limit=${limit}`],
			execCommand: async command => {
				callOrder.push("execCommand");
				execCommands.push(command);
				if (command.includes("MUSEPI_NODE_OK")) {
					return { ok: true, output: "v22.14.0\nMUSEPI_NODE_OK", timedOut: false, error: "" };
				}
				if (command.includes("MUSEPI_HEALTH_OK")) {
					return { ok: true, output: "MUSEPI_HEALTH_OK", timedOut: false, error: "" };
				}
				return { ok: true, output: "Linux alpine 6.18.67 aarch64\nuid=0(root)", timedOut: false, error: "" };
			},
		};
		const mockFs = {
			mkdirSync: () => {},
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
			listFileSync: () => [],
		};

		const mod = loadLocalRuntimeVm(mockVm, mockFs);
		expect(mod.builtinVmDiskBytes("/sandbox/files")).toBeGreaterThan(0);

		const startRes = mod.startBuiltinVm("/sandbox/files", 3113, 1024, 2);
		expect(startRes.ok).toBe(true);
		expect(startRes.running).toBe(true);
		expect(startedConfig as unknown as Record<string, unknown>).toEqual({
			diskPath,
			cacheDir: `${umlDir}/cache`,
			managementDir: `${umlDir}/mgmt`,
			memoryMb: 1024,
			cpuCount: 2,
			forwardPort: 3113,
		});

		const steps = mod.buildBuiltinVmBootstrapSteps(3113);
		expect(steps.length).toBe(3);
		expect(steps[0]).toContain("ip link set eth0 up");
		expect(steps[0]).toContain("udhcpc -i eth0");
		expect(steps[0]).toContain("grep -q nameserver /etc/resolv.conf");
		expect(steps[1]).toContain("/tmp/mw/reply.sh");
		expect(steps[2]).toContain("[ -f /root/musepi-health.js ]");
		expect(steps[2]).toContain('pgrep -f "[m]usepi serve"');

		const daemonStepsGz = mod.buildBuiltinVmDaemonSetupSteps(
			3113,
			"http://192.168.31.16:18888/musepi-linux-musl-arm64.gz",
		);
		expect(daemonStepsGz.length).toBe(3);
		expect(daemonStepsGz[1]).toContain("gzip -dc /usr/local/bin/musepi.tmp.gz");
		expect(daemonStepsGz[2]).toContain('pkill -f "[m]usepi serve"');
		expect(daemonStepsGz[2]).toContain("tail -n 20 /tmp/musepi-daemon.log");

		const nodeSteps = mod.buildBuiltinVmNodeSetupSteps(3113);
		expect(nodeSteps[0]).toContain("https://mirrors.aliyun.com/alpine/v3.24/main");
		expect(nodeSteps[1]).toContain("apk add --no-cache nodejs npm curl git");
		expect(nodeSteps[2]).toContain("/root/musepi-health.js");
		expect(nodeSteps[2]).toContain("killall nc httpd");
		expect(nodeSteps[2]).not.toContain("/tmp/musepi-health.js");

		const cppRuntime = readFileSync(join(HARMONY, "entry/src/main/cpp/musepi_uml_runtime.cpp"), "utf8");
		expect(cppRuntime).toContain('"127.0.0.1:" + std::to_string(forward_port) + "-10.0.2.15:"');
		expect(cppRuntime).not.toContain('"tcp:127.0.0.1:"');
		const moduleJson5 = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
		expect(moduleJson5).toContain('"ohos.permission.GET_NETWORK_INFO"');

		const nodeRes = await mod.installNodeInBuiltinVm(3113);
		expect(nodeRes.ok).toBe(true);
		expect(nodeRes.output).toContain("MUSEPI_NODE_OK");

		const resetOk = await mod.resetBuiltinVmDisk("/sandbox/files");
		expect(resetOk).toBe(true);
		expect(callOrder.indexOf("stopVm")).toBeGreaterThan(-1);
		expect(callOrder.indexOf("stopVm")).toBeLessThan(callOrder.indexOf("unlink:rootfs.img"));

		let launchedWant: Record<string, unknown> | null = null;
		const okLaunch = await mod.launchOpenEulerTerminal({
			startAbility: async (want: Record<string, unknown>) => {
				launchedWant = want;
			},
		});
		expect(okLaunch).toBe(true);
		expect(launchedWant as unknown as Record<string, unknown>).toEqual({
			bundleName: "com.huawei.hmos.hishell",
			abilityName: "EntryAbility",
		});
	});

	test("local-runtime.ets uses strict ArkTS typing and removes TinyEMU/Termony", () => {
		expect(LOCAL_RUNTIME).toContain("import linuxVm from 'libmusepi_linux_vm.so';");
		expect(LOCAL_RUNTIME).toContain("linuxVm.prepareDisk(");
		expect(LOCAL_RUNTIME).toContain("extractBundledUmlSeed(");
		expect(LOCAL_RUNTIME).toContain("installNodeInBuiltinVm(");
		expect(LOCAL_RUNTIME).toContain("resetBuiltinVmDisk(");
		expect(LOCAL_RUNTIME).not.toContain("TinyEMU");
		expect(LOCAL_RUNTIME).not.toContain("Termony");
		expect(LOCAL_RUNTIME).not.toMatch(/:\s*any\b|:\s*unknown\b/);
	});
});

describe("Wave-27: Bilingual ARM64 UML 6.18 copy, honest status & About GPL-2.0 notice", () => {
	test("maintains strict 1:1 zh-CN / en-US key parity in locale.ets with GPL-2.0 attribution", () => {
		const locale = loadLocaleVm();
		const zhKeys = Object.keys(locale.BUILTIN_VM_STRINGS_ZH).sort();
		const enKeys = Object.keys(locale.BUILTIN_VM_STRINGS_EN).sort();
		expect(zhKeys).toEqual(enKeys);
		for (const key of zhKeys) {
			expect(locale.BUILTIN_VM_STRINGS_ZH[key]!.trim().length, `zh empty ${key}`).toBeGreaterThan(0);
			expect(locale.BUILTIN_VM_STRINGS_EN[key]!.trim().length, `en empty ${key}`).toBeGreaterThan(0);
			expect(locale.BUILTIN_VM_STRINGS_ZH[key]!, `zh stale Termony ${key}`).not.toContain("Termony");
			expect(locale.BUILTIN_VM_STRINGS_EN[key]!, `en stale Termony ${key}`).not.toContain("Termony");
		}
		expect(locale.getBuiltinVmStrings("zh-CN").title).toContain("Linux 6.18 UML");
		expect(locale.getBuiltinVmStrings("zh-CN").loopbackAwaitingService).toContain("待启动服务");
		expect(locale.getBuiltinVmStrings("en-US").loopbackAwaitingService).toContain("Start Service");
		expect(locale.getBuiltinVmStrings("zh-CN").gplBody).toContain("uml-ohos");
		expect(locale.getBuiltinVmStrings("zh-CN").gplBody).toContain("Kernarium 1.3");
		expect(locale.getBuiltinVmStrings("zh-CN").gplBody).toContain("THIRD-PARTY-NOTICES.txt");
	});

	test("MuseSettings renders honest loopback status, ARM64 UML lifecycle, and GPL-2.0 notice in About", () => {
		expect(SETTINGS).toContain("ui.loopbackAwaitingService");
		expect(SETTINGS).toContain("this.handleStartBuiltinVm()");
		expect(SETTINGS).toContain("this.handleStopBuiltinVm()");
		expect(SETTINGS).toContain("this.handleInstallNodeInVm()");
		expect(SETTINGS).toContain("this.handleBuiltinVmSelfCheck()");
		expect(SETTINGS).toContain("this.confirmResetBuiltinVmDisk()");
		expect(SETTINGS).toContain("this.handleOpenHishellTerminal()");
		expect(SETTINGS).toContain("this.vmStrings().gplTitle");
		expect(SETTINGS).toContain("this.vmStrings().gplBody");
		expect(SETTINGS).not.toContain("TinyEMU");
		expect(SETTINGS).not.toContain("workbenchAlpineContainerCard");
		expect(SETTINGS).not.toContain("Termony");
	});
});
