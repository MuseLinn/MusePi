import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { DisplayContext } from "@musepi/client-core/src/messages/display-context";
import type { ComposerAttachment } from "@musepi/client-ui-composer/src/composer/use-attachments";
import {
	clearWelcomeDraft,
	commitWelcomeLaunch,
	hasStagedWelcomeLaunch,
	readWelcomeDraft,
	resetWelcomeDraftStoreForTests,
	restoreWelcomeLaunch,
	stageWelcomeLaunch,
	subscribeWelcomeDraftRestore,
	WELCOME_DRAFT_ATTACHMENTS_KEY,
	WELCOME_DRAFT_META_KEY,
	WELCOME_DRAFT_TEXT_KEY,
	writeWelcomeDraft,
	writeWelcomeMeta,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";

const sampleChip: ComposerAttachment = {
	id: 101,
	kind: "image",
	dataUrl: "data:image/png;base64,iVBORw0KGgo=",
	mimeType: "image/png",
	name: "shot.png",
	size: 16,
};

const chatQuote: DisplayContext = {
	kind: "chat-quote",
	messageId: "m-1",
	quote: "需要保留的引用",
};

const fileQuote: DisplayContext = {
	kind: "file-quote",
	path: "src/app.tsx",
	comment: "这里也保留",
	image: { id: "img-1", name: "mark.png", mimeType: "image/png", width: 100, height: 80 },
} as DisplayContext;

afterEach(() => {
	resetWelcomeDraftStoreForTests();
	localStorage.clear();
});

describe("welcome-draft-store", () => {
	it("persists and restores welcome draft text and image chips across switches", () => {
		writeWelcomeDraft("草稿内容", [sampleChip]);
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBe("草稿内容");
		expect(localStorage.getItem(WELCOME_DRAFT_ATTACHMENTS_KEY)).not.toBeNull();
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).toBeNull();

		// Simulate fresh module hydration from localStorage.
		resetWelcomeDraftStoreForTests();
		const hydrated = readWelcomeDraft();
		expect(hydrated.text).toBe("草稿内容");
		expect(hydrated.attachments.length).toBe(1);
		expect(hydrated.attachments[0]?.name).toBe("shot.png");
		expect(hydrated.quotes).toEqual([]);
		expect(hydrated.armed).toEqual({ planArmed: false, goalArmed: false, guidedArmed: false });

		clearWelcomeDraft();
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBeNull();
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).toBeNull();
		expect(readWelcomeDraft().text).toBe("");
	});

	it("persists quotes and armed flags without clobbering text or attachments (and vice versa)", () => {
		writeWelcomeDraft("主文本", [sampleChip]);
		writeWelcomeMeta([chatQuote, fileQuote], { planArmed: true, goalArmed: true, guidedArmed: false });
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).not.toBeNull();

		// Updating draft text must preserve quotes and armed flags.
		writeWelcomeDraft("主文本已修改", [sampleChip]);
		resetWelcomeDraftStoreForTests();

		const hydrated = readWelcomeDraft();
		expect(hydrated.text).toBe("主文本已修改");
		expect(hydrated.attachments.length).toBe(1);
		expect(hydrated.quotes).toEqual([chatQuote, fileQuote]);
		expect(hydrated.armed).toEqual({ planArmed: true, goalArmed: true, guidedArmed: false });

		// Mutating returned nested image quote must not corrupt internal cache.
		if (hydrated.quotes[1]?.kind === "file-quote" && hydrated.quotes[1].image) {
			hydrated.quotes[1].image.name = "mutated.png";
		}
		expect(
			(readWelcomeDraft().quotes[1] as Extract<DisplayContext, { kind: "file-quote" }> | undefined)?.image?.name,
		).toBe("mark.png");

		// Clearing meta alone removes WELCOME_DRAFT_META_KEY without wiping text.
		writeWelcomeMeta([], { planArmed: false, goalArmed: false, guidedArmed: false });
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).toBeNull();
		expect(readWelcomeDraft().text).toBe("主文本已修改");
	});

	it("restores staged launch losslessly including quotes, armed modes, merged follow-up text, and notifies subscribers", () => {
		const seen: Array<{ text: string; chips: number; quotes: number; planArmed: boolean; goalArmed: boolean }> = [];
		const unsub = subscribeWelcomeDraftRestore(snap => {
			seen.push({
				text: snap.text,
				chips: snap.attachments.length,
				quotes: snap.quotes.length,
				planArmed: snap.armed.planArmed,
				goalArmed: snap.armed.goalArmed,
			});
		});

		expect(hasStagedWelcomeLaunch()).toBe(false);
		stageWelcomeLaunch({
			text: "第一句",
			attachments: [sampleChip],
			quotes: [chatQuote],
			armed: { planArmed: true, goalArmed: true, guidedArmed: false },
			pendingSessionId: "pending:1",
		});
		expect(hasStagedWelcomeLaunch()).toBe(true);

		const restored = restoreWelcomeLaunch("补充的第二句");
		expect(hasStagedWelcomeLaunch()).toBe(false);
		expect(restored?.text).toBe("第一句\n\n补充的第二句");
		expect(restored?.attachments.length).toBe(1);
		expect(restored?.quotes).toEqual([chatQuote]);
		expect(restored?.armed).toEqual({ planArmed: true, goalArmed: true, guidedArmed: false });
		expect(readWelcomeDraft().quotes).toEqual([chatQuote]);
		expect(readWelcomeDraft().armed).toEqual({ planArmed: true, goalArmed: true, guidedArmed: false });
		expect(seen).toEqual([{ text: "第一句\n\n补充的第二句", chips: 1, quotes: 1, planArmed: true, goalArmed: true }]);

		// Second restore after consuming returns null.
		expect(restoreWelcomeLaunch("ignored")).toBeNull();

		// Dedupe identical follow-up text.
		stageWelcomeLaunch({ text: "重复内容", attachments: [] });
		expect(restoreWelcomeLaunch("重复内容")?.text).toBe("重复内容");

		unsub();
	});

	it("clears staged launch on commit and removes meta key on clearWelcomeDraft", () => {
		writeWelcomeMeta([chatQuote], { planArmed: true, goalArmed: false, guidedArmed: true });
		clearWelcomeDraft();
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).toBeNull();
		expect(readWelcomeDraft().quotes).toEqual([]);
		expect(readWelcomeDraft().armed).toEqual({ planArmed: false, goalArmed: false, guidedArmed: false });

		stageWelcomeLaunch({
			text: "已发送",
			attachments: [sampleChip],
			quotes: [chatQuote],
			armed: { planArmed: true },
		});
		commitWelcomeLaunch();
		expect(hasStagedWelcomeLaunch()).toBe(false);
		expect(restoreWelcomeLaunch("新内容")).toBeNull();
	});

	it("respects musepi-gui-chat-draft=0 opt-out for localStorage persistence", () => {
		localStorage.setItem("musepi-gui-chat-draft", "0");
		writeWelcomeDraft("仅内存", [sampleChip]);
		writeWelcomeMeta([chatQuote], { planArmed: true, goalArmed: false, guidedArmed: false });
		expect(localStorage.getItem(WELCOME_DRAFT_TEXT_KEY)).toBeNull();
		expect(localStorage.getItem(WELCOME_DRAFT_META_KEY)).toBeNull();
		expect(readWelcomeDraft().text).toBe("仅内存");
		expect(readWelcomeDraft().quotes).toEqual([chatQuote]);
		resetWelcomeDraftStoreForTests();
		expect(readWelcomeDraft().text).toBe("");
		expect(readWelcomeDraft().quotes).toEqual([]);
	});
});
