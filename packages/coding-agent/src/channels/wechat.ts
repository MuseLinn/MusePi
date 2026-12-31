import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { logger } from "@musepi/pi-utils";
import { chunkText } from "./chunk";
import { MAX_INCOMING_FILE_BYTES } from "./inbox";
import type {
	ChannelAdapter,
	ChannelCapabilities,
	ChannelHost,
	ChannelInboundSink,
	ChannelIncomingFile,
	ChannelSendPayload,
	ChannelStatus,
} from "./types";

/** iLink incoming message (OpenClaw protocol): item_list carries text
 *  (type 1), image (type 2), voice (type 3, may carry an ASR transcript) and
 *  file (type 4) items. */
interface WechatIncomingMsg {
	message_id?: string;
	create_time_ms?: number;
	from_user_id?: string;
	context_token?: string;
	item_list?: {
		type: number;
		text_item?: { text?: string };
		image_item?: {
			url?: string;
			aeskey?: string;
			media?: { encrypt_query_param?: string; aes_key?: string; full_url?: string };
		};
		/** type 3 — `text` is the server-side transcript when ASR ran. */
		voice_item?: { text?: string; playtime?: number };
		file_item?: { file_name?: string; media?: { encrypt_query_param?: string; aes_key?: string; full_url?: string } };
	}[];
}

/** Parse an iLink aes key to 16 raw bytes (OpenClaw SDK semantics): try
 *  base64→16B, base64→hex→16B, hex→16B. */
function parseAesKey(raw: string): Buffer {
	const candidates = [
		Buffer.from(raw, "base64"),
		Buffer.from(Buffer.from(raw, "base64").toString("hex"), "hex"),
		Buffer.from(raw, "hex"),
	];
	for (const c of candidates) {
		if (c.length === 16) return c;
	}
	throw new Error(`aes_key parse failed (${raw.length} chars)`);
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const OFFICIAL_WECHAT_HOST_RE = /(^|\.)(wechat|weixin)\.qq\.com$/i;
const OFFICIAL_WECHAT_COM_RE = /(^|\.)wechat\.com$/i;
const OFFICIAL_WECHAT_CDN_HOSTS = new Set([
	"wx.qlogo.cn",
	"thirdwx.qlogo.cn",
	"res.wx.qq.com",
	"mmbiz.qpic.cn",
	"mmbiz.qlogo.cn",
]);

function isOfficialWechatHostname(hostname: string): boolean {
	return OFFICIAL_WECHAT_HOST_RE.test(hostname) || OFFICIAL_WECHAT_COM_RE.test(hostname);
}

/** Validate a server-supplied iLink API/QR redirect base URL so a compromised
 *  QR endpoint cannot redirect API traffic or credentials to arbitrary hosts. */
export function trustedIlinkBase(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.includes("?") || trimmed.includes("#")) return undefined;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:") return undefined;
	if (url.username !== "" || url.password !== "") return undefined;
	if (url.search !== "" || url.hash !== "") return undefined;
	if (url.port !== "" && url.port !== "443") return undefined;
	if (!isOfficialWechatHostname(url.hostname)) return undefined;
	return trimmed.replace(/\/+$/, "");
}

/** Validate an inbound media download or outbound CDN upload URL against
 *  official WeChat/Tencent HTTPS hosts. */
export function isTrustedWechatMediaUrl(raw: unknown): boolean {
	if (typeof raw !== "string") return false;
	const trimmed = raw.trim();
	if (!trimmed) return false;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return false;
	}
	if (url.protocol !== "https:") return false;
	if (url.username !== "" || url.password !== "") return false;
	if (url.port !== "" && url.port !== "443") return false;
	const hostname = url.hostname.toLowerCase();
	return isOfficialWechatHostname(hostname) || OFFICIAL_WECHAT_CDN_HOSTS.has(hostname);
}

/** Sniff PNG/JPEG/GIF/WebP from magic bytes (no mime lib needed). */
function sniffImageType(buf: Buffer): string {
	if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
	if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "image/gif";
	if (buf.length >= 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") {
		return "image/webp";
	}
	return "image/png";
}

/** WeChat iLink bot adapter (OpenClaw-compatible protocol, same endpoints as
 *  the Proma/OpenClaw wechat bridges). QR login → poll status → long-poll
 *  getupdates → sendmessage. No Electron dependency: the QR URL is exposed in
 *  status().config for the GUI to render.
 *
 *  Flow: start() fetches a QR code (waiting_scan); the daemon polls
 *  qrcode_status until the user scans with WeChat, then receives
 *  bot_token/ilink_bot_id credentials and enters the message loop. */
const WECHAT_CAPABILITIES: ChannelCapabilities = {
	mode: "chat",
	streaming: "none",
	interactiveActions: "text-fallback",
	messageMutation: { edit: false, recall: false },
	threads: false,
	inbound: { images: true, files: true, voice: true },
	outbound: { markdown: false, images: true, files: true },
};

export class WechatChannel implements ChannelAdapter {
	readonly kind = "wechat" as const;
	readonly capabilities: ChannelCapabilities = WECHAT_CAPABILITIES;
	static readonly BASE_URL = "https://ilinkai.weixin.qq.com";
	static readonly QR_CODE_URL = `${WechatChannel.BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`;
	/** Official ClawBot / openclaw-weixin protocol 3.0.0. */
	static readonly PROTOCOL_VERSION = "3.0.0";
	/** `0x00MMNNPP` for 3.0.0 → 196608. */
	static readonly CLIENT_VERSION = "196608";
	static readonly APP_ID = "bot";
	static readonly ALLOWED_CDN_HOSTS = [".weixin.qq.com"];
	static readonly UPLOAD_IMAGE = 1;
	static readonly UPLOAD_FILE = 3;
	/** sendtyping heartbeat: the server-side indicator expires after a few
	 *  seconds, so an active agent turn re-arms it on this cadence. */
	static readonly TYPING_REFRESH_MS = 5_000;
	static readonly TEXT_CHUNK = 2000;

	/** Runtime QR-login credentials flow back into channels.json through this
	 *  hook (registry.persistRuntimeConfig) so "停止" only disconnects — the
	 *  next start() reconnects with the saved token instead of a re-scan. */
	#persistCredentials: ((token: string, meta?: { ownerUserId?: string }) => void) | null;

	constructor(options?: { persistCredentials?: (token: string, meta?: { ownerUserId?: string }) => void }) {
		this.#persistCredentials = options?.persistCredentials ?? null;
	}

	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;
	/** Regional API base: confirmed login hands back the IDC `baseurl` for
	 *  this session — every later request (poll/send/upload) targets it, not
	 *  the hardcoded login host. */
	#apiBase = WechatChannel.BASE_URL;
	#qrCode = "";
	#qrUrl = "";
	#botToken = "";
	#botId = "";
	#uin = "";
	#updatesBuf = "";
	#pollTimer: ReturnType<typeof setTimeout> | null = null;
	#qrAbort: AbortController | null = null;
	#loopTimer: ReturnType<typeof setTimeout> | null = null;
	#stopped = false;
	/** context_token per sender (required to reply/media-send to them). */
	#contextTokens = new Map<string, string>();
	/** typing_ticket per sender (getconfig → sendtyping "正在输入" state). */
	#typingTickets = new Map<string, string>();
	/** Per-sender typing heartbeats — cleared in stopTyping()/stop(). */
	#typingTimers = new Map<string, ReturnType<typeof setInterval>>();
	#onMessage: ChannelInboundSink | null = null;
	#verifyCode = "";
	#needsVerifyCode = false;
	#qrPollBase = WechatChannel.BASE_URL;
	#pollBackoffMs = 0;
	#localTokens: string[] = [];

	async configure(config: Record<string, unknown>): Promise<void> {
		// Token can be pre-supplied (reuse across restarts); empty = QR login.
		if (typeof config.token === "string" && config.token) this.#botToken = config.token;
		if (typeof config.verifyCode === "string") this.#verifyCode = config.verifyCode.trim();
	}

	#appHeaders(extra?: Record<string, string>): Record<string, string> {
		return {
			"iLink-App-Id": WechatChannel.APP_ID,
			"iLink-App-ClientVersion": WechatChannel.CLIENT_VERSION,
			...extra,
		};
	}

	#baseInfo(): { channel_version: string; bot_agent: string } {
		return { channel_version: `${WechatChannel.PROTOCOL_VERSION}/musepi`, bot_agent: "MusePi" };
	}

	async start(): Promise<void> {
		this.#stopped = false;
		if (!this.#botToken) {
			this.#state = "connecting";
			this.#detail = "fetching QR code…";
			// Fail loud + fast: a hung QR fetch (proxy/TLS blackhole) used to
			// leave the adapter in "connecting" forever and the GUI start
			// button spinning with zero feedback.
			try {
				await this.#fetchQr();
			} catch (err) {
				this.#state = "error";
				this.#detail = err instanceof Error ? err.message : String(err);
				throw err;
			}
			this.#state = "waiting_scan";
			this.#detail = "scan the QR with WeChat";
			this.#scheduleQrPoll(0);
			return;
		}
		this.#state = "connected";
		this.#detail = "connected";
		this.#startMessageLoop();
	}

	async #fetchQr(): Promise<void> {
		if (!this.#uin) {
			this.#uin = Buffer.from(String(randomBytes(4).readUInt32BE(0)), "utf-8").toString("base64");
		}
		const tokens = [...this.#localTokens];
		if (this.#botToken && !tokens.includes(this.#botToken)) tokens.unshift(this.#botToken);
		const res = await fetch(`${WechatChannel.BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`, {
			method: "POST",
			headers: this.#appHeaders({
				"Content-Type": "application/json",
				AuthorizationType: "ilink_bot_token",
				"X-WECHAT-UIN": this.#uin,
			}),
			body: JSON.stringify({ local_token_list: tokens.slice(0, 10) }),
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) throw new Error(`wechat QR fetch failed: HTTP ${res.status}`);
		const data = (await res.json()) as { qrcode?: string; qrcode_img_content?: string };
		if (!data.qrcode || !data.qrcode_img_content) throw new Error("wechat QR response missing fields");
		this.#qrCode = data.qrcode;
		this.#qrPollBase = WechatChannel.BASE_URL;
		this.#needsVerifyCode = false;
		this.#verifyCode = "";
		// NOTE: qrcode_img_content is the URL the QR must ENCODE (the WeChat
		// scan target), not an image — the GUI rasterizes it with its built-in
		// QR encoder (CollabDialog channelQrSrc).
		this.#qrUrl = data.qrcode_img_content;
	}

	#scheduleQrPoll(delayMs: number): void {
		if (this.#pollTimer) {
			clearTimeout(this.#pollTimer);
			this.#pollTimer = null;
		}
		if (this.#stopped || this.#state !== "waiting_scan") return;
		this.#pollTimer = setTimeout(() => {
			this.#pollTimer = null;
			void (async () => {
				let nextDelay = 300;
				try {
					await this.#pollQrStatus();
				} catch (err) {
					if (!this.#stopped && this.#state === "waiting_scan") {
						logger.warn("wechat qr poll failed", { error: err instanceof Error ? err.message : String(err) });
					}
					nextDelay = 2000;
				}
				if (!this.#stopped && this.#state === "waiting_scan") {
					this.#scheduleQrPoll(nextDelay);
				}
			})();
		}, delayMs);
		this.#pollTimer.unref?.();
	}

	async #pollQrStatus(): Promise<void> {
		if (this.#stopped || this.#state !== "waiting_scan") return;
		const abort = new AbortController();
		this.#qrAbort = abort;
		const params = new URLSearchParams({ qrcode: this.#qrCode });
		if (this.#verifyCode) params.set("verify_code", this.#verifyCode);
		let data: {
			status?: string;
			bot_token?: string;
			ilink_bot_id?: string;
			ilink_user_id?: string;
			baseurl?: string;
			redirect_host?: string;
		};
		try {
			const res = await fetch(`${this.#qrPollBase}/ilink/bot/get_qrcode_status?${params.toString()}`, {
				headers: this.#appHeaders(),
				signal: AbortSignal.any([AbortSignal.timeout(40_000), abort.signal]),
			});
			if (this.#stopped || this.#state !== "waiting_scan") return;
			if (!res.ok) throw new Error(`wechat QR status failed: HTTP ${res.status}`);
			data = (await res.json()) as typeof data;
			if (this.#stopped || this.#state !== "waiting_scan") return;
		} finally {
			if (this.#qrAbort === abort) this.#qrAbort = null;
		}
		const status = data.status ?? "";
		if (status === "expired" || status === "verify_code_blocked") {
			this.#detail = status === "expired" ? "QR expired — fetching a new one" : "PIN blocked — fetching a new QR";
			this.#verifyCode = "";
			this.#needsVerifyCode = false;
			await this.#fetchQr();
			if (this.#stopped || this.#state !== "waiting_scan") return;
			this.#detail = "scan the QR with WeChat";
			return;
		}
		if (status.includes("need_verifycode")) {
			this.#needsVerifyCode = true;
			this.#detail = "enter the PIN shown on the phone";
			return;
		}
		if (status === "scaned_but_redirect" && data.redirect_host) {
			const candidate = data.redirect_host.includes("://") ? data.redirect_host : `https://${data.redirect_host}`;
			const trusted = trustedIlinkBase(candidate);
			if (trusted) {
				this.#qrPollBase = trusted;
			} else {
				logger.warn("wechat ignored untrusted redirect_host", { redirectHost: data.redirect_host });
			}
			this.#detail = "scanned — confirm on the phone";
			return;
		}
		if (status === "scaned") {
			this.#verifyCode = "";
			this.#needsVerifyCode = false;
			this.#detail = "scanned — confirm on the phone";
		}
		if (status === "binded_redirect") {
			if (this.#botToken) {
				this.#finishLogin(this.#botToken, this.#botId || "bound", data.baseurl, data.ilink_user_id);
				return;
			}
			this.#detail = "already bound — start again with the saved token";
			return;
		}
		if (data.bot_token && data.ilink_bot_id) {
			this.#finishLogin(data.bot_token, data.ilink_bot_id, data.baseurl, data.ilink_user_id);
		}
	}

	#finishLogin(token: string, botId: string, baseurl?: string, ownerUserId?: string): void {
		this.#qrUrl = "";
		this.#qrCode = "";
		this.#needsVerifyCode = false;
		this.#qrAbort?.abort();
		this.#qrAbort = null;
		if (this.#pollTimer) {
			clearTimeout(this.#pollTimer);
			this.#pollTimer = null;
		}
		this.#botToken = token;
		this.#botId = botId;
		if (!this.#localTokens.includes(token)) this.#localTokens.unshift(token);
		if (typeof baseurl === "string" && baseurl.trim() !== "") {
			const trusted = trustedIlinkBase(baseurl);
			if (trusted) {
				this.#apiBase = trusted;
			} else {
				logger.warn("wechat ignored untrusted baseurl", { baseurl });
			}
		}
		if (!this.#uin) {
			this.#uin = Buffer.from(String(randomBytes(4).readUInt32BE(0)), "utf-8").toString("base64");
		}
		this.#state = "connected";
		this.#detail = "connected";
		const trimmedOwner = ownerUserId?.trim();
		this.#persistCredentials?.(this.#botToken, trimmedOwner ? { ownerUserId: trimmedOwner } : undefined);
		this.#startMessageLoop();
	}

	#startMessageLoop(): void {
		// Announce the poller (protocol msg/notifystart): the server tracks
		// per-account online state from it. Failures are non-fatal.
		void this.#post("/ilink/bot/msg/notifystart", { base_info: this.#baseInfo() }).catch(() => {});
		const tick = async (): Promise<void> => {
			if (this.#stopped) return;
			try {
				await this.#getUpdates();
				this.#pollBackoffMs = 0;
			} catch (err) {
				logger.warn("wechat getupdates failed", {
					error: err instanceof Error ? err.message : String(err),
				});
				this.#pollBackoffMs = this.#pollBackoffMs === 0 ? 1000 : Math.min(this.#pollBackoffMs * 2, 30_000);
			}
			if (!this.#stopped) this.#loopTimer = setTimeout(() => void tick(), this.#pollBackoffMs || 200);
		};
		void tick();
	}

	async #post(path: string, body: unknown): Promise<unknown> {
		const res = await fetch(`${this.#apiBase}${path}`, {
			method: "POST",
			headers: this.#appHeaders({
				"Content-Type": "application/json",
				AuthorizationType: "ilink_bot_token",
				Authorization: `Bearer ${this.#botToken}`,
				"X-WECHAT-UIN": this.#uin,
			}),
			body: JSON.stringify(body),
			// getupdates is a ~35s long poll server-side; everything else
			// returns fast. 45s covers the poll plus transport slack without
			// letting a hung connection wedge the loop forever.
			signal: AbortSignal.timeout(45_000),
		});
		if (!res.ok) throw new Error(`wechat ${path} failed: HTTP ${res.status}`);
		return (await res.json()) as unknown;
	}

	async #getUpdates(): Promise<void> {
		const data = (await this.#post("/ilink/bot/getupdates", {
			get_updates_buf: this.#updatesBuf,
			base_info: this.#baseInfo(),
		})) as {
			ret?: number;
			errcode?: number;
			buf?: string;
			messages?: WechatIncomingMsg[];
			msgs?: WechatIncomingMsg[];
			data?: { buf?: string; messages?: WechatIncomingMsg[] };
		};
		// errcode -14 = session expired (protocol spec): the bot_token is dead
		// — fall back to QR re-login so the GUI shows a fresh code instead of
		// a "connected" row that silently receives nothing.
		if (typeof data.ret === "number" && data.ret !== 0 && data.errcode === -14) {
			logger.warn("wechat session expired — falling back to QR login");
			this.#botToken = "";
			this.#updatesBuf = "";
			this.#apiBase = WechatChannel.BASE_URL;
			this.#state = "connecting";
			this.#detail = "session expired — fetching QR code…";
			if (this.#loopTimer) {
				clearTimeout(this.#loopTimer);
				this.#loopTimer = null;
			}
			void this.start().catch(error => {
				this.#state = "error";
				this.#detail = error instanceof Error ? error.message : String(error);
				logger.warn("wechat QR recovery failed", { error: this.#detail });
			});
			return;
		}
		const body = (data.data ?? data) as {
			buf?: string;
			messages?: WechatIncomingMsg[];
			msgs?: WechatIncomingMsg[];
		};
		if (typeof body.buf === "string") this.#updatesBuf = body.buf;
		for (const m of body.messages ?? body.msgs ?? []) {
			if (!m.from_user_id) continue;
			if (typeof m.context_token === "string" && m.context_token) {
				this.#contextTokens.set(m.from_user_id, m.context_token);
			}
			const items = m.item_list ?? [];
			const text = items
				.filter(i => i.type === 1 && i.text_item?.text)
				.map(i => i.text_item!.text)
				.join("");
			const images = await this.#downloadImages(items);
			const files: ChannelIncomingFile[] = [];
			const notes: string[] = [];
			for (const item of items) {
				if (item.type === 4 && item.file_item) {
					const name = item.file_item.file_name ?? "file";
					if (item.file_item.media) {
						try {
							const buf = await this.#downloadImageBytes({ media: item.file_item.media });
							if (buf.length > 0 && buf.length <= MAX_INCOMING_FILE_BYTES) {
								files.push({ name, data: buf, kind: "file" });
								continue;
							}
						} catch (err) {
							logger.warn("wechat file download failed", {
								error: err instanceof Error ? err.message : String(err),
							});
						}
					}
					notes.push(`📎 ${name}`);
				} else if (item.type === 3 && item.voice_item?.text) {
					notes.push(`🎙 ${item.voice_item.text}`);
					files.push({
						name: "voice.silk",
						data: Buffer.alloc(0),
						kind: "audio",
						transcript: item.voice_item.text,
						...(typeof item.voice_item.playtime === "number" ? { durationSec: item.voice_item.playtime } : {}),
					});
				}
			}
			const finalText = notes.length > 0 ? (text ? `${text}\n${notes.join("\n")}` : notes.join("\n")) : text;
			if (!finalText.trim() && images.length === 0 && files.length === 0) continue;
			void this.#onMessage?.(this.kind, m.from_user_id, finalText, images, {
				...(m.message_id ? { messageId: m.message_id } : {}),
				senderId: m.from_user_id,
				...(this.#botId && m.from_user_id === this.#botId ? { fromSelf: true } : {}),
				...(typeof m.create_time_ms === "number" ? { at: m.create_time_ms } : {}),
				chatType: "dm",
				mentioned: true,
				...(files.length > 0 ? { files } : {}),
			}).catch(() => {});
		}
	}

	/** Download + decrypt iLink image items (OpenClaw protocol): plain CDN
	 *  URL when present, else AES-128-ECB-decrypted bytes via
	 *  novac2c.cdn.weixin.qq.com with the item's aes key. */
	async #downloadImages(items: WechatIncomingMsg["item_list"]): Promise<{ data: string; mimeType: string }[]> {
		const out: { data: string; mimeType: string }[] = [];
		for (const item of items ?? []) {
			if (item.type !== 2 || !item.image_item) continue;
			const img = item.image_item;
			try {
				const buf = await this.#downloadImageBytes(img);
				if (buf.length > MAX_IMAGE_BYTES) continue;
				const mimeType = sniffImageType(buf);
				out.push({ data: buf.toString("base64"), mimeType });
			} catch (err) {
				logger.warn("wechat image download failed", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
		return out;
	}

	async #downloadImageBytes(img: {
		url?: string;
		aeskey?: string;
		media?: { encrypt_query_param?: string; aes_key?: string; full_url?: string };
	}): Promise<Buffer> {
		if (img.url) {
			if (!isTrustedWechatMediaUrl(img.url)) {
				throw new Error(`image url host not allowed: ${img.url}`);
			}
			const res = await fetch(img.url);
			if (!res.ok) throw new Error(`image fetch failed: HTTP ${res.status}`);
			return Buffer.from(await res.arrayBuffer());
		}
		if (!img.media?.encrypt_query_param && !img.media?.full_url) {
			throw new Error("image_item has neither url nor media");
		}
		const cdnBase = "https://novac2c.cdn.weixin.qq.com/c2c";
		if (img.media.full_url && !isTrustedWechatMediaUrl(img.media.full_url)) {
			throw new Error(`cdn url host not allowed: ${img.media.full_url}`);
		}
		const url =
			img.media.full_url ??
			`${cdnBase}/download?encrypted_query_param=${encodeURIComponent(img.media.encrypt_query_param!)}`;
		const res = await fetch(url);
		if (!res.ok) throw new Error(`cdn fetch failed: HTTP ${res.status}`);
		const encrypted = Buffer.from(await res.arrayBuffer());
		const aesKeyRaw = img.aeskey ?? img.media.aes_key;
		if (!aesKeyRaw) throw new Error("image has no aes key");
		const key = parseAesKey(aesKeyRaw);
		const decipher = createDecipheriv("aes-128-ecb", key, null);
		return Buffer.concat([decipher.update(encrypted), decipher.final()]);
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("wechat channel not connected");
		const to = payload.to;
		if (!to) throw new Error("wechat send needs a target user id");
		const contextToken = this.#contextTokens.get(to);
		const mediaItems: {
			type: number;
			image_item?: {
				media: { encrypt_query_param: string; aes_key: string; encrypt_type: number };
				mid_size: number;
			};
			file_item?: {
				media: { encrypt_query_param: string; aes_key: string; encrypt_type: number };
				file_name: string;
				len: string;
			};
		}[] = [];
		for (const img of payload.images ?? []) {
			const uploaded = await this.#uploadMedia(to, WechatChannel.UPLOAD_IMAGE, Buffer.from(img.data, "base64"));
			mediaItems.push({
				type: 2, // IMAGE
				image_item: {
					media: {
						encrypt_query_param: uploaded.encryptQueryParam,
						aes_key: uploaded.aesKeyBase64,
						encrypt_type: 1,
					},
					mid_size: uploaded.cipherSize,
				},
			});
		}
		for (const file of payload.files ?? []) {
			const uploaded = await this.#uploadMedia(to, WechatChannel.UPLOAD_FILE, Buffer.from(file.data, "base64"));
			mediaItems.push({
				type: 4, // FILE
				file_item: {
					media: {
						encrypt_query_param: uploaded.encryptQueryParam,
						aes_key: uploaded.aesKeyBase64,
						encrypt_type: 1,
					},
					file_name: file.name,
					len: String(uploaded.rawSize),
				},
			});
		}
		// Text + each media item as its own downstream message (OpenClaw
		// sendMediaItems semantics: one item per request). Long replies are
		// CHUNKED, not truncated — slice() silently dropped everything past
		// 2000 chars (agent answers just ended mid-thought).
		if (payload.text.trim() || mediaItems.length === 0) {
			for (const chunk of chunkText(payload.text, WechatChannel.TEXT_CHUNK)) {
				await this.#sendItems(to, contextToken, [{ type: 1, text_item: { text: chunk } }]);
			}
		}
		for (const item of mediaItems) {
			await this.#sendItems(to, contextToken, [item]);
		}
	}

	/** getUploadUrl → AES-128-ECB encrypt → POST CDN → download param. */
	async #uploadMedia(
		to: string,
		mediaType: number,
		plaintext: Buffer,
	): Promise<{ encryptQueryParam: string; aesKeyBase64: string; rawSize: number; cipherSize: number }> {
		const rawsize = plaintext.length;
		const rawfilemd5 = createHash("md5").update(plaintext).digest("hex");
		const cipherSize = Math.ceil(rawsize / 16) * 16; // AES-ECB PKCS7 padded size
		const filekey = randomBytes(16).toString("hex");
		const aeskey = randomBytes(16);
		const urlResp = (await this.#post("/ilink/bot/getuploadurl", {
			filekey,
			media_type: mediaType,
			to_user_id: to,
			rawsize,
			rawfilemd5,
			filesize: cipherSize,
			no_need_thumb: true,
			aeskey: aeskey.toString("hex"),
		})) as { upload_full_url?: string; upload_param?: string };
		const uploadUrl = urlResp.upload_full_url?.trim() || urlResp.upload_param;
		if (!uploadUrl) throw new Error("wechat getuploadurl returned no upload URL");
		if (!isTrustedWechatMediaUrl(uploadUrl)) {
			throw new Error(`wechat upload url host not allowed: ${uploadUrl}`);
		}
		const cipher = createCipheriv("aes-128-ecb", aeskey, null);
		const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
		const res = await fetch(uploadUrl, {
			method: "POST",
			headers: { "Content-Type": "application/octet-stream" },
			body: new Uint8Array(encrypted),
		});
		if (!res.ok) throw new Error(`wechat CDN upload failed: HTTP ${res.status}`);
		const encryptQueryParam = res.headers.get("x-encrypted-param");
		if (!encryptQueryParam) throw new Error("wechat CDN upload missing x-encrypted-param");
		return { encryptQueryParam, aesKeyBase64: aeskey.toString("base64"), rawSize: rawsize, cipherSize };
	}

	async #sendItems(to: string, contextToken: string | undefined, items: unknown[]): Promise<void> {
		await this.#post("/ilink/bot/sendmessage", {
			msg: {
				from_user_id: this.#botId,
				to_user_id: to,
				client_id: randomBytes(8).toString("hex"),
				message_type: 2, // BOT
				message_state: 2, // FINISH
				item_list: items,
				...(contextToken ? { context_token: contextToken } : {}),
			},
		});
	}

	/** Native "对方正在输入…" indicator (iLink sendtyping): getconfig mints a
	 *  per-user typing_ticket, status 1 starts the indicator and a heartbeat
	 *  keeps it alive while the agent works; stopTyping sends status 2. */
	async startTyping(to: string): Promise<void> {
		if (this.#state !== "connected" || this.#typingTimers.has(to)) return;
		try {
			let ticket = this.#typingTickets.get(to);
			if (!ticket) {
				const cfg = (await this.#post("/ilink/bot/getconfig", {
					ilink_user_id: to,
					context_token: this.#contextTokens.get(to) ?? "",
					base_info: this.#baseInfo(),
				})) as { typing_ticket?: string };
				ticket = cfg.typing_ticket ?? "";
				if (!ticket) return;
				this.#typingTickets.set(to, ticket);
			}
			await this.#sendTyping(to, ticket, 1);
			const timer = setInterval(
				() => void this.#sendTyping(to, ticket!, 1).catch(() => {}),
				WechatChannel.TYPING_REFRESH_MS,
			);
			timer.unref?.();
			this.#typingTimers.set(to, timer);
		} catch {
			// Typing is best-effort cosmetics — never block the reply path.
		}
	}

	async stopTyping(to: string): Promise<void> {
		const timer = this.#typingTimers.get(to);
		if (timer) {
			clearInterval(timer);
			this.#typingTimers.delete(to);
		}
		const ticket = this.#typingTickets.get(to);
		if (ticket) await this.#sendTyping(to, ticket, 2).catch(() => {});
	}

	async #sendTyping(to: string, typingTicket: string, status: 1 | 2): Promise<void> {
		await this.#post("/ilink/bot/sendtyping", {
			ilink_user_id: to,
			typing_ticket: typingTicket,
			status,
			base_info: this.#baseInfo(),
		});
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			capabilities: this.capabilities,
			config: {
				token: this.#botToken ? `••••${this.#botToken.slice(-4)}` : "",
				qrUrl: this.#qrUrl || undefined,
				qrCode: this.#qrCode || undefined,
				needsVerifyCode: this.#needsVerifyCode || undefined,
			},
		};
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		for (const timer of this.#typingTimers.values()) clearInterval(timer);
		this.#typingTimers.clear();
		this.#typingTickets.clear();
		this.#qrAbort?.abort();
		this.#qrAbort = null;
		if (this.#pollTimer) {
			clearTimeout(this.#pollTimer);
			this.#pollTimer = null;
		}
		if (this.#loopTimer) {
			clearTimeout(this.#loopTimer);
			this.#loopTimer = null;
		}
		this.#qrUrl = "";
		this.#qrCode = "";
		this.#needsVerifyCode = false;
		this.#state = "off";
		this.#detail = undefined;
	}

	/** Registry wiring: incoming messages → command handler. */
	attach(host: ChannelHost): void {
		this.#onMessage = (kind, from, text, images, meta) => host.handleIncoming(kind, from, text, images, meta);
	}
}
