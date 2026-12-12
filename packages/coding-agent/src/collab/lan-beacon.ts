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

/** UDP port beacon receivers bind. 47653 = "MUSE" on the phone keypad. */
export const LAN_BEACON_PORT = 47653;
export const LAN_BEACON_APP = "musepi";
export const LAN_BEACON_VERSION = 1;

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
	/** Broadcast target. Default 255.255.255.255; tests pin 127.0.0.1. */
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
	const target = options.target ?? "255.255.255.255";
	const intervalMs = options.intervalMs ?? 2000;
	const socket = createSocket("udp4");
	const payload: LanBeaconPayload = {
		app: LAN_BEACON_APP,
		v: LAN_BEACON_VERSION,
		name: options.name.slice(0, 64),
		pairPort: options.pairPort,
	};
	const text = JSON.stringify(payload);
	const send = (): void => {
		socket.send(text, port, target, error => {
			if (error) options.onError?.(error);
		});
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
