import { describe, expect, it, mock } from "bun:test";
import { VOICE_CALL_EVENT_CUSTOM_TYPE, VOICE_CALL_SUMMARY_CUSTOM_TYPE } from "@musepi/pi-wire";
import { type RealtimeCallHandle, VoiceCallService } from "./voice-call-service";

function createHarness(options?: { canUseRealtime?: boolean; realtimeShouldFail?: boolean; summarizerText?: string }) {
	const entries: Array<{ customType: string; content: string; display: boolean; details: unknown }> = [];
	const events: Record<string, unknown>[] = [];
	const liveSession = {
		agentSession: {
			sessionManager: {
				appendCustomMessageEntry(customType: string, content: string, display: boolean, details: unknown) {
					entries.push({ customType, content, display, details });
				},
			},
		},
	};
	let muted = false;
	const stopMock = mock(async () => {});
	const toggleMuteMock = mock(() => {
		muted = !muted;
	});
	const service = new VoiceCallService({
		host: { get: id => (id === "s1" ? (liveSession as never) : undefined) },
		broadcast: payload => events.push(payload),
		canUseRealtime: async () => options?.canUseRealtime === true,
		createRealtime: async ({ callbacks }) => {
			const handle: RealtimeCallHandle = {
				get muted() {
					return muted;
				},
				async start() {
					if (options?.realtimeShouldFail) throw new Error("rtc unavailable");
					callbacks.onPhase("listening");
					callbacks.onTranscript({ role: "assistant", text: "你好，我在听。", turn: 1, final: true });
				},
				toggleMute: toggleMuteMock,
				stop: stopMock,
			};
			return handle;
		},
		createSummarizer: () => async () =>
			options?.summarizerText ??
			'{"title":"完成语音双层架构联调","bullets":["支持工作台与 Bot 模式","自动生成通话摘要卡"]}',
	});
	return { service, entries, events, stopMock, toggleMuteMock };
}

describe("VoiceCallService", () => {
	it("falls back from auto realtime to turn mode on failure and persists event + summary cards", async () => {
		const { service, entries, events } = createHarness({
			canUseRealtime: true,
			realtimeShouldFail: true,
		});
		const { call } = await service.startCall({
			sessionId: "s1",
			mode: "auto",
			surface: "workbench",
			title: "MusePi",
		});
		expect(call.mode).toBe("turn");
		expect(call.surface).toBe("workbench");
		expect(entries[0]?.customType).toBe(VOICE_CALL_EVENT_CUSTOM_TYPE);

		await service.appendTranscript({
			sessionId: "s1",
			callId: call.callId,
			role: "user",
			text: "帮我检查一下样式",
			phase: "working",
		});
		const muted = await service.setMute({ sessionId: "s1", muted: true });
		expect(muted.call?.muted).toBe(true);
		expect(muted.call?.phase).toBe("muted");

		const spk = await service.setSpeakerMute({ sessionId: "s1", speakerMuted: true });
		expect(spk.call?.speakerMuted).toBe(true);

		const { summary } = await service.endCall({ sessionId: "s1", callId: call.callId });
		expect(summary?.title).toBe("完成语音双层架构联调");
		expect(summary?.bullets).toEqual(["支持工作台与 Bot 模式", "自动生成通话摘要卡"]);
		expect(summary?.transcript.length).toBe(1);

		expect(entries.map(e => e.customType)).toEqual([
			VOICE_CALL_EVENT_CUSTOM_TYPE,
			VOICE_CALL_EVENT_CUSTOM_TYPE,
			VOICE_CALL_SUMMARY_CUSTOM_TYPE,
		]);
		expect(events.some(e => e.type === "voiceCall.ended")).toBe(true);
	});

	it("runs realtime mode in bot surface and forwards mute & stop to the controller handle", async () => {
		const { service, stopMock, toggleMuteMock } = createHarness({ canUseRealtime: true });
		const { call } = await service.startCall({ sessionId: "s1", mode: "auto", surface: "bot", title: "小紫" });
		expect(call.mode).toBe("realtime");
		expect(call.surface).toBe("bot");
		expect(call.title).toBe("小紫");

		await service.setMute({ sessionId: "s1", muted: true });
		expect(toggleMuteMock).toHaveBeenCalledTimes(1);

		const { summary } = await service.endCall({ sessionId: "s1" });
		expect(stopMock).toHaveBeenCalledTimes(1);
		expect(summary?.mode).toBe("realtime");
		expect(summary?.surface).toBe("bot");
		expect(summary?.transcript.some(l => l.text === "你好，我在听。")).toBe(true);
	});

	it("uses sendCustomMessage with triggerTurn: false for live streaming when available", async () => {
		const sent: Array<{ message: { customType: string; display: boolean }; options: { triggerTurn: boolean } }> = [];
		const liveSession = {
			agentSession: {
				async sendCustomMessage(
					message: { customType: string; display: boolean },
					options: { triggerTurn: boolean },
				) {
					sent.push({ message, options });
				},
			},
		};
		const service = new VoiceCallService({
			host: { get: id => (id === "s-live" ? (liveSession as never) : undefined) },
			broadcast: () => {},
			canUseRealtime: async () => false,
			createSummarizer: () => async () => '{"title":"Live summary","bullets":["Streamed card"]}',
		});
		const { call } = await service.startCall({
			sessionId: "s-live",
			mode: "turn",
			surface: "workbench",
			title: "MusePi",
		});
		await service.endCall({ sessionId: "s-live", callId: call.callId });
		expect(sent.map(entry => entry.message.customType)).toEqual([
			VOICE_CALL_EVENT_CUSTOM_TYPE,
			VOICE_CALL_EVENT_CUSTOM_TYPE,
			VOICE_CALL_SUMMARY_CUSTOM_TYPE,
		]);
		expect(sent.every(entry => entry.options.triggerTurn === false && entry.message.display === true)).toBe(true);
	});

	it("rejects unknown sessions", async () => {
		const { service } = createHarness();
		await expect(service.startCall({ sessionId: "missing" })).rejects.toThrow("Unknown session");
	});
});
