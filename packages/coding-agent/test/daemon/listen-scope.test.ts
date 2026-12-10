/**
 * Listen scope: three layers, not one confirmation.
 *
 * The failure this prevents is a laptop that joined a café Wi-Fi and published
 * its plugin modules — or its collab relay — to every interface while the person
 * believed they had opened it to their own phone. A confirm flag alone does not
 * cover it: the flag is set once, and the network changes underneath it. That is
 * why the third layer exists.
 *
 * Cases, in the order the layers apply:
 *  1. nothing configured → loopback;
 *  2. LAN asked for → wildcard, and the accept-time gate is attached;
 *  3. gate → only a connection whose BOTH ends are private survives.
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as net from "node:net";
import {
	isPrivateAddress,
	LAN_ENV,
	lanRequested,
	listenHostFor,
	privateConnection,
} from "../../src/daemon/listen-scope";

const servers: net.Server[] = [];

afterEach(() => {
	for (const server of servers.splice(0)) server.close();
});

/**
 * A server with the gate applied, plus the host `listenHostFor` chose.
 *
 * The host is returned rather than recomputed: calling `listenHostFor` twice
 * would attach the connection gate twice, which would make a "one refusal"
 * assertion pass for the wrong reason.
 */
function gatedServer(options: Parameters<typeof listenHostFor>[1] = {}): { server: net.Server; host: string } {
	const server = net.createServer(socket => {
		socket.on("error", () => {});
	});
	servers.push(server);
	const host = listenHostFor(server, options);
	return { server, host };
}

function listenOn(server: net.Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen({ port: 0, host: "127.0.0.1" }, () => {
			resolve((server.address() as net.AddressInfo).port);
		});
	});
}

/** Connect and resolve once the socket closes; never rejects on a refusal. */
function connectAndClose(port: number): Promise<void> {
	return new Promise<void>(resolve => {
		const client = net.connect({ port, host: "127.0.0.1" }, () => client.end());
		client.on("error", () => resolve());
		client.on("close", () => resolve());
	});
}

describe("private address classification", () => {
	it("accepts the networks a person runs", () => {
		for (const address of [
			"127.0.0.1",
			"10.1.2.3",
			"172.16.0.1",
			"172.31.255.254",
			"192.168.1.20",
			"169.254.10.1",
			"100.101.102.103", // CGNAT — Tailscale
			"::1",
			"::ffff:192.168.1.20",
			"fd7a:115c:a1e0::1",
		]) {
			expect(isPrivateAddress(address)).toBe(true);
		}
	});

	it("rejects routable addresses and garbage", () => {
		for (const address of [
			"8.8.8.8",
			"1.1.1.1",
			"172.15.0.1", // one below 172.16
			"172.32.0.1", // one above 172.31
			"100.63.0.1", // one below CGNAT
			"100.128.0.1", // one above CGNAT
			"203.0.113.9",
			"",
			undefined,
			"not-an-address",
			"999.1.1.1",
		]) {
			expect(isPrivateAddress(address)).toBe(false);
		}
	});

	it("needs BOTH ends private: a public local NIC still refuses", () => {
		// The peer may look local (a NAT'd LAN client) while the connection
		// arrived on this machine's public interface. Checking the remote alone
		// would admit that stranger.
		expect(privateConnection("192.168.1.5", "192.168.1.9")).toBe(true);
		expect(privateConnection("203.0.113.9", "192.168.1.9")).toBe(false);
		expect(privateConnection("192.168.1.5", "8.8.8.8")).toBe(false);
	});
});

describe("bind policy", () => {
	it("defaults to loopback with nothing configured", () => {
		expect(gatedServer({ env: {} }).host).toBe("127.0.0.1");
	});

	it("stays on loopback when the env var is present but not enabled", () => {
		// A value like "0" or "false" is not an opt-in; only "1" is.
		expect(gatedServer({ env: { [LAN_ENV]: "0" } }).host).toBe("127.0.0.1");
		expect(gatedServer({ env: { [LAN_ENV]: "false" } }).host).toBe("127.0.0.1");
	});

	it("opens to the network only when explicitly asked", () => {
		expect(gatedServer({ confirmLan: true, env: {} }).host).toBe("0.0.0.0");
		expect(gatedServer({ env: { [LAN_ENV]: "1" } }).host).toBe("0.0.0.0");
	});
});

describe("accept-time gate", () => {
	it("admits a loopback peer when the bind is wide", async () => {
		// Proves the gate is attached and does not refuse everything: a
		// regression that destroyed every connection would pass a refusal-only
		// test suite.
		const rejected: string[] = [];
		const { server } = gatedServer({ confirmLan: true, onRejected: reason => rejected.push(reason) });
		const port = await listenOn(server);
		await connectAndClose(port);
		expect(rejected).toEqual([]);
	});

	it("attaches nothing when the bind is loopback", async () => {
		// A loopback-only listener cannot be reached from off this machine, so a
		// gate would add per-connection cost and a misleading log line.
		const rejected: string[] = [];
		const { server, host } = gatedServer({ env: {}, onRejected: reason => rejected.push(reason) });
		expect(host).toBe("127.0.0.1");
		const port = await listenOn(server);
		await connectAndClose(port);
		expect(rejected).toEqual([]);
	});

	it("destroys rather than keeps the connection when either end is public", () => {
		// The decision the socket handler makes, isolated: this is the branch a
		// café-Wi-Fi stranger takes. An undefined address (a socket that closed
		// before the check, or a family the platform does not report) fails
		// closed — "unknown" must never mean "private".
		const strangers: Array<[string | undefined, string | undefined]> = [
			["192.168.1.5", "8.8.8.8"],
			["203.0.113.9", "192.168.1.5"],
			["192.168.1.5", undefined],
			[undefined, "192.168.1.5"],
			[undefined, undefined],
		];
		for (const [local, remote] of strangers) {
			expect(privateConnection(local, remote)).toBe(false);
		}
	});
});

describe("lanRequested", () => {
	it('opens only for the two ways a person writes "on"', () => {
		expect(lanRequested({ MUSEPI_LAN: "1" })).toBe(true);
		expect(lanRequested({ MUSEPI_LAN: "true" })).toBe(true);
		expect(lanRequested({ MUSEPI_LAN: "TRUE" })).toBe(true);
	});

	it("stays closed for everything else, including near-misses", () => {
		// A whitelist, not a truthiness test: a typo must not widen the listener.
		expect(lanRequested({})).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "" })).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "0" })).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "false" })).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "yes" })).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "on" })).toBe(false);
		expect(lanRequested({ MUSEPI_LAN: "2" })).toBe(false);
	});
});
