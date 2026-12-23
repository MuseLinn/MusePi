import { describe, expect, it } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelAccess } from "../src/channels/access";
import { saveChannelBindings } from "../src/channels/bindings";
import { chunkText } from "../src/channels/chunk";
import { DiscordChannel } from "../src/channels/discord";
import { feishuInboundImageUrl } from "../src/channels/feishu";
import { ChannelCommandHandler, type ChannelOps, channelFailureText } from "../src/channels/handler";
import {
	buildHuaweiTodayPayload,
	HUAWEI_TODAY_DEFAULT_URL,
	HuaweiTodayChannel,
	truncateHuaweiTodayText,
} from "../src/channels/huawei-today";
import { ChannelRegistry } from "../src/channels/registry";
import { TelegramChannel, toTelegramHtml } from "../src/channels/telegram";
import type { ChannelAdapter, ChannelHost, ChannelKind } from "../src/channels/types";
import { WechatChannel } from "../src/channels/wechat";

function mockOps(): ChannelOps & {
	sent: { sessionId: string; text: string; images?: { data: string; mimeType: string }[] }[];
} {
	const sent: { sessionId: string; text: string; images?: { data: string; mimeType: string }[] }[] = [];
	return {
		sent,
		listSessions: async () => [
			{ id: "s1", title: "first" },
			{ id: "s2", title: "second" },
		],
		startSession: async prompt => {
			const id = `s${prompt ? "new" : "new-empty"}`;
			if (prompt) sent.push({ sessionId: id, text: prompt });
			return id;
		},
		stopSession: async () => {},
		currentSessionId: () => "s1",
		sendPrompt: async (sessionId, text, images) => {
			sent.push({ sessionId, text, images });
		},
	};
}

describe("channel command handler", () => {
	it("routes plain text to the bound session after /switch", async () => {
		const ops = mockOps();
		const replies: { from: string; text: string }[] = [];
		const h = new ChannelCommandHandler(ops, async (_kind, from, text) => {
			replies.push({ from, text });
		});
		await h.handleIncoming("wechat", "chat-1", "/switch s2");
		expect(replies.some(r => r.text.includes("s2"))).toBe(true);
		await h.handleIncoming("wechat", "chat-1", "hello agent");
		expect(ops.sent).toEqual([{ sessionId: "s2", text: "hello agent" }]);
	});

	it("/new binds and starts a session; /list replies with ordinals", async () => {
		const ops = mockOps();
		const replies: string[] = [];
		const h = new ChannelCommandHandler(ops, async (_k, _f, text) => {
			replies.push(text);
		});
		await h.handleIncoming("wechat", "chat-2", "/new summarize this repo");
		expect(ops.sent).toEqual([{ sessionId: "snew", text: "summarize this repo" }]);
		expect(replies[0]).toContain("snew");
		await h.handleIncoming("wechat", "chat-2", "/list");
		expect(replies.at(-1)).toContain("s1");
		expect(replies.at(-1)).toContain("s2");
		// Ordinals are the mobile-friendly switch surface.
		await h.handleIncoming("wechat", "chat-2", "/switch 2");
		expect(replies.at(-1)).toContain("s2");
		await h.handleIncoming("wechat", "chat-2", "ping");
		expect(ops.sent.at(-1)).toEqual({ sessionId: "s2", text: "ping" });
	});

	it("unbound plain text auto-creates and binds a session (Telegram-DM parity)", async () => {
		const ops = mockOps();
		const replies: string[] = [];
		const h = new ChannelCommandHandler(ops, async (_k, _f, text) => {
			replies.push(text);
		});
		await h.handleIncoming("discord", "u-1", "hello");
		// The prompt lands in a fresh session (startSession carries it); the
		// bind is confirmed in the reply.
		expect(ops.sent).toEqual([{ sessionId: "snew", text: "hello" }]);
		expect(replies.at(-1)).toContain("snew");
	});

	it("replies route through the kind the message came from", async () => {
		const ops = mockOps();
		const kinds: string[] = [];
		const h = new ChannelCommandHandler(ops, async (kind, _from, _text) => {
			kinds.push(kind);
		});
		await h.handleIncoming("telegram", "t-1", "/help");
		expect(kinds).toEqual(["telegram"]);
	});

	it("bindings are keyed per channel — same sender id on two channels never collides", async () => {
		const ops = mockOps();
		const h = new ChannelCommandHandler(ops, async () => {});
		await h.handleIncoming("wechat", "u-1", "/switch s1");
		await h.handleIncoming("telegram", "u-1", "/switch s2");
		await h.handleIncoming("wechat", "u-1", "from wechat");
		await h.handleIncoming("telegram", "u-1", "from telegram");
		expect(ops.sent).toEqual([
			{ sessionId: "s1", text: "from wechat" },
			{ sessionId: "s2", text: "from telegram" },
		]);
		expect(h.peersFor("s1")).toEqual([{ kind: "wechat", from: "u-1" }]);
		expect(h.peersFor("s2")).toEqual([{ kind: "telegram", from: "u-1" }]);
	});

	it("bindings persist through the snapshot and restore on a fresh handler", async () => {
		const ops = mockOps();
		let stored: Record<string, string> = {};
		const h = new ChannelCommandHandler(ops, async () => {}, {
			load: () => ({ bindings: stored }),
			save: s => {
				stored = s.bindings;
			},
		});
		await h.handleIncoming("wechat", "u-9", "/switch s1");
		expect(stored["wechat:u-9"]).toBe("s1");
		// Fresh handler (daemon restart) restores the binding from disk.
		const h2 = new ChannelCommandHandler(ops, async () => {}, { load: () => ({ bindings: stored }), save: () => {} });
		await h2.handleIncoming("wechat", "u-9", "still routed");
		expect(ops.sent.at(-1)).toEqual({ sessionId: "s1", text: "still routed" });
	});

	it("wechat replies in Chinese, other channels keep English", async () => {
		const ops = mockOps();
		const texts: string[] = [];
		const h = new ChannelCommandHandler(ops, async (_k, _f, text) => {
			texts.push(text);
		});
		await h.handleIncoming("wechat", "zh-1", "/stop");
		expect(texts.at(-1)).toContain("没有可停止的会话");
		await h.handleIncoming("discord", "en-1", "/stop");
		expect(texts.at(-1)).toBe("No session to stop.");
	});

	it("drops the bot's own messages and redelivered copies of the same message id", async () => {
		const ops = mockOps();
		const h = new ChannelCommandHandler(ops, async () => {});
		await h.handleIncoming("telegram", "u-1", "/switch s1");
		await h.handleIncoming("telegram", "u-1", "loop", undefined, { fromSelf: true, messageId: "m-self" });
		expect(ops.sent).toEqual([]);
		await h.handleIncoming("telegram", "u-1", "once", undefined, { messageId: "m-1" });
		await h.handleIncoming("telegram", "u-1", "once", undefined, { messageId: "m-1" });
		expect(ops.sent).toEqual([{ sessionId: "s1", text: "once" }]);
	});

	it("forwards image attachments to the bound session", async () => {
		const ops = mockOps();
		const h = new ChannelCommandHandler(ops, async () => {});
		await h.handleIncoming("discord", "chat-9", "/switch s1");
		await h.handleIncoming("discord", "chat-9", "analyze this", [{ data: "aGVsbG8=", mimeType: "image/png" }]);
		expect(ops.sent).toEqual([
			{ sessionId: "s1", text: "analyze this", images: [{ data: "aGVsbG8=", mimeType: "image/png" }] },
		]);
	});
});

describe("channel registry", () => {
	class FakeAdapter implements ChannelAdapter {
		readonly kind: ChannelKind;
		state: "off" | "connected" | "error" = "off";
		started = 0;
		stopped = 0;
		constructor(kind: ChannelKind) {
			this.kind = kind;
		}
		async start(): Promise<void> {
			this.started++;
			this.state = "connected";
		}
		async stop(): Promise<void> {
			this.stopped++;
			this.state = "off";
		}
		async send(): Promise<void> {}
		status() {
			return { kind: this.kind, state: this.state, config: {} };
		}
		async configure(): Promise<void> {}
	}

	const tmp = `${import.meta.dir}/.channels-test.json`;

	it("start/stop persists enabled state and drives the adapter", async () => {
		const fake = new FakeAdapter("discord");
		const host: ChannelHost = { handleIncoming: async () => {} };
		const registry = new ChannelRegistry({
			configPath: tmp,
			host,
			factories: { discord: () => fake },
		});
		const started = await registry.start("discord");
		expect(started.state).toBe("connected");
		expect(fake.started).toBe(1);
		await registry.stop("discord");
		expect(fake.stopped).toBe(1);
		// Persisted enabled=true → a fresh startAll reconnects.
		await registry.start("discord");
		expect(fake.started).toBe(2);
		await registry.startAll();
		expect(fake.started).toBe(3);
	});

	it("list() merges runtime status config over persisted config", async () => {
		// Regression (wechat QR never rendered): the runtime config returned by
		// status() — qrUrl, masked secrets — must survive list(); persisted
		// raw user config must not leak over it.
		const fake = new FakeAdapter("discord");
		fake.status = () => ({
			kind: "discord",
			state: "connected",
			config: { token: "••••9876", qrUrl: "data:image/png;base64,QQ==" },
		});
		const host: ChannelHost = { handleIncoming: async () => {} };
		const registry = new ChannelRegistry({
			configPath: `${import.meta.dir}/.channels-test-list.json`,
			host,
			factories: { discord: () => fake },
		});
		registry.configure("discord", { token: "raw-secret-token", note: "user note" });
		const [st] = registry.list();
		expect(st.config.qrUrl).toBe("data:image/png;base64,QQ==");
		expect(st.config.token).toBe("••••9876"); // masked wins — raw secret never surfaces
		expect(st.config.note).toBe("user note"); // non-conflicting persisted fields survive
		expect(st.config.enabled).toBe(false);
	});

	it("persistRuntimeConfig merges without touching the adapter; unlink drops config", async () => {
		let connected = true;
		const makeFake = () => {
			const a = new FakeAdapter("wechat");
			a.status = () => ({
				kind: "wechat",
				state: connected ? "connected" : "off",
				config: connected ? { qrUrl: "https://qr" } : {},
			});
			const origStop = a.stop.bind(a);
			a.stop = async () => {
				connected = false;
				await origStop();
			};
			return a;
		};
		const fake = makeFake();
		const host: ChannelHost = { handleIncoming: async () => {} };
		const registry = new ChannelRegistry({
			configPath: `${import.meta.dir}/.channels-test-unlink.json`,
			host,
			factories: { wechat: () => fake },
		});
		// QR login hands back a bot_token mid-session — persistRuntimeConfig
		// must save it WITHOUT stopping/restarting the half-initialized adapter.
		registry.persistRuntimeConfig("wechat", { token: "qr-bot-token" });
		expect(fake.stopped).toBe(0);
		const [st] = registry.list();
		expect(st.config.qrUrl).toBe("https://qr"); // runtime status still wins
		// 停止 keeps the credential; unlink (解绑) drops it entirely.
		await registry.stop("wechat");
		expect(registry.list()[0].config.enabled).toBe(false);
		await registry.unlink("wechat");
		const after = registry.list()[0];
		expect(after.config.enabled).toBe(false);
		expect(after.configured).toBe(false);
		expect(after.config.token).toBeUndefined();
	});

	it("evicts cached adapter instances on unlink so stale in-memory tokens/QR never survive", async () => {
		let created = 0;
		const dir = mkdtempSync(join(tmpdir(), "musepi-channels-evict-"));
		const registry = new ChannelRegistry({
			configPath: join(dir, "channels.json"),
			host: { handleIncoming: async () => {} },
			factories: {
				wechat: () => {
					created += 1;
					const instance = created;
					const adapter = new FakeAdapter("wechat");
					adapter.status = () => ({
						kind: "wechat",
						state: adapter.state,
						config: instance === 1 ? { qrUrl: "https://stale-qr", token: "tok-1" } : {},
					});
					return adapter;
				},
			},
		});
		registry.configure("wechat", { token: "tok-1" });
		expect(registry.list()[0].configured).toBe(true);
		expect(registry.list()[0].config.qrUrl).toBe("https://stale-qr");
		await registry.unlink("wechat");
		const after = registry.list()[0];
		expect(after.configured).toBe(false);
		expect(after.config.qrUrl).toBeUndefined();
		expect(after.config.token).toBeUndefined();
		expect(created).toBe(2);
	});

	it("writes channels.json owner-only so bot tokens are not world-readable", () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-channels-"));
		const configPath = join(dir, "channels.json");
		const registry = new ChannelRegistry({
			configPath,
			host: { handleIncoming: async () => {} },
			factories: { telegram: () => new FakeAdapter("telegram") },
		});
		registry.configure("telegram", { token: "secret-bot-token" });
		if (process.platform !== "win32") expect(statSync(configPath).mode & 0o777).toBe(0o600);
	});

	it("persists botId ownership across configure/start and clears it on unlink", async () => {
		const fake = new FakeAdapter("feishu");
		const host: ChannelHost = { handleIncoming: async () => {} };
		const tmp = `${import.meta.dir}/.channels-test-bot-bind.json`;
		const registry = new ChannelRegistry({
			configPath: tmp,
			host,
			factories: { feishu: () => fake },
		});
		registry.configure("feishu", { appId: "cli_123" }, { botId: "xiaozi" });
		expect(registry.botIdOf("feishu")).toBe("xiaozi");
		expect(registry.list()[0].botId).toBe("xiaozi");

		const started = await registry.start("feishu", { botId: "xiaozi" });
		expect(started.botId).toBe("xiaozi");

		// Reassigning botId without changing credentials must not restart the adapter.
		const startsBefore = fake.started;
		registry.configure("feishu", {}, { botId: "coder" });
		expect(registry.botIdOf("feishu")).toBe("coder");
		expect(fake.started).toBe(startsBefore);

		await registry.unlink("feishu");
		expect(registry.botIdOf("feishu")).toBeUndefined();
		expect(registry.list()[0].botId).toBeUndefined();
	});

	it("routes unbound inbound messages directly to the owning bot session when resolveBotSession is provided", async () => {
		const ops = mockOps();
		ops.resolveBotSession = async kind => (kind === "feishu" ? "bot-session-xiaozi" : null);
		const replies: string[] = [];
		const h = new ChannelCommandHandler(ops, async (_k, _f, text) => {
			replies.push(text);
		});
		await h.handleIncoming("feishu", "ou_user1", "你好小紫");
		expect(ops.sent).toEqual([{ sessionId: "bot-session-xiaozi", text: "你好小紫", images: undefined }]);
		expect(replies).toEqual([]);
	});
});

describe("channel binding persistence", () => {
	it("writes channel-bindings.json owner-only", () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-channel-bindings-"));
		const path = join(dir, "channel-bindings.json");
		saveChannelBindings(path, { bindings: { "telegram:u-1": "s1" } });
		if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
	});
});

describe("telegram channel adaptation", () => {
	it("renders markdown to Telegram HTML and escapes markup", () => {
		expect(toTelegramHtml("a < b & c > d")).toBe("a &lt; b &amp; c &gt; d");
		expect(toTelegramHtml("**bold** `code`")).toBe("<b>bold</b> <code>code</code>");
		expect(toTelegramHtml("[docs](https://x.dev)")).toBe('<a href="https://x.dev">docs</a>');
		// Fenced blocks keep their body verbatim (no inline rules inside).
		const fenced = toTelegramHtml("```\nif (a < b) {}\n```");
		expect(fenced).toBe("<pre>if (a &lt; b) {}</pre>");
	});

	it("sends the native typing action and stops it", async () => {
		const calls: { url: string; fields?: string[] }[] = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
			const body = init?.body;
			const fields = body instanceof FormData ? [...body.keys()] : undefined;
			calls.push({ url: String(url), fields });
			return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
		}) as typeof fetch;
		try {
			const c = new TelegramChannel();
			await c.configure({ token: "tok" });
			await c.start();
			await c.startTyping("42");
			expect(calls.some(x => x.url.includes("sendChatAction") && x.fields?.includes("action"))).toBe(true);
			await c.stopTyping("42");
			await c.stop();
		} finally {
			globalThis.fetch = original;
		}
	});

	it("refuses to report connected when getMe rejects the bot token", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async (url: unknown) => {
			if (String(url).includes("/getMe")) {
				return new Response(JSON.stringify({ ok: false, description: "Unauthorized" }), { status: 401 });
			}
			return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
		}) as typeof fetch;
		try {
			const c = new TelegramChannel();
			await c.configure({ token: "bad" });
			await expect(c.start()).rejects.toThrow(/getMe/);
			expect(c.status().state).toBe("error");
		} finally {
			globalThis.fetch = original;
		}
	});
});

/** Minimal Discord gateway socket: records what the adapter sends and lets a
 *  test push gateway payloads back in. */
class FakeGatewaySocket {
	static instances: FakeGatewaySocket[] = [];
	readyState = 1;
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	readonly sent: string[] = [];
	constructor(readonly url: string) {
		FakeGatewaySocket.instances.push(this);
	}
	send(data: string): void {
		this.sent.push(data);
	}
	close(): void {
		this.readyState = 3;
		this.onclose?.();
	}
	emit(payload: unknown): void {
		this.onmessage?.({ data: JSON.stringify(payload) });
	}
}

/** Drive a DiscordChannel through a fake handshake (Hello → READY) so the
 *  adapter reaches its connected state without touching the network. */
async function withDiscord(fn: (c: DiscordChannel, ws: FakeGatewaySocket) => Promise<void>): Promise<void> {
	const originalWs = globalThis.WebSocket;
	globalThis.WebSocket = FakeGatewaySocket as unknown as typeof WebSocket;
	try {
		const c = new DiscordChannel();
		await c.configure({ token: "tok" });
		const starting = c.start();
		const ws = FakeGatewaySocket.instances.at(-1);
		if (!ws) throw new Error("gateway socket was never opened");
		ws.emit({ op: 10, d: { heartbeat_interval: 41250 } });
		ws.emit({ op: 0, t: "READY", d: { user: { id: "bot-1" }, session_id: "sess-1" } });
		await starting;
		await fn(c, ws);
		await c.stop();
	} finally {
		globalThis.WebSocket = originalWs;
	}
}

describe("discord channel adaptation", () => {
	it("declares MESSAGE_CONTENT — without it guild text arrives empty", () => {
		expect(DiscordChannel.INTENTS & (1 << 15)).toBe(1 << 15);
	});

	it("forwards inbound image attachments and the message id", async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as unknown as typeof fetch;
		try {
			const seen: { text: string; images?: unknown[]; messageId?: string }[] = [];
			await withDiscord(async (c, ws) => {
				c.attach({
					handleIncoming: async (_kind, _from, text, images, meta) => {
						seen.push({ text, images, messageId: meta?.messageId });
					},
				});
				ws.emit({
					op: 0,
					t: "MESSAGE_CREATE",
					d: {
						id: "m1",
						channel_id: "c1",
						content: "look",
						author: { id: "u1" },
						attachments: [
							{ url: "https://cdn.discordapp.com/x.png", content_type: "image/png", filename: "x.png" },
						],
					},
				});
				await new Promise(r => setTimeout(r, 10));
			});
			expect(seen.length).toBe(1);
			// Regression: attach() used to drop the fourth argument entirely.
			expect(seen[0].images?.length).toBe(1);
			expect(seen[0].messageId).toBe("m1");
		} finally {
			globalThis.fetch = original;
		}
	});

	it("sends the native typing indicator", async () => {
		const urls: string[] = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (url: unknown) => {
			urls.push(String(url));
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			await withDiscord(async c => {
				await c.startTyping("c1");
				expect(urls.some(u => u.includes("/channels/c1/typing"))).toBe(true);
				await c.stopTyping("c1");
			});
		} finally {
			globalThis.fetch = original;
		}
	});

	it("keeps the whole reply when attachments ride along (no silent slice)", async () => {
		const sent: string[] = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
			const body = init?.body;
			if (body instanceof FormData) sent.push(String(body.get("content") ?? ""));
			else if (typeof body === "string") {
				sent.push(String((JSON.parse(body) as { content?: string }).content ?? ""));
			}
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			await withDiscord(async c => {
				await c.send({
					to: "c1",
					text: `intro\n${"y".repeat(5000)}`,
					images: [{ data: "AAAA", mimeType: "image/png" }],
				});
			});
			expect(sent.length).toBeGreaterThan(1);
			expect(sent.join("").length).toBeGreaterThan(4000);
			for (const s of sent) expect(s.length).toBeLessThanOrEqual(2000);
		} finally {
			globalThis.fetch = original;
		}
	});

	it("waits out a 429 and retries the same JSON send", async () => {
		const original = globalThis.fetch;
		let posts = 0;
		globalThis.fetch = (async () => {
			posts++;
			if (posts === 1) {
				return new Response(JSON.stringify({ retry_after: 0.01 }), {
					status: 429,
					headers: { "retry-after": "0.01" },
				});
			}
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch;
		try {
			await withDiscord(async c => {
				await c.send({ to: "c1", text: "hello" });
			});
			expect(posts).toBe(2);
		} finally {
			globalThis.fetch = original;
		}
	});
});

describe("feishu inbound images", () => {
	it("downloads user images as message resources, not bot-uploaded image keys", () => {
		expect(feishuInboundImageUrl("https://open.feishu.cn", "om_1", "img_2")).toBe(
			"https://open.feishu.cn/open-apis/im/v1/messages/om_1/resources/img_2?type=image",
		);
	});
});

describe("wechat inbound metadata", () => {
	it("forwards message id and sender so replies can quote and skip the bot's own messages", async () => {
		const original = globalThis.fetch;
		let polls = 0;
		globalThis.fetch = (async (url: unknown) => {
			const href = String(url);
			if (href.includes("/getupdates")) {
				polls++;
				if (polls === 1) {
					return new Response(
						JSON.stringify({
							ret: 0,
							buf: "next",
							messages: [
								{
									message_id: "wx-9",
									from_user_id: "user-1",
									item_list: [{ type: 1, text_item: { text: "hello" } }],
								},
							],
						}),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({ ret: 0, buf: "next", messages: [] }), { status: 200 });
			}
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		const seen: { text: string; messageId?: string; senderId?: string }[] = [];
		const channel = new WechatChannel();
		channel.attach({
			handleIncoming: async (_kind, _from, text, _images, meta) => {
				seen.push({ text, messageId: meta?.messageId, senderId: meta?.senderId });
			},
		});
		try {
			await channel.configure({ token: "bot-token" });
			await channel.start();
			const deadline = Date.now() + 2_000;
			while (seen.length === 0 && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 20));
			}
			expect(seen).toEqual([{ text: "hello", messageId: "wx-9", senderId: "user-1" }]);
		} finally {
			await channel.stop();
			globalThis.fetch = original;
		}
	});
});

describe("channel language routing", () => {
	it("Chinese-market channels reply in Chinese, others in English", async () => {
		const ops = mockOps();
		const texts: string[] = [];
		const h = new ChannelCommandHandler(ops, async (_k, _f, text) => {
			texts.push(text);
		});
		for (const kind of ["wechat", "feishu", "lark"]) {
			await h.handleIncoming(kind, `u-${kind}`, "/stop");
			expect(texts.at(-1)).toBe("没有可停止的会话。");
		}
		for (const kind of ["telegram", "discord"]) {
			await h.handleIncoming(kind, `u-${kind}`, "/stop");
			expect(texts.at(-1)).toBe("No session to stop.");
		}
	});
});

describe("channel failure notes", () => {
	it("tells an aborted/failed turn apart and localizes it", () => {
		expect(channelFailureText("wechat", "aborted")).toBe("⏹ 这一轮已中止。");
		expect(channelFailureText("wechat", "error", "rate limit")).toBe("❌ 任务失败：rate limit");
		expect(channelFailureText("telegram", "error")).toBe("❌ Run failed.");
	});
});

describe("chunkText", () => {
	it("returns short text untouched", () => {
		expect(chunkText("hello", 2000)).toEqual(["hello"]);
	});

	it("keeps the tail: chunks never exceed the limit and reassemble to the original", () => {
		const text = Array.from({ length: 100 }, (_, i) => `line ${i} with some words`).join("\n");
		const chunks = chunkText(text, 200);
		expect(chunks.length).toBeGreaterThan(1);
		for (const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
		expect(chunks.join("\n")).toBe(text);
	});

	it("hard-splits a single unbroken run instead of dropping it", () => {
		const run = "x".repeat(5000);
		const chunks = chunkText(run, 2000);
		expect(chunks.length).toBe(3);
		expect(chunks.join("")).toBe(run);
	});

	it("never splits inside a fenced code block", () => {
		const text = `intro\n\`\`\`ts\n${"const x = 1;\n".repeat(300)}\`\`\`\noutro`;
		const chunks = chunkText(text, 200);
		expect(chunks.length).toBeGreaterThan(1);
		for (const c of chunks) {
			expect(c.length).toBeLessThanOrEqual(200);
			// A lone ``` renders as raw text — every chunk needs whole fences.
			expect((c.match(/^```/gm) ?? []).length % 2).toBe(0);
		}
	});

	it("returns [] for empty input", () => {
		expect(chunkText("   ", 100)).toEqual([]);
	});
});

describe("huawei today channel", () => {
	it("rejects start without authCode", async () => {
		const c = new HuaweiTodayChannel();
		await expect(c.start()).rejects.toThrow(/authCode/);
		expect(c.status().state).toBe("error");
	});

	it("configures and connects with authCode; masks the secret and reports push-only", async () => {
		const c = new HuaweiTodayChannel();
		await c.configure({ authCode: "auth-code-1234" });
		await c.start();
		expect(c.status().state).toBe("connected");
		expect(c.status().capability).toBe("push-only");
		const cfg = c.status().config;
		expect(cfg.authCode).toContain("1234");
		expect(cfg.authCode).not.toContain("auth-code");
		expect(cfg.apiUrl).toBe(HUAWEI_TODAY_DEFAULT_URL);
		expect(String(cfg.apiUrl)).not.toContain("hwcloudtest.cn");
	});

	it("builds the official upload payload and truncates content at 5000 chars", () => {
		const payload = buildHuaweiTodayPayload(
			"code-1",
			{
				taskName: "Nightly audit",
				text: `${"line\n".repeat(2000)}tail`,
				taskResult: "completed",
			},
			1_700_000_000_000,
		);
		expect(payload.data.authCode).toBe("code-1");
		const msg = payload.data.msgContent[0];
		expect(msg?.scheduleTaskName).toBe("Nightly audit");
		expect(msg?.source).toBe("MusePi");
		expect(msg?.taskFinishTime).toBe(1_700_000_000);
		expect((msg?.content.length ?? 0) <= 5000).toBe(true);
		expect(msg?.content.endsWith("…")).toBe(true);
		expect(truncateHuaweiTodayText("short", 5000)).toBe("short");
	});

	it("posts the official headers and body to the production URL", async () => {
		const original = globalThis.fetch;
		let seen: { url: string; headers: Record<string, string>; body: unknown } | undefined;
		globalThis.fetch = (async (url: unknown, init?: { headers?: Record<string, string>; body?: unknown }) => {
			seen = {
				url: String(url),
				headers: init?.headers ?? {},
				body: JSON.parse(String(init?.body ?? "{}")),
			};
			return new Response(JSON.stringify({ code: "0000000000" }), { status: 200 });
		}) as unknown as typeof fetch;
		try {
			const c = new HuaweiTodayChannel();
			await c.configure({ authCode: "live-code" });
			await c.start();
			await c.send({ taskName: "Done", text: "all good", taskResult: "completed" });
			expect(seen?.url).toBe(HUAWEI_TODAY_DEFAULT_URL);
			expect(seen?.headers["User-Agent"]).toBe("OpenClaw-TaskPusher/2.0");
			expect(seen?.headers["Content-Type"]).toBe("application/json; charset=utf-8");
			expect(typeof seen?.headers["x-trace-id"]).toBe("string");
			const body = seen?.body as { data?: { authCode?: string; msgContent?: { content?: string }[] } };
			expect(body.data?.authCode).toBe("live-code");
			expect(body.data?.msgContent?.[0]?.content).toBe("all good");
		} finally {
			globalThis.fetch = original;
		}
	});

	it("send fails when not connected", async () => {
		const c = new HuaweiTodayChannel();
		await c.configure({ authCode: "k" });
		await expect(c.send({ text: "hi" })).rejects.toThrow(/not connected/);
	});
});

describe("channel access policy", () => {
	it("pairs an unknown DM sender and ignores an unpaired group message", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-channel-access-"));
		const access = new ChannelAccess({
			pairingPath: join(dir, "channel-pairing.json"),
			configOf: () => ({}),
			persistPaired: () => {},
		});
		const ops = mockOps();
		const replies: string[] = [];
		const h = new ChannelCommandHandler(
			ops,
			async (_k, _f, text) => {
				replies.push(text);
			},
			undefined,
			access,
		);
		await h.handleIncoming("telegram", "42", "hello", undefined, { senderId: "42", chatType: "dm" });
		expect(ops.sent).toEqual([]);
		expect(replies[0]).toMatch(/Pairing code: \d{6}/);
		const pending = access.listPending();
		expect(pending).toHaveLength(1);
		expect(access.approve("telegram", pending[0]!.code).ok).toBe(true);
		await h.handleIncoming("telegram", "42", "hello again", undefined, { senderId: "42", chatType: "dm" });
		expect(ops.sent).toEqual([{ sessionId: "snew", text: "hello again" }]);
		await h.handleIncoming("discord", "guild-1", "no mention", undefined, {
			senderId: "u-9",
			chatType: "group",
			mentioned: false,
		});
		expect(ops.sent).toHaveLength(1);
	});

	it("allowlist mode drops unknown senders and open mode keeps the old auto-bind path", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-channel-access-"));
		const configs: Record<string, Record<string, unknown>> = {
			telegram: { dmMode: "allowlist", allowFrom: "owner-1" },
			discord: { dmMode: "open" },
		};
		const access = new ChannelAccess({
			pairingPath: join(dir, "channel-pairing.json"),
			configOf: kind => configs[kind],
			persistPaired: () => {},
		});
		expect(access.decide("telegram", "stranger", { senderId: "stranger", chatType: "dm" }).action).toBe("ignore");
		expect(access.decide("telegram", "owner-1", { senderId: "owner-1", chatType: "dm" }).action).toBe("allow");
		expect(access.decide("discord", "anyone", { senderId: "anyone", chatType: "dm" }).action).toBe("allow");
		access.decide("wechat", "new-user", { senderId: "new-user", chatType: "dm" });
		if (process.platform !== "win32") {
			expect(statSync(join(dir, "channel-pairing.json")).mode & 0o777).toBe(0o600);
		}
	});
});
