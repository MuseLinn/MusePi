import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import type { VoiceCallStateSnapshot } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { VoiceCallPanel } from "./VoiceCallPanel";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});

function baseCall(overrides?: Partial<VoiceCallStateSnapshot>): VoiceCallStateSnapshot {
	return {
		callId: "call-1",
		sessionId: "sess-1",
		mode: "realtime",
		surface: "workbench",
		title: "MusePi",
		phase: "listening",
		muted: false,
		speakerMuted: false,
		startedAt: 1_700_000_000_000,
		inputLevel: 0.3,
		outputLevel: 0.5,
		lines: [
			{ id: "u1", role: "user", text: "帮我检查样式", timestamp: 1, final: true },
			{ id: "a1", role: "assistant", text: "正在查看胶囊描边和图标重量。", timestamp: 2, final: true },
		],
		...overrides,
	};
}

describe("VoiceCallPanel", () => {
	it("renders expanded live overlay with realtime badge, lines, delegation state, and controls", () => {
		const onToggleCollapse = mock(() => {});
		const onToggleMute = mock(() => {});
		const onToggleSpeakerMute = mock(() => {});
		const onEnd = mock(() => {});

		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		act(() =>
			root?.render(
				<VoiceCallPanel
					call={baseCall({ phase: "working", activeDelegationText: "正在运行单元测试…" })}
					collapsed={false}
					onToggleCollapse={onToggleCollapse}
					onToggleMute={onToggleMute}
					onToggleSpeakerMute={onToggleSpeakerMute}
					onEnd={onEnd}
				/>,
			),
		);

		expect(host.querySelector(".gui-vcall-title")?.textContent).toBe("MusePi");
		expect(host.querySelector(".gui-vcall-badge")).toBeTruthy();
		expect(host.querySelectorAll(".gui-vcall-line").length).toBe(2);
		expect(host.querySelector(".gui-vcall-delegation")?.textContent).toContain("正在运行单元测试");

		const buttons = host.querySelectorAll<HTMLButtonElement>(".gui-vcall-btn");
		act(() => buttons[0]?.click());
		act(() => buttons[1]?.click());
		act(() => buttons[2]?.click());
		act(() => host?.querySelector<HTMLButtonElement>(".gui-vcall-end")?.click());

		expect(onToggleMute).toHaveBeenCalledTimes(1);
		expect(onToggleSpeakerMute).toHaveBeenCalledTimes(1);
		expect(onToggleCollapse).toHaveBeenCalledTimes(1);
		expect(onEnd).toHaveBeenCalledTimes(1);
	});

	it("collapses transcript body cleanly when collapsed=true", () => {
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		act(() =>
			root?.render(
				<VoiceCallPanel
					call={baseCall({ mode: "turn", surface: "bot", title: "小紫" })}
					collapsed={true}
					onToggleCollapse={() => {}}
					onToggleMute={() => {}}
					onToggleSpeakerMute={() => {}}
					onEnd={() => {}}
				/>,
			),
		);
		expect(host.querySelector(".gui-vcall-panel--collapsed")).toBeTruthy();
		expect(host.querySelector(".gui-vcall-body-wrap.is-collapsed")).toBeTruthy();
		expect(host.querySelector(".gui-vcall-badge")).toBeNull();
	});
});
