import { randomBytes, randomUUID } from "node:crypto";

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split(".")[0]!;
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const EDGE_WS_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`;
const EDGE_BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const EDGE_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const EDGE_SAMPLE_RATE = 24_000;
const WIN_EPOCH_SECONDS = 11_644_473_600;
const DEFAULT_TIMEOUT_MS = 20_000;

export interface EdgeTtsVoiceSpec {
	id: string;
	label: string;
	lang: "zh-CN" | "zh-HK" | "zh-TW" | "en-US";
	gender: "female" | "male";
}

export const EDGE_TTS_VOICES = [
	{ id: "zh-CN-XiaoxiaoNeural", label: "晓晓 · 中文女声（自然推荐）", lang: "zh-CN", gender: "female" },
	{ id: "zh-CN-YunxiNeural", label: "云希 · 中文男声（阳光自然）", lang: "zh-CN", gender: "male" },
	{ id: "zh-CN-XiaoyiNeural", label: "晓伊 · 中文女声（清亮活泼）", lang: "zh-CN", gender: "female" },
	{ id: "zh-CN-YunjianNeural", label: "云健 · 中文男声（沉稳解说）", lang: "zh-CN", gender: "male" },
	{ id: "zh-CN-YunxiaNeural", label: "云夏 · 中文少年音", lang: "zh-CN", gender: "male" },
	{ id: "zh-CN-liaoning-XiaobeiNeural", label: "晓北 · 东北女声", lang: "zh-CN", gender: "female" },
	{ id: "zh-HK-HiuGaaiNeural", label: "晓佳 · 粤语女声", lang: "zh-HK", gender: "female" },
	{ id: "zh-TW-HsiaoChenNeural", label: "曉臻 · 台湾女声", lang: "zh-TW", gender: "female" },
	{ id: "en-US-EmmaMultilingualNeural", label: "Emma · Multilingual (EN/ZH)", lang: "en-US", gender: "female" },
	{ id: "en-US-AndrewMultilingualNeural", label: "Andrew · Multilingual (EN/ZH)", lang: "en-US", gender: "male" },
	{ id: "en-US-JennyNeural", label: "Jenny · US Female", lang: "en-US", gender: "female" },
	{ id: "en-US-GuyNeural", label: "Guy · US Male", lang: "en-US", gender: "male" },
] as const satisfies readonly EdgeTtsVoiceSpec[];

export type EdgeTtsVoiceId = (typeof EDGE_TTS_VOICES)[number]["id"];
export const DEFAULT_EDGE_TTS_VOICE: EdgeTtsVoiceId = "zh-CN-XiaoxiaoNeural";
export const EDGE_TTS_VOICE_VALUES = EDGE_TTS_VOICES.map(v => v.id) as unknown as readonly EdgeTtsVoiceId[];
export const EDGE_TTS_VOICE_OPTIONS = EDGE_TTS_VOICES.map(v => ({
	value: v.id,
	label: v.label,
})) as ReadonlyArray<{ value: EdgeTtsVoiceId; label: string }>;

const EDGE_VOICE_SET = new Set<string>(EDGE_TTS_VOICES.map(v => v.id));

export function isEdgeTtsVoiceId(id: string | undefined): id is EdgeTtsVoiceId {
	return typeof id === "string" && EDGE_VOICE_SET.has(id);
}

// ── Sec-MS-GEC v2 token digest (CS64 + adjusted SHA-256) ────────────────────

const SHA256_INIT = [
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;
const SHA256_STATE = [
	0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
] as const;
const SHA256_SCHED = [
	0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573,
	0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
] as const;
const SHA256_K = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
	0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
	0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
	0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
	0xc67178f2,
] as const;
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_K: readonly number[] = [...SHA256_K.slice(0, 14), SHA256_ADJUSTMENT, ...SHA256_K.slice(15)];
const CS64_COEFF: ReadonlyArray<readonly [number, number]> = [
	[0xe82e91b1, 0xb32700d0],
	[0x44de24c6, 0x88dff51d],
	[0x3beb65bc, 0x29514038],
	[0xc89c5933, 0xb328cbdf],
	[0x8d1ec211, 0xd405b4d5],
	[0x314ef5d5, 0x26e55f3c],
	[0xe92491b1, 0x607801c6],
	[0xf0a5b9d5, 0x82b2c1fb],
	[0x06064cf3, 0xfa51a3da],
	[0xda79fa60, 0x207cc464],
	[0xbed20560, 0x3c3c74f3],
	[0x89f9c9f8, 0xd2d14b61],
	[0x35fa38c6, 0xbb04a2c1],
	[0xcb49e3c6, 0xc5626167],
];

const rotr = (v: number, n: number): number => ((v >>> n) | (v << (32 - n))) >>> 0;
const rol16 = (v: number): number => ((v << 16) | (v >>> 16)) >>> 0;
const s0 = (v: number): number => (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0;
const s1 = (v: number): number => (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0;
const bigS0 = (v: number): number => (rotr(v, 2) ^ rotr(v, 13) ^ rotr(v, 22)) >>> 0;
const bigS1 = (v: number): number => (rotr(v, 6) ^ rotr(v, 11) ^ rotr(v, 25)) >>> 0;

function sha256Rounds(st: readonly number[], w: readonly number[], start = 0): number[] {
	let [a, b, c, d, e, f, g, h] = st as [number, number, number, number, number, number, number, number];
	const rc = start === 14 ? SHA256_BLOCK_K : SHA256_K;
	for (let i = start; i < 64; i += 1) {
		const ch = ((e & f) ^ (~e & g)) >>> 0;
		const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
		const t1 = (h + bigS1(e) + ch + rc[i]! + w[i]!) >>> 0;
		const t2 = (bigS0(a) + maj) >>> 0;
		h = g;
		g = f;
		f = e;
		e = (d + t1) >>> 0;
		d = c;
		c = b;
		b = a;
		a = (t1 + t2) >>> 0;
	}
	return [a, b, c, d, e, f, g, h];
}

function tokenSha256(data: Buffer): Buffer {
	const w = new Array<number>(64).fill(0);
	w[14] = ((data[0]! << 16) | (data[1]! << 8) | data[2]!) >>> 0;
	w[15] = ((data[3]! << 24) | (data[4]! << 16) | (data[5]! << 8) | data[6]!) >>> 0;
	for (let i = 16; i < 30; i += 1) {
		let v = SHA256_SCHED[i - 16]!;
		if (i - 2 >= 14) {
			const sig1 = i === 16 ? (s1(w[i - 2]!) ^ 0x000b92c0) >>> 0 : s1(w[i - 2]!);
			v = (v + sig1) >>> 0;
		}
		if (i - 7 >= 14) v = (v + w[i - 7]!) >>> 0;
		if (i - 15 >= 14) {
			const sig0 = i === 29 ? (s0(w[i - 15]!) ^ 0x059c0b80) >>> 0 : s0(w[i - 15]!);
			v = (v + sig0) >>> 0;
		}
		w[i] = v >>> 0;
	}
	w[30] = (s1(w[28]!) + w[23]! + s0(w[15]!) + w[14]! + SHA256_ADJUSTMENT - SHA256_K[14]!) >>> 0;
	for (let i = 31; i < 64; i += 1) {
		w[i] = (s1(w[i - 2]!) + w[i - 7]! + s0(w[i - 15]!) + w[i - 16]!) >>> 0;
	}
	const initialWorking = sha256Rounds(SHA256_STATE, w, 14);
	let state = SHA256_INIT.map((x, idx) => (x + initialWorking[idx]!) >>> 0);

	const totalLen = 57 + data.length;
	const rest = data.subarray(7);
	const padZeros = (((55 - totalLen) % 64) + 64) % 64;
	const padded = Buffer.alloc(rest.length + 1 + padZeros + 8);
	rest.copy(padded, 0);
	padded[rest.length] = 0x80;
	padded.writeBigUInt64BE(BigInt(totalLen) * 8n, padded.length - 8);

	for (let off = 0; off < padded.length; off += 64) {
		const bw = new Array<number>(64);
		for (let i = 0; i < 16; i += 1) bw[i] = padded.readUInt32BE(off + i * 4);
		for (let i = 16; i < 64; i += 1) {
			bw[i] = (s1(bw[i - 2]!) + bw[i - 7]! + s0(bw[i - 15]!) + bw[i - 16]!) >>> 0;
		}
		const working = sha256Rounds(state, bw, 0);
		state = state.map((x, idx) => (x + working[idx]!) >>> 0);
	}
	const out = Buffer.alloc(32);
	for (let i = 0; i < 8; i += 1) out.writeUInt32BE(state[i]!, i * 4);
	return out;
}

function tokenCs64(data: Buffer, digest: Buffer): string {
	const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
	const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
	const f0 = Math.imul(keyA, 0x82893933) >>> 0;
	const f1 = Math.imul(keyB, 0x82893933) >>> 0;
	const terms = CS64_COEFF.map(([c], idx) => Math.imul(c, idx % 2 === 0 ? f0 : f1) >>> 0);
	const offsets = CS64_COEFF.map(([, o]) => o >>> 0);

	const prefixed = Buffer.concat([Buffer.from([0]), data]);
	const padLen = (4 - (prefixed.length % 4)) % 4;
	const buf = padLen ? Buffer.concat([prefixed, Buffer.alloc(padLen)]) : prefixed;
	const words: number[] = [];
	for (let i = 0; i < buf.length; i += 4) words.push(buf.readUInt32LE(i));
	if (words.length % 2 === 1) words.push(0);

	for (let i = 0; i < words.length; i += 1) {
		const word = words[i]!;
		let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
		let off = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
		if (i === 0) {
			term = (term + (Math.imul(0xf2f90b1a, f0) >>> 0)) >>> 0;
			off = (off + 0x0b1a0000) >>> 0;
		}
		terms.push(term);
		offsets.push(off);
	}

	let swapAcc = 0;
	let swapLast = 0;
	let state = 0;
	let acc = 0;
	for (let i = 0; i < terms.length; i += 2) {
		const x = terms[i]!;
		const y = terms[i + 1]!;
		let t = rol16((offsets[i]! + x) >>> 0);
		let q = Math.imul(t, 0x76f50f34) >>> 0;
		swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;
		t = rol16((offsets[i + 1]! + y) >>> 0);
		q = Math.imul(t, 0x1881ce3c) >>> 0;
		swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
		swapAcc = (swapAcc + swapLast) >>> 0;

		state = (Math.imul(state, keyA) + x) >>> 0;
		state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
		state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
		state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
		state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
		acc = (acc + state) >>> 0;
		t = (Math.imul(state, keyB) + y) >>> 0;
		t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
		t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
		state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
		acc = (acc + state) >>> 0;
	}
	const out = Buffer.alloc(8);
	out.writeUInt32LE((swapLast ^ state) >>> 0, 0);
	out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
	return out.toString("hex").toUpperCase();
}

let clockSkewSeconds = 0;

/** Reset cached Edge clock skew offset (for tests). */
export function resetEdgeClockSkew(): void {
	clockSkewSeconds = 0;
}

/** Generate a `Sec-MS-GEC` v2 token (`<16 hex CS64>-<64 hex SHA256>`). */
export function generateSecMsGecV2(unixSeconds?: number): string {
	const baseSeconds = unixSeconds ?? Date.now() / 1000 + clockSkewSeconds;
	let ticks = Math.floor(baseSeconds) + WIN_EPOCH_SECONDS;
	ticks -= ticks % 300;
	const input = Buffer.from(`${BigInt(ticks) * 10_000_000n}${TRUSTED_CLIENT_TOKEN}`, "ascii");
	const digest = tokenSha256(input);
	return `${tokenCs64(input, digest)}-${digest.toString("hex").toUpperCase()}`;
}

/** Convert a speech rate multiplier (`0.5..2.0`) to an SSML prosody percentage (`-50%..+100%`). */
export function formatEdgeProsodyRate(rate?: number): string {
	const clamped = typeof rate === "number" && Number.isFinite(rate) ? Math.min(2, Math.max(0.5, rate)) : 1;
	const percent = Math.round((clamped - 1) * 100);
	return percent >= 0 ? `+${percent}%` : `${percent}%`;
}

/** Escape arbitrary text for SSML, stripping illegal XML 1.0 control characters. */
export function escapeSsmlText(text: string): string {
	return text
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

/** Build the Edge Read Aloud SSML document for one synthesis utterance. */
export function buildEdgeSsml(opts: { text: string; voice: EdgeTtsVoiceId; rate?: number }): string {
	const match = EDGE_TTS_VOICES.find(v => v.id === opts.voice);
	const lang = match?.lang ?? "zh-CN";
	const rateStr = formatEdgeProsodyRate(opts.rate);
	return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${opts.voice}'><prosody rate='${rateStr}'>${escapeSsmlText(opts.text)}</prosody></voice></speak>`;
}

/** Extract the raw audio bytes from a binary Edge WebSocket frame, or null if non-audio. */
export function parseEdgeAudioFrame(frame: Uint8Array): Uint8Array | null {
	if (frame.byteLength < 2) return null;
	const headerLen = ((frame[0]! << 8) | frame[1]!) >>> 0;
	if (2 + headerLen > frame.byteLength) return null;
	const header = Buffer.from(frame.buffer, frame.byteOffset + 2, headerLen).toString("utf8");
	if (!header.includes("Path:audio")) return null;
	return frame.subarray(2 + headerLen);
}

function asBinarySync(data: unknown): Uint8Array | null {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	return null;
}

async function normalizeWsBinary(data: unknown): Promise<Uint8Array | null> {
	const sync = asBinarySync(data);
	if (sync) return sync;
	if (typeof Blob !== "undefined" && data instanceof Blob) {
		return new Uint8Array(await data.arrayBuffer());
	}
	return null;
}

export interface EdgeWebSocketLike {
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void | Promise<void>) | null;
	onerror: ((ev: { message?: string }) => void) | null;
	onclose: ((ev: { code?: number; reason?: string }) => void) | null;
	send(data: string): void;
	close(): void;
}

export type EdgeWebSocketFactory = (url: string, options: { headers: Record<string, string> }) => EdgeWebSocketLike;

export interface SynthesizeEdgeAudioOptions {
	text: string;
	voice?: string;
	rate?: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	webSocketImpl?: EdgeWebSocketFactory;
	fetchImpl?: typeof fetch;
}

export interface SynthesizeEdgeAudioResult {
	bytes: Uint8Array;
	sampleRate: 24_000;
	codec: "mp3";
	voice: EdgeTtsVoiceId;
}

async function syncClockSkew(fetchImpl: typeof fetch): Promise<void> {
	const resp = await fetchImpl(`https://${EDGE_BASE_URL}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`, {
		method: "GET",
		headers: { "User-Agent": EDGE_USER_AGENT },
	});
	const dateHeader = resp.headers.get("date");
	if (!dateHeader) return;
	const serverMs = Date.parse(dateHeader);
	if (!Number.isFinite(serverMs)) return;
	clockSkewSeconds = (serverMs - Date.now()) / 1000;
}

function defaultWebSocketFactory(url: string, options: { headers: Record<string, string> }): EdgeWebSocketLike {
	const WsCtor = WebSocket as unknown as new (
		url: string,
		options?: { headers?: Record<string, string> },
	) => EdgeWebSocketLike;
	return new WsCtor(url, options);
}

async function runEdgeSynthesizeAttempt(opts: {
	text: string;
	voice: EdgeTtsVoiceId;
	rate?: number;
	timeoutMs: number;
	signal?: AbortSignal;
	wsFactory: EdgeWebSocketFactory;
}): Promise<SynthesizeEdgeAudioResult> {
	opts.signal?.throwIfAborted();
	const connId = randomUUID().replace(/-/g, "");
	const gec = generateSecMsGecV2();
	const url = `wss://${EDGE_BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;
	const headers: Record<string, string> = {
		Pragma: "no-cache",
		"Cache-Control": "no-cache",
		Origin: EDGE_WS_ORIGIN,
		"Accept-Encoding": "gzip, deflate, br, zstd",
		"Accept-Language": "en-US,en;q=0.9",
		"User-Agent": EDGE_USER_AGENT,
		Cookie: `muid=${randomBytes(16).toString("hex").toUpperCase()};`,
	};

	const chunks: Uint8Array[] = [];
	const { promise, resolve, reject } = Promise.withResolvers<SynthesizeEdgeAudioResult>();
	let settled = false;
	const ws = opts.wsFactory(url, { headers });

	const cleanup = (): void => {
		clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onAbort);
	};
	const finishResolve = (): void => {
		if (settled) return;
		settled = true;
		cleanup();
		try {
			ws.close();
		} catch {
			// Already closed.
		}
		const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
		if (total === 0) {
			reject(new Error("Edge TTS returned empty audio"));
			return;
		}
		const merged = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		resolve({ bytes: merged, sampleRate: EDGE_SAMPLE_RATE, codec: "mp3", voice: opts.voice });
	};
	const finishReject = (err: Error): void => {
		if (settled) return;
		settled = true;
		cleanup();
		try {
			ws.close();
		} catch {
			// Already closed.
		}
		reject(err);
	};
	const onAbort = (): void => {
		finishReject(new Error("Edge TTS synthesis aborted"));
	};
	const timer = setTimeout(
		() => finishReject(new Error(`Edge TTS timed out after ${opts.timeoutMs}ms`)),
		opts.timeoutMs,
	);
	timer.unref?.();
	opts.signal?.addEventListener("abort", onAbort, { once: true });

	ws.onopen = () => {
		const ts = new Date(Date.now() + clockSkewSeconds * 1000).toUTCString();
		const configPayload = JSON.stringify({
			context: {
				synthesis: {
					audio: {
						metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
						outputFormat: EDGE_OUTPUT_FORMAT,
					},
				},
			},
		});
		ws.send(
			`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${configPayload}`,
		);
		const reqId = randomUUID().replace(/-/g, "");
		const ssml = buildEdgeSsml({ text: opts.text, voice: opts.voice, rate: opts.rate });
		ws.send(
			`X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`,
		);
	};
	let pendingFrames: Promise<void> = Promise.resolve();
	ws.onmessage = ev => {
		if (settled) return;
		if (typeof ev.data === "string") {
			if (ev.data.includes("Path:turn.end")) {
				void pendingFrames.then(() => {
					if (!settled) finishResolve();
				});
			}
			return;
		}
		const sync = asBinarySync(ev.data);
		if (sync) {
			const audio = parseEdgeAudioFrame(sync);
			if (audio && audio.byteLength > 0) chunks.push(audio);
			return;
		}
		pendingFrames = pendingFrames.then(async () => {
			if (settled) return;
			const binary = await normalizeWsBinary(ev.data);
			if (!binary) return;
			const audio = parseEdgeAudioFrame(binary);
			if (audio && audio.byteLength > 0) chunks.push(audio);
		});
	};
	ws.onerror = ev => {
		const msg = ev?.message || "WebSocket error";
		finishReject(new Error(`Edge TTS failed: ${msg}`));
	};
	ws.onclose = ev => {
		if (!settled) {
			if (chunks.length > 0) finishResolve();
			else
				finishReject(
					new Error(`Edge TTS connection closed (${ev?.code ?? "unknown"}): ${ev?.reason || "no audio"}`),
				);
		}
	};

	return promise;
}

/**
 * Synthesize speech using Microsoft Edge's free Read Aloud neural voices.
 * On an initial 403/handshake error, syncs clock skew from the server `Date`
 * header and retries once.
 */
export async function synthesizeEdgeAudio(opts: SynthesizeEdgeAudioOptions): Promise<SynthesizeEdgeAudioResult> {
	const text = opts.text.trim();
	if (!text) throw new Error("Edge TTS text cannot be empty");
	const voice: EdgeTtsVoiceId = isEdgeTtsVoiceId(opts.voice) ? opts.voice : DEFAULT_EDGE_TTS_VOICE;
	const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const wsFactory = opts.webSocketImpl ?? defaultWebSocketFactory;
	const fetchImpl = opts.fetchImpl ?? fetch;

	try {
		return await runEdgeSynthesizeAttempt({
			text,
			voice,
			rate: opts.rate,
			timeoutMs,
			signal: opts.signal,
			wsFactory,
		});
	} catch (firstErr) {
		const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
		if (opts.signal?.aborted || !/403|handshake|101/i.test(msg)) throw firstErr;
		await syncClockSkew(fetchImpl).catch(() => {});
		return await runEdgeSynthesizeAttempt({
			text,
			voice,
			rate: opts.rate,
			timeoutMs,
			signal: opts.signal,
			wsFactory,
		});
	}
}
