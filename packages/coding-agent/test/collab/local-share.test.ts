/**
 * Contract: LocalShareManager coordinates the relay server + tunnel lifecycle
 * for /collab lan|tunnel. Pure helpers and idempotent teardown are tested
 * here; live LAN/tunnel sharing is covered by the interactive smoke.
 */
import { describe, expect, it } from "bun:test";
import {
	BaseExposure,
	type ExposureCapabilities,
	ExposureRegistry,
	type ExposureStartOptions,
	type ExposureStartResult,
} from "@musepi/pi-coding-agent/collab/exposure";
import {
	findLanIpv4,
	isRfc1918,
	isTailscaleIpv4,
	LocalShareManager,
	listLanIpv4,
	rankLanIpv4,
	shareCandidateUrls,
} from "@musepi/pi-coding-agent/collab/local-share";

describe("isTailscaleIpv4", () => {
	it("recognizes the 100.64/10 CGNAT range", () => {
		expect(isTailscaleIpv4("100.64.0.1")).toBe(true);
		expect(isTailscaleIpv4("100.127.255.255")).toBe(true);
		expect(isTailscaleIpv4("100.63.255.255")).toBe(false);
		expect(isTailscaleIpv4("100.128.0.1")).toBe(false);
		expect(isTailscaleIpv4("192.168.1.5")).toBe(false);
		expect(isTailscaleIpv4("10.0.0.1")).toBe(false);
	});
});

describe("isRfc1918", () => {
	it("recognizes private ranges and rejects public/odd addresses", () => {
		expect(isRfc1918("10.0.0.1")).toBe(true);
		expect(isRfc1918("10.255.255.255")).toBe(true);
		expect(isRfc1918("172.16.0.1")).toBe(true);
		expect(isRfc1918("172.31.255.254")).toBe(true);
		expect(isRfc1918("192.168.1.5")).toBe(true);
		expect(isRfc1918("172.15.0.1")).toBe(false); // just below 172.16/12
		expect(isRfc1918("172.32.0.1")).toBe(false); // just above 172.31/12
		expect(isRfc1918("8.8.8.8")).toBe(false);
		expect(isRfc1918("169.254.10.10")).toBe(false); // link-local, not RFC 1918
		expect(isRfc1918("100.64.0.1")).toBe(false); // CGNAT
	});
});

describe("findLanIpv4", () => {
	it("returns a non-internal, non-link-local IPv4 or null without throwing", () => {
		const ip = findLanIpv4();
		if (ip !== null) {
			expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
			expect(ip).not.toBe("127.0.0.1");
			expect(ip).not.toMatch(/^169\.254\./);
		}
	});

	it("listLanIpv4 ranks RFC 1918 addresses first (BitFun-style NIC discovery)", () => {
		const list = listLanIpv4();
		const first = list[0]?.address;
		if (first !== undefined) {
			// If the machine has any private address, it must be the top pick.
			if (list.some(e => isRfc1918(e.address))) expect(isRfc1918(first)).toBe(true);
			for (const e of list) {
				expect(e.address).not.toMatch(/^(127\.|169\.254\.)/);
			}
		}
	});
});

/**
 * The pick that decides whether a paired phone can reach the desktop at all.
 *
 * A Windows host running WSL has two RFC 1918 addresses: `vEthernet (WSL)`
 * at 172.21.x and the Wi-Fi at 172.27.x. Only the second is on the phone's
 * network, yet both are "private", so any rule that stops at the private
 * check leaves them tied and the OS listing order decides. That is exactly
 * how a share could look healthy on the desktop and be unreachable from the
 * phone, with nothing on either screen saying why.
 */
describe("rankLanIpv4", () => {
	const nic = (name: string, address: string): { name: string; address: string } => ({ name, address });

	it("puts a physical Wi-Fi adapter ahead of the WSL vSwitch", () => {
		const ranked = rankLanIpv4([
			nic("vEthernet (WSL (Hyper-V firewall))", "172.21.32.1"),
			nic("WLAN", "172.27.26.181"),
		]);
		expect(ranked[0]?.address).toBe("172.27.26.181");
	});

	it("holds for the other virtual adapters people actually run", () => {
		const names = [
			"vEthernet (Default Switch)",
			"VMware Network Adapter VMnet8",
			"VirtualBox Host-Only Network",
			"docker0",
		];
		for (const name of names) {
			const ranked = rankLanIpv4([nic(name, "192.168.56.1"), nic("en0", "192.168.1.20")]);
			expect(ranked[0]?.address).toBe("192.168.1.20");
		}
	});

	it("still prefers any private address over a public one", () => {
		// A VPN that hands out a public address must not outrank the LAN.
		const ranked = rankLanIpv4([nic("wg0", "203.0.113.9"), nic("WLAN", "10.0.0.5")]);
		expect(ranked[0]?.address).toBe("10.0.0.5");
	});

	it("keeps Tailscale behind a real LAN address, and usable when there is none", () => {
		const withLan = rankLanIpv4([nic("Tailscale", "100.120.11.120"), nic("en0", "192.168.1.20")]);
		expect(withLan[0]?.address).toBe("192.168.1.20");
		// Laptop on a captive/cellular-only network: the tailnet is the only way
		// in, so it must still win — and the benchmark address some VPNs publish
		// must not be promoted above it.
		const onlyTunnel = rankLanIpv4([nic("Meta", "198.18.0.1"), nic("Tailscale", "100.120.11.120")]);
		expect(onlyTunnel[0]?.address).toBe("100.120.11.120");
	});
});

describe("LocalShareManager", () => {
	it("stop() is idempotent and safe on a fresh instance", async () => {
		const manager = new LocalShareManager({ port: 0 });
		await manager.stop();
		await manager.stop();
		expect(manager.relay).toBeNull();
		expect(manager.tunnel).toBeNull();
	});

	it("startLan() returns the plaintext join URL and the secure join endpoint", async () => {
		const ip = findLanIpv4();
		if (!ip) return; // headless hosts without a routable NIC skip this
		const manager = new LocalShareManager({ port: 0 });
		const urls = await manager.startLan();
		expect(urls.joinUrl).toBe(`ws://${ip}:${manager.relay?.port}`);
		expect(urls.webJoinUrl).toBe(`wss://${ip}:${manager.tlsRelay?.port}`);
		expect(urls.certFingerprint).toMatch(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/);
		// Every listed extra NIC gets its own reachable URL set (Tailscale etc.).
		expect(Array.isArray(urls.alt)).toBe(true);
		for (const a of urls.alt ?? []) {
			expect(a.joinUrl).toMatch(/^ws:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
			expect(a.webJoinUrl).toMatch(/^wss:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
		}
		await manager.stop();
		expect(manager.relay).toBeNull();
		expect(manager.tlsRelay).toBeNull();
	});
});

/** Registry-driven share: no real tunnel, deterministic URLs. */
class StubExposure extends BaseExposure {
	readonly id = "stub";
	readonly label = "Stub exposure";
	readonly capabilities: ExposureCapabilities = {
		peerInstall: false,
		publicExposure: true,
		stableUrl: true,
		thirdParty: false,
	};
	closed = false;

	constructor() {
		super("stub");
	}

	async probe() {
		this.setStatus({ id: this.id, health: "ready" });
		return this.status();
	}

	async start(_options: ExposureStartOptions): Promise<ExposureStartResult> {
		this.setStatus({ id: this.id, health: "ready", url: "https://stub.example" });
		return { joinUrl: "wss://stub.example", webJoinUrl: "wss://stub.example" };
	}

	/** Test hook: a transport losing its edge. */
	degrade(reason: string): void {
		this.setStatus({ id: this.id, health: "degraded", detail: reason });
	}

	override async close(): Promise<void> {
		this.closed = true;
		await super.close();
	}
}

function stubRegistry(): ExposureRegistry {
	const registry = new ExposureRegistry();
	registry.register("stub", () => new StubExposure());
	return registry;
}

describe("shareCandidateUrls", () => {
	it("orders LAN webLink candidates tailnetServeUrl -> wss:// -> ws://", () => {
		const candidates = shareCandidateUrls({
			joinUrl: "ws://192.168.1.5:7654",
			webJoinUrl: "wss://192.168.1.5:7655",
			alt: [
				{ joinUrl: "ws://100.64.0.2:7654", webJoinUrl: "wss://100.64.0.2:7655" },
				{ joinUrl: "ws://10.0.0.2:7654", webJoinUrl: "wss://10.0.0.2:7655" },
			],
			tailnetServeUrl: "https://box.tailnet.ts.net",
		});
		expect(candidates.link).toEqual(["ws://100.64.0.2:7654", "ws://10.0.0.2:7654"]);
		expect(candidates.webLink).toEqual([
			"https://box.tailnet.ts.net",
			"wss://100.64.0.2:7655",
			"wss://10.0.0.2:7655",
			"ws://192.168.1.5:7654",
			"ws://100.64.0.2:7654",
			"ws://10.0.0.2:7654",
		]);
	});

	it("never adds ws:// candidates to tunnel shares (joinUrl === webJoinUrl)", () => {
		expect(shareCandidateUrls({ joinUrl: "wss://tunnel.example", webJoinUrl: "wss://tunnel.example" })).toEqual({
			link: [],
			webLink: [],
		});
		const withAlt = shareCandidateUrls({
			joinUrl: "wss://tunnel.example",
			webJoinUrl: "wss://tunnel.example",
			alt: [{ joinUrl: "ws://192.168.1.5:7654", webJoinUrl: "wss://alt.example" }],
			tailnetServeUrl: "https://box.tailnet.ts.net",
		});
		expect(withAlt.webLink).toEqual(["https://box.tailnet.ts.net", "wss://alt.example"]);
		expect(withAlt.webLink.some(url => url.startsWith("ws://"))).toBe(false);
	});
});

describe("LocalShareManager exposures", () => {
	it("resolves a registered exposure and reports its health", async () => {
		const manager = new LocalShareManager({ port: 0, registry: stubRegistry() });
		const urls = await manager.startExposure("stub", { verifyReachable: false });
		expect(urls.joinUrl).toBe("wss://stub.example");
		expect(manager.exposureStatus).toMatchObject({ id: "stub", health: "ready" });
		expect(manager.relay).not.toBeNull();
		await manager.stop();
		expect(manager.exposureStatus).toBeNull();
		expect(manager.relay).toBeNull();
	});

	it("rejects an unknown exposure and leaves no relay behind", async () => {
		const manager = new LocalShareManager({ port: 0, registry: stubRegistry() });
		await expect(manager.startExposure("nope")).rejects.toThrow(/unknown exposure "nope"/);
		expect(manager.relay).toBeNull();
	});

	it("stops the share when the TTL expires and notifies the owner", async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		const manager = new LocalShareManager({
			port: 0,
			registry: stubRegistry(),
			shareTtlMinutes: 0.01,
			onTtlExpired: () => resolve(),
		});
		await manager.startExposure("stub", { verifyReachable: false });
		expect(manager.relay).not.toBeNull();
		await promise;
		expect(manager.relay).toBeNull();
		expect(manager.exposureStatus).toBeNull();
	}, 10_000);

	it("publishes the TTL deadline and clears it when the share stops", async () => {
		const manager = new LocalShareManager({ port: 0, registry: stubRegistry(), shareTtlMinutes: 5 });
		expect(manager.shareExpiresAt).toBeNull();
		await manager.startExposure("stub", { verifyReachable: false });
		const expiresAt = manager.shareExpiresAt;
		// The panel counts down from this value, so it must be a real wall-clock
		// deadline rather than the configured duration.
		expect(typeof expiresAt).toBe("number");
		expect(expiresAt!).toBeGreaterThan(Date.now() + 4 * 60_000);
		expect(expiresAt!).toBeLessThanOrEqual(Date.now() + 5 * 60_000 + 1_000);
		await manager.stop();
		expect(manager.shareExpiresAt).toBeNull();
	}, 10_000);

	it("has no deadline when sharing is not time-limited", async () => {
		const manager = new LocalShareManager({ port: 0, registry: stubRegistry() });
		await manager.startExposure("stub", { verifyReachable: false });
		expect(manager.shareExpiresAt).toBeNull();
		await manager.stop();
	});

	it("a degraded exposure revokes the relay without a stop() call", async () => {
		const statuses: string[] = [];
		const manager = new LocalShareManager({
			port: 0,
			registry: stubRegistry(),
			onExposureHealth: status => statuses.push(status?.health ?? "null"),
		});
		await manager.startExposure("stub", { verifyReachable: false });
		expect(manager.relay).not.toBeNull();
		const exposure = manager.exposure as StubExposure;

		exposure.degrade("edge gone");

		// Revoking the relay is the manager's own reaction; waiting for stop()
		// would make this assertion true no matter what.
		expect(manager.relay).toBeNull();
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(manager.relay).toBeNull();
		expect(manager.exposureStatus).toMatchObject({ health: "degraded", detail: "edge gone" });
		expect(statuses.at(-1)).toBe("degraded");
		await manager.stop();
	});
});
