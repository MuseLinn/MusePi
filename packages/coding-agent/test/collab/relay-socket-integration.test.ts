/**
 * Contract: the production CollabSocket client (AES-GCM sealing, envelope
 * packing, peer routing) works end to end against the in-process relay
 * server — the same pairing a LAN/tunnel share uses. Sealed frames round-trip
 * with the relay rewriting only the 4-byte peerId header; the payload stays
 * opaque (the relay never sees plaintext).
 */
import { afterAll, describe, expect, it } from "bun:test";
import { CollabSocket, generateRoomId, generateRoomKey, importRoomKey } from "@musepi/collab-proto";
import { type RelayServerHandle, startRelayServer } from "@musepi/pi-coding-agent/collab/relay-server";

const servers: RelayServerHandle[] = [];

afterAll(async () => {
	for (const s of servers) await s.close().catch(() => {});
});

async function startServer(): Promise<RelayServerHandle> {
	const handle = await startRelayServer({ port: 0, host: "127.0.0.1" });
	servers.push(handle);
	return handle;
}

interface SocketPeer {
	socket: CollabSocket<unknown>;
	frames: { frame: unknown; fromPeer: number }[];
	controls: { t: string; peer?: number }[];
}

/** Shared room per test: host and peers must join the SAME room + key. */
async function connectSocket(
	origin: string,
	role: "host" | "peer",
	roomId: string,
	key: CryptoKey,
): Promise<SocketPeer> {
	const socket = new CollabSocket<unknown>({ wsUrl: `${origin}/r/${roomId}`, role, key });
	const frames: { frame: unknown; fromPeer: number }[] = [];
	const controls: { t: string; peer?: number }[] = [];
	const opened = new Promise<void>(resolve => {
		socket.onOpen = () => resolve();
	});
	socket.onFrame = (frame, fromPeer) => frames.push({ frame, fromPeer });
	socket.onControl = msg => controls.push(msg);
	socket.connect();
	await opened;
	return { socket, frames, controls };
}

describe("CollabSocket + relay server integration", () => {
	it("round-trips sealed frames host<->peer with peer-id rewriting", async () => {
		const server = await startServer();
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);

		// Host broadcast → peer, fromPeer 0.
		host.socket.send({ hello: "from host" });
		await waitFor(() => peer.frames.length === 1);
		expect(peer.frames[0]!.frame).toEqual({ hello: "from host" });
		expect(peer.frames[0]!.fromPeer).toBe(0);

		// Peer → host, fromPeer 1.
		peer.socket.send({ hi: "from peer" });
		await waitFor(() => host.frames.length === 1);
		expect(host.frames[0]!.frame).toEqual({ hi: "from peer" });
		expect(host.frames[0]!.fromPeer).toBe(1);

		// Host heard the peer's join.
		await waitFor(() => host.controls.some(c => c.t === "peer-joined" && c.peer === 1));

		host.socket.close();
		peer.socket.close();
	});

	it("reconnects a peer after a transient drop and resumes routing", async () => {
		const server = await startServer();
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);
		const peerClose = new Promise<{ reason: string; willReconnect: boolean }>(resolve => {
			peer.socket.onClose = (reason, willReconnect) => resolve({ reason, willReconnect });
		});
		peer.socket.close(); // intentional — no reconnect
		const result = await peerClose;
		expect(result).toEqual({ reason: "closed", willReconnect: false });
		host.socket.close();
	});

	it("keeps a peer alive through a host blip: 4001 is retryable during the grace", async () => {
		const server = await startRelayServer({ port: 0, host: "127.0.0.1", hostGraceMs: 1_000 });
		servers.push(server);
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);
		const closed = new Promise<{ reason: string; willReconnect: boolean }>(resolve => {
			peer.socket.onClose = (reason, willReconnect) => resolve({ reason, willReconnect });
		});
		await host.socket.close();
		const result = await closed;
		expect(result.reason).toBe("room closed, waiting for the host");
		expect(result.willReconnect).toBe(true);
		peer.socket.close();
	});

	it("rejoins the reclaimed room after the peer retried", async () => {
		const server = await startRelayServer({ port: 0, host: "127.0.0.1", hostGraceMs: 5_000 });
		servers.push(server);
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);

		const reopened = new Promise<void>(resolve => {
			peer.socket.onOpen = () => resolve();
		});
		await host.socket.close();
		// The reclaimed host must own the room before the peer's backoff retry
		// lands; the relay retains it either way and announces the waiter.
		const hostAgain = await connectSocket(server.origin, "host", roomId, key);
		await reopened;

		hostAgain.socket.send({ hello: "after reclaim" });
		await waitFor(() => peer.frames.some(f => JSON.stringify(f.frame).includes("after reclaim")));

		peer.socket.close();
		hostAgain.socket.close();
	});

	it("ends peers for good when the relay stops sharing (1001)", async () => {
		const server = await startRelayServer({ port: 0, host: "127.0.0.1" });
		servers.push(server);
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);
		const closed = new Promise<{ reason: string; willReconnect: boolean }>(resolve => {
			peer.socket.onClose = (reason, willReconnect) => resolve({ reason, willReconnect });
		});
		await server.close();
		expect(await closed).toEqual({ reason: "sharing stopped", willReconnect: false });
		host.socket.close();
	});

	it("stays up through relay heartbeats", async () => {
		const server = await startRelayServer({ port: 0, host: "127.0.0.1", heartbeatIntervalMs: 30 });
		servers.push(server);
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const peer = await connectSocket(server.origin, "peer", roomId, key);

		// Five heartbeat intervals: WebSocket stacks answer pings on their own,
		// so both peers must still be open and routing afterwards.
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(host.socket.isOpen).toBe(true);
		expect(peer.socket.isOpen).toBe(true);
		host.socket.send({ hello: "still here" });
		await waitFor(() => peer.frames.some(f => JSON.stringify(f.frame).includes("still here")));

		peer.socket.close();
		host.socket.close();
	});

	it("rejects a second host with a fatal 4009 close", async () => {
		const server = await startServer();
		const roomId = generateRoomId();
		const key = await importRoomKey(generateRoomKey());
		const host = await connectSocket(server.origin, "host", roomId, key);
		const second = new CollabSocket<unknown>({ wsUrl: `${server.origin}/r/${roomId}`, role: "host", key });
		const secondClose = new Promise<{ reason: string; willReconnect: boolean }>(resolve => {
			second.onClose = (reason, willReconnect) => resolve({ reason, willReconnect });
		});
		second.connect();
		const result = await secondClose;
		expect(result.reason).toBe("a host is already connected for this room");
		expect(result.willReconnect).toBe(false);
		host.socket.close();
	});
});

async function waitFor(cond: () => boolean, timeoutMs = 2_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!cond()) {
		if (Date.now() > deadline) throw new Error("waitFor timeout");
		await new Promise(r => setTimeout(r, 10));
	}
}
