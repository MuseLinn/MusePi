import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COLLAB_PROMPT_MESSAGE_TYPE } from "@musepi/pi-wire";
import { ChannelAccess } from "../src/channels/access";
import { DingtalkChannel } from "../src/channels/dingtalk";
import { DiscordChannel, discordSlashToCommand } from "../src/channels/discord";
import { FeishuChannel, type FeishuChannelClient, type FeishuNormalizedMessage } from "../src/channels/feishu";
import { ChannelCommandHandler, type ChannelOps } from "../src/channels/handler";
import { QqChannel } from "../src/channels/qq";
import { SlackChannel } from "../src/channels/slack";
import { isPrivateTelegramChat, TelegramChannel } from "../src/channels/telegram";
import { isTrustedWechatMediaUrl, trustedIlinkBase, WechatChannel } from "../src/channels/wechat";
import { WecomChannel } from "../src/channels/wecom";
import { BUNDLED_CONNECTORS } from "../src/connectors/bundled-catalog";
import { convertToLlm } from "../src/session/messages";

function mockOps(): ChannelOps {
	return {
		listSessions: async () => [],
		startSession: async () => "s1",
		stopSession: async () => {},
		currentSessionId: () => "s1",
		sendPrompt: async () => {},
	};
}

describe("channel reply threading metadata", () => {
	it("keeps the inbound thread id on the peer used for the agent reply", async () => {
		const h = new ChannelCommandHandler(mockOps(), async () => {});
		await h.handleIncoming("telegram", "42", "/new", undefined, { messageId: "9", threadId: "77" });
		expect(h.peersFor("s1")).toEqual([{ kind: "telegram", from: "42", messageId: "9", threadId: "77" }]);
	});
});

describe("feishu channel sdk adapter", () => {
	it("connects through the injected Channel SDK and streams a markdown reply", async () => {
		const sent: { to: string; text: string; replyTo?: string }[] = [];
		let onMessage: ((msg: FeishuNormalizedMessage) => unknown) | undefined;
		const fake: FeishuChannelClient = {
			connect: async () => {},
			disconnect: async () => {},
			on: ((name: string, handler: (msg: FeishuNormalizedMessage) => unknown) => {
				if (name === "message") onMessage = handler;
			}) as FeishuChannelClient["on"],
			send: async () => ({ messageId: "out-1" }),
			stream: async (to, input, opts) => {
				let text = "";
				await input.markdown({
					append: async chunk => {
						text += chunk;
					},
				});
				sent.push({ to, text, replyTo: opts?.replyTo });
				return { messageId: "stream-1" };
			},
			downloadResource: async () => Buffer.from("img"),
		};
		const channel = new FeishuChannel("feishu", () => fake);
		await channel.configure({ appId: "cli_1", appSecret: "secret" });
		const seen: { text: string; threadId?: string }[] = [];
		channel.attach({
			handleIncoming: async (_kind, _from, text, _images, meta) => {
				seen.push({ text, threadId: meta?.threadId });
			},
		});
		await channel.start();
		await onMessage?.({
			messageId: "m1",
			chatId: "oc_1",
			senderId: "ou_1",
			content: "hello",
			rawContentType: "text",
			resources: [],
			threadId: "omt_1",
			createTime: 1,
		});
		expect(seen).toEqual([{ text: "hello", threadId: "omt_1" }]);
		await channel.send({ to: "oc_1", text: "answer", replyTo: "m1", threadId: "omt_1" });
		expect(sent).toEqual([{ to: "oc_1", text: "answer", replyTo: "m1" }]);
		await channel.stop();
	});
});

describe("feishu catalog migration", () => {
	it("features lark-cli rows and marks the remote MCP rows deprecated", () => {
		const byId = new Map(BUNDLED_CONNECTORS.map(entry => [String(entry.id), entry]));
		const feishuCli = byId.get("feishu-cli") as { cli?: { account?: { packageName?: string } }; docsUrl?: string };
		const larkCli = byId.get("lark-cli") as { cli?: { account?: { packageName?: string } } };
		expect(feishuCli.cli?.account?.packageName).toBe("@larksuite/cli");
		expect(larkCli.cli?.account?.packageName).toBe("@larksuite/cli");
		expect(String(byId.get("feishu")?.description).toLowerCase()).toContain("deprecated");
		expect(String(byId.get("lark")?.description).toLowerCase()).toContain("deprecated");
		expect(String(feishuCli.docsUrl)).toContain("larksuite/cli");
	});
});

describe("telegram 2026 drafts and topics", () => {
	it("treats positive chat ids as private chats that can receive drafts", () => {
		expect(isPrivateTelegramChat("42")).toBe(true);
		expect(isPrivateTelegramChat("-1001")).toBe(false);
	});

	it("forwards message_thread_id and sends drafts plus reply_parameters", async () => {
		const calls: { method: string; fields: Record<string, string> }[] = [];
		let servedUpdate = false;
		const original = globalThis.fetch;
		globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
			const method = String(url).split("/").at(-1)?.split("?")[0] ?? "";
			const fields: Record<string, string> = {};
			if (init?.body instanceof FormData) {
				for (const [key, value] of init.body.entries()) {
					if (typeof value === "string") fields[key] = value;
				}
			}
			calls.push({ method, fields });
			if (method === "getUpdates") {
				if (servedUpdate) return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
				servedUpdate = true;
				return new Response(
					JSON.stringify({
						ok: true,
						result: [
							{
								update_id: 1,
								message: {
									message_id: 9,
									message_thread_id: 77,
									chat: { id: 42, type: "private" },
									text: "hi",
									from: { id: 42 },
								},
							},
						],
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new TelegramChannel();
			await channel.configure({ token: "tok" });
			const seen: { threadId?: string; messageId?: string }[] = [];
			channel.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					seen.push({ threadId: meta?.threadId, messageId: meta?.messageId });
				},
			});
			await channel.start();
			await new Promise(resolve => setTimeout(resolve, 40));
			expect(seen[0]?.threadId).toBe("77");
			await channel.startTyping("42");
			const stream = await channel.openStream({ to: "42", threadId: "77" });
			await stream?.update("Draft reply…", "Draft reply…");
			expect(calls.some(call => call.method === "sendMessageDraft" && call.fields.chat_id === "42")).toBe(true);
			expect(await stream?.finish("done")).toBe(false);
			await channel.send({ to: "42", text: "done", replyTo: "9", threadId: "77" });
			const outbound = calls.find(call => call.method === "sendMessage" && call.fields.text);
			expect(outbound?.fields.message_thread_id).toBe("77");
			expect(outbound?.fields.reply_parameters).toContain("9");
			await channel.stopTyping("42");
			await channel.stop();
		} finally {
			globalThis.fetch = original;
		}
	});
});

describe("discord interactions", () => {
	it("maps slash commands onto the existing /command text", () => {
		expect(discordSlashToCommand("help")).toBe("/help");
		expect(discordSlashToCommand("new", [{ name: "prompt", value: "ship it" }])).toBe("/new ship it");
		expect(discordSlashToCommand("switch", [{ name: "target", value: "2" }])).toBe("/switch 2");
	});

	it("registers slash commands on READY and routes INTERACTION_CREATE", async () => {
		const urls: string[] = [];
		const originalFetch = globalThis.fetch;
		const originalWs = globalThis.WebSocket;
		class FakeGatewaySocket {
			static instances: FakeGatewaySocket[] = [];
			readyState = 1;
			onopen: (() => void) | null = null;
			onmessage: ((e: { data: unknown }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			constructor(readonly url: string) {
				FakeGatewaySocket.instances.push(this);
			}
			send(): void {}
			close(): void {
				this.readyState = 3;
				this.onclose?.();
			}
			emit(payload: unknown): void {
				this.onmessage?.({ data: JSON.stringify(payload) });
			}
		}
		globalThis.WebSocket = FakeGatewaySocket as unknown as typeof WebSocket;
		globalThis.fetch = (async (url: unknown) => {
			urls.push(String(url));
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new DiscordChannel();
			await channel.configure({ token: "tok" });
			const seen: string[] = [];
			channel.attach({
				handleIncoming: async (_k, _f, text) => {
					seen.push(text);
				},
			});
			const starting = channel.start();
			const ws = FakeGatewaySocket.instances.at(-1);
			if (!ws) throw new Error("gateway socket was never opened");
			ws.emit({ op: 10, d: { heartbeat_interval: 41250 } });
			ws.emit({
				op: 0,
				t: "READY",
				d: { user: { id: "bot-1" }, session_id: "sess-1", application: { id: "app-1" } },
			});
			await starting;
			expect(urls.some(url => url.includes("/applications/app-1/commands"))).toBe(true);
			ws.emit({
				op: 0,
				t: "INTERACTION_CREATE",
				d: {
					id: "i1",
					token: "tok-1",
					type: 2,
					channel_id: "c1",
					user: { id: "u1", username: "ada" },
					data: { name: "new", options: [{ name: "prompt", value: "hello" }] },
				},
			});
			await new Promise(resolve => setTimeout(resolve, 20));
			expect(seen).toEqual(["/new hello"]);
			expect(urls.some(url => url.includes("/interactions/i1/tok-1/callback"))).toBe(true);
			await channel.stop();
		} finally {
			globalThis.fetch = originalFetch;
			globalThis.WebSocket = originalWs;
		}
	});
});

describe("wechat ilink protocol 3", () => {
	it("POSTs the QR request with protocol 3 headers and local_token_list", async () => {
		const calls: { url: string; method?: string; headers?: Record<string, string>; body?: string }[] = [];
		const original = globalThis.fetch;
		globalThis.fetch = (async (
			url: unknown,
			init?: { method?: string; headers?: Record<string, string>; body?: unknown },
		) => {
			calls.push({
				url: String(url),
				method: init?.method,
				headers: init?.headers,
				body: typeof init?.body === "string" ? init.body : undefined,
			});
			if (String(url).includes("get_bot_qrcode")) {
				return new Response(JSON.stringify({ qrcode: "qr", qrcode_img_content: "https://weixin.qq.com/x" }), {
					status: 200,
				});
			}
			return new Response(JSON.stringify({ status: "wait" }), { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new WechatChannel();
			await channel.start();
			const qr = calls.find(call => call.url.includes("get_bot_qrcode"));
			expect(qr?.method).toBe("POST");
			expect(qr?.headers?.["iLink-App-Id"]).toBe("bot");
			expect(qr?.headers?.["iLink-App-ClientVersion"]).toBe("196608");
			expect(qr?.body).toContain("local_token_list");
			expect(channel.status().state).toBe("waiting_scan");
			await channel.stop();
		} finally {
			globalThis.fetch = original;
		}
	});
});

class FakeSocket {
	static instances: FakeSocket[] = [];
	readyState = 1;
	terminated = false;
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	readonly sent: string[] = [];
	constructor(readonly url: string) {
		FakeSocket.instances.push(this);
		queueMicrotask(() => this.onopen?.());
	}
	send(data: string): void {
		this.sent.push(data);
	}
	close(): void {
		this.readyState = 3;
		this.onclose?.();
	}
	terminate(): void {
		this.terminated = true;
		this.close();
	}
	emit(payload: unknown): void {
		this.onmessage?.({ data: JSON.stringify(payload) });
	}
}

describe("new official IM channels", () => {
	it("acks Slack envelopes and keeps the assistant thread on send", async () => {
		FakeSocket.instances = [];
		const originalWs = globalThis.WebSocket;
		const originalFetch = globalThis.fetch;
		const posts: Record<string, unknown>[] = [];
		globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
		globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
			if (String(url).includes("apps.connections.open")) {
				return new Response(JSON.stringify({ ok: true, url: "wss://slack.test/socket" }), { status: 200 });
			}
			if (typeof init?.body === "string") posts.push(JSON.parse(init.body) as Record<string, unknown>);
			return new Response(JSON.stringify({ ok: true, ts: "1.2" }), { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new SlackChannel();
			await channel.configure({ botToken: "xoxb-1", appToken: "xapp-1" });
			const seen: { text: string; threadId?: string }[] = [];
			channel.attach({
				handleIncoming: async (_k, _f, text, _i, meta) => {
					seen.push({ text, threadId: meta?.threadId });
				},
			});
			await channel.start();
			const ws = FakeSocket.instances.at(-1);
			ws?.emit({
				envelope_id: "e1",
				type: "events_api",
				payload: { event: { type: "message", text: "hello", channel: "C1", user: "U1", ts: "10.1" } },
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(ws?.sent.some(frame => frame.includes("e1"))).toBe(true);
			expect(seen).toEqual([{ text: "hello", threadId: "10.1" }]);
			await channel.send({ to: "C1", text: "reply", threadId: "10.1" });
			expect(posts.some(body => body.thread_ts === "10.1" && body.text === "reply")).toBe(true);
			await channel.stop();
		} finally {
			globalThis.WebSocket = originalWs;
			globalThis.fetch = originalFetch;
		}
	});

	it("dedupes WeCom msgid and replies with the callback req_id", async () => {
		FakeSocket.instances = [];
		const channel = new WecomChannel({ createSocket: url => new FakeSocket(url) });
		await channel.configure({ botId: "bot", secret: "sec" });
		const seen: string[] = [];
		channel.attach({
			handleIncoming: async (_k, _f, text) => {
				seen.push(text);
			},
		});
		const starting = channel.start();
		await new Promise(resolve => setTimeout(resolve, 10));
		const ws = FakeSocket.instances.at(-1);
		if (!ws) throw new Error("wecom socket missing");
		const subscribe = JSON.parse(ws.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws.emit({ headers: { req_id: subscribe.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await starting;
		const inbound = {
			cmd: "aibot_msg_callback",
			headers: { req_id: "r1" },
			body: {
				msgid: "m1",
				chattype: "single",
				from: { userid: "u1" },
				msgtype: "text",
				text: { content: "ping" },
			},
		};
		ws.emit(inbound);
		ws.emit(inbound);
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(seen).toEqual(["ping"]);
		await channel.send({ to: "u1", text: "pong" });
		expect(ws.sent.some(frame => frame.includes("aibot_respond_msg") && frame.includes("r1"))).toBe(true);
		await channel.stop();
	});

	it("acks DingTalk callbacks and replies through the session webhook", async () => {
		FakeSocket.instances = [];
		const originalWs = globalThis.WebSocket;
		const originalFetch = globalThis.fetch;
		const webhookBodies: string[] = [];
		globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
		globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
			if (String(url).includes("/gateway/connections/open")) {
				return new Response(JSON.stringify({ endpoint: "wss://dingtalk.test", ticket: "t1" }), { status: 200 });
			}
			if (typeof init?.body === "string") webhookBodies.push(init.body);
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new DingtalkChannel();
			await channel.configure({ clientId: "id", clientSecret: "sec" });
			const seen: string[] = [];
			channel.attach({
				handleIncoming: async (_k, _f, text) => {
					seen.push(text);
				},
			});
			await channel.start();
			const ws = FakeSocket.instances.at(-1);
			ws?.emit({
				type: "CALLBACK",
				headers: { topic: "/v1.0/im/bot/messages/get", messageId: "mid-1" },
				data: JSON.stringify({
					conversationId: "cid-1",
					msgId: "msg-1",
					senderStaffId: "staff-1",
					sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=1",
					text: { content: "你好" },
				}),
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(ws?.sent.some(frame => frame.includes("mid-1"))).toBe(true);
			expect(seen).toEqual(["你好"]);
			await channel.send({ to: "cid-1", text: "收到" });
			expect(webhookBodies.some(body => body.includes("收到"))).toBe(true);
			await channel.stop();
		} finally {
			globalThis.WebSocket = originalWs;
			globalThis.fetch = originalFetch;
		}
	});

	it("identifies on the QQ gateway and passively replies with msg_id", async () => {
		FakeSocket.instances = [];
		const originalWs = globalThis.WebSocket;
		const originalFetch = globalThis.fetch;
		const sends: Record<string, unknown>[] = [];
		globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
		globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
			if (String(url).includes("getAppAccessToken")) {
				return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), { status: 200 });
			}
			if (String(url).includes("/gateway")) {
				return new Response(JSON.stringify({ url: "wss://api.bot.qq.com/websocket/" }), { status: 200 });
			}
			if (typeof init?.body === "string") sends.push(JSON.parse(init.body) as Record<string, unknown>);
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			const channel = new QqChannel();
			await channel.configure({ appId: "app", clientSecret: "sec" });
			const seen: string[] = [];
			channel.attach({
				handleIncoming: async (_k, _f, text) => {
					seen.push(text);
				},
			});
			const starting = channel.start();
			await new Promise(resolve => setTimeout(resolve, 10));
			const ws = FakeSocket.instances.at(-1);
			if (!ws) throw new Error("qq socket missing");
			ws.emit({ op: 10, d: { heartbeat_interval: 45000 } });
			ws.emit({ op: 0, t: "READY", d: { session_id: "sess" } });
			await starting;
			expect(ws.sent.some(frame => frame.includes("QQBot tok"))).toBe(true);
			ws.emit({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				d: { id: "msg-9", content: "hi", author: { user_openid: "user-1" } },
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(seen).toEqual(["hi"]);
			await channel.send({ to: "user-1", text: "hello", replyTo: "msg-9" });
			expect(sends.some(body => body.msg_id === "msg-9" && body.content === "hello")).toBe(true);
			await channel.stop();
		} finally {
			globalThis.WebSocket = originalWs;
			globalThis.fetch = originalFetch;
		}
	});
});

describe("IM channel access-policy metadata", () => {
	it("maps Feishu NormalizedMessage chatType, mentionedBot, and mentionAll accurately", async () => {
		let onMessage: ((msg: FeishuNormalizedMessage) => unknown) | undefined;
		const fake: FeishuChannelClient = {
			connect: async () => {},
			disconnect: async () => {},
			on: ((name: string, handler: (msg: FeishuNormalizedMessage) => unknown) => {
				if (name === "message") onMessage = handler;
			}) as FeishuChannelClient["on"],
			send: async () => ({ messageId: "out-1" }),
			stream: async () => ({ messageId: "stream-1" }),
			downloadResource: async () => Buffer.from("img"),
		};
		const channel = new FeishuChannel("feishu", () => fake);
		await channel.configure({ appId: "cli_1", appSecret: "secret" });
		const seen: { chatType?: string; mentioned?: boolean }[] = [];
		channel.attach({
			handleIncoming: async (_k, _f, _t, _i, meta) => {
				seen.push({ chatType: meta?.chatType, mentioned: meta?.mentioned });
			},
		});
		await channel.start();
		const base = {
			chatId: "oc_1",
			senderId: "ou_1",
			content: "hi",
			rawContentType: "text",
			resources: [],
			createTime: 1,
		};
		await onMessage?.({ ...base, messageId: "m1", chatType: "p2p" });
		await onMessage?.({ ...base, messageId: "m2", chatType: "group", mentionedBot: false, mentionAll: false });
		await onMessage?.({ ...base, messageId: "m3", chatType: "group", mentionedBot: true, mentionAll: false });
		await onMessage?.({ ...base, messageId: "m4", chatType: "group", mentionedBot: false, mentionAll: true });
		expect(seen).toEqual([
			{ chatType: "dm", mentioned: true },
			{ chatType: "group", mentioned: false },
			{ chatType: "group", mentioned: true },
			{ chatType: "group", mentioned: true },
		]);
		await channel.stop();
	});

	it("forwards chatType and mentioned for Slack, WeCom, DingTalk, and QQ", async () => {
		FakeSocket.instances = [];
		const originalWs = globalThis.WebSocket;
		const originalFetch = globalThis.fetch;
		globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
		globalThis.fetch = (async (url: unknown) => {
			if (String(url).includes("apps.connections.open")) {
				return new Response(JSON.stringify({ ok: true, url: "wss://slack.test/socket" }), { status: 200 });
			}
			if (String(url).includes("/gateway/connections/open")) {
				return new Response(JSON.stringify({ endpoint: "wss://dingtalk.test", ticket: "t1" }), { status: 200 });
			}
			if (String(url).includes("getAppAccessToken")) {
				return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), { status: 200 });
			}
			if (String(url).includes("/gateway")) {
				return new Response(JSON.stringify({ url: "wss://api.bot.qq.com/websocket/" }), { status: 200 });
			}
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		try {
			const slackMeta: { chatType?: string; mentioned?: boolean }[] = [];
			const slack = new SlackChannel();
			await slack.configure({ botToken: "xoxb-1", appToken: "xapp-1" });
			slack.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					slackMeta.push({ chatType: meta?.chatType, mentioned: meta?.mentioned });
				},
			});
			await slack.start();
			const sws = FakeSocket.instances.at(-1);
			sws?.emit({
				type: "events_api",
				payload: { event: { type: "message", channel_type: "channel", text: "nope", channel: "C1", ts: "1" } },
			});
			sws?.emit({
				type: "events_api",
				payload: { event: { type: "app_mention", channel_type: "channel", text: "hi", channel: "C1", ts: "2" } },
			});
			sws?.emit({
				type: "events_api",
				payload: { event: { type: "message", channel_type: "im", text: "dm", channel: "D1", ts: "3" } },
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(slackMeta).toEqual([
				{ chatType: "group", mentioned: false },
				{ chatType: "group", mentioned: true },
				{ chatType: "dm", mentioned: true },
			]);
			await slack.stop();

			const wecomMeta: { chatType?: string; mentioned?: boolean }[] = [];
			const wecom = new WecomChannel({ createSocket: url => new FakeSocket(url) });
			await wecom.configure({ botId: "bot", secret: "sec" });
			wecom.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					wecomMeta.push({ chatType: meta?.chatType, mentioned: meta?.mentioned });
				},
			});
			const wecomStart = wecom.start();
			await new Promise(resolve => setTimeout(resolve, 10));
			const wws = FakeSocket.instances.at(-1);
			const sub = JSON.parse(wws?.sent[0] ?? "{}") as { headers?: { req_id?: string } };
			wws?.emit({ headers: { req_id: sub.headers?.req_id }, errcode: 0, errmsg: "ok" });
			await wecomStart;
			wws?.emit({
				cmd: "aibot_msg_callback",
				body: {
					msgid: "wm1",
					chattype: "group",
					chatid: "g1",
					from: { userid: "u1" },
					msgtype: "text",
					text: { content: "hi" },
				},
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(wecomMeta).toEqual([{ chatType: "group", mentioned: true }]);
			await wecom.stop();

			const dtMeta: { chatType?: string; mentioned?: boolean }[] = [];
			const dt = new DingtalkChannel();
			await dt.configure({ clientId: "id", clientSecret: "sec" });
			dt.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					dtMeta.push({ chatType: meta?.chatType, mentioned: meta?.mentioned });
				},
			});
			await dt.start();
			const dws = FakeSocket.instances.at(-1);
			dws?.emit({
				type: "CALLBACK",
				headers: { topic: "/v1.0/im/bot/messages/get", messageId: "dm1" },
				data: JSON.stringify({
					conversationId: "g1",
					conversationType: "2",
					msgId: "dm1",
					text: { content: "hi" },
				}),
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(dtMeta).toEqual([{ chatType: "group", mentioned: true }]);
			await dt.stop();

			const qqMeta: { chatType?: string; mentioned?: boolean }[] = [];
			const qq = new QqChannel();
			await qq.configure({ appId: "app", clientSecret: "sec" });
			qq.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					qqMeta.push({ chatType: meta?.chatType, mentioned: meta?.mentioned });
				},
			});
			const qqStart = qq.start();
			await new Promise(resolve => setTimeout(resolve, 10));
			const qws = FakeSocket.instances.at(-1);
			qws?.emit({ op: 10, d: { heartbeat_interval: 45000 } });
			qws?.emit({ op: 0, t: "READY", d: { session_id: "sess" } });
			await qqStart;
			qws?.emit({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				d: { id: "qm1", group_openid: "grp-1", content: "hi", author: { member_openid: "mem-1" } },
			});
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(qqMeta).toEqual([{ chatType: "group", mentioned: true }]);
			await qq.stop();
		} finally {
			globalThis.WebSocket = originalWs;
			globalThis.fetch = originalFetch;
		}
	});
});

describe("ds-bot hardening: wecom heartbeat/TTL and wechat iLink URL allowlist", () => {
	it("falls back to aibot_send_msg once passive req_id expires past TTL margin", async () => {
		FakeSocket.instances = [];
		let clock = 1_000_000;
		const channel = new WecomChannel({
			createSocket: url => new FakeSocket(url),
			now: () => clock,
		});
		await channel.configure({ botId: "bot", secret: "sec" });
		const starting = channel.start();
		await new Promise(resolve => setTimeout(resolve, 10));
		const ws = FakeSocket.instances.at(-1)!;
		const sub = JSON.parse(ws.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws.emit({ headers: { req_id: sub.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await starting;

		ws.emit({
			cmd: "aibot_msg_callback",
			headers: { req_id: "r-ttl" },
			body: {
				msgid: "m-ttl",
				chattype: "group",
				chatid: "grp-ttl",
				from: { userid: "u1" },
				msgtype: "text",
				text: { content: "hi" },
			},
		});
		await new Promise(resolve => setTimeout(resolve, 10));

		await channel.send({ to: "grp-ttl", text: "passive reply" });
		const firstSend = JSON.parse(ws.sent.at(-1) ?? "{}") as { cmd?: string; headers?: { req_id?: string } };
		expect(firstSend.cmd).toBe("aibot_respond_msg");
		expect(firstSend.headers?.req_id).toBe("r-ttl");

		clock += WecomChannel.PASSIVE_REPLY_TTL_MS - WecomChannel.PASSIVE_REPLY_MARGIN_MS;
		await channel.send({ to: "grp-ttl", text: "active fallback" });
		const secondSend = JSON.parse(ws.sent.at(-1) ?? "{}") as { cmd?: string; body?: { chatid?: string } };
		expect(secondSend.cmd).toBe("aibot_send_msg");
		expect(secondSend.body?.chatid).toBe("grp-ttl");
		await channel.stop();
	});

	it("clears stale passive req_id after socket close and reconnect", async () => {
		FakeSocket.instances = [];
		const channel = new WecomChannel({
			createSocket: url => new FakeSocket(url),
		});
		await channel.configure({ botId: "bot", secret: "sec" });
		const starting = channel.start();
		await new Promise(resolve => setTimeout(resolve, 10));
		const ws1 = FakeSocket.instances.at(-1)!;
		const sub1 = JSON.parse(ws1.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws1.emit({ headers: { req_id: sub1.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await starting;

		ws1.emit({
			cmd: "aibot_msg_callback",
			headers: { req_id: "r-old" },
			body: {
				msgid: "m-old",
				chattype: "group",
				chatid: "grp-re",
				from: { userid: "u1" },
				msgtype: "text",
				text: { content: "hi" },
			},
		});
		await new Promise(resolve => setTimeout(resolve, 10));

		ws1.close();
		await new Promise(resolve => setTimeout(resolve, 2100));
		const ws2 = FakeSocket.instances.at(-1)!;
		expect(ws2).not.toBe(ws1);
		const sub2 = JSON.parse(ws2.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws2.emit({ headers: { req_id: sub2.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await new Promise(resolve => setTimeout(resolve, 10));

		await channel.send({ to: "grp-re", text: "after reconnect" });
		const sent = JSON.parse(ws2.sent.at(-1) ?? "{}") as { cmd?: string; body?: { chatid?: string } };
		expect(sent.cmd).toBe("aibot_send_msg");
		expect(sent.body?.chatid).toBe("grp-re");
		await channel.stop();
	});

	it("terminates socket after two unanswered pings and stays alive when receipts arrive", async () => {
		FakeSocket.instances = [];
		const channel = new WecomChannel({
			createSocket: url => new FakeSocket(url),
			pingMs: 25,
		});
		await channel.configure({ botId: "bot", secret: "sec" });
		const starting = channel.start();
		await new Promise(resolve => setTimeout(resolve, 10));
		const ws1 = FakeSocket.instances.at(-1)!;
		const sub1 = JSON.parse(ws1.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws1.emit({ headers: { req_id: sub1.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await starting;

		// Wait long enough for 3 ticks (ping1, ping2, terminate).
		await new Promise(resolve => setTimeout(resolve, 110));
		expect(ws1.terminated).toBe(true);
		await channel.stop();

		// Now verify receipts keep the socket alive.
		FakeSocket.instances = [];
		const alive = new WecomChannel({
			createSocket: url => new FakeSocket(url),
			pingMs: 25,
		});
		await alive.configure({ botId: "bot", secret: "sec" });
		const startingAlive = alive.start();
		await new Promise(resolve => setTimeout(resolve, 10));
		const ws2 = FakeSocket.instances.at(-1)!;
		const sub2 = JSON.parse(ws2.sent[0] ?? "{}") as { headers?: { req_id?: string } };
		ws2.emit({ headers: { req_id: sub2.headers?.req_id }, errcode: 0, errmsg: "ok" });
		await startingAlive;

		for (let i = 0; i < 4; i++) {
			await new Promise(resolve => setTimeout(resolve, 30));
			const ping = ws2.sent
				.map(raw => JSON.parse(raw) as { cmd?: string; headers?: { req_id?: string } })
				.filter(f => f.cmd === "ping")
				.at(-1);
			if (ping?.headers?.req_id) ws2.emit({ headers: { req_id: ping.headers.req_id }, errcode: 0 });
		}
		expect(ws2.terminated).toBe(false);
		expect(alive.status().state).toBe("connected");
		await alive.stop();
	});

	it("validates official WeChat iLink base and media URLs strictly", () => {
		expect(trustedIlinkBase("https://sz.ilinkai.weixin.qq.com/")).toBe("https://sz.ilinkai.weixin.qq.com");
		expect(trustedIlinkBase("https://ilinkai.wechat.com:443")).toBe("https://ilinkai.wechat.com:443");
		expect(trustedIlinkBase("https://evil.example/")).toBeUndefined();
		expect(trustedIlinkBase("https://ilinkai.weixin.qq.com.evil.com/")).toBeUndefined();
		expect(trustedIlinkBase("http://ilinkai.weixin.qq.com/")).toBeUndefined();
		expect(trustedIlinkBase("https://user:pass@ilinkai.weixin.qq.com/")).toBeUndefined();
		expect(trustedIlinkBase("https://127.0.0.1/.weixin.qq.com")).toBeUndefined();
		expect(trustedIlinkBase("https://ilinkai.weixin.qq.com/?x=1")).toBeUndefined();

		expect(isTrustedWechatMediaUrl("https://novac2c.cdn.weixin.qq.com/c2c/download?p=1")).toBe(true);
		expect(isTrustedWechatMediaUrl("https://mmbiz.qpic.cn/foo")).toBe(true);
		expect(isTrustedWechatMediaUrl("https://evil.example/x.png?r=.weixin.qq.com")).toBe(false);
		expect(isTrustedWechatMediaUrl("http://novac2c.cdn.weixin.qq.com/c2c/download")).toBe(false);
	});

	it("ignores untrusted redirect_host/baseurl and adopts valid official baseurl during QR login", async () => {
		const originalFetch = globalThis.fetch;
		const hitUrls: string[] = [];
		let scenario: "evil" | "official" = "evil";
		let pollStep = 0;

		globalThis.fetch = (async (url: unknown) => {
			const u = String(url);
			hitUrls.push(u);
			if (u.includes("get_bot_qrcode")) {
				return new Response(JSON.stringify({ qrcode: "qr-1", qrcode_img_content: "https://weixin.qq.com/q" }), {
					status: 200,
				});
			}
			if (u.includes("get_qrcode_status")) {
				pollStep += 1;
				if (scenario === "evil") {
					if (pollStep === 1) {
						return new Response(
							JSON.stringify({ status: "scaned_but_redirect", redirect_host: "http://evil.test" }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							status: "confirmed",
							bot_token: "bt-1",
							ilink_bot_id: "bot-1",
							baseurl: "https://evil.test",
						}),
						{ status: 200 },
					);
				}
				return new Response(
					JSON.stringify({
						status: "confirmed",
						bot_token: "bt-2",
						ilink_bot_id: "bot-2",
						baseurl: "https://sz.ilinkai.weixin.qq.com/",
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({ ret: 0, msgs: [] }), { status: 200 });
		}) as typeof fetch;

		const waitFor = async (pred: () => boolean, timeoutMs = 1500): Promise<void> => {
			const deadline = Date.now() + timeoutMs;
			while (!pred() && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 20));
			}
		};

		try {
			// Scenario 1: untrusted redirect_host and baseurl must be ignored.
			const evilCh = new WechatChannel();
			await evilCh.start();
			await waitFor(() => hitUrls.some(u => u === "https://ilinkai.weixin.qq.com/ilink/bot/getupdates"));
			expect(hitUrls.some(u => u.includes("evil.test"))).toBe(false);
			expect(hitUrls.some(u => u === "https://ilinkai.weixin.qq.com/ilink/bot/getupdates")).toBe(true);
			expect(
				hitUrls
					.filter(u => u.includes("get_qrcode_status"))
					.every(u => u.startsWith("https://ilinkai.weixin.qq.com/")),
			).toBe(true);
			await evilCh.stop();

			// Scenario 2: valid official baseurl is adopted.
			hitUrls.length = 0;
			pollStep = 0;
			scenario = "official";
			const okCh = new WechatChannel();
			await okCh.start();
			await waitFor(() => hitUrls.some(u => u === "https://sz.ilinkai.weixin.qq.com/ilink/bot/getupdates"));
			expect(hitUrls.some(u => u === "https://sz.ilinkai.weixin.qq.com/ilink/bot/getupdates")).toBe(true);
			await okCh.stop();
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

describe("IM pairing notifications, reject, and tool approval replies", () => {
	it("emits onPairingRequested once per new sender and removes pending entries on reject", () => {
		const dir = mkdtempSync(join(tmpdir(), "im-pairing-reject-"));
		try {
			const events: { kind: string; senderId: string; code: string }[] = [];
			const access = new ChannelAccess({
				pairingPath: join(dir, "pairing.json"),
				configOf: () => ({}),
				persistPaired: () => {},
				onPairingRequested: req => {
					events.push({ kind: req.kind, senderId: req.senderId, code: req.code });
				},
			});
			const first = access.decide("wechat", "u1", { senderId: "u1", chatType: "dm" });
			expect(first.action).toBe("pair");
			expect(events).toHaveLength(1);
			// Duplicate pending message from the same sender reuses the code without re-notifying.
			const second = access.decide("wechat", "u1", { senderId: "u1", chatType: "dm" });
			expect(second.action).toBe("pair");
			expect(events).toHaveLength(1);

			const rejected = access.reject("wechat", events[0]!.code);
			expect(rejected).toEqual({ ok: true, senderId: "u1" });
			expect(access.listPending()).toEqual([]);
			expect(access.reject("wechat", events[0]!.code).ok).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("forwards tool approval prompts and handles 1/2 replies without sending them to the LLM", async () => {
		const prompts: string[] = [];
		const replies: string[] = [];
		const resolved: { sessionId: string; requestId: string; approved: boolean }[] = [];
		let desktopAlreadyHandled = false;
		const handler = new ChannelCommandHandler(
			{
				...mockOps(),
				sendPrompt: async (_sid, text) => {
					prompts.push(text);
				},
				resolveApproval: (sessionId, requestId, approved) => {
					if (desktopAlreadyHandled) return false;
					resolved.push({ sessionId, requestId, approved });
					return true;
				},
			},
			async (_kind, _from, text) => {
				replies.push(text);
			},
		);
		await handler.handleIncoming("wechat", "wx-u1", "run test");
		expect(prompts).toEqual([]);
		await handler.notifyApprovalRequest("s1", {
			requestId: "req-1",
			tool: "bash",
			prompt: "Command: bun test",
		});
		expect(replies.at(-1)).toContain("需要审批：bash");
		expect(replies.at(-1)).toContain("1. 允许一次");

		// Replying "1" approves and does NOT reach sendPrompt.
		await handler.handleIncoming("wechat", "wx-u1", "1");
		expect(resolved).toEqual([{ sessionId: "s1", requestId: "req-1", approved: true }]);
		expect(replies.at(-1)).toContain("已允许一次");
		expect(prompts).toEqual([]);

		// Replying "2" rejects.
		await handler.notifyApprovalRequest("s1", { requestId: "req-2", tool: "bash", prompt: "rm -rf tmp" });
		await handler.handleIncoming("wechat", "wx-u1", "2");
		expect(resolved.at(-1)).toEqual({ sessionId: "s1", requestId: "req-2", approved: false });
		expect(replies.at(-1)).toContain("已拒绝");

		// Already handled on desktop.
		await handler.notifyApprovalRequest("s1", { requestId: "req-3", tool: "bash" });
		desktopAlreadyHandled = true;
		await handler.handleIncoming("wechat", "wx-u1", "1");
		expect(replies.at(-1)).toContain("已在电脑端处理");

		// Sensitive approvals clearly point to desktop.
		await handler.notifySensitiveApproval("s1", "secret", "OPENAI_API_KEY");
		expect(replies.at(-1)).toContain("电脑端确认");
		expect(replies.at(-1)).toContain("OPENAI_API_KEY");
	});
});

describe("feishu DM reply format, OnIt reaction, and IM channel awareness", () => {
	it("avoids replyInThread in p2p DMs, quotes without collapsing in groups, and toggles OnIt reaction", async () => {
		const calls: { to: string; opts?: { replyTo?: string; replyInThread?: boolean } }[] = [];
		const reactions: string[] = [];
		let onMessage: ((msg: FeishuNormalizedMessage) => unknown) | undefined;
		const fake: FeishuChannelClient = {
			connect: async () => {},
			disconnect: async () => {},
			on: ((name: string, handler: (msg: FeishuNormalizedMessage) => unknown) => {
				if (name === "message") onMessage = handler;
			}) as FeishuChannelClient["on"],
			send: async () => ({ messageId: "out-1" }),
			stream: async (to, input, opts) => {
				await input.markdown({ append: async () => {} });
				calls.push({ to, opts });
				return { messageId: "stream-1" };
			},
			downloadResource: async () => Buffer.from("img"),
			addReaction: async (messageId, emojiType) => {
				reactions.push(`+${messageId}:${emojiType}`);
				return "rx-1";
			},
			removeReaction: async (messageId, reactionId) => {
				reactions.push(`-${messageId}:${reactionId}`);
			},
		};
		const channel = new FeishuChannel("feishu", () => fake);
		await channel.configure({ appId: "cli_1", appSecret: "secret" });
		channel.attach({ handleIncoming: async () => {} });
		await channel.start();

		// 1) p2p DM without threadId → direct markdown card (no collapsed thread box)
		await onMessage?.({
			messageId: "m-dm",
			chatId: "oc_dm",
			chatType: "p2p",
			senderId: "ou_1",
			content: "hello",
			rawContentType: "text",
			resources: [],
			createTime: 1,
		});
		await channel.startTyping("oc_dm");
		await channel.stopTyping("oc_dm");
		await channel.send({ to: "oc_dm", text: "hi" });
		expect(calls[0]).toEqual({ to: "oc_dm", opts: {} });
		expect(reactions).toEqual(["+m-dm:OnIt", "-m-dm:rx-1"]);

		// 2) group chat without threadId → quote reply without replyInThread
		await onMessage?.({
			messageId: "m-grp",
			chatId: "oc_grp",
			chatType: "group",
			senderId: "ou_2",
			mentionedBot: true,
			content: "status?",
			rawContentType: "text",
			resources: [],
			createTime: 2,
		});
		await channel.send({ to: "oc_grp", text: "all good" });
		expect(calls[1]).toEqual({ to: "oc_grp", opts: { replyTo: "m-grp" } });

		await channel.stop();
	});

	it("prepends IM provenance in convertToLlm without altering desktop user messages", () => {
		const imMsg = {
			role: "user" as const,
			content: "你知道我是用飞书给你发消息的吗",
			displayContext: {
				kind: "im-channel" as const,
				channel: "feishu",
				chatType: "dm" as const,
				senderName: "Alice",
			},
			timestamp: 1,
		};
		const desktopMsg = {
			role: "user" as const,
			content: "hello from desktop",
			timestamp: 2,
		};
		const out = convertToLlm([imMsg, desktopMsg]);
		expect(out).toHaveLength(2);
		const firstText =
			typeof out[0].content === "string"
				? out[0].content
				: ((out[0].content as { type: string; text?: string }[]).find(p => p.type === "text")?.text ?? "");
		expect(firstText).toContain("[Inbound IM: Feishu DM from Alice");
		expect(firstText).toContain("你知道我是用飞书给你发消息的吗");
		const secondText =
			typeof out[1].content === "string"
				? out[1].content
				: ((out[1].content as { type: string; text?: string }[]).find(p => p.type === "text")?.text ?? "");
		expect(secondText).toBe("hello from desktop");
	});

	it("prepends compact provenance headers for every client-surface kind, multipart content, and collab-prompt", () => {
		const cases: Array<{
			surface: "desktop" | "mini-chat" | "web" | "mobile" | "harmony" | "tui" | "voice";
			platform?: string;
			expected: string;
		}> = [
			{ surface: "desktop", platform: "Windows", expected: "[Source: MusePi Desktop app (Windows)" },
			{ surface: "mini-chat", platform: "macOS", expected: "[Source: MusePi Desktop mini-chat (macOS)" },
			{ surface: "web", expected: "[Source: MusePi Web client —" },
			{ surface: "mobile", platform: "iOS", expected: "[Source: MusePi Mobile app (iOS)" },
			{ surface: "harmony", platform: "HarmonyOS", expected: "[Source: MusePi HarmonyOS app (HarmonyOS)" },
			{ surface: "tui", expected: "[Source: MusePi Terminal (TUI) —" },
			{ surface: "voice", expected: "[Source: MusePi Voice call —" },
		];
		const textOf = (msg: { content: unknown }): string =>
			typeof msg.content === "string"
				? msg.content
				: ((msg.content as { type: string; text?: string }[]).find(p => p.type === "text")?.text ?? "");

		for (const item of cases) {
			const msg = {
				role: "user" as const,
				content: "ping",
				displayContext: {
					kind: "client-surface" as const,
					surface: item.surface,
					...(item.platform ? { platform: item.platform } : {}),
				},
				timestamp: 10,
			};
			const out = convertToLlm([msg]);
			expect(out).toHaveLength(1);
			expect(textOf(out[0])).toContain(item.expected);
			expect(textOf(out[0])).toContain("ping");
		}

		// Multipart content (text + image) keeps the image part intact.
		const multipart = convertToLlm([
			{
				role: "user" as const,
				content: [
					{ type: "text" as const, text: "describe this" },
					{ type: "image" as const, data: "AAAA", mimeType: "image/png" },
				],
				displayContext: { kind: "client-surface" as const, surface: "desktop" as const, platform: "Windows" },
				timestamp: 11,
			},
		]);
		expect(multipart).toHaveLength(1);
		const parts = multipart[0].content as { type: string; text?: string }[];
		expect(parts[0]?.text).toContain("[Source: MusePi Desktop app (Windows)");
		expect(parts.some(part => part.type === "text" && part.text === "describe this")).toBe(true);
		expect(parts.some(part => part.type === "image")).toBe(true);

		// Remote collab custom messages get collab provenance.
		const collabOut = convertToLlm([
			{
				role: "custom" as const,
				customType: COLLAB_PROMPT_MESSAGE_TYPE,
				content: "hi from phone",
				display: true,
				attribution: "user" as const,
				details: { from: "Linn Phone", deviceKind: "mobile", devicePlatform: "Android" },
				timestamp: 12,
			},
		]);
		expect(collabOut).toHaveLength(1);
		expect(textOf(collabOut[0])).toContain("[Source: Remote Collab (mobile, Android) from Linn Phone");
		expect(textOf(collabOut[0])).toContain("hi from phone");

		// Prefix memoization: appending a Desktop turn after a WeChat turn preserves prior converted message identity.
		const history = [
			{
				role: "user" as const,
				content: "from wechat",
				displayContext: { kind: "im-channel" as const, channel: "wechat", peerId: "wx_1", chatType: "dm" as const },
				timestamp: 1,
			},
		];
		const first = convertToLlm(history);
		history.push({
			role: "user" as const,
			content: "from desktop",
			displayContext: { kind: "client-surface" as const, surface: "desktop" as const, platform: "Windows" } as never,
			timestamp: 2,
		});
		const second = convertToLlm(history);
		expect(second).toHaveLength(2);
		expect(second[0]).toBe(first[0]);
		expect(textOf(second[0])).toContain("[Inbound IM: WeChat DM");
		expect(textOf(second[1])).toContain("[Source: MusePi Desktop app (Windows)");
	});
});
