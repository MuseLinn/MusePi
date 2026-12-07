/**
 * Who a listener is reachable from, decided in one place.
 *
 * Three servers in this repository bind a socket — the desktop web handle, the
 * collab relay's plaintext instance and its TLS twin — and each used to decide
 * its own bind address. Two of them hard-coded `0.0.0.0`, which means "every
 * interface on this machine": a laptop that joined a café Wi-Fi published the
 * service to strangers while the person believed they had opened it to their
 * own phone.
 *
 * The layering here follows OpenMausBot (`server/lan-address.ts:53-59`), which
 * is the only reference that closes that gap. Three layers, and the third is
 * the one a single confirmation cannot replace:
 *
 * 1. **Loopback by default.** No configuration, no opt-in, no LAN.
 * 2. **LAN is a deliberate act.** An environment switch or an explicit
 *    `confirmLan`, never a side effect of asking for a LAN link.
 * 3. **Every connection is checked at accept time.** Binding wide is not the
 *    same as serving wide: a listener on `0.0.0.0` drops any peer whose local
 *    OR remote address is not on a network the person runs. That is what
 *    survives the case layer 2 cannot see — a new Wi-Fi network, a VPN that
 *    re-points the route, a dock that came up on a different NIC.
 *
 * Why layer 3 cannot be a header or a token instead: the peer that matters is a
 * phone joining over a LAN IP, and it sends nothing identifying before the
 * WebSocket upgrade. The socket's own addresses are the only fact available at
 * that moment, and they are the fact that decides whether this connection is on
 * a network the person owns.
 */

import type { Server, Socket } from "node:net";

/** Environment switch for a LAN listener, mirroring OpenMausBot's `OMB_LAN`. */
export const LAN_ENV = "MUSEPI_LAN";

/**
 * A private address: loopback, RFC 1918, link-local, or CGNAT.
 *
 * `100.64/10` is included because that is Tailscale's range and a tailnet is a
 * network the person runs (WireGuard encrypts it). The rest of the world —
 * routable public addresses — is not.
 *
 * IPv4-mapped IPv6 (`::ffff:192.168.1.5`) is unwrapped first: a dual-stack
 * socket reports the peer that way, and refusing it would drop every LAN peer
 * on a machine that happens to listen on IPv6.
 */
export function isPrivateAddress(raw: string | undefined): boolean {
	const address = (raw ?? "").replace(/^::ffff:/i, "");
	if (!address) return false;
	if (address === "::1") return true;
	// Named loopback, which is what a same-machine client reports on some stacks.
	if (address === "localhost") return true;
	const parts = address.split(".");
	if (parts.length !== 4) {
		// IPv6: a unique-local (fc00::/7) or link-local (fe80::/10) address is
		// on a network the person runs; anything else is not ours to judge here.
		return /^f[cd][0-9a-f]{0,2}:/i.test(address) || /^fe[89ab][0-9a-f]?:/i.test(address);
	}
	const [a, b] = parts.map(Number);
	if (parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
	if (a === 127) return true; // loopback
	if (a === 10) return true; // 10/8
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
	if (a === 192 && b === 168) return true; // 192.168/16
	if (a === 169 && b === 254) return true; // link-local
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT — Tailscale
	return false;
}

/**
 * Both ends of one accepted connection are on a private network.
 *
 * The LOCAL address matters as much as the remote one: a listener on `0.0.0.0`
 * accepts a connection that arrived on the public NIC, and its local address
 * names that NIC. Checking only the remote peer would admit a stranger who
 * reached the machine's public IP.
 */
export function privateConnection(localAddress: string | undefined, remoteAddress: string | undefined): boolean {
	return isPrivateAddress(localAddress) && isPrivateAddress(remoteAddress);
}

/**
 * Is a LAN listener demanded by the environment (or an explicit confirmation)?
 *
 * `1` and `true` both open it — those are the two ways a person writes "on" in an
 * environment variable, and a server that stays on loopback because someone typed
 * `true` instead of `1` fails silently in the one case where the user's intent was
 * explicit.
 *
 * Everything else is off, including `0`, `false` and the empty string: the check is
 * a whitelist of opt-ins, so a typo cannot widen the listener.
 */
export function lanRequested(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = env[LAN_ENV]?.trim().toLowerCase();
	return value === "1" || value === "true";
}

/**
 * Bind address for a listener, plus the accept-time gate when it is wide.
 *
 * `confirmLan` is the caller's own opt-in (a stored setting, a dialog answer).
 * Either it or `MUSEPI_LAN=1` opens the LAN; without both the answer is
 * loopback, and a caller asking for `0.0.0.0` gets loopback instead of an
 * error — a server that refuses to start because somebody left a value in a
 * config file is worse than one that starts safe and says so.
 *
 * `requested` exists because a caller may already hold a bind address of its
 * own (the web handle takes `options.host`). It is honoured only when it is
 * loopback: a non-loopback value is evidence of intent, not permission.
 */
export function listenHostFor(
	server: Server,
	options: { confirmLan?: boolean; env?: NodeJS.ProcessEnv; onRejected?: (reason: string) => void } = {},
): string {
	const env = options.env ?? process.env;
	const wantsLan = options.confirmLan === true || lanRequested(env);
	if (!wantsLan) return "127.0.0.1";
	// Layer 3. Attached to the SERVER, so it runs for every accepted connection
	// whichever listener produced it — `tls.Server` emits `connection` too (it
	// wraps the secured socket and re-emits the base event), which is why the
	// collab relay's TLS twin needs no second call site.
	server.on("connection", (socket: Socket) => {
		if (privateConnection(socket.localAddress, socket.remoteAddress)) return;
		options.onRejected?.(
			`refused ${socket.remoteAddress ?? "unknown"} reached on ${socket.localAddress ?? "unknown"}: not a private network`,
		);
		socket.destroy();
	});
	return "0.0.0.0";
}
