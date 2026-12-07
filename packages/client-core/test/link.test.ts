import { describe, expect, it } from "bun:test";
import {
	encodeBase64Url,
	formatCollabLink,
	generateRoomId,
	packEnvelope,
	parseCollabLink,
	rewriteEnvelopePeer,
	unpackEnvelope,
} from "@musepi/collab-proto";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const KEY_TEXT = encodeBase64Url(KEY);
/** A write token, sized like a real one (16 bytes). */
const TOKEN_BYTES = Uint8Array.from({ length: 16 }, (_, i) => 0xc0 + i);
/** `base64url(key ∥ token)` — the only secret a link carries now. */
const SECRET_TEXT = (() => {
	const joined = new Uint8Array(KEY.byteLength + TOKEN_BYTES.byteLength);
	joined.set(KEY, 0);
	joined.set(TOKEN_BYTES, KEY.byteLength);
	return encodeBase64Url(joined);
})();
const ROOM = "AbCdEf123456_-Xy";

describe("collab link parsing", () => {
	it("parses a bare roomId.key link against the relay it is given", () => {
		const parsed = parseCollabLink(`${ROOM}.${SECRET_TEXT}`, "wss://relay.example.com");
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(parsed.roomId).toBe(ROOM);
		expect(parsed.key).toEqual(KEY);
	});

	it("parses a legacy bare roomId#key link against the relay it is given", () => {
		const parsed = parseCollabLink(`${ROOM}#${SECRET_TEXT}`, "wss://relay.example.com");
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(parsed.roomId).toBe(ROOM);
		expect(parsed.key).toEqual(KEY);
	});

	it("infers wss for scheme-less custom hosts", () => {
		const parsed = parseCollabLink(`relay.example.com:8443/r/${ROOM}#${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com:8443/r/${ROOM}`);
	});

	it("allows plain ws:// for localhost", () => {
		const parsed = parseCollabLink(`ws://localhost:7466/r/${ROOM}#${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`ws://localhost:7466/r/${ROOM}`);
	});

	it("rejects plain ws:// for non-localhost hosts", () => {
		expect("error" in parseCollabLink(`ws://relay.example.com/r/${ROOM}#${KEY_TEXT}`)).toBe(true);
	});

	it("rejects keys that are not 32 or 48 base64url bytes", () => {
		const shortKey = encodeBase64Url(new Uint8Array(16));
		expect("error" in parseCollabLink(`${ROOM}#${shortKey}`)).toBe(true);
		const midKey = encodeBase64Url(new Uint8Array(40));
		expect("error" in parseCollabLink(`${ROOM}#${midKey}`)).toBe(true);
	});

	it("refuses a bare link when no relay is configured or supplied", () => {
		const parsed = parseCollabLink(`${ROOM}.${SECRET_TEXT}`);
		// Nothing in the string names a host, and this build ships no default
		// relay, so the only honest answer is to name what is missing.
		expect("error" in parsed && /collab\.relayUrl/.test(parsed.error)).toBe(true);
	});

	it("splits full-link fragments into key and write token", () => {
		const token = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 + i);
		const full = parseCollabLink(formatCollabLink("wss://relay.example.com", ROOM, KEY, token));
		if ("error" in full) throw new Error(full.error);
		expect(full.key).toEqual(KEY);
		expect(full.writeToken).toEqual(token);

		// A bare-key (view) link is no longer produced, and the parser refuses the
		// form outright rather than handing back a peer that could not write.
		const bare = `wss://relay.example.com/r/${ROOM}#${token}`;
		const refused = parseCollabLink(bare);
		expect("error" in refused && /read-only links are no longer accepted/.test(refused.error)).toBe(true);
	});

	it("parses web deep links (https://<relay>/#<link>)", () => {
		const bare = parseCollabLink(`https://relay.example.com/#${ROOM}#${SECRET_TEXT}`);
		if ("error" in bare) throw new Error(bare.error);
		// The page origin is the relay a bare inner link belongs to, so a deep
		// link names its own host even without a configured default.
		expect(bare.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(bare.key).toEqual(KEY);

		const custom = parseCollabLink(`https://relay.example.com:8443/#relay.example.com:8443/r/${ROOM}#${SECRET_TEXT}`);
		if ("error" in custom) throw new Error(custom.error);
		expect(custom.wsUrl).toBe(`wss://relay.example.com:8443/r/${ROOM}`);

		const local = parseCollabLink(`http://localhost:7466/#ws://localhost:7466/r/${ROOM}#${SECRET_TEXT}`);
		if ("error" in local) throw new Error(local.error);
		expect(local.wsUrl).toBe(`ws://localhost:7466/r/${ROOM}`);
	});

	it("parses custom web UI wrappers by their relay fragment", () => {
		const parsed = parseCollabLink(`http://web.example/collab/#relay.example.com:8443/r/${ROOM}.${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com:8443/r/${ROOM}`);
	});

	it("parses split web UI wrappers with full relay URLs in the fragment", () => {
		const parsed = parseCollabLink(`https://web.example/collab/#wss://relay.example.com/r/${ROOM}.${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
	});

	it("falls through invalid http wrapper fragments without reparsing them", () => {
		expect(parseCollabLink("https://web.example/#not-a-collab-link")).toEqual({
			error: "Collab link must contain a /r/<roomId> path",
		});
	});

	it("prefers browser wrapper fragments over relay-like web paths", () => {
		const inner = formatCollabLink("wss://relay.example.com", ROOM, KEY, TOKEN_BYTES);
		const parsed = parseCollabLink(`https://web.example/r/abcdefghij#${inner}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
	});

	it("parses dot-joined web deep links (https://<relay>/#<roomId>.<key>)", () => {
		const parsed = parseCollabLink(`https://relay.example.com/#${ROOM}.${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(parsed.key).toEqual(KEY);
	});

	it("parses legacy https direct relay links with key-only fragments", () => {
		const parsed = parseCollabLink(`https://relay.example.com/r/${ROOM}#${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(parsed.key).toEqual(KEY);
	});

	it("accepts %23-mangled legacy deep links (macOS Foundation re-encoding)", () => {
		const parsed = parseCollabLink(`https://relay.example.com/#${ROOM}%23${SECRET_TEXT}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${ROOM}`);
		expect(parsed.key).toEqual(KEY);
	});

	it("round-trips format → parse for public, ported, and localhost relays", () => {
		const roomId = generateRoomId();
		for (const relay of ["wss://relay.example.com", "wss://relay.example.com:8443", "ws://127.0.0.1:7466"]) {
			const link = formatCollabLink(relay, roomId, KEY, TOKEN_BYTES);
			const parsed = parseCollabLink(link);
			if ("error" in parsed) throw new Error(`${relay}: ${parsed.error}`);
			expect(parsed.roomId).toBe(roomId);
			expect(parsed.key).toEqual(KEY);
		}
	});
});

describe("collab wire envelope", () => {
	it("round-trips peer id and payload, rewrites in place", () => {
		const payload = new Uint8Array([1, 2, 3, 4, 5]);
		const envelope = packEnvelope(7, payload);
		const unpacked = unpackEnvelope(envelope);
		expect(unpacked?.peerId).toBe(7);
		expect(unpacked?.payload).toEqual(payload);
		rewriteEnvelopePeer(envelope, 42);
		const rewritten = unpackEnvelope(envelope);
		expect(rewritten?.peerId).toBe(42);
		expect(rewritten?.payload).toEqual(payload);
	});

	it("returns null for truncated envelopes", () => {
		expect(unpackEnvelope(new Uint8Array([0, 0]))).toBeNull();
	});
});
