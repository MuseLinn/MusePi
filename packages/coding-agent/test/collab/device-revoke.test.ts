/**
 * Device admission over the wire: a peer claiming a device id appears in the
 * host's device directory; revoking that device disconnects it (targeted
 * error frame), drops its later frames, and refuses its re-hello — while
 * other peers keep working.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { importRoomKey } from "@musepi/pi-coding-agent/collab/crypto";
import { CollabDeviceDirectory } from "@musepi/pi-coding-agent/collab/device-directory";
import { CollabHost } from "@musepi/pi-coding-agent/collab/host";
import { COLLAB_PROTO, type CollabFrame, parseCollabLink } from "@musepi/pi-coding-agent/collab/protocol";
import { CollabSocket } from "@musepi/pi-coding-agent/collab/relay-client";
import type { InteractiveModeContext } from "@musepi/pi-coding-agent/modes/types";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";

let promptCalls = 0;

function makeHostContext(): InteractiveModeContext {
	return {
		settings: { get: () => "" },
		sessionManager: {
			getSessionId: () => "sess-1",
			getCwd: () => "/tmp",
			snapshotForReplication: () => ({
				header: { type: "session", id: "sess-1", timestamp: new Date().toISOString(), cwd: "/tmp" },
				entries: [],
			}),
			onEntryAppended: undefined,
		},
		session: {
			isStreaming: false,
			queuedMessageCount: 0,
			sessionName: "test",
			model: undefined,
			thinkingLevel: undefined,
			subscribe: () => () => {},
			emitNotice: () => {},
			promptCustomMessage: () => {
				promptCalls++;
				return Promise.resolve();
			},
			abort: () => Promise.resolve(),
		},
		eventBus: undefined,
		statusLine: {
			setCollabStatus: () => {},
			invalidate: () => {},
			getCachedContextBreakdown: () => ({ usedTokens: 0, contextWindow: 0 }),
		},
		ui: { requestRender: () => {} },
		showStatus: () => {},
		collabHost: undefined,
	} as unknown as InteractiveModeContext;
}

const FILTERED_FRAME_TYPES: Record<string, true> = {
	state: true,
	agents: true,
	entry: true,
	event: true,
	bus: true,
	"snapshot-chunk": true,
};

interface TestPeer {
	socket: CollabSocket;
	nextFrame(): Promise<CollabFrame>;
	close(): void;
}

async function joinAsDevicePeer(
	link: string,
	name: string,
	device?: { id: string; kind?: string; platform?: string; browser?: string },
): Promise<TestPeer> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	const writeToken = parsed.writeToken ? Buffer.from(parsed.writeToken).toString("base64url") : undefined;
	const key = await importRoomKey(parsed.key);
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "peer", key });
	const queue: CollabFrame[] = [];
	const waiters: ((frame: CollabFrame) => void)[] = [];
	socket.onFrame = frame => {
		if (FILTERED_FRAME_TYPES[frame.t]) return;
		const waiter = waiters.shift();
		if (waiter) waiter(frame);
		else queue.push(frame);
	};
	socket.onOpen = () =>
		socket.send({
			t: "hello",
			proto: COLLAB_PROTO,
			name,
			writeToken,
			...(device ? { device } : {}),
		});
	socket.connect();
	const nextFrame = (): Promise<CollabFrame> => {
		const queued = queue.shift();
		if (queued) return Promise.resolve(queued);
		const { promise, resolve } = Promise.withResolvers<CollabFrame>();
		waiters.push(resolve);
		return promise;
	};
	return { socket, nextFrame, close: () => socket.close() };
}

const peerCleanups: (() => void)[] = [];
let host: CollabHost;
const directory = new CollabDeviceDirectory();

beforeAll(async () => {
	installInMemoryRelay();
	host = new CollabHost(makeHostContext());
	host.deviceDirectory = directory;
	await host.start("ws://localhost:8787");
});

afterEach(() => {
	for (const cleanup of peerCleanups.splice(0).reverse()) cleanup();
});

afterAll(async () => {
	uninstallInMemoryRelay();
	await host.stop("test done");
});

describe("collab device directory + revoke", () => {
	it("binds a claimed device at hello and lists it online", async () => {
		const peer = await joinAsDevicePeer(host.link, "Pixel", {
			id: "phone-12345678",
			kind: "phone",
			platform: "Android",
			browser: "Chrome",
		});
		peerCleanups.push(() => peer.close());
		const welcome = await peer.nextFrame();
		expect(welcome.t).toBe("welcome");

		const devices = host.deviceList();
		const device = devices.find(d => d.id === "phone-12345678");
		expect(device?.online).toBe(true);
		expect(device?.kind).toBe("phone");
		expect(device?.platform).toBe("Android");
		expect(device?.canWrite).toBe(true);
	});

	it("revoke disconnects the device, drops its frames, and refuses re-hello", async () => {
		const peer = await joinAsDevicePeer(host.link, "Pixel", {
			id: "phone-12345678",
			kind: "phone",
		});
		peerCleanups.push(() => peer.close());
		expect((await peer.nextFrame()).t).toBe("welcome");

		const before = promptCalls;
		expect(host.revokeDevice("phone-12345678")).toBe(1);

		const errorFrame = await peer.nextFrame();
		expect(errorFrame.t).toBe("error");
		expect(errorFrame.t === "error" && errorFrame.message).toBe("device revoked");
		expect((errorFrame as { code?: string }).code).toBe("device_revoked");

		// Frames from the revoked device no longer reach the session.
		peer.socket.send({ t: "prompt", text: "should be dropped" });
		await new Promise(resolve => setTimeout(resolve, 120));
		expect(promptCalls).toBe(before);

		// Re-hello on the same revoked connection is refused even with a spoofed device id.
		peer.socket.send({
			t: "hello",
			proto: COLLAB_PROTO,
			name: "Pixel",
			device: { id: "spoofed-device-999" },
		});
		const refused = await peer.nextFrame();
		expect(refused.t).toBe("error");
		expect((refused as { code?: string }).code).toBe("device_revoked");

		const device = host.deviceList().find(d => d.id === "phone-12345678");
		expect(device?.online).toBe(false);
		expect(device?.revoked).toBe(true);

		// A different device is unaffected.
		const other = await joinAsDevicePeer(host.link, "Laptop", { id: "laptop-87654321" });
		peerCleanups.push(() => other.close());
		expect((await other.nextFrame()).t).toBe("welcome");
	});
});
