import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Banners, isRevokedReason, RECOVERY_GRACE_MS } from "../src/components/shell/Banners";
import {
	ConnectScreen,
	formatActionableConnectError,
	isSubnetMismatch,
	linkFromScannedCode,
} from "../src/components/shell/ConnectScreen";
import { DevicesSheet, hasHostFingerprintChanged, truthfulHostStatus } from "../src/components/shell/DevicesSheet";
import { LocalRuntimePanel } from "../src/components/shell/LocalRuntimePanel";
import { MOBILE_ONBOARDING_DONE_KEY } from "../src/components/shell/MobileOnboarding";
import { setLocale } from "../src/i18n/index.js";
import type { ConnectionPhase } from "../src/lib/client";
import { encodePairLink } from "../src/lib/connection/pair-link";
import type { HostClient } from "../src/lib/host-client";
import {
	hostIdForLink,
	hostOf,
	loadHosts,
	loadResolvedHosts,
	parseDirectHostAddress,
	rememberHost,
} from "../src/lib/hosts";
import * as localRuntime from "../src/lib/local-runtime";
import { onNativeConnectIntent } from "../src/lib/shell-bridge";
import { bindHostClientOnReady } from "../src/lib/use-connection";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { formatConnectTarget, isHandshakeReadyPhase } = await import("../src/app");

let mountedRoot: Root | null = null;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	vi.restoreAllMocks();
});

async function mountNode(element: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(element);
		await Bun.sleep(10);
	});
	return host;
}

class FakeHostClient {
	#phase: ConnectionPhase = "connecting";
	#listeners = new Set<() => void>();

	constructor(initialPhase: ConnectionPhase = "connecting") {
		this.#phase = initialPhase;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	getSnapshot(): { phase: ConnectionPhase } {
		return { phase: this.#phase };
	}

	listenerCount(): number {
		return this.#listeners.size;
	}

	emit(nextPhase: ConnectionPhase): void {
		this.#phase = nextPhase;
		for (const listener of [...this.#listeners]) listener();
	}
}

describe("linkFromScannedCode Desktop QR format coverage", () => {
	it("accepts collab relay web links and direct ws/wss/http/https links", () => {
		const webLink = "https://relay.example.com/#wss://relay.example.com/r/room-1234567890.abcdef";
		expect(linkFromScannedCode(webLink)).toBe(webLink);
		const lanWs = "ws://192.168.1.20:8300/r/room-1234567890.abcdef";
		expect(linkFromScannedCode(lanWs)).toBe(lanWs);
		const directHost = "musepi-host://192.168.1.20:8300/ws?token=tok123";
		expect(linkFromScannedCode(directHost)).toBe(directHost);
	});

	it("unwraps Desktop musepi://pair links with and without tokens", () => {
		const pairUri = encodePairLink({
			name: "desk-pc",
			url: "ws://192.168.1.20:8300",
			candidates: ["wss://tunnel.example.com"],
			token: "secret-abc",
		});
		const parsed = linkFromScannedCode(pairUri);
		expect(parsed).toBe("ws://192.168.1.20:8300/?token=secret-abc");

		const noToken = encodePairLink({ name: "desk-pc", url: "ws://192.168.1.20:8300" });
		expect(linkFromScannedCode(noToken)).toBe("ws://192.168.1.20:8300");

		const musepiHostPair = "musepi://pair?v=1&n=desk&u=musepi-host%3A%2F%2F192.168.1.20%3A8300&t=xyz";
		expect(linkFromScannedCode(musepiHostPair)).toBe("musepi-host://192.168.1.20:8300?token=xyz");
	});

	it("unwraps musepi://connect deep links including musepi-host:// and scheme-less room links", () => {
		expect(linkFromScannedCode("musepi://connect?link=wss%3A%2F%2Fhost.example%2Fr%2Froom-1234567890")).toBe(
			"wss://host.example/r/room-1234567890",
		);
		expect(linkFromScannedCode("musepi://connect?url=musepi-host%3A%2F%2F10.0.0.5%3A8300%3Ftoken%3Dt1")).toBe(
			"musepi-host://10.0.0.5:8300?token=t1",
		);
		expect(linkFromScannedCode("192.168.1.20:8301/r/room-1234567890.key")).toBe(
			"192.168.1.20:8301/r/room-1234567890.key",
		);
	});

	it("rejects non-MusePi QR payloads", () => {
		expect(linkFromScannedCode("")).toBeNull();
		expect(linkFromScannedCode("WIFI:S:HomeNet;T:WPA;P:12345678;;")).toBeNull();
		expect(linkFromScannedCode("6901234567890")).toBeNull();
		expect(linkFromScannedCode("mailto:user@example.com")).toBeNull();
		expect(linkFromScannedCode("musepi://unknown?link=https://example.com")).toBeNull();
		expect(linkFromScannedCode("musepi://pair?v=1&n=broken")).toBeNull();
	});
});

describe("bindHostClientOnReady direct HostClient persistence", () => {
	it("persists once on first live or workspace snapshot and unsubscribes", () => {
		const fake = new FakeHostClient("connecting");
		const remember = vi.fn(async () => null);
		const generation = 3;

		bindHostClientOnReady(
			fake as unknown as HostClient,
			3,
			() => generation,
			"musepi-host://192.168.1.9:8300?token=abc",
			"MatePad",
			remember,
		);

		expect(remember).not.toHaveBeenCalled();
		expect(fake.listenerCount()).toBe(1);

		fake.emit("reconnecting");
		expect(remember).not.toHaveBeenCalled();
		expect(fake.listenerCount()).toBe(1);

		fake.emit("live");
		expect(remember).toHaveBeenCalledTimes(1);
		expect(remember).toHaveBeenCalledWith("musepi-host://192.168.1.9:8300?token=abc", "MatePad");
		expect(fake.listenerCount()).toBe(0);

		fake.emit("workspace");
		expect(remember).toHaveBeenCalledTimes(1);
	});

	it("ignores stale generations and unsubscribes on ended without persisting", () => {
		const stale = new FakeHostClient("connecting");
		const rememberStale = vi.fn(async () => null);
		let currentGen = 1;

		bindHostClientOnReady(
			stale as unknown as HostClient,
			1,
			() => currentGen,
			"ws://192.168.1.9:8300/ws",
			"MatePad",
			rememberStale,
		);
		currentGen = 2;
		stale.emit("workspace");
		expect(rememberStale).not.toHaveBeenCalled();
		expect(stale.listenerCount()).toBe(0);

		const ended = new FakeHostClient("connecting");
		const rememberEnded = vi.fn(async () => null);
		bindHostClientOnReady(
			ended as unknown as HostClient,
			2,
			() => 2,
			"ws://192.168.1.9:8300/ws",
			"MatePad",
			rememberEnded,
		);
		ended.emit("ended");
		expect(rememberEnded).not.toHaveBeenCalled();
		expect(ended.listenerCount()).toBe(0);
	});

	it("persists immediately if HostClient is already in workspace phase", () => {
		const ready = new FakeHostClient("workspace");
		const remember = vi.fn(async () => null);
		bindHostClientOnReady(ready as unknown as HostClient, 5, () => 5, "ws://10.0.0.4:8300/ws", "Phone", remember);
		expect(remember).toHaveBeenCalledTimes(1);
		expect(ready.listenerCount()).toBe(0);
	});

	it("wires both HostClient and PeerClient persistence in use-connection.ts", () => {
		const src = fs.readFileSync(path.resolve(import.meta.dir, "../src/lib/use-connection.ts"), "utf8");
		expect(src).toMatch(
			/bindHostClientOnReady\(\s*next,\s*generation,\s*\(\) => generationRef\.current,\s*link,\s*name,\s*async \(savedLink, savedName\) => \{[\s\S]*?return rememberHost\(savedLink, savedName\);/,
		);
		expect(src).toContain("next.onWelcome = (): void =>");
		expect(src).toContain("void rememberHost(link, name, undefined,");
	});

	it("persists and resolves direct ws:// and musepi-host:// hosts without leaking tokens into localStorage", async () => {
		const wsLink = "ws://192.168.1.10:8300/ws?token=secret-lan-token";
		const wsRotated = "ws://192.168.1.10:8300/ws?token=rotated-token";
		expect(parseDirectHostAddress(wsLink)).toBe("ws://192.168.1.10:8300/ws");
		expect(hostIdForLink(wsLink)).toBe(hostIdForLink(wsRotated));
		expect(hostOf(wsLink)).toBe("192.168.1.10:8300");

		const savedWs = await rememberHost(wsLink, "MatePad Edge", "Studio PC");
		expect(savedWs?.access.kind).toBe("direct");
		expect(savedWs?.candidates[0]).toMatchObject({ kind: "lan", address: "ws://192.168.1.10:8300/ws" });

		const rawMeta = localStorage.getItem("musepi.hosts.v1") ?? "";
		expect(rawMeta).not.toContain("secret-lan-token");
		expect(rawMeta).not.toContain("?token=");

		const hostsList = loadHosts();
		expect(hostsList).toHaveLength(1);
		expect(hostsList[0]?.access.kind).toBe("direct");

		const resolved = await loadResolvedHosts();
		expect(resolved).toHaveLength(1);
		expect(resolved[0]?.link).toBe(wsLink);

		// Rotating the token updates the stored credential while keeping the same host ID.
		const updatedWs = await rememberHost(wsRotated, "MatePad Edge");
		expect(updatedWs?.id).toBe(savedWs?.id);
		expect(updatedWs?.label).toBe("Studio PC");
		expect(loadHosts()).toHaveLength(1);

		const musepiHostLink = "musepi-host://desk.example.com:8300?token=remote-secret#frag";
		expect(parseDirectHostAddress(musepiHostLink)).toBe("wss://desk.example.com:8300/ws");
		const savedRemote = await rememberHost(musepiHostLink, "MatePad Edge");
		expect(savedRemote?.access.kind).toBe("direct");
		expect(savedRemote?.candidates[0]?.address).toBe("wss://desk.example.com:8300/ws");
		expect(localStorage.getItem("musepi.hosts.v1") ?? "").not.toContain("remote-secret");
		expect(localStorage.getItem("musepi.hosts.v1") ?? "").not.toContain("#frag");

		const resolvedAfter = await loadResolvedHosts();
		expect(resolvedAfter.some(h => h.id === savedRemote?.id && h.link === musepiHostLink)).toBe(true);
		expect(parseDirectHostAddress("wss://relay.example.com/r/room-1234567890.key")).toBeNull();
	});
});

describe("handshake-gated tab handover and connect diagnostics", () => {
	it("only hands over to chat once the client reaches live or workspace", () => {
		expect(isHandshakeReadyPhase(null)).toBe(false);
		expect(isHandshakeReadyPhase("connecting")).toBe(false);
		expect(isHandshakeReadyPhase("waiting")).toBe(false);
		expect(isHandshakeReadyPhase("reconnecting")).toBe(false);
		expect(isHandshakeReadyPhase("ended")).toBe(false);
		expect(isHandshakeReadyPhase("live")).toBe(true);
		expect(isHandshakeReadyPhase("workspace")).toBe(true);
	});

	it("strips secret keys and tokens from the displayed connect target", () => {
		expect(formatConnectTarget("wss://relay.example.com/r/room-1#secretKey123")).toBe("relay.example.com");
		expect(formatConnectTarget("musepi-host://192.168.1.20:8300/ws?token=supersecret")).toBe("192.168.1.20:8300");
		expect(formatConnectTarget(null)).toBe("");
	});

	it("maps raw failures to actionable en-US and zh-CN guidance", () => {
		expect(formatActionableConnectError("ECONNREFUSED 192.168.1.20:8301")).toContain("firewall");
		expect(formatActionableConnectError("Invalid or expired pair code")).toContain("fresh QR code");
		expect(formatActionableConnectError("401 Unauthorized token")).toContain("access token");
		expect(formatActionableConnectError("connection lost (code 1006)")).toContain("handshake completed");

		setLocale("zh-CN");
		expect(formatActionableConnectError("timed out")).toContain("防火墙");
		expect(formatActionableConnectError("no such room")).toContain("二维码");
		expect(formatActionableConnectError("403 forbidden")).toContain("访问令牌");
	});

	it("renders inline connecting progress with Cancel button and surfaces ended error on ConnectScreen", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const cancelSpy = vi.fn();

		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "MatePad Edge",
				error: null,
				connectPhase: "waiting",
				connectTarget: "192.168.1.20:8301",
				onCancelConnect: cancelSpy,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		const progress = host.querySelector('[data-connect-progress="true"]');
		expect(progress?.getAttribute("data-connect-phase")).toBe("waiting");
		expect(progress?.textContent ?? "").toContain("Waiting for host handshake");
		expect(progress?.textContent ?? "").toContain("192.168.1.20:8301");

		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-connect-cancel="true"]')?.click();
		});
		expect(cancelSpy).toHaveBeenCalledTimes(1);

		await act(async () => {
			mountedRoot?.render(
				createElement(ConnectScreen, {
					defaultName: "MatePad Edge",
					error: null,
					connectPhase: "ended",
					connectEndedReason: "ECONNREFUSED",
					connectTarget: "192.168.1.20:8301",
					onConnect: () => {},
					localRuntimeAutoProbe: false,
				}),
			);
			await Bun.sleep(10);
		});

		expect(host.querySelector('[data-connect-progress="true"]')).toBeNull();
		const errorCard = host.querySelector('[data-connect-error="true"]');
		expect(errorCard?.textContent ?? "").toContain("firewall");
	});

	it("mirrors phase, target, and actionable error to HarmonyOS setConnectInfo", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const pushed: Array<Record<string, unknown>> = [];
		const cancelSpy = vi.fn();
		(
			window as unknown as {
				harmonyNative?: { setConnectInfo: (payload: string) => void };
			}
		).harmonyNative = {
			setConnectInfo: (payload: string) => pushed.push(JSON.parse(payload) as Record<string, unknown>),
		};

		await mountNode(
			createElement(ConnectScreen, {
				defaultName: "MatePad Edge",
				error: null,
				connectPhase: "connecting",
				connectTarget: "192.168.1.8:8301",
				onCancelConnect: cancelSpy,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);

		expect(pushed.length).toBeGreaterThan(0);
		const last = pushed[pushed.length - 1];
		expect(last?.phase).toBe("connecting");
		expect(last?.target).toBe("192.168.1.8:8301");
		const w = window as unknown as { __musepiCancelConnect?: () => void };
		expect(typeof w.__musepiCancelConnect).toBe("function");
		w.__musepiCancelConnect?.();
		expect(cancelSpy).toHaveBeenCalledTimes(1);
	});

	it("keeps App-level native connect intents active after ConnectScreen unmounts", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const appLink = vi.fn();
		const appPair = vi.fn();
		const appHost = vi.fn();
		const appScan = vi.fn();
		const appCancel = vi.fn();
		const screenCancel = vi.fn();
		(
			window as unknown as {
				harmonyNative?: { setConnectInfo: (payload: string) => void; closeConnectSheet: () => void };
			}
		).harmonyNative = {
			setConnectInfo: () => {},
			closeConnectSheet: () => {},
		};

		const detachApp = onNativeConnectIntent({
			pair: appPair,
			connectLink: appLink,
			connectHost: appHost,
			skip: () => {},
			returnToGuide: () => {},
			openScanner: () => {},
			scanResult: appScan,
			cancelConnect: appCancel,
		});

		try {
			const host = await mountNode(
				createElement(ConnectScreen, {
					defaultName: "MatePad Edge",
					error: null,
					onCancelConnect: screenCancel,
					onConnect: () => {},
					localRuntimeAutoProbe: false,
				}),
			);
			const w = window as unknown as {
				__musepiConnectLink?: (url: string, name: string) => void;
				__musepiPair?: (code: string, host: string) => void;
				__musepiConnectHost?: (id: string) => void;
				__musepiScanResult?: (link: string) => void;
				__musepiCancelConnect?: () => void;
			};

			// While ConnectScreen is mounted, it handles cancel directly.
			w.__musepiCancelConnect?.();
			expect(screenCancel).toHaveBeenCalledTimes(1);
			expect(appCancel).toHaveBeenCalledTimes(0);

			// After ConnectScreen unmounts (e.g. user is on disconnected chat welcome overlay),
			// App's handlers remain registered and callable.
			await act(async () => {
				mountedRoot?.unmount();
			});
			mountedRoot = null;
			host.remove();

			expect(typeof w.__musepiConnectLink).toBe("function");
			expect(typeof w.__musepiPair).toBe("function");
			expect(typeof w.__musepiConnectHost).toBe("function");
			expect(typeof w.__musepiScanResult).toBe("function");
			expect(typeof w.__musepiCancelConnect).toBe("function");

			w.__musepiConnectLink?.("ws://127.0.0.1:18778?token=t1", "MatePad");
			w.__musepiPair?.("123456", "192.168.1.5");
			w.__musepiConnectHost?.("host-1");
			w.__musepiScanResult?.("ws://127.0.0.1:18778?token=t2");
			w.__musepiCancelConnect?.();

			expect(appLink).toHaveBeenCalledWith("ws://127.0.0.1:18778?token=t1", "MatePad");
			expect(appPair).toHaveBeenCalledWith("123456", "192.168.1.5");
			expect(appHost).toHaveBeenCalledWith("host-1");
			expect(appScan).toHaveBeenCalledWith("ws://127.0.0.1:18778?token=t2");
			expect(appCancel).toHaveBeenCalledTimes(1);
		} finally {
			detachApp();
		}

		const wAfter = window as unknown as Record<string, unknown>;
		expect(wAfter.__musepiConnectLink).toBeUndefined();
		expect(wAfter.__musepiPair).toBeUndefined();
	});
});

describe("honest Android local runtime status copy", () => {
	it("distinguishes verified Alpine rootfs archive from running local daemon in en-US and zh-CN", async () => {
		vi.spyOn(localRuntime, "getLocalRuntimeEnvironment").mockResolvedValue({
			nativeBridge: true,
			avfSupported: false,
			apiLevel: 35,
			installed: true,
			installedBytes: 85_000_000,
			version: "3.21.3",
			runtimeDir: "/data/user/0/com.musepi.mobile/files/linux-runtime/",
			sha256: "abcdef0123456789abcdef0123456789",
			mirrorId: "github",
			mirrorUrl: "https://github.com/example/alpine-rootfs.tar.gz",
			fileName: "alpine-rootfs.tar.gz",
			installedAt: Date.now(),
			downloading: false,
		});

		const host = await mountNode(
			createElement(LocalRuntimePanel, {
				autoProbe: false,
				autoProbeMirrors: false,
				initialResult: {
					status: "unreachable",
					port: null,
					url: null,
					wsUrl: null,
					healthPath: null,
					latencyMs: null,
					service: null,
					version: null,
					checkedAt: Date.now(),
					attempts: [],
				},
			}),
		);
		await act(async () => {
			await Bun.sleep(15);
		});

		expect(host.querySelector('[data-runtime-archive-verified="true"]')?.textContent ?? "").toContain(
			"Linux rootfs downloaded & SHA-256 verified",
		);
		expect(host.querySelector('[data-runtime-daemon-note="true"]')?.textContent ?? "").toContain("proot");
		expect(host.querySelector('[data-runtime-daemon-note="true"]')?.textContent ?? "").toContain("127.0.0.1:3113");

		await act(async () => {
			setLocale("zh-CN");
			await Bun.sleep(15);
		});

		expect(host.querySelector('[data-runtime-archive-verified="true"]')?.textContent ?? "").toContain(
			"Linux rootfs 已下载并校验 SHA-256",
		);
		expect(host.querySelector('[data-runtime-daemon-note="true"]')?.textContent ?? "").toContain(
			"暂未内置 proot 进程拉起器",
		);
	});
});

describe("Wave 2 connect, banners, and devices contracts", () => {
	it("maps revoked, rate-limited, TLS, subnet mismatch, and loopback errors accurately", () => {
		expect(formatActionableConnectError("device_revoked")).toContain("revoked");
		expect(formatActionableConnectError("too many pair attempts")).toContain("minute");
		expect(formatActionableConnectError("ERR_CERT_AUTHORITY_INVALID")).toContain("TLS");
		expect(formatActionableConnectError("different network subnet")).toContain("subnet");
		expect(formatActionableConnectError("loopback unreachable")).toContain("loopback");
		expect(isSubnetMismatch("192.168.1.10", "192.168.2.20")).toBe(true);
		expect(isSubnetMismatch("192.168.1.10", "192.168.1.42")).toBe(false);
	});

	it("shows Return to host recovery and Connection Doctor disclosure on failed connect", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		const returnSpy = vi.fn();
		const host = await mountNode(
			createElement(ConnectScreen, {
				defaultName: "Pad",
				defaultLink: "http://127.0.0.1:8300",
				error: "device_revoked",
				returnHostLabel: "Studio Mac",
				onReturnToPreviousHost: returnSpy,
				onConnect: () => {},
				localRuntimeAutoProbe: false,
			}),
		);
		const returnBtn = host.querySelector<HTMLButtonElement>('[data-connect-return-host="true"]');
		expect(returnBtn !== null).toBe(true);
		expect(returnBtn?.textContent).toContain("Studio Mac");
		await act(async () => {
			returnBtn?.click();
		});
		expect(returnSpy).toHaveBeenCalledTimes(1);
		expect(host.querySelector(".sh-connect-doctor") !== null).toBe(true);
	});

	it("uses a 2s reconnect grace and separates failed and revoked banner states", async () => {
		expect(RECOVERY_GRACE_MS).toBe(2000);
		expect(isRevokedReason("revoked")).toBe(true);
		expect(isRevokedReason("connection refused")).toBe(false);

		const pairAgainSpy = vi.fn();
		const rejoinSpy = vi.fn();
		const host = await mountNode(
			createElement(Banners, {
				phase: "ended",
				endedReason: "device_revoked",
				onRejoin: rejoinSpy,
				onNewLink: () => {},
				onPairAgain: pairAgainSpy,
			}),
		);
		expect(host.querySelector('[data-banner-state="revoked"]') !== null).toBe(true);
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".sh-btn-primary")?.click();
		});
		expect(pairAgainSpy).toHaveBeenCalledTimes(1);

		await act(async () => {
			mountedRoot?.render(
				createElement(Banners, {
					phase: "ended",
					endedReason: "ECONNREFUSED",
					onRejoin: rejoinSpy,
					onNewLink: () => {},
				}),
			);
		});
		expect(host.querySelector('[data-banner-state="failed"]') !== null).toBe(true);
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".sh-btn-primary")?.click();
		});
		expect(rejoinSpy).toHaveBeenCalledTimes(1);
	});

	it("reports truthful device badges and detects fingerprint changes", async () => {
		expect(truthfulHostStatus(false, "live").code).toBe("saved");
		expect(truthfulHostStatus(true, "live").code).toBe("connected");
		expect(truthfulHostStatus(false, "live", null, "reachable").code).toBe("reachable");
		expect(truthfulHostStatus(false, "live", null, "unreachable").code).toBe("unreachable");
		expect(truthfulHostStatus(true, "ended", "revoked").code).toBe("revoked");
		expect(hasHostFingerprintChanged("h1", "fp-new", { h1: "fp-old" })).toBe(true);
		expect(hasHostFingerprintChanged("h1", "fp-same", { h1: "fp-same" })).toBe(false);

		// Unresolved host credential must NOT update selectedHostId or close sheet.
		localStorage.setItem(
			"musepi.hosts.v1",
			JSON.stringify([
				{
					id: "host-missing",
					label: "Missing Cred",
					deviceName: "Phone",
					access: { kind: "peer", credentialRef: "musepi.host.missing.cred" },
					candidates: [{ id: "primary", kind: "lan", address: "ws://192.168.1.9:8300" }],
					lastUsedAt: 10,
					fingerprint: "fp-new",
				},
			]),
		);
		const onFilter = vi.fn();
		const onClose = vi.fn();
		await mountNode(
			createElement(DevicesSheet, {
				open: true,
				onClose,
				currentLink: "",
				phase: "ended",
				knownFingerprints: { "host-missing": "fp-old" },
				onSelectHostFilter: onFilter,
				onSwitchTo: () => {},
				onConnectNew: () => {},
			}),
		);
		await act(async () => {
			await Bun.sleep(15);
		});
		expect(document.querySelector(".ds-row-warning") !== null).toBe(true);
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-device-row="host-missing"]')?.click();
			await Bun.sleep(15);
		});
		expect(onFilter).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
		expect(document.querySelector(".ds-error") !== null).toBe(true);
	});
});
