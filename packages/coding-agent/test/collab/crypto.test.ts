import { describe, expect, it } from "bun:test";
import { generateRoomKey, generateWriteToken, importRoomKey, open, seal } from "@musepi/pi-coding-agent/collab/crypto";
import {
	type CollabFrame,
	formatCollabLink,
	formatCollabWebLink,
	generateRoomId,
	packEnvelope,
	parseCollabLink,
	rewriteEnvelopePeer,
	unpackEnvelope,
} from "@musepi/pi-coding-agent/collab/protocol";

describe("collab crypto", () => {
	it("round-trips a frame through seal/open", async () => {
		const key = await importRoomKey(generateRoomKey());
		const frame: CollabFrame = { t: "prompt", text: "check bun.lock — and ünïcode 🚀" };
		const sealed = await seal(key, frame);
		expect(await open<CollabFrame>(key, sealed)).toEqual(frame);
	});

	it("rejects tampered ciphertext", async () => {
		const key = await importRoomKey(generateRoomKey());
		const sealed = await seal(key, { t: "abort" });
		sealed[sealed.length - 1]! ^= 0xff;
		await expect(open(key, sealed)).rejects.toThrow();
	});

	it("rejects frames sealed with a different key", async () => {
		const sealed = await seal(await importRoomKey(generateRoomKey()), { t: "abort" });
		const otherKey = await importRoomKey(generateRoomKey());
		await expect(open(otherKey, sealed)).rejects.toThrow();
	});
});

describe("collab link format", () => {
	const key = generateRoomKey();

	/** One token for the whole file: a hand-built secret must be stable across calls. */
	const fileToken = generateWriteToken();

	/** base64url(key ∥ token) — the only secret layout a link carries now. */
	function secretText(roomKey: Uint8Array): string {
		const joined = new Uint8Array(roomKey.byteLength + fileToken.byteLength);
		joined.set(roomKey, 0);
		joined.set(fileToken, roomKey.byteLength);
		return Buffer.from(joined).toString("base64url");
	}
	const roomId = generateRoomId();

	it("refuses a bare link without a relay and resolves one that names its origin", () => {
		// No relay is published by this build, so a bare `<roomId>.<key>` link
		// cannot be produced: there is no origin to collapse onto.
		expect(() => formatCollabLink("", roomId, key, fileToken)).toThrow(/Invalid relay URL/);
		const bare = `${roomId}.${secretText(key)}`;
		expect("error" in parseCollabLink(bare)).toBe(true);
		const parsed = parseCollabLink(bare, "wss://relay.example.com");
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
		expect(parsed.roomId).toBe(roomId);
		expect(parsed.key).toEqual(key);
	});

	it("drops the wss scheme for custom relays and infers it on parse", () => {
		const link = formatCollabLink("wss://relay.example.com:8443", roomId, key, fileToken);
		expect(link.startsWith("relay.example.com:8443/r/")).toBe(true);
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com:8443/r/${roomId}`);
	});

	it("keeps full ws:// URLs for localhost relays", () => {
		const link = formatCollabLink("ws://localhost:7475", roomId, key, fileToken);
		expect(link.startsWith("ws://localhost:7475/r/")).toBe(true);
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`ws://localhost:7475/r/${roomId}`);
	});

	it("rewrites https relay URLs to wss", () => {
		const parsed = parseCollabLink(`https://relay.example.com/r/${roomId}#${secretText(key)}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
	});

	it("rejects plain ws:// for non-localhost hosts", () => {
		const parsed = parseCollabLink(`ws://relay.example.com/r/${roomId}#${secretText(key)}`);
		expect("error" in parsed && parsed.error.includes("wss://")).toBe(true);
	});

	it("rejects keys that are not 32 base64url bytes", () => {
		expect("error" in parseCollabLink(`${roomId}.dG9vc2hvcnQ`)).toBe(true);
		expect("error" in parseCollabLink(`${roomId}.not+base64url/`)).toBe(true);
	});

	it("accepts legacy #-separated links", () => {
		const keyText = secretText(key);
		for (const legacy of [
			`relay.example.com:8443/r/${roomId}#${keyText}`,
			// A bare `<roomId>#<key>` has no origin; it resolves only against a
			// relay supplied by the caller (see the explicit-relay test below).
			`https://relay.example.com/#${roomId}#${keyText}`,
		]) {
			const parsed = parseCollabLink(legacy);
			if ("error" in parsed) throw new Error(`${legacy}: ${parsed.error}`);
			expect(parsed.roomId).toBe(roomId);
			expect(Buffer.from(parsed.key)).toEqual(Buffer.from(key));
		}
	});

	it("accepts %23-mangled legacy deep links (macOS Foundation re-encoding)", () => {
		const keyText = secretText(key);
		const parsed = parseCollabLink(`https://relay.example.com/#${roomId}%23${keyText}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
		expect(Buffer.from(parsed.key)).toEqual(Buffer.from(key));
	});

	it("renders web deep links that parse back to the same room", () => {
		for (const relay of ["wss://relay.example.com", "wss://relay.example.com:8443", "ws://localhost:7475"]) {
			const webLink = formatCollabWebLink(relay, roomId, key, fileToken);
			const direct = parseCollabLink(formatCollabLink(relay, roomId, key, fileToken));
			const viaWeb = parseCollabLink(webLink);
			if ("error" in direct) throw new Error(direct.error);
			if ("error" in viaWeb) throw new Error(viaWeb.error);
			expect(webLink.startsWith(relay === "ws://localhost:7475" ? "http://" : "https://")).toBe(true);
			expect(webLink.includes("/#")).toBe(true);
			expect(viaWeb.wsUrl).toBe(direct.wsUrl);
			expect(viaWeb.roomId).toBe(roomId);
			expect(Buffer.from(viaWeb.key)).toEqual(Buffer.from(key));
		}
	});

	it("wraps custom relay links in an explicit web UI origin", () => {
		const webLink = formatCollabWebLink(
			"wss://relay.example.com:8443",
			roomId,
			key,
			fileToken,
			"https://web.example",
		);
		expect(webLink.startsWith("https://web.example/#relay.example.com:8443/r/")).toBe(true);
		const parsed = parseCollabLink(webLink);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com:8443/r/${roomId}`);
	});

	it("parses non-local http web UI wrappers by their relay fragment", () => {
		const keyText = secretText(key);
		const parsed = parseCollabLink(`http://web.example/collab/#relay.example.com:8443/r/${roomId}.${keyText}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com:8443/r/${roomId}`);
	});

	it("parses split web UI wrappers with full relay URLs in the fragment", () => {
		const keyText = secretText(key);
		const parsed = parseCollabLink(`https://web.example/collab/#wss://relay.example.com/r/${roomId}.${keyText}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
	});

	it("falls through invalid http wrapper fragments without reparsing them", () => {
		expect(parseCollabLink("https://web.example/#not-a-collab-link")).toEqual({
			error: "Collab link must contain a /r/<roomId> path",
		});
	});

	it("prefers browser wrapper fragments over relay-like web paths", () => {
		const inner = formatCollabLink("wss://relay.example.com", roomId, key, fileToken);
		const parsed = parseCollabLink(`https://web.example/r/abcdefghij#${inner}`);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
	});

	it("parses the scheme-less display form of web deep links", () => {
		const parsed = parseCollabLink(
			`relay.example.com/#${formatCollabLink("wss://relay.example.com", roomId, key, fileToken)}`,
		);
		if ("error" in parsed) throw new Error(parsed.error);
		expect(parsed.wsUrl).toBe(`wss://relay.example.com/r/${roomId}`);
		expect(Buffer.from(parsed.key)).toEqual(Buffer.from(key));
	});

	it("embeds the write token, and refuses a link without one", () => {
		const token = generateWriteToken();
		const full = parseCollabLink(formatCollabLink("wss://relay.example.com", roomId, key, token));
		if ("error" in full) throw new Error(full.error);
		expect(Buffer.from(full.key)).toEqual(Buffer.from(key));
		expect(Buffer.from(full.writeToken ?? new Uint8Array())).toEqual(Buffer.from(token));

		// The bare-key (view) link is retired: the parser refuses it rather than
		// handing back a peer that could not write.
		const refused = parseCollabLink(`wss://relay.example.com/r/${roomId}#${Buffer.from(key).toString("base64url")}`);
		expect("error" in refused && /read-only links are no longer accepted/.test(refused.error)).toBe(true);
	});

	it("carries the write token through web deep links", () => {
		const token = generateWriteToken();
		const parsed = parseCollabLink(formatCollabWebLink("wss://relay.example.com", roomId, key, token));
		if ("error" in parsed) throw new Error(parsed.error);
		expect(Buffer.from(parsed.key)).toEqual(Buffer.from(key));
		expect(Buffer.from(parsed.writeToken ?? new Uint8Array())).toEqual(Buffer.from(token));
	});

	it("rejects secrets that are neither 32 nor 48 bytes", () => {
		const bad = Buffer.alloc(40, 1).toString("base64url");
		expect("error" in parseCollabLink(`${roomId}#${bad}`)).toBe(true);
	});

	it("keeps the key out of web-link path and query", () => {
		const webLink = formatCollabWebLink("wss://relay.example.com", roomId, key, fileToken);
		const url = new URL(webLink);
		expect(url.origin).toBe("https://relay.example.com");
		expect(url.pathname).toBe("/");
		expect(url.search).toBe("");
		expect(url.hash).toBe(`#relay.example.com/r/${roomId}.${secretText(key)}`);
	});

	it("normalizes explicit web UI roots, paths, trailing slashes, and ports", () => {
		const rootLink = formatCollabWebLink("wss://relay.example.com", roomId, key, fileToken, " https://web.example/ ");
		expect(rootLink.startsWith("https://web.example/#")).toBe(true);

		const pathLink = formatCollabWebLink(
			"wss://relay.example.com",
			roomId,
			key,
			fileToken,
			"https://web.example:8443/collab///",
		);
		expect(pathLink.startsWith("https://web.example:8443/collab/#")).toBe(true);

		const localHttpLink = formatCollabWebLink(
			"wss://relay.example.com",
			roomId,
			key,
			fileToken,
			"http://localhost:5173/app/",
		);
		expect(localHttpLink.startsWith("http://localhost:5173/app/#")).toBe(true);
	});

	it("rejects web UI URLs without an http or https protocol", () => {
		expect(() => formatCollabWebLink("wss://relay.example.com", roomId, key, fileToken, "ftp://web.example")).toThrow(
			"collab.webUrl must start with http:// or https://",
		);
	});

	it("rejects non-local plain-http web UI URLs", () => {
		expect(() =>
			formatCollabWebLink("wss://relay.example.com", roomId, key, fileToken, "http://web.example"),
		).toThrow("collab.webUrl must use https:// unless it targets localhost");
	});
	it("rejects web UI URLs with query strings or fragments", () => {
		expect(() =>
			formatCollabWebLink("wss://relay.example.com", roomId, key, fileToken, "https://web.example/?x=1"),
		).toThrow("collab.webUrl must not include a query string or fragment");
	});
});

describe("collab wire envelope", () => {
	it("round-trips peer id and payload", () => {
		const payload = new Uint8Array([1, 2, 3, 250]);
		const packed = packEnvelope(0xdeadbeef, payload);
		const unpacked = unpackEnvelope(packed);
		expect(unpacked?.peerId).toBe(0xdeadbeef);
		expect(unpacked?.payload).toEqual(payload);
	});

	it("rewrites the peer id in place without touching the payload", () => {
		const packed = packEnvelope(0, new Uint8Array([9, 8, 7]));
		rewriteEnvelopePeer(packed, 42);
		const unpacked = unpackEnvelope(packed);
		expect(unpacked?.peerId).toBe(42);
		expect(unpacked?.payload).toEqual(new Uint8Array([9, 8, 7]));
	});

	it("returns null for frames shorter than the header", () => {
		expect(unpackEnvelope(new Uint8Array([0, 0]))).toBeNull();
	});
});
