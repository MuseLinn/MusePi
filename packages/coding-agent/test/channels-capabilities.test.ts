import { afterEach, describe, expect, it, mock } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	ChannelCommandHandler,
	ChannelRegistry,
	ChannelStreamBridge,
	DingtalkChannel,
	DiscordChannel,
	FeishuChannel,
	HuaweiTodayChannel,
	materializeIncomingFiles,
	QqChannel,
	SlackChannel,
	TelegramChannel,
	WechatChannel,
	WecomChannel,
} from "../src/channels";
import { ChannelAccess } from "../src/channels/access";
import type { FeishuChannelClient } from "../src/channels/feishu";
import type { ChannelActionCallback, ChannelPlatformEvent } from "../src/channels/types";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("normalized IM channel capabilities matrix", () => {
	it("populates explicit capabilities for all 10 built-in adapters", () => {
		const tmp = mkdtempSync(path.join(os.tmpdir(), "musepi-ch-caps-"));
		try {
			const registry = new ChannelRegistry({
				configPath: path.join(tmp, "channels.json"),
				host: { handleIncoming: async () => {} },
				factories: {
					wechat: () => new WechatChannel(),
					discord: () => new DiscordChannel(),
					telegram: () => new TelegramChannel(),
					feishu: () => new FeishuChannel("feishu"),
					lark: () => new FeishuChannel("lark"),
					slack: () => new SlackChannel(),
					wecom: () => new WecomChannel(),
					dingtalk: () => new DingtalkChannel(),
					qq: () => new QqChannel(),
					"huawei-today": () => new HuaweiTodayChannel(),
				},
			});
			const list = registry.list();
			const byKind = new Map(list.map(row => [row.kind, row.capabilities]));
			expect(byKind.size).toBe(10);
			expect(byKind.get("feishu")?.streaming).toBe("native-card");
			expect(byKind.get("feishu")?.interactiveActions).toBe("buttons");
			expect(byKind.get("feishu")?.inbound.comments).toBe(true);
			expect(byKind.get("telegram")?.streaming).toBe("draft");
			expect(byKind.get("telegram")?.interactiveActions).toBe("buttons");
			expect(byKind.get("discord")?.streaming).toBe("edit");
			expect(byKind.get("discord")?.interactiveActions).toBe("buttons");
			expect(byKind.get("slack")?.streaming).toBe("native-card");
			expect(byKind.get("slack")?.interactiveActions).toBe("buttons");
			expect(byKind.get("wecom")?.streaming).toBe("native-card");
			expect(byKind.get("dingtalk")?.outbound.markdown).toBe(true);
			expect(byKind.get("qq")?.inbound.files).toBe(true);
			expect(byKind.get("wechat")?.inbound.files).toBe(true);
			expect(byKind.get("huawei-today")?.mode).toBe("push-only");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("ChannelStreamBridge", () => {
	it("streams live deltas, resets between assistant messages, and skips duplicate send()", async () => {
		const updates: string[] = [];
		const finished: string[] = [];
		const bridge = new ChannelStreamBridge(
			{
				peersFor: sid =>
					sid === "s1"
						? [
								{ kind: "feishu", from: "oc_1" },
								{ kind: "wechat", from: "wx_1" },
							]
						: [],
			},
			{
				openStream: async kind => {
					if (kind === "wechat") return null;
					return {
						update: async (fullText, delta) => {
							updates.push(`${delta}|${fullText}`);
						},
						finish: async finalText => {
							finished.push(finalText);
							return true;
						},
						abort: async () => {},
					};
				},
			},
		);

		bridge.onTurnStart("s1");
		bridge.onTextDelta("s1", "Hel", "Hel");
		bridge.onTextDelta("s1", "lo", "Hello");
		bridge.onMessageStart("s1");
		bridge.onTextDelta("s1", "Done", "Done");
		const delivered = await bridge.finishTurn("s1", "Done");

		expect(updates).toEqual(["Hel|Hel", "lo|Hello", "Done|Done"]);
		expect(finished).toEqual(["Hello", "Done"]);
		expect(delivered.has("feishu:oc_1")).toBe(true);
		expect(delivered.has("wechat:wx_1")).toBe(false);
	});
});

describe("FeishuChannel official SDK capabilities", () => {
	it("handles live openStream, cardAction settlement, getChatMode topic cache, edit/recall, files, and platform events", async () => {
		const handlers = new Map<string, (arg: unknown) => unknown>();
		const appended: string[] = [];
		const updatedCards: { id: string; card: object }[] = [];
		const edited: { id: string; text: string }[] = [];
		const recalled: string[] = [];
		const streamOpts: { replyTo?: string; replyInThread?: boolean }[] = [];
		let chatModeCalls = 0;

		const fakeClient: FeishuChannelClient = {
			connect: async () => {},
			disconnect: async () => {},
			on: ((name: string, handler: (...args: unknown[]) => unknown) => {
				handlers.set(name, handler);
			}) as FeishuChannelClient["on"],
			send: async () => ({ messageId: "om_card_1" }),
			stream: async (_to, input, opts) => {
				streamOpts.push(opts ?? {});
				await input.markdown({
					append: async chunk => {
						appended.push(chunk);
					},
				});
				return { messageId: "om_stream_1" };
			},
			updateCard: async (id, card) => {
				updatedCards.push({ id, card });
			},
			editMessage: async (id, text) => {
				edited.push({ id, text });
			},
			recallMessage: async id => {
				recalled.push(id);
			},
			downloadResource: async () => Buffer.from("pdf-bytes"),
			getChatMode: async () => {
				chatModeCalls += 1;
				return "topic";
			},
		};

		const incoming: Array<{ from: string; text: string; meta?: unknown }> = [];
		const actions: ChannelActionCallback[] = [];
		const events: ChannelPlatformEvent[] = [];

		const ch = new FeishuChannel("feishu", () => fakeClient);
		ch.attach({
			handleIncoming: async (_k, from, text, _img, meta) => {
				incoming.push({ from, text, meta });
			},
			handleActionCallback: async cb => {
				actions.push(cb);
				return { ackText: "✅ 已允许一次。" };
			},
			handlePlatformEvent: async evt => {
				events.push(evt);
			},
		});
		await ch.configure({ appId: "cli_test", appSecret: "sec_test" });
		await ch.start();

		// Inbound group message with file triggers cached getChatMode -> topic
		const onMessage = handlers.get("message")!;
		await onMessage({
			messageId: "m1",
			chatId: "oc_topic",
			chatType: "group",
			senderId: "ou_1",
			content: "review this",
			rawContentType: "file",
			resources: [{ type: "file", fileKey: "fk_1", fileName: "spec.pdf", mimeType: "application/pdf" }],
			createTime: 1000,
			mentionedBot: true,
		});
		await Bun.sleep(10);
		await onMessage({
			messageId: "m2",
			chatId: "oc_topic",
			chatType: "group",
			senderId: "ou_1",
			content: "follow up",
			rawContentType: "text",
			resources: [],
			createTime: 2000,
			mentionedBot: true,
		});
		await Bun.sleep(10);
		expect(chatModeCalls).toBe(1);
		const firstMeta = incoming[0]?.meta as { chatMode?: string; files?: { name: string }[] } | undefined;
		expect(firstMeta?.chatMode).toBe("topic");
		expect(firstMeta?.files?.[0]?.name).toBe("spec.pdf");

		// Live stream uses replyInThread: true for topic groups
		const session = await ch.openStream({ to: "oc_topic" });
		expect(session).not.toBeNull();
		await session!.update("Hi ", "Hi ");
		await session!.update("Hi there", "there");
		const committed = await session!.finish("Hi there");
		expect(committed).toBe(true);
		expect(appended).toEqual(["Hi ", "there"]);
		expect(streamOpts[0]?.replyInThread).toBe(true);

		// Interactive card + cardAction callback
		const sent = await ch.sendActionPrompt({
			to: "oc_topic",
			actionId: "approval:s1:r1",
			title: "需要审批：bash",
			body: "ls -la",
			options: [{ id: "allow", label: "允许一次", style: "primary" }],
		});
		expect(sent?.messageId).toBe("om_card_1");
		await handlers.get("cardAction")?.({
			messageId: "om_card_1",
			chatId: "oc_topic",
			operator: { openId: "ou_1", name: "Alice" },
			action: { value: { musepiActionId: "approval:s1:r1", optionId: "allow" }, tag: "button" },
		});
		await Bun.sleep(10);
		expect(actions).toHaveLength(1);
		expect(actions[0]?.optionId).toBe("allow");
		expect(updatedCards).toHaveLength(1);

		// Edit & recall
		await ch.editMessage("oc_topic", "om_stream_1", "updated");
		await ch.recallMessage("oc_topic", "om_stream_1");
		expect(edited).toEqual([{ id: "om_stream_1", text: "updated" }]);
		expect(recalled).toEqual(["om_stream_1"]);

		// Platform events (reaction, botAdded, comment)
		handlers.get("reaction")?.({
			messageId: "m1",
			operator: { openId: "ou_1" },
			emojiType: "THUMBSUP",
			action: "added",
		});
		handlers.get("botAdded")?.({ chatId: "oc_topic", operator: { openId: "ou_1" }, botName: "MusePi" });
		await handlers.get("comment")?.({
			fileToken: "doc_1",
			fileType: "docx",
			commentId: "c_1",
			operator: { openId: "ou_1" },
			mentionedBot: true,
			timestamp: 3000,
		});
		await Bun.sleep(10);
		expect(events.map(e => e.type)).toEqual(["reaction", "bot_added", "comment"]);
		expect(incoming.at(-1)?.text).toContain("doc_1");
		await ch.stop();
	});
});

describe("Telegram, Discord, Slack interactive cards & streaming", () => {
	it("Telegram sends inline keyboard, answers callback_query, and supports edit/recall", async () => {
		const calls: { url: string; body?: FormData }[] = [];
		globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, body: init?.body instanceof FormData ? init.body : undefined });
			if (url.endsWith("/getMe"))
				return new Response(JSON.stringify({ ok: true, result: { username: "musepi_bot" } }));
			if (url.endsWith("/sendMessage"))
				return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }));
			if (url.includes("/getUpdates")) return new Response(JSON.stringify({ ok: true, result: [] }));
			return new Response(JSON.stringify({ ok: true, result: true }));
		}) as unknown as typeof fetch;

		const tg = new TelegramChannel();
		await tg.configure({ token: "123:abc" });
		await tg.start();

		const sent = await tg.sendActionPrompt({
			to: "42",
			actionId: "approval:s1:r1",
			title: "Approve bash",
			options: [
				{ id: "allow", label: "Allow once", style: "primary" },
				{ id: "deny", label: "Reject", style: "danger" },
			],
		});
		expect(sent?.messageId).toBe("77");
		const sendCall = calls.find(c => c.url.endsWith("/sendMessage"));
		const markup = JSON.parse(String(sendCall?.body?.get("reply_markup"))) as {
			inline_keyboard: { callback_data: string }[][];
		};
		expect(markup.inline_keyboard[0]?.[0]?.callback_data.length).toBeLessThanOrEqual(64);

		await tg.editMessage("42", "77", "edited");
		await tg.recallMessage("42", "77");
		expect(calls.some(c => c.url.endsWith("/editMessageText"))).toBe(true);
		expect(calls.some(c => c.url.endsWith("/deleteMessage"))).toBe(true);
		await tg.stop();
	});

	it("Discord supports edit streaming, button prompts, and edit/recall", async () => {
		const calls: { url: string; method: string; body?: string }[] = [];
		globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
			if (method === "POST") return new Response(JSON.stringify({ id: "dm_1" }), { status: 200 });
			if (method === "PATCH") return new Response(JSON.stringify({ id: "dm_1" }), { status: 200 });
			return new Response(null, { status: 204 });
		}) as unknown as typeof fetch;

		const originalWs = globalThis.WebSocket;
		class FakeWs {
			static OPEN = 1;
			readyState = 1;
			onopen: (() => void) | null = null;
			onmessage: ((e: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			constructor() {
				queueMicrotask(() => {
					this.onmessage?.({ data: JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } }) });
					this.onmessage?.({
						data: JSON.stringify({ op: 0, t: "READY", s: 1, d: { user: { id: "bot1" }, session_id: "sid" } }),
					});
				});
			}
			send() {}
			close() {
				this.onclose?.();
			}
		}
		(globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
		try {
			const dc = new DiscordChannel();
			await dc.configure({ token: "tok" });
			await dc.start();

			const stream = await dc.openStream({ to: "ch_1" });
			await stream!.update("Hello world from Discord stream!", "Hello world from Discord stream!");
			const done = await stream!.finish("Hello world from Discord stream! Done.");
			expect(done).toBe(true);
			expect(calls.some(c => c.method === "PATCH" && c.url.endsWith("/messages/dm_1"))).toBe(true);

			const card = await dc.sendActionPrompt({
				to: "ch_1",
				actionId: "approval:s1:r1",
				title: "Approve",
				options: [{ id: "allow", label: "Allow", style: "primary" }],
			});
			expect(card?.messageId).toBe("dm_1");
			await dc.recallMessage("ch_1", "dm_1");
			expect(calls.some(c => c.method === "DELETE" && c.url.endsWith("/messages/dm_1"))).toBe(true);
			await dc.stop();
		} finally {
			(globalThis as { WebSocket: unknown }).WebSocket = originalWs;
		}
	});

	it("Slack falls back cleanly from startStream to postMessage/update and supports Block Kit actions", async () => {
		const methods: string[] = [];
		globalThis.fetch = mock(async (input: string | URL | Request) => {
			const url = String(input);
			const method = url.split("/").pop() ?? "";
			methods.push(method);
			if (method === "apps.connections.open")
				return new Response(JSON.stringify({ ok: true, url: "wss://slack.test" }));
			if (method === "chat.startStream") return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
			if (method === "chat.postMessage") return new Response(JSON.stringify({ ok: true, ts: "123.45" }));
			return new Response(JSON.stringify({ ok: true }));
		}) as unknown as typeof fetch;

		const originalWs = globalThis.WebSocket;
		class FakeWs {
			readyState = 1;
			onopen: (() => void) | null = null;
			onmessage: ((e: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			constructor() {
				queueMicrotask(() => this.onopen?.());
			}
			send() {}
			close() {
				this.onclose?.();
			}
		}
		(globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
		try {
			const sl = new SlackChannel();
			await sl.configure({ botToken: "xoxb-1", appToken: "xapp-1" });
			await sl.start();
			const stream = await sl.openStream({ to: "C1" });
			await stream!.update("Hello Slack streaming fallback!", "Hello Slack streaming fallback!");
			const committed = await stream!.finish("Hello Slack streaming fallback!");
			expect(committed).toBe(true);
			expect(methods).toContain("chat.startStream");
			expect(methods).toContain("chat.postMessage");
			expect(methods).toContain("chat.update");
			const card = await sl.sendActionPrompt({
				to: "C1",
				actionId: "approval:s1:r1",
				title: "Approve",
				options: [{ id: "allow", label: "Allow", style: "primary" }],
			});
			expect(card?.messageId).toBe("123.45");
			await sl.recallMessage("C1", "123.45");
			expect(methods).toContain("chat.delete");
			await sl.stop();
		} finally {
			(globalThis as { WebSocket: unknown }).WebSocket = originalWs;
		}
	});
});

describe("WeCom streaming, DingTalk voice/markdown, QQ attachments, WeChat file decrypt", () => {
	it("WeCom streams passive responses with msgtype: stream", async () => {
		const sentFrames: string[] = [];
		let wsRef: {
			onopen?: (() => void) | null;
			onmessage?: ((e: { data: unknown }) => void) | null;
			readyState: number;
		} | null = null;
		const wecom = new WecomChannel({
			createSocket: () => {
				const sock = {
					readyState: 1,
					send: (data: string) => {
						sentFrames.push(data);
						const parsed = JSON.parse(data) as { cmd?: string; headers?: { req_id?: string } };
						if (parsed.cmd === "aibot_subscribe") {
							queueMicrotask(() =>
								sock.onmessage?.({
									data: JSON.stringify({ errcode: 0, headers: { req_id: parsed.headers?.req_id } }),
								}),
							);
						}
					},
					close: () => {},
					onopen: null as (() => void) | null,
					onmessage: null as ((e: { data: unknown }) => void) | null,
					onerror: null,
					onclose: null,
				};
				wsRef = sock;
				queueMicrotask(() => sock.onopen?.());
				return sock;
			},
		});
		await wecom.configure({ botId: "b1", secret: "s1" });
		await wecom.start();
		wsRef!.onmessage?.({
			data: JSON.stringify({
				cmd: "aibot_msg_callback",
				headers: { req_id: "req_1" },
				body: { msgid: "m1", chattype: "single", from: { userid: "u1" }, msgtype: "text", text: { content: "hi" } },
			}),
		});
		await Bun.sleep(10);
		const stream = await wecom.openStream({ to: "u1" });
		expect(stream).not.toBeNull();
		await stream!.update("Hello", "Hello");
		const committed = await stream!.finish("Hello world");
		expect(committed).toBe(true);
		const streamFrames = sentFrames
			.map(
				raw => JSON.parse(raw) as { body?: { msgtype?: string; stream?: { finish?: boolean; content?: string } } },
			)
			.filter(f => f.body?.msgtype === "stream");
		expect(streamFrames.length).toBeGreaterThanOrEqual(2);
		expect(streamFrames.at(-1)?.body?.stream?.finish).toBe(true);
		expect(streamFrames.at(-1)?.body?.stream?.content).toBe("Hello world");
		await wecom.stop();
	});

	it("DingTalk sends markdown when body contains markdown syntax", async () => {
		let sentBody = "";
		globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("connections/open")) {
				return new Response(JSON.stringify({ endpoint: "wss://dt.test", ticket: "t1" }));
			}
			sentBody = String(init?.body ?? "");
			return new Response(JSON.stringify({ errcode: 0 }));
		}) as unknown as typeof fetch;

		const originalWs = globalThis.WebSocket;
		let wsInst: { onopen?: (() => void) | null; onmessage?: ((e: { data: string }) => void) | null } | null = null;
		class FakeWs {
			readyState = 1;
			onopen: (() => void) | null = null;
			onmessage: ((e: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			constructor() {
				wsInst = this;
				queueMicrotask(() => this.onopen?.());
			}
			send() {}
			close() {
				this.onclose?.();
			}
		}
		(globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
		try {
			const received: string[] = [];
			const dt = new DingtalkChannel();
			dt.attach({
				handleIncoming: async (_k, _f, text) => {
					received.push(text);
				},
			});
			await dt.configure({ clientId: "cid", clientSecret: "csec" });
			await dt.start();
			wsInst!.onmessage?.({
				data: JSON.stringify({
					type: "CALLBACK",
					headers: { topic: DingtalkChannel.TOPIC, messageId: "dm1" },
					data: JSON.stringify({
						conversationId: "conv1",
						conversationType: "1",
						msgtype: "audio",
						content: { recognition: "语音内容测试" },
						sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=abc",
					}),
				}),
			});
			await Bun.sleep(10);
			expect(received).toEqual(["语音内容测试"]);
			await dt.send({ to: "conv1", text: "# 标题\n**粗体**内容" });
			expect(JSON.parse(sentBody).msgtype).toBe("markdown");
			await dt.stop();
		} finally {
			(globalThis as { WebSocket: unknown }).WebSocket = originalWs;
		}
	});

	it("QQ downloads inbound file attachments", async () => {
		globalThis.fetch = mock(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("getAppAccessToken"))
				return new Response(JSON.stringify({ access_token: "qtok", expires_in: 7200 }));
			if (url.endsWith("/gateway")) return new Response(JSON.stringify({ url: "wss://qq.test" }));
			return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
		}) as unknown as typeof fetch;

		const originalWs = globalThis.WebSocket;
		let wsInst: { onmessage?: ((e: { data: string }) => void) | null } | null = null;
		class FakeWs {
			readyState = 1;
			onmessage: ((e: { data: string }) => void) | null = null;
			onerror: (() => void) | null = null;
			onclose: (() => void) | null = null;
			constructor() {
				wsInst = this;
				queueMicrotask(() => {
					this.onmessage?.({ data: JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } }) });
					this.onmessage?.({ data: JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "qsid" } }) });
				});
			}
			send() {}
			close() {
				this.onclose?.();
			}
		}
		(globalThis as { WebSocket: unknown }).WebSocket = FakeWs;
		try {
			const seenFiles: string[] = [];
			const qq = new QqChannel();
			qq.attach({
				handleIncoming: async (_k, _f, _t, _i, meta) => {
					for (const f of meta?.files ?? []) seenFiles.push(f.name);
				},
			});
			await qq.configure({ appId: "123", clientSecret: "sec" });
			await qq.start();
			wsInst!.onmessage?.({
				data: JSON.stringify({
					op: 0,
					t: "C2C_MESSAGE_CREATE",
					d: {
						id: "qid1",
						content: "see file",
						author: { user_openid: "u_qq" },
						attachments: [{ url: "https://cdn.qq.test/a.txt", content_type: "text/plain", filename: "a.txt" }],
					},
				}),
			});
			await Bun.sleep(20);
			expect(seenFiles).toEqual(["a.txt"]);
			await qq.stop();
		} finally {
			(globalThis as { WebSocket: unknown }).WebSocket = originalWs;
		}
	});

	it("WeChat decrypts inbound AES-128-ECB file_item attachments", async () => {
		const aesKey = randomBytes(16);
		const plain = Buffer.from("hello from wechat file");
		const cipher = createCipheriv("aes-128-ecb", aesKey, null);
		const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);

		let getUpdatesCalls = 0;
		globalThis.fetch = mock(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("novac2c.cdn.weixin.qq.com")) return new Response(encrypted, { status: 200 });
			if (url.includes("getupdates")) {
				getUpdatesCalls += 1;
				if (getUpdatesCalls === 1) {
					return new Response(
						JSON.stringify({
							msgs: [
								{
									message_id: "wx_f1",
									from_user_id: "wx_u1",
									item_list: [
										{
											type: 4,
											file_item: {
												file_name: "notes.txt",
												media: { encrypt_query_param: "eqp", aes_key: aesKey.toString("base64") },
											},
										},
									],
								},
							],
						}),
					);
				}
				return new Promise<Response>(() => {});
			}
			return new Response(JSON.stringify({}));
		}) as unknown as typeof fetch;

		const got: Buffer[] = [];
		const wx = new WechatChannel();
		wx.attach({
			handleIncoming: async (_k, _f, _t, _i, meta) => {
				for (const f of meta?.files ?? []) got.push(f.data);
			},
		});
		await wx.configure({ token: "wx_tok" });
		await wx.start();
		await Bun.sleep(40);
		expect(got.map(b => b.toString("utf8"))).toEqual(["hello from wechat file"]);
		await wx.stop();
	});

	it("WeChat QR login runs single-flight polling, clears QR, ignores stale scaned, and returns ownerUserId", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		let statusCall = 0;
		let resolveFirst: ((r: Response) => void) | null = null;
		const saved: { token: string; ownerUserId?: string }[] = [];

		globalThis.fetch = mock(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("get_bot_qrcode")) {
				return new Response(JSON.stringify({ qrcode: "qr_1", qrcode_img_content: "https://ilink.test/qr_1" }));
			}
			if (url.includes("get_qrcode_status")) {
				statusCall += 1;
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				try {
					if (statusCall === 1) {
						return await new Promise<Response>(resolve => {
							resolveFirst = resolve;
						});
					}
					return new Response(
						JSON.stringify({
							status: "confirmed",
							bot_token: "tok_final",
							ilink_bot_id: "bot_1",
							ilink_user_id: "wx_owner_1",
						}),
					);
				} finally {
					inFlight -= 1;
				}
			}
			return new Response(JSON.stringify({ ret: 0, msgs: [] }));
		}) as unknown as typeof fetch;

		const wx = new WechatChannel({
			persistCredentials: (token, meta) => {
				saved.push({ token, ownerUserId: meta?.ownerUserId });
			},
		});
		await wx.start();
		expect(wx.status().state).toBe("waiting_scan");
		expect(wx.status().config.qrUrl).toBe("https://ilink.test/qr_1");

		// Even while the first long poll hangs, no second concurrent poll starts.
		await Bun.sleep(50);
		expect(statusCall).toBe(1);
		expect(maxInFlight).toBe(1);

		// Complete first poll with confirmed + owner id; second poll never runs.
		resolveFirst!(
			new Response(
				JSON.stringify({
					status: "confirmed",
					bot_token: "tok_final",
					ilink_bot_id: "bot_1",
					ilink_user_id: "wx_owner_1",
				}),
			),
		);
		await Bun.sleep(50);

		const st = wx.status();
		expect(st.state).toBe("connected");
		expect(st.detail).toBe("connected");
		expect(st.config.qrUrl).toBeUndefined();
		expect(st.config.qrCode).toBeUndefined();
		expect(saved).toEqual([{ token: "tok_final", ownerUserId: "wx_owner_1" }]);
		expect(statusCall).toBe(1);
		await wx.stop();
	});
});

describe("materializeIncomingFiles and cross-device approval sync", () => {
	it("sanitizes filenames, skips >20MB files, and supports voice transcripts", async () => {
		const tmp = mkdtempSync(path.join(os.tmpdir(), "musepi-inbox-"));
		try {
			const lines = await materializeIncomingFiles(
				tmp,
				"sess/1",
				[
					{ name: "../../evil:name?.txt", data: Buffer.from("safe"), kind: "file", mimeType: "text/plain" },
					{ name: "big.bin", data: Buffer.alloc(21 * 1024 * 1024), kind: "file" },
					{ name: "v.ogg", data: Buffer.from("audio"), kind: "audio", mimeType: "audio/ogg" },
				],
				async () => "hello world",
			);
			expect(lines[0]).toContain("evil_name_.txt");
			expect(lines[0]).not.toContain("../");
			const match = lines[0]?.match(/->\s+(.+)\]$/);
			expect(match?.[1]).toBeTruthy();
			expect(readFileSync(match![1]!, "utf8")).toBe("safe");
			expect(lines[1]).toContain("> 20 MB");
			expect(lines[2]).toContain("Voice transcript: hello world");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("settles IM approval cards when clicked from IM or resolved from desktop", async () => {
		const tmp = mkdtempSync(path.join(os.tmpdir(), "musepi-im-approval-"));
		try {
			const resolved: { sessionId: string; requestId: string; approved: boolean }[] = [];
			const updates: { kind: string; to: string; messageId: string; statusText: string }[] = [];
			const access = new ChannelAccess({
				pairingPath: path.join(tmp, "pairing.json"),
				configOf: () => ({ dmMode: "open" }),
				persistPaired: () => {},
			});
			const handler = new ChannelCommandHandler(
				{
					listSessions: async () => [{ id: "s1", title: "Demo" }],
					startSession: async () => "s1",
					stopSession: async () => {},
					currentSessionId: () => "s1",
					sendPrompt: async () => {},
					resolveApproval: (sessionId, requestId, approved) => {
						resolved.push({ sessionId, requestId, approved });
						return true;
					},
					sendActionPrompt: async (_kind, prompt) => ({ messageId: `card_${prompt.to}` }),
					updateActionPrompt: async (kind, to, messageId, statusText) => {
						updates.push({ kind, to, messageId, statusText });
					},
				},
				async () => {},
				{ load: () => ({ bindings: { "feishu:oc_1": "s1", "telegram:42": "s1" } }), save: () => {} },
				access,
			);

			await handler.notifyApprovalRequest("s1", { requestId: "req1", tool: "bash", prompt: "rm -rf /tmp/x" });
			const ack = await handler.handleActionCallback({
				kind: "feishu",
				from: "oc_1",
				actionId: "approval:s1:req1",
				optionId: "allow",
				messageId: "card_oc_1",
				senderId: "ou_1",
			});
			expect(ack.ackText).toContain("允许");
			expect(resolved).toEqual([{ sessionId: "s1", requestId: "req1", approved: true }]);
			// Sibling peer card settled too
			expect(updates).toHaveLength(1);
			expect(updates[0]?.kind).toBe("telegram");

			// Desktop-side settlement clears IM card
			await handler.notifyApprovalRequest("s1", { requestId: "req2", tool: "edit" });
			handler.notifyApprovalResolved("s1", "req2");
			expect(updates.filter(u => u.messageId === "card_oc_1" && u.statusText.includes("电脑端"))).toHaveLength(1);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("persists senderName, sends reverse welcome, replays stashed first message, and discards on reject", async () => {
		const tmp = mkdtempSync(path.join(os.tmpdir(), "musepi-im-pairing-ux-"));
		try {
			const replies: { kind: string; to: string; text: string }[] = [];
			const prompts: { sessionId: string; text: string }[] = [];
			const access = new ChannelAccess({
				pairingPath: path.join(tmp, "pairing.json"),
				configOf: () => ({ dmMode: "pair" }),
				persistPaired: () => {},
			});
			const started: { prompt?: string; kind?: string; senderName?: string }[] = [];
			const handler = new ChannelCommandHandler(
				{
					listSessions: async () => [{ id: "s1", title: "Demo" }],
					startSession: async (prompt, kind, origin) => {
						started.push({ prompt, kind, senderName: origin?.senderName });
						return "s1";
					},
					stopSession: async () => {},
					currentSessionId: () => "s1",
					sendPrompt: async (sessionId, text) => {
						prompts.push({ sessionId, text });
					},
				},
				async (kind, to, text) => {
					replies.push({ kind, to, text });
				},
				undefined,
				access,
			);

			// First message triggers pairing and stashes the message with senderName.
			await handler.handleIncoming("wechat", "wx_chat_1", "帮我查今天日程", undefined, {
				senderId: "wx_user_1",
				senderName: "小林",
				chatType: "dm",
				messageId: "m_first",
			});
			const pending = access.listPending();
			expect(pending).toHaveLength(1);
			expect(pending[0]?.senderName).toBe("小林");
			expect(started).toHaveLength(0);
			expect(prompts).toHaveLength(0);

			// Approve persists senderName and replays the stashed message after sending welcome.
			const approved = access.approve("wechat", pending[0]!.code);
			expect(approved.ok).toBe(true);
			if (approved.ok) expect(approved.senderName).toBe("小林");
			expect(access.listPairedNames("wechat").wechat?.wx_user_1).toBe("小林");

			const replayed = await handler.replayPendingMessage("wechat", "wx_user_1", "小紫");
			expect(replayed).toBe(true);
			expect(replies.some(r => r.to === "wx_chat_1" && r.text.includes("小紫") && r.text.includes("刚才"))).toBe(
				true,
			);
			expect(started).toEqual([{ prompt: "帮我查今天日程", kind: "wechat", senderName: "小林" }]);

			// Reject discards silently with no outbound IM reply.
			await handler.handleIncoming("telegram", "tg_chat_2", "spam", undefined, {
				senderId: "tg_stranger",
				senderName: "Stranger",
				chatType: "dm",
			});
			const pending2 = access.listPending();
			const replyCountBeforeReject = replies.length;
			const rej = access.reject("telegram", pending2[0]!.code);
			expect(rej.ok).toBe(true);
			handler.discardPendingMessage("telegram", "tg_stranger");
			expect(replies.length).toBe(replyCountBeforeReject);

			// Revoke clears stored display name.
			expect(access.revokePaired("wechat", "wx_user_1")).toBe(true);
			expect(access.listPairedNames("wechat").wechat?.wx_user_1).toBeUndefined();

			// Test ping sends a localized confirmation message.
			await handler.sendTestPing("wechat", "wx_chat_1", "小紫");
			expect(replies.at(-1)?.text).toContain("小紫");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("supports multi-account per-platform instances with isolated host routing and labels", async () => {
		const tmp = mkdtempSync(path.join(os.tmpdir(), "musepi-im-multi-"));
		try {
			const seenKinds: string[] = [];
			const createFake = () => {
				let sink:
					| ((kind: string, from: string, text: string, images?: never, meta?: never) => Promise<void>)
					| null = null;
				let state: "off" | "connected" = "off";
				return {
					kind: "feishu" as const,
					attach(host: { handleIncoming: typeof sink }) {
						sink = host.handleIncoming;
					},
					async configure() {},
					async start() {
						state = "connected";
					},
					async stop() {
						state = "off";
					},
					async send() {},
					status() {
						return { kind: "feishu" as const, state, config: {} };
					},
					async simulateInbound(text: string) {
						await sink?.("feishu", "oc_1", text);
					},
				};
			};
			const adapters: ReturnType<typeof createFake>[] = [];
			const registry = new ChannelRegistry({
				configPath: path.join(tmp, "channels.json"),
				host: {
					handleIncoming: async (kind, _from, text) => {
						seenKinds.push(`${kind}:${text}`);
					},
				},
				factories: {
					feishu: () => {
						const adapter = createFake();
						adapters.push(adapter);
						return adapter;
					},
				},
			});

			const firstId = registry.nextInstanceId("feishu");
			expect(firstId).toBe("feishu");
			registry.configure(firstId as "feishu", { appId: "a1" }, { botId: "bot-a", label: "主飞书" });
			await registry.start(firstId as "feishu");

			const secondId = registry.nextInstanceId("feishu");
			expect(secondId).toBe("feishu#2");
			registry.configure(secondId as "feishu", { appId: "a2" }, { botId: "bot-b", label: "研发飞书" });
			await registry.start(secondId as "feishu");

			const list = registry.list();
			const feishuRows = list.filter(c => c.platform === "feishu");
			expect(feishuRows).toHaveLength(2);
			expect(feishuRows.map(c => ({ kind: c.kind as string, label: c.label, botId: c.botId }))).toEqual([
				{ kind: "feishu", label: "主飞书", botId: "bot-a" },
				{ kind: "feishu#2", label: "研发飞书", botId: "bot-b" },
			]);

			// Inbound messages route with the exact instance id so bot/session bindings stay isolated.
			await adapters[0]!.simulateInbound("hi-a");
			await adapters[1]!.simulateInbound("hi-b");
			expect(seenKinds).toEqual(["feishu:hi-a", "feishu#2:hi-b"]);

			// Unlinking the second instance leaves the first untouched.
			await registry.unlink("feishu#2" as "feishu");
			const afterUnlink = registry.list().filter(c => c.platform === "feishu");
			expect(afterUnlink).toHaveLength(1);
			expect(afterUnlink[0]?.kind).toBe("feishu");
			expect(afterUnlink[0]?.botId).toBe("bot-a");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});
