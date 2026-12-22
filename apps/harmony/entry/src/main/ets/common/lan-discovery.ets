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

export interface NearbyLanHost {
	name: string | null;
	address: string;
	pairPort: number;
	lastSeenAt: number;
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
