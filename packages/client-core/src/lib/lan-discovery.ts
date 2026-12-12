/**
 * Nearby-computer discovery over the LAN beacon (daemon side:
 * `lan-beacon.ts` in coding-agent; Android listener: LanDiscoveryPlugin).
 *
 * Capability-gated by construction: only a native shell that registered
 * the LanDiscovery plugin can listen for UDP broadcasts — a browser page
 * cannot, so this returns null there and the pair form simply shows its
 * saved-host quick picks instead. No fake "scanning" state on the web.
 */
import { isNativeShell } from "./capacitor";

export interface DiscoveredHost {
	/** Stable per address+port; the daemon is identified by where it answers. */
	id: string;
	/** Announced machine name, when the beacon carried one. */
	name: string | null;
	/** Source IP of the beacon datagram. */
	address: string;
	pairPort: number;
	lastSeenAt: number;
}

interface LanDiscoveryBridge {
	addListener(event: "found", listener: (event: unknown) => void): Promise<{ remove(): Promise<void> }>;
	startScan(): Promise<void>;
	stopScan(): Promise<void>;
}

function bridge(): LanDiscoveryBridge | null {
	if (!isNativeShell()) return null;
	const cap = window.Capacitor as unknown as {
		Plugins?: Record<string, unknown>;
		nativePromise?: <O, R>(pluginName: string, methodName: string, options?: O) => Promise<R>;
	};
	const registered = cap.Plugins?.LanDiscovery as LanDiscoveryBridge | undefined;
	if (registered && typeof registered.addListener === "function") return registered;
	const nativePromise = cap.nativePromise;
	if (typeof nativePromise !== "function") return null;
	// Methods reachable via the bridge; events need the proxy, so without
	// Plugins.LanDiscovery there is no way to hear beacons — stay inert.
	return {
		addListener: () => Promise.reject(new Error("LanDiscovery proxy unavailable")),
		startScan: () => nativePromise<Record<string, never>, void>("LanDiscovery", "startScan", {}),
		stopScan: () => nativePromise<Record<string, never>, void>("LanDiscovery", "stopScan", {}),
	};
}

/** Validate one plugin event into a discovered host; null for noise. */
export function discoveredHostFromEvent(event: unknown, now = Date.now()): DiscoveredHost | null {
	if (typeof event !== "object" || event === null) return null;
	const record = event as Record<string, unknown>;
	const address = typeof record.address === "string" ? record.address.trim() : "";
	if (!address) return null;
	const pairPort =
		typeof record.pairPort === "number" &&
		Number.isInteger(record.pairPort) &&
		record.pairPort >= 1 &&
		record.pairPort <= 65535
			? record.pairPort
			: 8301;
	return {
		id: `${address}:${pairPort}`,
		name: typeof record.name === "string" && record.name.trim() ? record.name.trim().slice(0, 64) : null,
		address,
		pairPort,
		lastSeenAt: now,
	};
}

/** Insert/refresh one beacon sighting: newest first, capped. */
export function upsertDiscovered(current: readonly DiscoveredHost[], sighting: DiscoveredHost): DiscoveredHost[] {
	const rest = current.filter(host => host.id !== sighting.id);
	return [sighting, ...rest].slice(0, 8);
}

export interface LanDiscoveryHandle {
	stop(): void;
}

/**
 * Start listening for beacons. Resolves null when this shell cannot listen
 * (browser/PWA, or a native build without the plugin) — callers render no
 * discovery UI in that case rather than a dead spinner.
 */
export async function startLanDiscovery(onFound: (host: DiscoveredHost) => void): Promise<LanDiscoveryHandle | null> {
	const plugin = bridge();
	if (!plugin) return null;
	let listener: { remove(): Promise<void> } | null = null;
	try {
		listener = await plugin.addListener("found", event => {
			const host = discoveredHostFromEvent(event);
			if (host) onFound(host);
		});
		await plugin.startScan();
	} catch {
		await listener?.remove().catch(() => {});
		return null;
	}
	let stopped = false;
	return {
		stop: () => {
			if (stopped) return;
			stopped = true;
			void listener?.remove().catch(() => {});
			void plugin.stopScan().catch(() => {});
		},
	};
}
