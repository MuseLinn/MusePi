/**
 * LAN discovery beacon: while the pair endpoint is armed (a share asked for
 * pair codes), the daemon announces itself on the local network by UDP
 * broadcast so a phone in pairing range can find this computer without
 * typing its address — the LAN analogue of comma's BLE Add-device scan.
 *
 * The beacon carries no secret and no session data: a display name and the
 * pair-endpoint port. Redeeming a code still needs the 6-digit code from
 * the desktop, exactly as manual pairing does. Broadcast is passive
 * (announce-only); phones listen, the daemon never scans.
 */
import { createSocket } from "node:dgram";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

/** UDP port beacon receivers bind. 47653 = "MUSE" on the phone keypad. */
export const LAN_BEACON_PORT = 47653;
export const LAN_BEACON_APP = "musepi";
export const LAN_BEACON_VERSION = 1;
const GLOBAL_BROADCAST_ADDR = "255.255.255.255";

/**
 * Virtual, container, and tunnel adapter hints aligned with `local-share.ts`
 * so broadcast packets target physical LAN interfaces instead of host-only
 * switches or VPN tunnels.
 */
const VIRTUAL_ADAPTER_HINTS = [
	"vethernet",
	"wsl",
	"hyper-v",
	"hyperv",
	"vmware",
	"virtualbox",
	"vbox",
	"docker",
	"br-",
	"veth",
	"virbr",
	"loopback",
	"utun",
	"tap",
	"tun",
	"clash",
	"zerotier",
	"hamachi",
	"npcap",
];

function isVirtualAdapterName(name: string): boolean {
	const lower = name.toLowerCase();
	return VIRTUAL_ADAPTER_HINTS.some(hint => lower.includes(hint));
}

function parseIpv4Int(addr: string): number | null {
	const parts = addr.split(".");
	if (parts.length !== 4) return null;
	let value = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const octet = Number(part);
		if (octet < 0 || octet > 255) return null;
		value = ((value << 8) | octet) >>> 0;
	}
	return value;
}

function formatIpv4Int(value: number): string {
	return `${(value >>> 24) & 0xff}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`;
}

function isSkippedIpv4Int(ipInt: number): boolean {
	const a = (ipInt >>> 24) & 0xff;
	const b = (ipInt >>> 16) & 0xff;
	if (a === 0 || a === 127) return true; // 0/8, loopback
	if (a === 169 && b === 254) return true; // link-local 169.254/16
	if (a === 198 && (b === 18 || b === 19)) return true; // RFC 2544 benchmark 198.18/15
	if (a === 192 && b === 0) return true; // 192.0.2/24 documentation
	if (a === 198 && b === 51) return true; // 198.51.100/24 documentation
	if (a === 203 && b === 0) return true; // 203.0.113/24 documentation
	if (a >= 224) return true; // multicast + reserved
	return false;
}

/**
 * Compute directed IPv4 broadcast addresses (`ip | ~netmask`) for every
 * non-internal physical LAN interface. Skips virtual/VPN adapters and
 * loopback, link-local (169.254.0.0/16), benchmark (198.18.0.0/15), and
 * degenerate/non-contiguous netmasks.
 */
export function computeLanBroadcastAddresses(
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
	const broadcasts = new Set<string>();
	for (const [name, infos] of Object.entries(interfaces)) {
		if (!infos || isVirtualAdapterName(name)) continue;
		for (const info of infos) {
			if (info.family !== "IPv4" || info.internal) continue;
			if (typeof info.address !== "string" || typeof info.netmask !== "string") continue;
			const ipInt = parseIpv4Int(info.address);
			const maskInt = parseIpv4Int(info.netmask);
			if (ipInt === null || maskInt === null) continue;
			if (isSkippedIpv4Int(ipInt)) continue;
			const hostMask = ~maskInt >>> 0;
			if (maskInt === 0 || maskInt === 0xffffffff || (hostMask & (hostMask + 1)) !== 0) continue;
			const broadcast = formatIpv4Int((ipInt | hostMask) >>> 0);
			if (broadcast !== GLOBAL_BROADCAST_ADDR) broadcasts.add(broadcast);
		}
	}
	return [...broadcasts];
}

export interface LanBeaconPayload {
	app: typeof LAN_BEACON_APP;
	v: typeof LAN_BEACON_VERSION;
	name: string;
	pairPort: number;
}

export interface ParsedLanBeacon {
	name: string | null;
	pairPort: number;
}

/** Parse one beacon datagram; null for anything that is not ours. */
export function parseLanBeacon(text: string): ParsedLanBeacon | null {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) return null;
	const record = value as Record<string, unknown>;
	if (record.app !== LAN_BEACON_APP || record.v !== LAN_BEACON_VERSION) return null;
	const name =
		typeof record.name === "string" && record.name.trim().length > 0 ? record.name.trim().slice(0, 64) : null;
	const pairPort =
		typeof record.pairPort === "number" &&
		Number.isInteger(record.pairPort) &&
		record.pairPort >= 1 &&
		record.pairPort <= 65535
			? record.pairPort
			: 8301;
	return { name, pairPort };
}

export interface LanBeaconHandle {
	close(): Promise<void>;
}

export interface StartLanBeaconOptions {
	/** Display name announced to phones. */
	name: string;
	/** Pair-endpoint port phones should dial (pair.resolve). */
	pairPort: number;
	/** UDP port to broadcast to. Default {@link LAN_BEACON_PORT}. */
	port?: number;
	/** Explicit target. Default: all directed LAN subnet broadcasts + 255.255.255.255; tests pin 127.0.0.1. */
	target?: string;
	/** Repeat interval. Default 2000ms. */
	intervalMs?: number;
	onError?: (error: Error) => void;
}

/**
 * Start announcing. Resolves once the socket is bound; a bind failure is
 * reported through onError and still resolves with a no-op handle — a
 * machine whose UDP sockets are blocked must still pair the manual way.
 */
export async function startLanBeacon(options: StartLanBeaconOptions): Promise<LanBeaconHandle> {
	const port = options.port ?? LAN_BEACON_PORT;
	const pinnedTarget = options.target;
	const intervalMs = options.intervalMs ?? 2000;
	const socket = createSocket("udp4");
	const payload: LanBeaconPayload = {
		app: LAN_BEACON_APP,
		v: LAN_BEACON_VERSION,
		name: options.name.slice(0, 64),
		pairPort: options.pairPort,
	};
	const text = JSON.stringify(payload);
	const resolveTargets = (): string[] => {
		if (pinnedTarget) return [pinnedTarget];
		const targets = new Set(computeLanBroadcastAddresses());
		targets.add(GLOBAL_BROADCAST_ADDR);
		return [...targets];
	};
	const send = (): void => {
		for (const target of resolveTargets()) {
			try {
				socket.send(text, port, target, error => {
					if (error) options.onError?.(error);
				});
			} catch (error) {
				options.onError?.(error instanceof Error ? error : new Error(String(error)));
			}
		}
	};
	await new Promise<void>((resolve, reject) => {
		socket.once("error", reject);
		socket.bind(() => {
			socket.removeListener("error", reject);
			socket.on("error", error => options.onError?.(error));
			try {
				socket.setBroadcast(true);
			} catch {
				// Unicast targets don't need it; broadcast may refuse on odd IFs.
			}
			resolve();
		});
	}).catch(error => {
		options.onError?.(error instanceof Error ? error : new Error(String(error)));
	});
	// Unref'd: discovery must never keep a dying daemon's process alive.
	socket.unref?.();
	send();
	const timer = setInterval(send, intervalMs);
	timer.unref?.();
	let closed = false;
	return {
		close: async () => {
			if (closed) return;
			closed = true;
			clearInterval(timer);
			await new Promise<void>(resolve => {
				try {
					socket.close(() => resolve());
				} catch {
					resolve();
				}
			});
		},
	};
}
