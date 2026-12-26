import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LocalRuntimePanel } from "../src/components/shell/LocalRuntimePanel";
import { setLocale } from "../src/i18n/index.js";
import {
	execInLocalRuntime,
	getLocalRuntimeEnvironment,
	getLocalRuntimeLogs,
	installOnDemandLocalRuntime,
	type LocalRuntimeFetch,
	type LocalRuntimeLogEvent,
	type LocalRuntimeStateEvent,
	type RuntimeDownloadProgress,
	startOnDemandLocalRuntime,
	stopOnDemandLocalRuntime,
	subscribeLocalRuntimeEvents,
} from "../src/lib/local-runtime";
import {
	BUILTIN_RUNTIME_MIRRORS,
	buildBuiltinRuntimeMirrors,
	DEFAULT_RUNTIME_MANIFEST,
	resolveRuntimeMirrors,
} from "../src/lib/runtime-mirrors";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
const originalFetch = globalThis.fetch;

afterAll(() => {
	globalThis.fetch = originalFetch;
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	globalThis.fetch = originalFetch;
	localStorage.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

async function mountNode(element: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(element);
	});
	return host;
}

describe("arch-aware Ubuntu 24.04.5 LTS runtime mirrors", () => {
	it("builds real working Ubuntu 24.04.5 LTS mirrors for both aarch64 and x86_64", () => {
		const arm = buildBuiltinRuntimeMirrors("aarch64");
		const x64 = buildBuiltinRuntimeMirrors("x86_64");

		expect(arm.map(m => m.id)).toEqual(["tuna", "aliyun", "huawei", "ubuntu-cdn"]);
		expect(x64.map(m => m.id)).toEqual(["tuna", "aliyun", "huawei", "ubuntu-cdn"]);

		for (const mirror of arm) {
			expect(mirror.url).toContain("/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-arm64.tar.gz");
		}
		for (const mirror of x64) {
			expect(mirror.url).toContain("/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-amd64.tar.gz");
		}
		expect(arm.find(m => m.id === "ubuntu-cdn")?.region).toBe("global");
		expect(arm.find(m => m.id === "ubuntu-cdn")?.url).toBe(
			"https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-arm64.tar.gz",
		);
		expect(x64.find(m => m.id === "tuna")?.url).toBe(
			"https://mirrors.tuna.tsinghua.edu.cn/ubuntu-cdimage/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-amd64.tar.gz",
		);

		// Backward-compatible constants remain intact.
		expect(DEFAULT_RUNTIME_MANIFEST.arch).toBe("aarch64");
		expect(BUILTIN_RUNTIME_MIRRORS.some(m => m.id === "github-releases")).toBe(true);
	});

	it("uses arch-matched mirrors in resolveRuntimeMirrors when no custom manifest overrides", () => {
		const resolvedX64 = resolveRuntimeMirrors({ arch: "x86_64", mode: "global" });
		expect(resolvedX64[0]?.id).toBe("ubuntu-cdn");
		expect(resolvedX64[0]?.url).toContain("ubuntu-base-24.04.5-base-amd64.tar.gz");

		const resolvedChina = resolveRuntimeMirrors({ arch: "x86_64", mode: "china" });
		expect(resolvedChina[0]?.id).toBe("tuna");
		expect(resolvedChina[0]?.url).toContain("ubuntu-base-24.04.5-base-amd64.tar.gz");

		// Explicit manifest still wins over arch fallback.
		const overridden = resolveRuntimeMirrors({ arch: "x86_64", manifest: DEFAULT_RUNTIME_MANIFEST });
		expect(overridden[0]?.id).toBe("github-releases");
	});
});

describe("Android PRoot lifecycle bridge graceful fallback & native wiring", () => {
	it("gracefully no-ops on non-Android/web environments without Capacitor.Plugins.LocalRuntime", async () => {
		const env = await getLocalRuntimeEnvironment();
		expect(env.nativeBridge).toBe(false);
		expect(env.prootBundled).toBe(false);
		expect(env.rootfsExtracted).toBe(false);
		expect(env.running).toBe(false);

		const started = await startOnDemandLocalRuntime({ port: 3113 });
		expect(started.ok).toBe(false);
		expect(started.running).toBe(false);

		const stopped = await stopOnDemandLocalRuntime();
		expect(stopped.ok).toBe(false);
		expect(stopped.stopped).toBe(false);

		expect(await getLocalRuntimeLogs(20)).toEqual([]);

		const execRes = await execInLocalRuntime("uname -a");
		expect(execRes.ok).toBe(false);
		expect(execRes.output).toBe("");

		const unsub = subscribeLocalRuntimeEvents({
			onLog: () => {},
			onStateChanged: () => {},
		});
		expect(() => unsub()).not.toThrow();
	});

	it("passes detected device arch into mirror resolution and bridges start/stop/exec/events", async () => {
		let running = false;
		let receivedUrls: Array<{ id: string; url: string }> = [];
		const listeners = new Map<string, (ev: unknown) => void>();

		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				LocalRuntime: {
					getEnvironment: async () => ({
						apiLevel: 35,
						avfSupported: true,
						arch: "x86_64",
						prootBundled: true,
						rootfsExtracted: false,
						alpineRelease: "3.21.3",
						installed: false,
						installedBytes: 0,
						running,
						pid: running ? 4242 : null,
						port: running ? 3113 : null,
						workspaceDir: "/data/user/0/com.musepi.mobile/files/workspace",
					}),
					probeMirrors: async () => ({ results: [] }),
					downloadAndInstall: async ({ urls }: { urls: Array<{ id: string; url: string }> }) => {
						receivedUrls = urls;
						listeners.get("runtimeDownloadProgress")?.({
							stage: "extracting",
							bytesReceived: 3_500_000,
							totalBytes: 3_500_000,
							mirrorId: "tuna",
						} satisfies RuntimeDownloadProgress);
						return {
							installed: true,
							rootfsExtracted: true,
							alpineRelease: "3.21.3",
							mirrorId: "tuna",
							installedBytes: 12_000_000,
						};
					},
					removeRuntime: async () => ({ removed: true, freedBytes: 12_000_000 }),
					cancelDownload: async () => ({ cancelled: true }),
					startRuntime: async (opts?: { port?: number }) => {
						running = true;
						const payload = { running: true, pid: 4242, port: opts?.port ?? 3113 };
						listeners.get("runtimeStateChanged")?.(payload);
						return payload;
					},
					stopRuntime: async () => {
						running = false;
						listeners.get("runtimeStateChanged")?.({ running: false, pid: null, port: 3113 });
						return { stopped: true, running: false };
					},
					getRuntimeLogs: async () => ({ lines: ["Alpine 3.21.3 started", "listening on 127.0.0.1:3113"] }),
					execCommand: async ({ command }: { command: string }) => ({
						exitCode: 0,
						stdout: `ok: ${command}\n3.21.3`,
					}),
					addListener: async (name: string, cb: (ev: unknown) => void) => {
						listeners.set(name, cb);
						return { remove: async () => void listeners.delete(name) };
					},
				},
			},
		};

		const stages: string[] = [];
		const installed = await installOnDemandLocalRuntime({ onProgress: ev => stages.push(ev.stage) });
		expect(installed.ok).toBe(true);
		expect(receivedUrls.length).toBe(4);
		expect(receivedUrls[0]?.url).toContain("ubuntu-base-24.04.5-base-amd64.tar.gz");
		expect(stages).toContain("extracting");
		if (installed.ok) {
			expect(installed.environment.rootfsExtracted).toBe(true);
			expect(installed.environment.alpineRelease).toBe("3.21.3");
		}

		const logEvents: LocalRuntimeLogEvent[] = [];
		const stateEvents: LocalRuntimeStateEvent[] = [];
		const unsub = subscribeLocalRuntimeEvents({
			onLog: ev => logEvents.push(ev),
			onStateChanged: ev => stateEvents.push(ev),
		});
		await Bun.sleep(0);

		const startRes = await startOnDemandLocalRuntime({ port: 3113, mirrorId: "tuna" });
		expect(startRes).toEqual({ ok: true, running: true, pid: 4242, port: 3113 });

		listeners.get("runtimeLog")?.({ line: "hello proot", stream: "stdout" });
		expect(logEvents).toEqual([{ line: "hello proot", stream: "stdout" }]);
		expect(stateEvents[0]?.running).toBe(true);

		expect(await getLocalRuntimeLogs(50)).toEqual(["Alpine 3.21.3 started", "listening on 127.0.0.1:3113"]);

		const execRes = await execInLocalRuntime("uname -a && cat /etc/alpine-release && id");
		expect(execRes.ok).toBe(true);
		expect(execRes.output).toContain("3.21.3");

		const stopRes = await stopOnDemandLocalRuntime();
		expect(stopRes).toEqual({ ok: true, stopped: true });
		unsub();
	});
});

describe("LocalRuntimePanel Android PRoot integrated UI", () => {
	it("shows built-in PRoot badge, one-click Start/Stop, self-check output, live logs, and hides no-proot fallback", async () => {
		setLocale("zh-CN");
		let running = false;
		let probeCalls = 0;
		const executedCommands: string[] = [];

		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				LocalRuntime: {
					getEnvironment: async () => ({
						apiLevel: 35,
						avfSupported: true,
						arch: "aarch64",
						prootBundled: true,
						rootfsExtracted: true,
						alpineRelease: "3.21.3",
						installed: true,
						installedBytes: 18_500_000,
						mirrorId: "tuna",
						running,
						pid: running ? 8888 : null,
						port: 3113,
					}),
					probeMirrors: async () => ({ results: [] }),
					downloadAndInstall: async () => ({ installed: true }),
					removeRuntime: async () => ({ removed: true, freedBytes: 18_500_000 }),
					cancelDownload: async () => ({ cancelled: true }),
					startRuntime: async () => {
						running = true;
						return { running: true, pid: 8888, port: 3113 };
					},
					stopRuntime: async () => {
						running = false;
						return { stopped: true, running: false };
					},
					getRuntimeLogs: async () => ({
						lines: running ? ["Alpine 3.21.3 (aarch64) PRoot container started"] : [],
					}),
					execCommand: async ({ command }: { command: string }) => {
						executedCommands.push(command);
						return {
							exitCode: 0,
							stdout: "Linux localhost 6.1 aarch64 Linux\n3.21.3\nuid=0(root) gid=0(root)",
						};
					},
				},
			},
		};

		const fakeLoopback: LocalRuntimeFetch = async () => {
			probeCalls += 1;
			if (running) {
				return new Response(JSON.stringify({ ok: true, service: "musepi-proot-runtime" }), { status: 200 });
			}
			throw new TypeError("ECONNREFUSED");
		};

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				ports: [3113],
				fetchImpl: fakeLoopback,
				autoProbeMirrors: false,
			}),
		);
		await act(async () => {
			await Bun.sleep(20);
		});

		expect(host.querySelector('[data-proot-bundled="true"]')?.textContent ?? "").toContain(
			"内置 PRoot 引擎已就绪 (arm64-v8a)",
		);
		expect(host.querySelector('[data-proot-status="stopped"]')?.textContent ?? "").toContain("PRoot 已就绪 · 未启动");
		expect(host.textContent ?? "").not.toContain("暂未内置 proot 进程拉起器");

		const startBtn = host.querySelector<HTMLButtonElement>('[data-proot-toggle="true"]');
		expect(startBtn?.textContent ?? "").toContain("一键启动 Linux 运行环境");

		const probesBeforeStart = probeCalls;
		await act(async () => {
			startBtn?.click();
			await Bun.sleep(30);
		});

		expect(probeCalls).toBeGreaterThan(probesBeforeStart);
		expect(host.querySelector('[data-proot-status="daemon-online"]')?.textContent ?? "").toContain(
			"MusePi 守护进程在线",
		);
		expect(host.querySelector('[data-proot-toggle="true"]')?.textContent ?? "").toContain("停止运行环境");
		expect(host.querySelector('[data-proot-logs="true"]')?.textContent ?? "").toContain(
			"Alpine 3.21.3 (aarch64) PRoot container started",
		);

		const checkBtn = host.querySelector<HTMLButtonElement>('[data-proot-self-check="true"]');
		await act(async () => {
			checkBtn?.click();
			await Bun.sleep(20);
		});
		expect(executedCommands).toEqual([
			'uname -a && (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || cat /etc/alpine-release 2>/dev/null) && id',
		]);
		expect(host.querySelector('[data-proot-logs="true"]')?.textContent ?? "").toContain("uid=0(root)");

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-proot-toggle="true"]')?.click();
			await Bun.sleep(20);
		});
		expect(host.querySelector('[data-proot-status="stopped"]')?.textContent ?? "").toContain("PRoot 已就绪 · 未启动");
	});
});
