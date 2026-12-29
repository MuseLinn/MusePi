import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { ComposerAttachment } from "@musepi/client-ui-composer/src/composer/use-attachments";
import {
	clearWelcomeDraft,
	commitWelcomeLaunch,
	readWelcomeDraft,
	resetWelcomeDraftStoreForTests,
	restoreWelcomeLaunch,
	stageWelcomeLaunch,
	subscribeWelcomeDraftRestore,
	WELCOME_DRAFT_ATTACHMENTS_KEY,
	WELCOME_DRAFT_TEXT_KEY,
	writeWelcomeDraft,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";

const sampleChip: ComposerAttachment = {
	id: 101,
	kind: "image",
	dataUrl: "data:image/png;base64,iVBORw0KGgo=",
	mimeType: "image/png",
	name: "shot.png",
	size: 16,
};

afterEach(() => {
	resetWelcomeDraftStoreForTests();
	localStorage.clear();
});

describe("welcome-draft-store", () => {
	it("persists and restores welcome draft text and image chips across switches", () => {
		writeWelcomeDraft("草稿内容", [sampleChip]);
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBe("草稿内容");
		expect(localStorage.getItem(WELCOME_DRAFT_ATTACHMENTS_KEY)).not.toBeNull();

		// Simulate fresh module hydration from localStorage.
		resetWelcomeDraftStoreForTests();
		const hydrated = readWelcomeDraft();
		expect(hydrated.text).toBe("草稿内容");
		expect(hydrated.attachments.length).toBe(1);
		expect(hydrated.attachments[0]?.name).toBe("shot.png");

		clearWelcomeDraft();
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBeNull();
		expect(readWelcomeDraft().text).toBe("");
	});

	it("restores staged launch losslessly, merges follow-up text, and notifies subscribers", () => {
		const seen: Array<{ text: string; chips: number }> = [];
		const unsub = subscribeWelcomeDraftRestore(snap => {
			seen.push({ text: snap.text, chips: snap.attachments.length });
		});

		stageWelcomeLaunch({ text: "第一句", attachments: [sampleChip], pendingSessionId: "pending:1" });
		const restored = restoreWelcomeLaunch("补充的第二句");
		expect(restored?.text).toBe("第一句\n\n补充的第二句");
		expect(restored?.attachments.length).toBe(1);
		expect(readWelcomeDraft().text).toBe("第一句\n\n补充的第二句");
		expect(seen).toEqual([{ text: "第一句\n\n补充的第二句", chips: 1 }]);

		// Second restore after consuming returns null.
		expect(restoreWelcomeLaunch("ignored")).toBeNull();

		// Dedupe identical follow-up text.
		stageWelcomeLaunch({ text: "重复内容", attachments: [] });
		expect(restoreWelcomeLaunch("重复内容")?.text).toBe("重复内容");

		unsub();
	});

	it("clears staged launch on commit so later rollback cannot resurrect sent prompt", () => {
		stageWelcomeLaunch({ text: "已发送", attachments: [sampleChip] });
		commitWelcomeLaunch();
		expect(restoreWelcomeLaunch("新内容")).toBeNull();
	});

	it("respects musepi-gui-chat-draft=0 opt-out for localStorage persistence", () => {
		localStorage.setItem("musepi-gui-chat-draft", "0");
		writeWelcomeDraft("仅内存", [sampleChip]);
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBeNull();
		expect(readWelcomeDraft().text).toBe("仅内存");
		resetWelcomeDraftStoreForTests();
		expect(readWelcomeDraft().text).toBe("");
	});
});
