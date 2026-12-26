/**
 * HarmonyOS LAN nearby discovery listener for the MusePi daemon UDP beacon
 * (see `packages/coding-agent/src/collab/lan-beacon.ts` and Android's
 * `LanDiscoveryPlugin.java`).
 *
 * Listens on UDP port 47653 ("MUSE") for `{ app: "musepi", v: 1, name, pairPort }`
 * datagrams so HarmonyOS phones on the same Wi-Fi can discover nearby MusePi
 * computers automatically without typing an IP address.
 */
import { socket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';

const DOMAIN = 0x0001;
const TAG = 'musepi-lan-discovery';
/** Must match LAN_BEACON_PORT in lan-beacon.ts and Android LanDiscoveryPlugin. */
export const LAN_BEACON_PORT = 47653;
/** Hosts older than this without a beacon refresh are pruned on scan refresh. */
export const LAN_HOST_STALE_TTL_MS = 30000;

export interface NearbyLanHost {
	name: string | null;
	address: string;
	pairPort: number;
	lastSeenAt: number;
}

/** Insert or refresh a discovered LAN host by IP address, keeping recency order. */
export function upsertLanHost(hosts: NearbyLanHost[], incoming: NearbyLanHost): NearbyLanHost[] {
	const next: NearbyLanHost[] = [];
	let updated = false;
	for (const item of hosts) {
		if (item.address === incoming.address) {
			next.push({
				name: incoming.name !== null && incoming.name !== '' ? incoming.name : item.name,
				address: incoming.address,
				pairPort: incoming.pairPort,
				lastSeenAt: incoming.lastSeenAt,
			});
			updated = true;
		} else {
			next.push(item);
		}
	}
	if (!updated) {
		next.push(incoming);
	}
	return next;
}

/** Drop LAN hosts whose last UDP beacon is older than `ttlMs`. */
export function pruneStaleLanHosts(
	hosts: NearbyLanHost[],
	nowMs: number = Date.now(),
	ttlMs: number = LAN_HOST_STALE_TTL_MS,
): NearbyLanHost[] {
	return hosts.filter((item: NearbyLanHost): boolean => nowMs - item.lastSeenAt <= ttlMs);
}

/** Format a human-readable `address:pairPort` endpoint string. */
export function formatLanHostEndpoint(host: NearbyLanHost): string {
	return `${host.address}:${host.pairPort}`;
}

interface RawBeaconPayload {
	app?: string;
	v?: number;
	name?: string;
	pairPort?: number;
}

export class LanDiscoveryScanner {
	private udp: socket.UDPSocket | null = null;
	private running = false;
	private decoder = util.TextDecoder.create('utf-8');

	isRunning(): boolean {
		return this.running;
	}

	async restart(onFound: (host: NearbyLanHost) => void): Promise<void> {
		await this.stop();
		await this.start(onFound);
	}

	async start(onFound: (host: NearbyLanHost) => void): Promise<void> {
		if (this.running) {
			return;
		}
		this.running = true;
		const udp = socket.constructUDPSocketInstance();
		this.udp = udp;

		udp.on('message', (info: socket.SocketMessageInfo) => {
			if (!this.running) {
				return;
			}
			try {
				const bytes = new Uint8Array(info.message);
				const text = this.decoder.decodeToString(bytes);
				const parsed = JSON.parse(text) as RawBeaconPayload;
				if (parsed.app !== 'musepi' || parsed.v !== 1) {
					return;
				}
				const rawName = typeof parsed.name === 'string' ? parsed.name.trim() : '';
				const port =
					typeof parsed.pairPort === 'number' &&
					Number.isInteger(parsed.pairPort) &&
					parsed.pairPort >= 1 &&
					parsed.pairPort <= 65535
						? parsed.pairPort
						: 8301;
				const host: NearbyLanHost = {
					name: rawName.length > 0 ? rawName.slice(0, 64) : null,
					address: info.remoteInfo.address,
					pairPort: port,
					lastSeenAt: Date.now(),
				};
				onFound(host);
			} catch {
				// Ignore non-MusePi LAN broadcast traffic on the same port.
			}
		});

		try {
			const bindAddr: socket.NetAddress = {
				address: '0.0.0.0',
				port: LAN_BEACON_PORT,
				family: 1,
			};
			await udp.bind(bindAddr);
		} catch (e) {
			const err = e as BusinessError;
			hilog.warn(DOMAIN, TAG, 'LAN discovery bind failed: %{public}d %{public}s', err.code ?? -1, err.message ?? '');
			await this.stop();
		}
	}

	async stop(): Promise<void> {
		this.running = false;
		const current = this.udp;
		this.udp = null;
		if (current !== null) {
			try {
				current.off('message');
				await current.close();
			} catch {
				// Socket already closed.
			}
		}
	}
}
