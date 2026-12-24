import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelHost } from "../../src/channels/types";
import type { DaemonConnection, DaemonSessionHost } from "../../src/daemon/server";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";

const daemon = isolateDaemonDirForTest("channel-turn-routing-", import.meta.dir, "daemon per-turn IM origin routing");
const { ChannelAccess } = await import("../../src/channels/access");
const { ChannelRegistry } = await import("../../src/channels/registry");
const { WechatChannel } = await import("../../src/channels/wechat");
const { DaemonServer } = await import("../../src/daemon/server");

describe("DaemonServer per-turn IM origin routing", () => {
	const spies: Array<{ mockRestore(): void }> = [];

	afterEach(() => {
		for (const spy of spies.splice(0)) spy.mockRestore();
	});

	it("routes typing, streaming, approval, and reply only to the IM turn, never leaking a desktop turn", async () => {
		// Seed a configured WeChat channel inside the isolated daemon dir.
		writeFileSync(
			join(daemon.daemonDir, "channels.json"),
			JSON.stringify([
				{
					kind: "wechat",
					enabled: true,
					config: { token: "test-token", pairedFrom: "wx_user_1" },
				},
			]),
			{ mode: 0o600 },
		);

		let wechatHost: ChannelHost | null = null;
		const sent: Array<{ kind: string; to: string; text: string; replyTo?: string }> = [];
		const typingStarted: Array<{ kind: string; to: string }> = [];
		const typingStopped: Array<{ kind: string; to: string }> = [];
		const streamsOpened: Array<{ kind: string; to: string }> = [];
		const streamDeltas: string[] = [];
		const actionPrompts: Array<{ kind: string; to: string; title: string }> = [];

		spies.push(
			spyOn(ChannelAccess.prototype, "decide").mockReturnValue({ action: "allow" }),
			spyOn(WechatChannel.prototype, "attach").mockImplementation(function (this: unknown, host: ChannelHost) {
				wechatHost = host;
			}),
			spyOn(WechatChannel.prototype, "start").mockResolvedValue(undefined),
			spyOn(ChannelRegistry.prototype, "send").mockImplementation(async (kind, opts) => {
				sent.push({ kind, to: opts.to ?? "", text: opts.text, replyTo: opts.replyTo });
			}),
			spyOn(ChannelRegistry.prototype, "startTyping").mockImplementation(async (kind, to) => {
				typingStarted.push({ kind, to });
			}),
			spyOn(ChannelRegistry.prototype, "stopTyping").mockImplementation(async (kind, to) => {
				typingStopped.push({ kind, to });
			}),
			spyOn(ChannelRegistry.prototype, "openStream").mockImplementation(async (kind, opts) => {
				streamsOpened.push({ kind, to: opts.to });
				return {
					update: async (_full: string, delta: string) => {
						streamDeltas.push(delta);
					},
					finish: async () => true,
					abort: async () => {},
				};
			}),
			spyOn(ChannelRegistry.prototype, "sendActionPrompt").mockImplementation(async (kind, prompt) => {
				actionPrompts.push({ kind, to: prompt.to, title: prompt.title });
				return { messageId: `card-${actionPrompts.length}` };
			}),
		);

		const sentUserMessages: Array<{ content: unknown; options: unknown }> = [];
		const live = {
			sessionId: "s-bound",
			cwd: "/tmp",
			autoTitle: false,
			subscribers: new Map(),
			clientRequests: new Map(),
			clientRequestIndexBuilt: true,
			agentSession: {
				isStreaming: false,
				sessionManager: { getEntries: () => [] },
				sendUserMessage: async (content: unknown, options: unknown) => {
					sentUserMessages.push({ content, options });
				},
			},
			view: { snapshot: () => ({ header: { title: "Bot" }, state: { sessionName: "Bot" } }) },
			approvals: { pendingAsks: new Map(), resolveAsk: () => false },
		};

		interface TestHooks {
			onAgentStart?: (l: typeof live) => void;
			onMessageStart?: (l: typeof live, e: { message: { role: string } }) => void;
			onMessageUpdate?: (
				l: typeof live,
				e: {
					assistantMessageEvent?: {
						type: string;
						delta: string;
						partial?: { content: Array<{ type: string; text: string }> };
					};
				},
			) => void;
			onApprovalRequest?: (l: typeof live, r: { requestId: string; tool: string; prompt?: string }) => void;
			onSecretRequest?: (l: typeof live, r: { name?: string }) => void;
			onAgentEnd?: (l: typeof live, e: { type: "agent_end"; messages: Array<Record<string, unknown>> }) => void;
		}
		const host = {
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setBotRoutineDisabler: () => {},
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
			cwd: () => "/tmp",
			settings: () => null,
			agentDir: () => daemon.daemonDir,
			sessions: () => ["s-bound"],
			get: (id: string) => (id === "s-bound" ? live : undefined),
			activate: async () => live,
			subscribe: async () => {},
			touch: () => {},
			createSession: async () => ({ sessionId: "s-bound" }),
			resolveToolApproval: () => true,
		} as unknown as DaemonSessionHost & TestHooks;

		const server = new DaemonServer(host);
		// Let `channels.startAll()` attach our WechatChannel host.
		await Bun.sleep(20);
		expect(wechatHost).not.toBeNull();

		// 1) Turn 1: inbound WeChat DM binds `s-bound` and routes everything to WeChat.
		await wechatHost!.handleIncoming("wechat", "wx_user_1", "hello from wechat", undefined, {
			messageId: "wx-msg-1",
			chatType: "dm",
			senderId: "wx_user_1",
			senderName: "Linn",
		});
		expect(typingStarted).toEqual([{ kind: "wechat", to: "wx_user_1" }]);
		expect(sentUserMessages[0]?.options).toMatchObject({
			displayContext: {
				kind: "im-channel",
				channel: "wechat",
				peerId: "wx_user_1",
				chatType: "dm",
				senderId: "wx_user_1",
				senderName: "Linn",
				messageId: "wx-msg-1",
			},
		});

		live.agentSession.isStreaming = true;
		host.onAgentStart?.(live);
		host.onMessageStart?.(live, { message: { role: "assistant" } });
		host.onMessageUpdate?.(live, {
			assistantMessageEvent: {
				type: "text_delta",
				delta: "wx reply",
				partial: { content: [{ type: "text", text: "wx reply" }] },
			},
		});
		host.onApprovalRequest?.(live, { requestId: "req-wx", tool: "bash", prompt: "echo hi" });
		await Bun.sleep(20);
		host.onAgentEnd?.(live, {
			type: "agent_end",
			messages: [
				sentUserMessages[0]
					? {
							role: "user",
							content: "hello from wechat",
							displayContext: (sentUserMessages[0].options as { displayContext: unknown }).displayContext,
						}
					: { role: "user", content: "hello from wechat" },
				{ role: "assistant", content: [{ type: "text", text: "wx reply" }] },
			],
		});
		live.agentSession.isStreaming = false;
		await Bun.sleep(20);

		expect(streamsOpened).toEqual([{ kind: "wechat", to: "wx_user_1" }]);
		expect(streamDeltas).toEqual(["wx reply"]);
		expect(actionPrompts).toHaveLength(1);
		expect(typingStopped).toEqual([{ kind: "wechat", to: "wx_user_1" }]);

		// Reset counters before Turn 2 (Desktop turn on the exact same bound session).
		sent.length = 0;
		typingStarted.length = 0;
		typingStopped.length = 0;
		streamsOpened.length = 0;
		streamDeltas.length = 0;
		actionPrompts.length = 0;

		const conn = {
			id: "desktop-conn",
			writableLength: () => 0,
			send: () => {},
		} as unknown as DaemonConnection;
		await server.handle(
			"session.send",
			{
				sessionId: "s-bound",
				text: "hello from desktop",
				displayContext: { kind: "client-surface", surface: "desktop", platform: "Windows" },
			},
			conn,
		);
		await Bun.sleep(10);
		live.agentSession.isStreaming = true;
		host.onAgentStart?.(live);
		host.onMessageStart?.(live, { message: { role: "assistant" } });
		host.onMessageUpdate?.(live, {
			assistantMessageEvent: {
				type: "text_delta",
				delta: "desktop only reply",
				partial: { content: [{ type: "text", text: "desktop only reply" }] },
			},
		});
		host.onApprovalRequest?.(live, { requestId: "req-dt", tool: "bash", prompt: "rm -rf /tmp" });
		host.onSecretRequest?.(live, { name: "API_KEY" });
		host.onAgentEnd?.(live, {
			type: "agent_end",
			messages: [
				{
					role: "user",
					content: "hello from desktop",
					displayContext: { kind: "client-surface", surface: "desktop", platform: "Windows" },
				},
				{ role: "assistant", content: [{ type: "text", text: "desktop only reply" }] },
			],
		});
		live.agentSession.isStreaming = false;
		await Bun.sleep(20);

		expect(typingStarted).toEqual([]);
		expect(typingStopped).toEqual([]);
		expect(streamsOpened).toEqual([]);
		expect(streamDeltas).toEqual([]);
		expect(actionPrompts).toEqual([]);
		expect(sent).toEqual([]);
	});
});
