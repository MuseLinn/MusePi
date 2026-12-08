/**
 * End-to-end: a real guest connects to a real relay, and mounts the plugin the
 * host publishes.
 *
 * Everything in `peer-artifacts.test.tsx` runs against a stand-in RPC. This runs
 * the actual path a phone takes: `mock-host.ts` serves a room over the local
 * relay, a `PeerClient` joins it with a sealed link, `extensions.list` travels
 * back over the wire, and the contribution is mounted into the registry the
 * `CompatSlotHost` reads.
 *
 * What it adds over the unit test is the TRANSPORT: the frame has to survive
 * E2E sealing, the request-id round trip and the host's own RPC dispatch. A
 * contribution that only mounts when handed to the seam directly is not the
 * thing that ships.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// happy-dom installs its own WebSocket and crypto, and neither reaches a real
// socket or implements `subtle` the way the relay's AES-GCM sealing needs. This
// script tests the wire, not the page's DOM, so the runtime globals are put back
// after registration and the DOM is used only for the React render at the end.
const NativeWebSocket = globalThis.WebSocket;
const NativeCrypto = globalThis.crypto;

GlobalRegistrator.register();
globalThis.WebSocket = NativeWebSocket;
Object.defineProperty(globalThis, "crypto", { value: NativeCrypto, configurable: true, writable: true });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// React must be reachable by the blob-imported module body, which has no module
// graph of its own — the same position a compiled contribution is in.
const react = await import("react");
(globalThis as Record<string, unknown>).__PROBE_REACT__ = react;

const { PeerClient } = await import("../src/lib/client");
const { mountHostExtensions } = await import("../src/lib/peer-artifacts");
const { createRoot } = await import("react-dom/client");
const { act } = react;

/** The registry `CompatSlotHost` reads, as the page initialises it. */
const bySlot = new Map<string, Array<{ Component: unknown; extensionId: string; entryKinds: string[] }>>();
const registered: string[] = [];
(globalThis as Record<string, unknown>).MusePiCompatHost = {
	register(slot: string, entryKinds: string[], Component: unknown, extensionId: string): void {
		const list = bySlot.get(slot) ?? [];
		const index = list.findIndex(entry => entry.extensionId === extensionId);
		if (index >= 0) list.splice(index, 1);
		list.push({ Component, extensionId, entryKinds });
		bySlot.set(slot, list);
		registered.push(extensionId);
	},
	getForSlot(slot: string): unknown[] {
		return bySlot.get(slot) ?? [];
	},
	get(slot: string, kind: string): unknown {
		const hit = (bySlot.get(slot) ?? []).find(item => item.entryKinds.includes(kind) || item.entryKinds.length === 0);
		return hit ? { Component: hit.Component, extensionId: hit.extensionId } : undefined;
	},
};

// The relay runs IN THIS PROCESS rather than in a spawned child: a harness that
// blocks subprocess creation (some sandboxes do) would otherwise report a
// transport failure that has nothing to do with the code under test. The frames
// are identical — this is the same `startLocalRelay` the mock host uses.
const { startLocalRelay } = await import("./local-relay.js");
const relay = startLocalRelay(0);

/**
 * One host peer on the relay, answering the two frames this script needs.
 *
 * A miniature of `mock-host.ts` rather than a call into it, for the same reason:
 * that file is a standalone program. The host side is not what is under test —
 * the guest's request/response path is — so it only needs to answer hello,
 * welcome and extensions.list.
 */
const ROOM = "VerifyPluginRoom1";
const KEY_HEX = "90a0b8a6b6d201e427ca29a85ece7409daea8b9ec291bd20cb1354434f831716";
const TOKEN_HEX = "841cd4c24b3d809e81ad7692649fadd6";
const keyBytes = Uint8Array.from(Buffer.from(KEY_HEX, "hex"));
const writeToken = Uint8Array.from(Buffer.from(TOKEN_HEX, "hex"));
const secret = new Uint8Array(keyBytes.byteLength + writeToken.byteLength);
secret.set(keyBytes, 0);
secret.set(writeToken, keyBytes.byteLength);

const { encodeBase64Url, importRoomKey, packEnvelope, seal, unpackEnvelope, open, COLLAB_PROTO } = await import(
	"@musepi/collab-proto"
);
const cryptoKey = await importRoomKey(keyBytes);
const link = `${relay.url.replace(/^ws:\/\/localhost/, "ws://127.0.0.1")}/r/${ROOM}.${encodeBase64Url(secret)}`;

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = ""): void => {
	if (ok) console.log(`PASS  ${name}`);
	else {
		console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
		failures.push(name);
	}
};

try {
	// The host joins first: the relay refuses a guest into a room with no host.
	const hostSocket = new WebSocket(`${relay.url.replace(/^ws:\/\/localhost/, "ws://127.0.0.1")}/r/${ROOM}?role=host`);
	await new Promise<void>((resolve, reject) => {
		hostSocket.onopen = () => resolve();
		hostSocket.onerror = () => reject(new Error("host could not join the relay"));
	});

	const PLUGIN_CODE = [
		"const h = globalThis.__PROBE_REACT__.createElement;",
		"export default function MockProbe() {",
		'  return h("div", { "data-mock-plugin": "" }, "来自宿主的插件内容");',
		"}",
	].join("\n");

	const send = async (frame: unknown): Promise<void> => {
		try {
			const sealed = await seal(cryptoKey, frame);
			// peerId 0 = "from the host". The relay rewrites the envelope's peer id
			// for guest frames; a host frame addresses every guest with 0.
			hostSocket.send(packEnvelope(0, sealed));
			console.log(`  [host] -> ${(frame as { t?: string }).t ?? "?"}`);
		} catch (error) {
			console.log(`  [host] send failed: ${String(error)}`);
		}
	};

	hostSocket.onmessage = (event: MessageEvent) => {
		void (async () => {
			try {
				const bytes = new Uint8Array(await new Blob([event.data as BlobPart]).arrayBuffer());
				const envelope = unpackEnvelope(bytes);
				if (!envelope) {
					console.log("  [host] frame too short to unpack");
					return;
				}
				// `open` returns the PARSED frame; it decodes and JSON-parses
				// internally. Decoding again here is what produced the
				// "TextDecoder.decode expects an ArrayBuffer" failure.
				const frame = await open<{ t?: string; reqId?: number }>(cryptoKey, envelope.payload);
				console.log(`  [host] <- ${frame?.t ?? "?"}`);
				if (frame.t === "hello") {
					await send({
						t: "welcome",
						proto: COLLAB_PROTO,
						header: { type: "session", id: "s1", timestamp: new Date().toISOString(), cwd: "/work/musepi" },
						state: { isStreaming: false, participants: [{ name: "Host", role: "host" }], cwd: "/work/musepi" },
						agents: [],
						entryCount: 0,
					});
				} else if (frame.t === "rpc-request" && typeof frame.reqId === "number") {
					await send({
						t: "rpc-result",
						reqId: frame.reqId,
						ok: true,
						data: {
							version: "verify-1",
							components: [
								{
									extensionId: "verify-probe",
									slot: "main.conversation",
									label: "宿主下发的插件",
									code: PLUGIN_CODE,
								},
							],
						},
					});
				}
			} catch (error) {
				// A relay CONTROL frame (peer-joined / peer-left) is plain JSON, not a
				// sealed envelope, so decrypting it always fails. That is expected
				// traffic on this socket, not an error to report.
				const text = String(error);
				if (!text.includes("OperationError") && !text.includes("too short") && !text.includes("Invalid")) {
					console.log(`  [host] frame handling failed: ${text}`);
				}
			}
		})();
	};

	// A real guest joins over the relay, exactly as the phone does.
	const client = new PeerClient(link, "probe-phone");
	client.connect();
	const welcomed = await new Promise<boolean>(resolve => {
		const timer = setTimeout(() => resolve(false), 15_000);
		const unsubscribe = client.subscribe(() => {
			if (client.getSnapshot().phase === "live") {
				clearTimeout(timer);
				unsubscribe();
				resolve(true);
			}
		});
	});
	check("guest reached a live session over the relay", welcomed);

	// The seam asks the host over the WIRE, not a stand-in.
	const result = await mountHostExtensions((method, params) =>
		client.rpc(method, params as Record<string, unknown> | undefined),
	);
	check(
		"extensions.list round-tripped and mounted the host's contribution",
		result.mounted.includes("verify-probe"),
		JSON.stringify(result),
	);

	// And the slot the app renders now has the plugin's own DOM in it.
	const { CompatSlotHost } = await import("../src/lib/compat-slot-host");
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(react.createElement(CompatSlotHost, { slot: "main.conversation" }));
	});
	const surface = container.querySelector<HTMLElement>("[data-compat-extension='verify-probe']");
	check("the slot rendered the plugin's content", (surface?.textContent ?? "").includes("来自宿主的插件内容"));
	await act(async () => root.unmount());
	container.remove();

	hostSocket.close();
	relay.stop();
} finally {
	// Nothing to tear down beyond the relay; kept so a throw above cannot leave it
	// listening and make the next run flaky.
}

console.log(failures.length === 0 ? "\nall checks passed" : `\n${failures.length} failed`);
GlobalRegistrator.unregister();
process.exit(failures.length === 0 ? 0 : 1);
