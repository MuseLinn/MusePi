import { describe, expect, it } from "bun:test";
import { ChannelTurnRouter, extractImChannelTargetsFromMessages } from "./turn-routing";

describe("extractImChannelTargetsFromMessages", () => {
	it("extracts deduplicated IM targets with latest messageId and threadId", () => {
		const targets = extractImChannelTargetsFromMessages([
			{
				role: "user",
				content: "first",
				displayContext: {
					kind: "im-channel",
					channel: "wechat",
					peerId: "wx_1",
					messageId: "m1",
				},
			},
			{
				role: "user",
				content: "second",
				displayContext: [
					{ kind: "chat-quote", quote: "quoted" },
					{
						kind: "im-channel",
						channel: "wechat",
						peerId: "wx_1",
						messageId: "m2",
						threadId: "t1",
					},
				],
			},
			{
				role: "user",
				content: "legacy without peerId",
				displayContext: { kind: "im-channel", channel: "feishu" },
			},
			{
				role: "user",
				content: "desktop",
				displayContext: { kind: "client-surface", surface: "desktop" },
			},
		]);
		expect(targets).toEqual([{ kind: "wechat", from: "wx_1", messageId: "m2", threadId: "t1" }]);
	});
});

describe("ChannelTurnRouter", () => {
	it("routes an IM turn only to its originating peer and isolates a following desktop turn", () => {
		const router = new ChannelTurnRouter();
		router.recordInboundTurn("s1", { kind: "feishu", from: "oc_1", messageId: "fm1" }, false);
		expect(router.activeTargets("s1")).toEqual([{ kind: "feishu", from: "oc_1", messageId: "fm1" }]);
		expect(
			router.resolveAndClearTurnTargets("s1", [
				{
					role: "user",
					displayContext: { kind: "im-channel", channel: "feishu", peerId: "oc_1", messageId: "fm1" },
				},
				{ role: "assistant", content: "hi feishu" },
			]),
		).toEqual([{ kind: "feishu", from: "oc_1", messageId: "fm1" }]);

		// Desktop turn on the same bound session sends nothing to IM.
		router.beginLocalTurn("s1", false);
		expect(router.activeTargets("s1")).toEqual([]);
		expect(
			router.resolveAndClearTurnTargets("s1", [
				{ role: "user", displayContext: { kind: "client-surface", surface: "desktop" } },
				{ role: "assistant", content: "hi desktop" },
			]),
		).toEqual([]);
	});

	it("queues an IM message arriving during a busy local turn and promotes it on the next agent_start", () => {
		const router = new ChannelTurnRouter();
		router.beginLocalTurn("s1", false);
		router.recordInboundTurn("s1", { kind: "wechat", from: "wx_1", messageId: "wm1" }, true);

		// While the local turn runs, active targets remain empty.
		expect(router.activeTargets("s1")).toEqual([]);
		expect(
			router.resolveAndClearTurnTargets("s1", [
				{ role: "user", displayContext: { kind: "client-surface", surface: "desktop" } },
				{ role: "assistant", content: "local reply" },
			]),
		).toEqual([]);

		// Next turn promotes the queued IM target.
		router.onAgentStart("s1");
		expect(router.activeTargets("s1")).toEqual([{ kind: "wechat", from: "wx_1", messageId: "wm1" }]);
		expect(
			router.resolveAndClearTurnTargets("s1", [
				{ role: "user", displayContext: { kind: "im-channel", channel: "wechat", peerId: "wx_1" } },
				{ role: "assistant", content: "wechat reply" },
			]),
		).toEqual([{ kind: "wechat", from: "wx_1", messageId: "wm1" }]);
		expect(router.activeTargets("s1")).toEqual([]);
	});

	it("keeps active IM targets when a desktop steer joins a running IM turn", () => {
		const router = new ChannelTurnRouter();
		router.recordInboundTurn("s1", { kind: "wechat", from: "wx_1", messageId: "wm1" }, false);
		router.beginLocalTurn("s1", true);
		expect(router.activeTargets("s1")).toEqual([{ kind: "wechat", from: "wx_1", messageId: "wm1" }]);
	});

	it("merges targets when a second IM peer joins a busy IM turn", () => {
		const router = new ChannelTurnRouter();
		router.recordInboundTurn("s1", { kind: "wechat", from: "wx_1", messageId: "wm1" }, false);
		router.recordInboundTurn("s1", { kind: "feishu", from: "oc_2", messageId: "fm2" }, true);
		expect(router.activeTargets("s1")).toEqual([
			{ kind: "wechat", from: "wx_1", messageId: "wm1" },
			{ kind: "feishu", from: "oc_2", messageId: "fm2" },
		]);
		expect(
			router.resolveAndClearTurnTargets("s1", [
				{ role: "assistant", content: "continuation reply without user entry" },
			]),
		).toEqual([
			{ kind: "wechat", from: "wx_1", messageId: "wm1" },
			{ kind: "feishu", from: "oc_2", messageId: "fm2" },
		]);
		expect(router.activeTargets("s1")).toEqual([]);
	});
});
