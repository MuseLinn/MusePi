import { describe, expect, it } from "bun:test";
import {
	buildEdgeSsml,
	DEFAULT_EDGE_TTS_VOICE,
	type EdgeWebSocketLike,
	escapeSsmlText,
	formatEdgeProsodyRate,
	generateSecMsGecV2,
	isEdgeTtsVoiceId,
	parseEdgeAudioFrame,
	resetEdgeClockSkew,
	synthesizeEdgeAudio,
} from "./edge-tts";

function makeAudioFrame(header: string, payload: Uint8Array): Uint8Array {
	const headerBytes = Buffer.from(header, "utf8");
	const frame = new Uint8Array(2 + headerBytes.byteLength + payload.byteLength);
	frame[0] = (headerBytes.byteLength >> 8) & 0xff;
	frame[1] = headerBytes.byteLength & 0xff;
	frame.set(headerBytes, 2);
	frame.set(payload, 2 + headerBytes.byteLength);
	return frame;
}

describe("edge-tts helpers", () => {
	it("generates a v2 Sec-MS-GEC token in <16 hex>-<64 hex> format", () => {
		const token = generateSecMsGecV2(1_767_000_000);
		expect(token).toMatch(/^[0-9A-F]{16}-[0-9A-F]{64}$/);
		// Same 300s bucket produces identical token.
		expect(generateSecMsGecV2(1_767_000_120)).toBe(token);
	});

	it("formats SSML prosody rate within [-50%, +100%]", () => {
		expect(formatEdgeProsodyRate(undefined)).toBe("+0%");
		expect(formatEdgeProsodyRate(1)).toBe("+0%");
		expect(formatEdgeProsodyRate(1.25)).toBe("+25%");
		expect(formatEdgeProsodyRate(0.75)).toBe("-25%");
		expect(formatEdgeProsodyRate(0.2)).toBe("-50%");
		expect(formatEdgeProsodyRate(3.0)).toBe("+100%");
	});

	it("escapes XML entities and strips control characters", () => {
		expect(escapeSsmlText("A & B <C> \"D\" 'E'\x00\x07")).toBe("A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;");
	});

	it("builds valid SSML with the voice's language", () => {
		const ssml = buildEdgeSsml({ text: "你好", voice: "zh-CN-XiaoxiaoNeural", rate: 1.1 });
		expect(ssml).toContain("xml:lang='zh-CN'");
		expect(ssml).toContain("name='zh-CN-XiaoxiaoNeural'");
		expect(ssml).toContain("rate='+10%'");
		expect(ssml).toContain(">你好<");
	});

	it("validates curated Edge voices", () => {
		expect(isEdgeTtsVoiceId(DEFAULT_EDGE_TTS_VOICE)).toBe(true);
		expect(isEdgeTtsVoiceId("zh-CN-YunxiNeural")).toBe(true);
		expect(isEdgeTtsVoiceId("bogus-voice")).toBe(false);
	});

	it("extracts audio bytes only from Path:audio frames", () => {
		const payload = new Uint8Array([0xff, 0xf3, 0x64, 0xc4]);
		expect(parseEdgeAudioFrame(makeAudioFrame("X-RequestId:1\r\nPath:audio\r\n", payload))).toEqual(payload);
		expect(parseEdgeAudioFrame(makeAudioFrame("Path:other\r\n", payload))).toBeNull();
		expect(parseEdgeAudioFrame(new Uint8Array([0x00]))).toBeNull();
	});
});

describe("synthesizeEdgeAudio", () => {
	it("collects binary MP3 chunks and resolves on Path:turn.end", async () => {
		const sent: string[] = [];
		const chunk1 = new Uint8Array([0xff, 0xf3, 0x64]);
		const chunk2 = new Uint8Array([0xc4, 0x00, 0x01]);
		const result = await synthesizeEdgeAudio({
			text: "测试语音",
			voice: "zh-CN-YunxiNeural",
			rate: 1.2,
			webSocketImpl: (_url, opts) => {
				expect(opts.headers.Origin).toContain("chrome-extension://");
				const ws: EdgeWebSocketLike = {
					onopen: null,
					onmessage: null,
					onerror: null,
					onclose: null,
					send(data) {
						sent.push(data);
						if (data.includes("Path:ssml")) {
							queueMicrotask(() => {
								void ws.onmessage?.({ data: makeAudioFrame("Path:audio\r\n", chunk1) });
								void ws.onmessage?.({ data: makeAudioFrame("Path:audio\r\n", chunk2) });
								void ws.onmessage?.({ data: "Path:turn.end\r\n" });
							});
						}
					},
					close() {},
				};
				queueMicrotask(() => ws.onopen?.({}));
				return ws;
			},
		});
		expect(result.codec).toBe("mp3");
		expect(result.sampleRate).toBe(24_000);
		expect(result.voice).toBe("zh-CN-YunxiNeural");
		expect([...result.bytes]).toEqual([...chunk1, ...chunk2]);
		expect(sent.some(m => m.includes('outputFormat":"audio-24khz-48kbitrate-mono-mp3'))).toBe(true);
		expect(sent.some(m => m.includes("rate='+20%'"))).toBe(true);
	});

	it("syncs clock skew from server Date header and retries once on 403", async () => {
		resetEdgeClockSkew();
		let attempts = 0;
		const payload = new Uint8Array([0xff, 0xf3, 0x64, 0xc4]);
		const res = await synthesizeEdgeAudio({
			text: "重试测试",
			fetchImpl: (async () =>
				new Response("", {
					status: 200,
					headers: { date: "Tue, 29 Dec 2026 16:00:00 GMT" },
				})) as unknown as typeof fetch,
			webSocketImpl: () => {
				attempts += 1;
				const ws: EdgeWebSocketLike = {
					onopen: null,
					onmessage: null,
					onerror: null,
					onclose: null,
					send(data) {
						if (data.includes("Path:ssml")) {
							queueMicrotask(() => {
								void ws.onmessage?.({ data: makeAudioFrame("Path:audio\r\n", payload) });
								void ws.onmessage?.({ data: "Path:turn.end\r\n" });
							});
						}
					},
					close() {},
				};
				queueMicrotask(() => {
					if (attempts === 1) ws.onerror?.({ message: "Expected 101 status code: 403" });
					else ws.onopen?.({});
				});
				return ws;
			},
		});
		expect(attempts).toBe(2);
		expect(res.bytes.byteLength).toBe(4);
		resetEdgeClockSkew();
	});
});
