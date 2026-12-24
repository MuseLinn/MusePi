import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	formatCallDuration,
	VoiceCallEventDivider,
	VoiceCallSummaryCard,
} from "../src/components/transcript/VoiceCallCard";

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

function render(node: React.ReactNode): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

describe("VoiceCallCard", () => {
	it("formats durations cleanly", () => {
		expect(formatCallDuration(42)).toBe("42s");
		expect(formatCallDuration(541)).toBe("9m 01s");
	});

	it("renders started and stopped lifecycle dividers", () => {
		const div = render(
			<>
				<VoiceCallEventDivider
					details={{
						callId: "c1",
						event: "started",
						timestamp: new Date(2026, 11, 24, 19, 8).getTime(),
						mode: "realtime",
						surface: "workbench",
					}}
				/>
				<VoiceCallEventDivider
					details={{
						callId: "c1",
						event: "ended",
						timestamp: new Date(2026, 11, 24, 19, 17).getTime(),
						durationSeconds: 541,
						mode: "realtime",
						surface: "workbench",
					}}
				/>
			</>,
		);
		const dividers = div.querySelectorAll(".tr-vcall-divider");
		expect(dividers.length).toBe(2);
		expect(dividers[0]?.textContent).toContain("19:08");
		expect(dividers[1]?.textContent).toContain("9m 01s");
	});

	it("renders summary card, toggles transcript drawer, and reports rating", () => {
		const onRate = mock(() => {});
		const div = render(
			<VoiceCallSummaryCard
				details={{
					callId: "c1",
					startedAt: new Date(2026, 11, 24, 19, 8).getTime(),
					endedAt: new Date(2026, 11, 24, 19, 17).getTime(),
					durationSeconds: 541,
					mode: "realtime",
					surface: "bot",
					title: "Refined file capsule badges and voice overlay",
					bullets: ["Replaced solid boxes with balanced icons", "Added floating call transcript panel"],
					transcript: [
						{ id: "u1", role: "user", text: "统一一下胶囊样式", timestamp: 1, final: true },
						{ id: "a1", role: "assistant", text: "已处理并完成测试。", timestamp: 2, final: true },
					],
				}}
				onRate={onRate}
			/>,
		);

		expect(div.querySelector(".tr-vcall-card-headline")?.textContent).toBe(
			"Refined file capsule badges and voice overlay",
		);
		expect(div.querySelectorAll(".tr-vcall-card-bullets li").length).toBe(2);

		const toggle = div.querySelector<HTMLButtonElement>(".tr-vcall-card-toggle");
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		act(() => toggle?.click());
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		expect(div.querySelector(".tr-vcall-card-drawer.is-open")).toBeTruthy();
		expect(div.querySelectorAll(".tr-vcall-tline").length).toBe(2);

		const rateButtons = div.querySelectorAll<HTMLButtonElement>(".tr-vcall-rate-btn");
		act(() => rateButtons[0]?.click());
		expect(onRate).toHaveBeenCalledWith("c1", "up");
		act(() => rateButtons[0]?.click());
		expect(onRate).toHaveBeenCalledWith("c1", null);
	});
});
