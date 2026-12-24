import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SendOrStopButton } from "./action-buttons";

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

describe("SendOrStopButton shared voice/send slot", () => {
	it("shows enabled voice button when empty and voice handler is supplied", () => {
		const onToggleVoiceMode = mock(() => {});
		const onPress = mock(() => {});
		const div = render(
			<SendOrStopButton
				canSend={false}
				busy={false}
				working={false}
				hasContent={false}
				onToggleVoiceMode={onToggleVoiceMode}
				onPress={onPress}
				onStop={() => {}}
			/>,
		);
		const btn = div.querySelector<HTMLButtonElement>("button.gui-composer-send--voice");
		expect(btn).toBeTruthy();
		expect(btn?.disabled).toBe(false);
		expect(btn?.getAttribute("aria-pressed")).toBe("false");
		act(() => btn?.click());
		expect(onToggleVoiceMode).toHaveBeenCalledTimes(1);
		expect(onPress).toHaveBeenCalledTimes(0);
	});

	it("marks the voice slot active when voiceMode is on and draft is empty", () => {
		const div = render(
			<SendOrStopButton
				canSend={false}
				busy={false}
				working={false}
				hasContent={false}
				voiceMode={true}
				onToggleVoiceMode={() => {}}
				onPress={() => {}}
				onStop={() => {}}
			/>,
		);
		const btn = div.querySelector<HTMLButtonElement>("button.gui-composer-send--voice-on");
		expect(btn).toBeTruthy();
		expect(btn?.getAttribute("aria-pressed")).toBe("true");
		expect(btn?.dataset.voiceMode).toBe("on");
	});

	it("switches to the send button when draft has content", () => {
		const onToggleVoiceMode = mock(() => {});
		const onPress = mock(() => {});
		const div = render(
			<SendOrStopButton
				canSend={true}
				busy={false}
				working={false}
				hasContent={true}
				onToggleVoiceMode={onToggleVoiceMode}
				onPress={onPress}
				onStop={() => {}}
			/>,
		);
		expect(div.querySelector("button.gui-composer-send--voice")).toBeNull();
		const btn = div.querySelector<HTMLButtonElement>("button.gui-composer-send");
		expect(btn).toBeTruthy();
		expect(btn?.disabled).toBe(false);
		act(() => btn?.click());
		expect(onPress).toHaveBeenCalledTimes(1);
		expect(onToggleVoiceMode).toHaveBeenCalledTimes(0);
	});

	it("keeps queue and working/stop pill while agent is working", () => {
		const onQueue = mock(() => {});
		const onStop = mock(() => {});
		const div = render(
			<SendOrStopButton
				canSend={true}
				busy={false}
				working={true}
				hasContent={true}
				onToggleVoiceMode={() => {}}
				onPress={() => {}}
				onQueue={onQueue}
				onStop={onStop}
			/>,
		);
		expect(div.querySelector("button.gui-composer-queue")).toBeTruthy();
		expect(div.querySelector("button.gui-composer-send--working")).toBeTruthy();
		expect(div.querySelector("button.gui-composer-send--voice")).toBeNull();
	});

	it("renders disabled send button when empty and no voice handler exists", () => {
		const div = render(
			<SendOrStopButton
				canSend={false}
				busy={false}
				working={false}
				hasContent={false}
				onPress={() => {}}
				onStop={() => {}}
			/>,
		);
		const btn = div.querySelector<HTMLButtonElement>("button.gui-composer-send");
		expect(btn).toBeTruthy();
		expect(btn?.classList.contains("gui-composer-send--voice")).toBe(false);
		expect(btn?.disabled).toBe(true);
	});
});
