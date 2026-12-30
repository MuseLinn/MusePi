import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LocalRuntimePanel } from "../src/components/shell/LocalRuntimePanel";
import { MobileSettings } from "../src/components/shell/MobileSettings";
import { setLocale } from "../src/i18n/index.js";
import {
	DEFAULT_LOCAL_RUNTIME_PORTS,
	detectHostPlatformHints,
	formatRuntimeBytes,
	getLocalRuntimeEnvironment,
	installOnDemandLocalRuntime,
	isLocalRuntimeLink,
	LOCAL_RUNTIME_PORT_STORAGE_KEY,
	type LocalRuntimeFetch,
	parseLocalRuntimePort,
	probeLocalLinuxDaemon,
	probeLocalRuntimeMirrors,
	readSavedLocalRuntimePort,
	removeOnDemandLocalRuntime,
	resolveLocalRuntimePorts,
	type RuntimeDownloadProgress,
	writeSavedLocalRuntimePort,
} from "../src/lib/local-runtime";
import { setFieldValue } from "./input-driver";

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
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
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

describe("local-runtime port persistence and parsing", () => {
	it("validates TCP port boundaries and rejects malformed inputs", () => {
		expect(parseLocalRuntimePort("3113")).toBe(3113);
		expect(parseLocalRuntimePort(" 8399 ")).toBe(8399);
		expect(parseLocalRuntimePort(1)).toBe(1);
		expect(parseLocalRuntimePort(65535)).toBe(65535);
		expect(parseLocalRuntimePort("0")).toBeNull();
		expect(parseLocalRuntimePort("65536")).toBeNull();
		expect(parseLocalRuntimePort("3113abc")).toBeNull();
		expect(parseLocalRuntimePort("-1")).toBeNull();
		expect(parseLocalRuntimePort("")).toBeNull();
	});

	it("persists a custom port in localStorage and prioritizes it ahead of defaults", () => {
		expect(readSavedLocalRuntimePort()).toBeNull();
		expect(resolveLocalRuntimePorts()).toEqual([...DEFAULT_LOCAL_RUNTIME_PORTS]);

		writeSavedLocalRuntimePort(4242);
		expect(localStorage.getItem(LOCAL_RUNTIME_PORT_STORAGE_KEY)).toBe("4242");
		expect(readSavedLocalRuntimePort()).toBe(4242);
		expect(resolveLocalRuntimePorts()).toEqual([4242, 3113, 8301, 8399]);

		// Saving an already-default port deduplicates cleanly.
		writeSavedLocalRuntimePort(8301);
		expect(resolveLocalRuntimePorts()).toEqual([8301, 3113, 8399]);

		writeSavedLocalRuntimePort(null);
		expect(readSavedLocalRuntimePort()).toBeNull();
		expect(resolveLocalRuntimePorts()).toEqual([...DEFAULT_LOCAL_RUNTIME_PORTS]);
	});

	it("matches active loopback links against a detected port", () => {
		expect(isLocalRuntimeLink("http://127.0.0.1:3113", 3113)).toBe(true);
		expect(isLocalRuntimeLink("ws://localhost:3113/ws", 3113)).toBe(true);
		expect(isLocalRuntimeLink("http://127.0.0.1:8301", 3113)).toBe(false);
		expect(isLocalRuntimeLink("https://example.com:3113", 3113)).toBe(false);
		expect(isLocalRuntimeLink("not-a-url", 3113)).toBe(false);
	});
});

describe("probeLocalLinuxDaemon", () => {
	it("returns running state, zero-config URL, and metadata when /health responds 200", async () => {
		const seenUrls: string[] = [];
		const fakeFetch: LocalRuntimeFetch = async (input: string | URL | Request): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			seenUrls.push(url);
			if (url === "http://127.0.0.1:8301/health") {
				return new Response(
					JSON.stringify({ ok: true, service: "musepi-local", version: "0.9.0", wsPath: "/ws" }),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			throw new TypeError("ECONNREFUSED");
		};

		const result = await probeLocalLinuxDaemon({
			ports: [3113, 8301, 8399],
			timeoutMs: 500,
			fetchImpl: fakeFetch,
		});

		expect(result.status).toBe("running");
		expect(result.port).toBe(8301);
		expect(result.url).toBe("http://127.0.0.1:8301");
		expect(result.wsUrl).toBe("ws://127.0.0.1:8301/ws");
		expect(result.healthPath).toBe("/health");
		expect(result.service).toBe("musepi-local");
		expect(result.version).toBe("0.9.0");
		expect(typeof result.latencyMs).toBe("number");
		// Dead port 3113 skipped secondary paths; stopped as soon as 8301 succeeded.
		expect(seenUrls).toEqual(["http://127.0.0.1:3113/health", "http://127.0.0.1:8301/health"]);
	});

	it("falls through to MusePi daemon health routes when a port answers HTTP 404 on /health", async () => {
		const seenUrls: string[] = [];
		const fakeFetch: LocalRuntimeFetch = async (input: string | URL | Request): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			seenUrls.push(url);
			if (url === "http://127.0.0.1:3113/health") {
				return new Response("not found", { status: 404 });
			}
			if (url === "http://127.0.0.1:3113/api/v1/health") {
				return new Response(JSON.stringify({ ok: true, service: "musepi-webhook" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			throw new TypeError("unexpected");
		};

		const result = await probeLocalLinuxDaemon({ ports: [3113], fetchImpl: fakeFetch });
		expect(result.status).toBe("running");
		expect(result.port).toBe(3113);
		expect(result.healthPath).toBe("/api/v1/health");
		expect(result.service).toBe("musepi-webhook");
		expect(seenUrls).toEqual(["http://127.0.0.1:3113/health", "http://127.0.0.1:3113/api/v1/health"]);
	});

	it("returns unreachable when every candidate port refuses connection", async () => {
		const fakeFetch: LocalRuntimeFetch = async (): Promise<Response> => {
			throw new TypeError("Failed to fetch");
		};

		const result = await probeLocalLinuxDaemon({
			ports: [3113, 8301],
			fetchImpl: fakeFetch,
		});

		expect(result.status).toBe("unreachable");
		expect(result.port).toBeNull();
		expect(result.url).toBeNull();
		expect(result.latencyMs).toBeNull();
		expect(result.attempts.length).toBe(2);
		expect(result.attempts.every(attempt => attempt.ok === false)).toBe(true);
	});

	it("aborts stalled loopback requests when timeoutMs elapses", async () => {
		const fakeFetch: LocalRuntimeFetch = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("Aborted", "AbortError"));
				});
			});
		};

		const result = await probeLocalLinuxDaemon({
			ports: [3113],
			timeoutMs: 60,
			fetchImpl: fakeFetch,
		});

		expect(result.status).toBe("unreachable");
		expect(result.attempts.length).toBe(1);
		expect(result.attempts[0]?.error).toBe("timeout");
	});
});

describe("detectHostPlatformHints", () => {
	it("returns HarmonyOS Alpine-first hints when harmonyNative bridge is present", () => {
		(window as unknown as { harmonyNative?: unknown }).harmonyNative = {
			getSystemBars: () => "{}",
		};
		const hints = detectHostPlatformHints({ port: 3113 });
		expect(hints.platform).toBe("harmony");
		expect(hints.environmentSummaryKey).toBe("settings.localLinux.envHarmony");
		expect(hints.commands[0]?.id).toBe("alpine");
		expect(hints.commands[0]?.command).toContain("--port 3113");
	});

	it("returns Android Debian-first hints when Capacitor native shell is present", () => {
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
		};
		const hints = detectHostPlatformHints({ port: 8399 });
		expect(hints.platform).toBe("android");
		expect(hints.environmentSummaryKey).toBe("settings.localLinux.envAndroid");
		expect(hints.commands[0]?.id).toBe("debian");
		expect(hints.commands[0]?.command).toContain("--port 8399");
	});
});

describe("LocalRuntimePanel UI", () => {
	it("displays detected port and triggers zero-config local connect", async () => {
		const connected: Array<{ link: string; name: string }> = [];
		const fakeFetch: LocalRuntimeFetch = async (input: string | URL | Request): Promise<Response> => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "http://127.0.0.1:3113/health") {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			throw new TypeError("offline");
		};

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				ports: [3113],
				fetchImpl: fakeFetch,
				onConnect: (link, name) => connected.push({ link, name }),
			}),
		);

		expect(host.textContent ?? "").toContain("Running · 127.0.0.1:3113");

		const connectBtn = [...host.querySelectorAll("button")].find(btn => btn.textContent?.trim() === "Connect");
		expect(connectBtn !== undefined).toBe(true);
		expect(connectBtn?.disabled).toBe(false);

		await act(async () => {
			connectBtn?.click();
		});
		expect(connected).toEqual([{ link: "http://127.0.0.1:3113", name: "Local Linux Runtime" }]);
	});

	it("keeps connect disabled when offline, validates and saves custom port, and switches bootstrap distros", async () => {
		const probedPorts: number[] = [];
		const fakeFetch: LocalRuntimeFetch = async (input: string | URL | Request): Promise<Response> => {
			const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
			probedPorts.push(Number(url.port));
			throw new TypeError("ECONNREFUSED");
		};

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				fetchImpl: fakeFetch,
				onConnect: () => {},
			}),
		);

		expect(host.textContent ?? "").toContain("No local daemon detected on loopback");
		const connectBtn = [...host.querySelectorAll("button")].find(btn => btn.textContent?.trim() === "Connect");
		expect(connectBtn?.disabled).toBe(true);

		const input = host.querySelector<HTMLInputElement>("input.lr-port-input");
		expect(input !== null).toBe(true);
		const saveBtn = host.querySelector<HTMLButtonElement>('form.lr-port-form button[type="submit"]');
		expect(saveBtn !== null).toBe(true);

		// Invalid port produces an alert message and does not persist.
		await act(async () => {
			if (input) setFieldValue(input, "99999");
		});
		await act(async () => {
			saveBtn?.click();
		});
		expect(host.querySelector('[role="alert"]')?.textContent ?? "").toContain("valid port");
		expect(readSavedLocalRuntimePort()).toBeNull();

		// Valid port persists and re-probes with that port first.
		probedPorts.length = 0;
		await act(async () => {
			if (input) setFieldValue(input, "4444");
		});
		await act(async () => {
			saveBtn?.click();
		});
		expect(readSavedLocalRuntimePort()).toBe(4444);
		expect(probedPorts[0]).toBe(4444);

		// Switch bootstrap distro from Alpine to Debian / Ubuntu.
		expect(host.querySelector(".lr-cmd-code")?.textContent ?? "").toContain("apk add");
		const debianBtn = [...host.querySelectorAll("button")].find(btn => btn.textContent?.includes("Debian"));
		expect(debianBtn !== undefined).toBe(true);
		await act(async () => {
			debianBtn?.click();
		});
		expect(host.querySelector(".lr-cmd-code")?.textContent ?? "").not.toContain("apk add");
		expect(host.querySelector(".lr-cmd-code")?.textContent ?? "").toContain("--port 4444");

		// Copy command writes to clipboard and shows copied feedback.
		let copiedText = "";
		(window as unknown as { harmonyNative?: { setClipboard: (t: string) => Promise<boolean> } }).harmonyNative = {
			setClipboard: async (text: string) => {
				copiedText = text;
				return true;
			},
		};
		const copyBtn = [...host.querySelectorAll("button")].find(btn => btn.textContent?.trim() === "Copy");
		expect(copyBtn !== undefined).toBe(true);
		await act(async () => {
			copyBtn?.click();
		});
		expect(copiedText).toContain("--port 4444");
		expect(copyBtn?.textContent ?? "").toContain("Copied");
	});
});

describe("MobileSettings 2-column tablet/PC split vs phone navigation", () => {
	it("renders 2-column Master-Detail at >= 720px and switches right detail pane in-place", async () => {
		globalThis.fetch = Object.assign(
			async (): Promise<Response> => {
				throw new TypeError("offline");
			},
			{ preconnect: originalFetch.preconnect },
		);
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });

		const host = await mountNode(createElement(MobileSettings, {}));
		const rootEl = host.querySelector(".sh-mobile-settings");
		expect(rootEl?.getAttribute("data-layout")).toBe("split");

		// Default active detail pane is Local Linux Runtime.
		const detail = host.querySelector(".ms-settings-detail");
		expect(detail !== null).toBe(true);
		expect(detail?.getAttribute("data-detail-page")).toBe("local-linux");
		expect(detail?.textContent ?? "").toContain("Local Linux Runtime");

		// Left master row for Code Workbench is marked active.
		const activeRow = host.querySelector('[aria-current="page"]');
		expect(activeRow?.textContent ?? "").toContain("Code Workbench");

		// Clicking About swaps the right detail pane without hiding the left master column.
		const aboutRow = [...host.querySelectorAll("button")].find(node => node.textContent?.includes("About"));
		expect(aboutRow !== undefined).toBe(true);
		await act(async () => {
			aboutRow?.click();
		});

		expect(host.querySelector(".ms-settings-detail")?.getAttribute("data-detail-page")).toBe("about");
		expect(host.querySelector(".ms-settings-master") !== null).toBe(true);
		expect(host.querySelector('[aria-current="page"]')?.textContent ?? "").toContain("About");
	});

	it("preserves single-column hub and pushed < Back sub-page on portrait phones (< 720px)", async () => {
		globalThis.fetch = Object.assign(
			async (): Promise<Response> => {
				throw new TypeError("offline");
			},
			{ preconnect: originalFetch.preconnect },
		);
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });

		const host = await mountNode(createElement(MobileSettings, {}));
		expect(host.querySelector(".sh-mobile-settings")?.getAttribute("data-layout")).toBe("single");
		expect(host.querySelectorAll(".ms-settings-detail").length).toBe(0);

		const workbenchRow = [...host.querySelectorAll("button")].find(node =>
			node.textContent?.includes("Code Workbench"),
		);
		expect(workbenchRow !== undefined).toBe(true);
		await act(async () => {
			workbenchRow?.click();
		});

		expect(host.querySelector(".sh-settings-subpage") !== null).toBe(true);
		expect(host.querySelector(".sh-settings-subpage-back") !== null).toBe(true);
		expect(host.textContent ?? "").toContain("Local Linux Runtime");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".sh-settings-subpage-back")?.click();
		});
		expect(host.querySelector(".sh-mobile-settings") !== null).toBe(true);
	});
});

describe("On-Demand Local Runtime Android bridge & UI", () => {
	it("bridges Capacitor.Plugins.LocalRuntime for environment, native mirror probe, install progress, and remove", async () => {
		let installed = false;
		let progressListener: ((ev: RuntimeDownloadProgress) => void) | null = null;
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				LocalRuntime: {
					getEnvironment: async () => ({
						apiLevel: 35,
						avfSupported: true,
						installed,
						installedBytes: installed ? 89_128_960 : 0,
						version: installed ? "0.9.0" : null,
						mirrorId: installed ? "tuna" : null,
						mirrorUrl: installed ? "https://mirrors.tuna.tsinghua.edu.cn/alpine.tar.gz" : null,
						fileName: "musepi-alpine-aarch64-v0.9.0.tar.gz",
						downloading: false,
					}),
					probeMirrors: async ({ urls }: { urls: Array<{ id: string; url: string }> }) => ({
						results: urls.map((u, idx) => ({
							id: u.id,
							url: u.url,
							ok: true,
							latencyMs: u.id === "tuna" ? 24 : 120 + idx * 10,
							statusCode: 200,
						})),
					}),
					addListener: async (_name: string, cb: (ev: RuntimeDownloadProgress) => void) => {
						progressListener = cb;
						return {
							remove: async () => {
								progressListener = null;
							},
						};
					},
					downloadAndInstall: async () => {
						progressListener?.({
							stage: "downloading",
							bytesReceived: 40_000_000,
							totalBytes: 89_128_960,
							mirrorId: "tuna",
						});
						progressListener?.({
							stage: "verifying",
							bytesReceived: 89_128_960,
							totalBytes: 89_128_960,
							mirrorId: "tuna",
						});
						installed = true;
						progressListener?.({
							stage: "ready",
							bytesReceived: 89_128_960,
							totalBytes: 89_128_960,
							mirrorId: "tuna",
						});
						return {
							installed: true,
							installedBytes: 89_128_960,
							version: "0.9.0",
							mirrorId: "tuna",
							fileName: "musepi-alpine-aarch64-v0.9.0.tar.gz",
						};
					},
					removeRuntime: async () => {
						installed = false;
						return { removed: true, freedBytes: 89_128_960 };
					},
					cancelDownload: async () => ({ cancelled: true }),
				},
			},
		};

		const initialEnv = await getLocalRuntimeEnvironment();
		expect(initialEnv.nativeBridge).toBe(true);
		expect(initialEnv.apiLevel).toBe(35);
		expect(initialEnv.avfSupported).toBe(true);
		expect(initialEnv.installed).toBe(false);

		const race = await probeLocalRuntimeMirrors();
		expect(race.recommended?.mirror.id).toBe("tuna");
		expect(race.recommended?.latencyMs).toBe(24);

		const seenStages: string[] = [];
		const outcome = await installOnDemandLocalRuntime({
			mirrors: race.fallbackChain,
			onProgress: ev => seenStages.push(ev.stage),
		});
		expect(outcome.ok).toBe(true);
		expect(seenStages).toEqual(["downloading", "verifying", "ready"]);
		if (outcome.ok) {
			expect(outcome.environment.installed).toBe(true);
			expect(outcome.environment.mirrorId).toBe("tuna");
		}

		const removed = await removeOnDemandLocalRuntime();
		expect(removed.removed).toBe(true);
		expect(removed.freedBytes).toBe(89_128_960);
		expect(formatRuntimeBytes(89_128_960)).toBe("85.0 MB");
	});

	it("renders mirror race badge, expandable mirror selector, 1-click download, and uninstall in LocalRuntimePanel", async () => {
		setLocale("zh-CN");
		const offlineLoopback: LocalRuntimeFetch = async () => {
			throw new TypeError("ECONNREFUSED");
		};
		const bundleBytes = new TextEncoder().encode("alpine-rootfs-mock-stream-bytes");
		const fakeMirrorFetch: LocalRuntimeFetch = async (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if ((init?.method ?? "GET") === "HEAD") {
				if (url.includes("tuna.tsinghua.edu.cn")) {
					return new Response(null, { status: 200 });
				}
				await Bun.sleep(25);
				return new Response(null, { status: 200 });
			}
			return new Response(bundleBytes, {
				status: 200,
				headers: { "content-length": String(bundleBytes.byteLength) },
			});
		};

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				ports: [3113],
				fetchImpl: offlineLoopback,
				mirrorFetchImpl: fakeMirrorFetch,
				autoProbeMirrors: true,
			}),
		);
		await act(async () => {
			await Bun.sleep(40);
		});

		expect(host.textContent ?? "").toContain("按需部署本机运行环境");
		expect(host.textContent ?? "").toContain("自动优选 · 清华镜像");

		// Expand mirror selector and verify Global / China / Custom options exist.
		const toggleBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("切换镜像源"));
		expect(toggleBtn).toBeDefined();
		await act(async () => {
			toggleBtn?.click();
		});
		expect(host.querySelector("[data-mirror-drawer]")).not.toBeNull();
		expect(host.textContent ?? "").toContain("阿里云镜像");

		// Trigger 1-click download and verify installed state + uninstall flow.
		const downloadBtn = host.querySelector<HTMLButtonElement>(".lr-deploy-btn");
		expect(downloadBtn).not.toBeNull();
		expect(downloadBtn?.textContent ?? "").toContain("一键下载并配置 (~85 MB)");
		await act(async () => {
			downloadBtn?.click();
			await Bun.sleep(20);
		});

		expect(host.querySelector('[data-runtime-installed="true"]')).not.toBeNull();
		expect(host.textContent ?? "").toContain("Linux rootfs 已下载并校验 SHA-256");

		const uninstallBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("卸载并重置"));
		expect(uninstallBtn).toBeDefined();
		await act(async () => {
			uninstallBtn?.click();
			await Bun.sleep(10);
		});
		expect(host.querySelector('[data-runtime-installed="true"]')).toBeNull();
		expect(host.textContent ?? "").toContain("已卸载本机运行环境");
	});
});
