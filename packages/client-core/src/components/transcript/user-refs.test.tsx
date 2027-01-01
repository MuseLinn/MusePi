import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { MessageDisplayContext } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setLocale, t } from "../../i18n/index.js";
import { textWithoutDisplayContext, withClientSurfaceContext } from "../../messages/display-context";
import { UserMsgContent } from "./transcript-content";

const initialLocale = (() => {
	try {
		return localStorage.getItem("omp.collab.locale") ?? "en-US";
	} catch {
		return "en-US";
	}
})();

afterAll(() => {
	setLocale(initialLocale);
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

function render(
	content: string,
	displayContext?: MessageDisplayContext,
	renderHost?: unknown,
	botChat = false,
): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() =>
		root?.render(
			<UserMsgContent
				content={content}
				plain
				collapse={false}
				displayContext={displayContext}
				botChat={botChat}
				host={renderHost as never}
			/>,
		),
	);
	return host;
}

function chipLabels(div: HTMLDivElement): string[] {
	return [...div.querySelectorAll(".tr-inline-ref")].map(node => node.textContent ?? "");
}

/** `图片 1` under zh-CN, `Image 1` under en-US — asserted through `t()` so the
 *  test states the contract (localized noun + ordinal) instead of one language. */
const imageChip = (ordinal: number): string => `${t("composer.refImage")} ${ordinal}`;

describe("user body attachment references", () => {
	it("draws a recorded wire reference as a chip and hides the pointer", () => {
		const div = render("看看 [Image #1] 这张", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		expect(chipLabels(div)).toEqual([imageChip(1)]);
		expect(div.textContent).toContain("看看");
		expect(div.textContent).not.toContain("[Image #1]");
	});

	it("still draws a conversation written with the older [图片 1] spelling", () => {
		// History predates the wire alignment with the TUI; the chip must survive.
		const div = render("看看 [图片 1] 这张", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		expect(chipLabels(div)).toEqual([imageChip(1)]);
		expect(div.textContent).not.toContain("[图片 1]");
	});

	it("draws a recorded file reference by the name it was sent with", () => {
		const div = render("见 [Attachment:app.ts]", {
			kind: "attachment-ref",
			attachmentKind: "file",
			name: "app.ts",
		});
		expect(chipLabels(div)).toEqual(["app.ts"]);
		expect(div.textContent).not.toContain("[Attachment:app.ts]");
	});

	it("leaves a bracket the records do not claim as plain text", () => {
		// The reader quoted someone else's `[Image #1]`; no record describes it,
		// so it stays exactly as they typed it.
		const div = render("他写了 [Image #1] 但这不是附件", {
			kind: "attachment-ref",
			attachmentKind: "file",
			name: "unrelated.ts",
		});
		expect(chipLabels(div)).toEqual([]);
		expect(div.textContent).toContain("[Image #1]");
	});

	it("paints the chip in the reader's language, not the stored pointer", () => {
		// The message keeps `[Image #1]`; only the chip copy is localized.
		setLocale("zh-CN");
		const zh = render("看看 [Image #1]", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		expect(chipLabels(zh)).toEqual(["图片 1"]);
		act(() => root?.unmount());
		host?.remove();
		root = null;
		host = null;

		setLocale("en-US");
		const en = render("看看 [Image #1]", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		expect(chipLabels(en)).toEqual(["Image 1"]);
	});

	it("falls back to reading pointers from text when no record exists", () => {
		// Conversation history written before references were recorded.
		const div = render("看看 [Image #2] 这张");
		expect(chipLabels(div)).toEqual([imageChip(2)]);
	});

	it("wraps the label so the chip can share the text baseline", () => {
		// The chip is inline-flex with icon + label boxes; a label span carrying
		// the ellipsis is what keeps the text baseline (a single
		// `overflow:hidden` box took its bottom edge as the baseline and sank
		// 4.6px below the line).
		const div = render("看看 [Image #1]", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		const chip = div.querySelector(".tr-inline-ref");
		expect(chip?.querySelector(".tr-inline-ref-label")?.textContent).toBe(imageChip(1));
	});

	it("hangs the received marker over the full body and opens the DM on click (#W213)", async () => {
		const opened: Array<[string, string]> = [];
		const div = render(
			"[Hagen]\nhello there",
			{ kind: "bot-message", fromBotId: "hagen", fromName: "Hagen" },
			{
				selfBotId: "marvin",
				openBotDm: async (selfId: string, peerId: string) => {
					opened.push([selfId, peerId]);
				},
				botFaceInfo: () => undefined,
			},
		);
		const marker = div.querySelector<HTMLElement>("[data-bot-marker-peer='hagen']");
		expect(marker).toBeTruthy();
		expect(marker?.textContent).toContain(t("tools.botReceivedPrefix"));
		expect(marker?.textContent).toContain("Hagen");
		// The body survives whole, header line included — the marker is
		// provenance hanging over the message, never a replacement for it.
		expect(div.textContent).toContain("hello there");
		expect(div.textContent).toContain("[Hagen]");
		const button = div.querySelector<HTMLButtonElement>(".tv-bot-marker--button");
		expect(button).toBeTruthy();
		await act(async () => button?.click());
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(opened).toEqual([["marvin", "hagen"]]);
	});

	it("renders ONLY the centered capsule in the bot lane, body only via the DM (#W220)", async () => {
		const opened: Array<[string, string]> = [];
		const div = render(
			"[Hagen]\nhello there",
			{ kind: "bot-message", fromBotId: "hagen", fromName: "Hagen" },
			{
				selfBotId: "marvin",
				openBotDm: async (selfId: string, peerId: string) => {
					opened.push([selfId, peerId]);
				},
				botFaceInfo: () => undefined,
			},
			true,
		);
		expect(div.querySelector("[data-bot-marker-peer='hagen']")).toBeTruthy();
		// The body is NOT in this timeline at all — neither prose nor the
		// [Sender] header line the model read.
		expect(div.textContent).not.toContain("hello there");
		expect(div.textContent).not.toContain("[Hagen]");
		const button = div.querySelector<HTMLButtonElement>(".tv-bot-marker--button");
		await act(async () => button?.click());
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(opened).toEqual([["marvin", "hagen"]]);
	});

	it("renders a subtle origin pill with brand icon for im-channel messages without a quote card", () => {
		const groupDiv = render("hello from feishu", {
			kind: "im-channel",
			channel: "feishu#2",
			chatType: "group",
			senderName: "Alice",
		});
		const groupOrigin = groupDiv.querySelector<HTMLElement>(".tr-im-origin");
		expect(groupOrigin).toBeTruthy();
		expect(groupOrigin?.getAttribute("data-channel")).toBe("feishu#2");
		expect(groupOrigin?.getAttribute("title")).toContain("Alice");
		expect(groupOrigin?.querySelector(".gui-channel-brand-ico--feishu.gui-channel-brand-ico--xs")).toBeTruthy();
		expect(groupOrigin?.textContent).toContain("Alice");
		expect(groupDiv.textContent).toContain("hello from feishu");
		expect(groupDiv.querySelector(".tr-quote-card")).toBeNull();

		const dmDiv = render("hello from wechat", {
			kind: "im-channel",
			channel: "wechat",
			chatType: "dm",
		});
		const dmOrigin = dmDiv.querySelector<HTMLElement>(".tr-im-origin");
		expect(dmOrigin).toBeTruthy();
		expect(dmOrigin?.querySelector(".gui-channel-brand-ico--wechat.gui-channel-brand-ico--xs")).toBeTruthy();
		expect(dmOrigin?.textContent).toContain(t("settings.imPlatformWechat"));
	});

	it("keeps client-surface provenance invisible on local bubbles and preserves explicit provenance", () => {
		const div = render("hello from desktop", {
			kind: "client-surface",
			surface: "desktop",
			platform: "Windows",
		});
		expect(div.querySelector(".tr-quote-card") === null).toBe(true);
		expect(div.querySelector(".tr-im-origin") === null).toBe(true);
		expect(div.textContent).toContain("hello from desktop");
		expect(
			textWithoutDisplayContext("hello from desktop", {
				kind: "client-surface",
				surface: "desktop",
				platform: "Windows",
			}),
		).toBe("hello from desktop");

		// Explicit im-channel and voice provenance are never overridden.
		const imCtx: MessageDisplayContext = { kind: "im-channel", channel: "wechat", peerId: "wx_1" };
		expect(withClientSurfaceContext(imCtx, { kind: "client-surface", surface: "desktop" })).toBe(imCtx);
		const voiceCtx: MessageDisplayContext = { kind: "client-surface", surface: "voice" };
		expect(withClientSurfaceContext(voiceCtx, { kind: "client-surface", surface: "desktop" })).toBe(voiceCtx);

		// Composes cleanly alongside a chat-quote context.
		const quoteCtx: MessageDisplayContext = { kind: "chat-quote", quote: "prior line" };
		expect(
			withClientSurfaceContext(quoteCtx, { kind: "client-surface", surface: "desktop", platform: "Windows" }),
		).toEqual([quoteCtx, { kind: "client-surface", surface: "desktop", platform: "Windows" }]);
	});

	it("draws no marker for an ordinary user message (#W213 workbench parity)", () => {
		const div = render("just a normal message from the person");
		expect(div.querySelector("[data-bot-marker]") === null).toBe(true);
		expect(div.textContent).toContain("just a normal message");
	});

	it("keeps the reference off the card row", () => {
		// A reference is not a quote card: the body owns it.
		const div = render("看看 [Image #1]", {
			kind: "attachment-ref",
			attachmentKind: "image",
			ordinal: 1,
			name: "shot.png",
		});
		expect(div.querySelector(".tr-display-context") === null).toBe(true);
	});
});

describe("user body path/url chips (#W375)", () => {
	it("chipifies an explicit prose path and dispatches open-file with its line", async () => {
		const div = render("报告在 src/main.ts:120-130 看一下");
		const chip = div.querySelector<HTMLButtonElement>(".tr-inline-ref--path");
		expect(chip?.textContent).toContain("main.ts:120");
		const seen: unknown[] = [];
		const onEvent = (ev: Event): void => {
			seen.push((ev as CustomEvent).detail);
		};
		window.addEventListener("musepi-open-file", onEvent);
		try {
			await act(async () => chip?.click());
		} finally {
			window.removeEventListener("musepi-open-file", onEvent);
		}
		expect(seen).toEqual([{ path: "src/main.ts", line: 120 }]);
	});

	it("chipifies @path user refs but leaves bare filenames as text", () => {
		const div = render("看看 @src/app.ts 和 fill_zones.py");
		const labels = [...div.querySelectorAll(".tr-inline-ref--path")].map(n => n.textContent ?? "");
		expect(labels).toEqual(["app.ts"]);
		expect(div.textContent).toContain("fill_zones.py");
	});

	it("links bare urls in user text through the managed-browser event", async () => {
		const div = render("docs: https://example.com/a/b?x=1 end");
		const anchor = div.querySelector<HTMLAnchorElement>("a[href]");
		expect(anchor?.getAttribute("href")).toBe("https://example.com/a/b?x=1");
		const seen: unknown[] = [];
		const onEvent = (ev: Event): void => {
			seen.push((ev as CustomEvent).detail);
		};
		window.addEventListener("musepi-open-url", onEvent);
		try {
			await act(async () => anchor?.click());
		} finally {
			window.removeEventListener("musepi-open-url", onEvent);
		}
		expect(seen).toEqual([{ url: "https://example.com/a/b?x=1" }]);
	});

	it("opens the matching image in the preview gallery when clicking an inline image chip", async () => {
		const opened: { index: number; count: number; srcs: string[] }[] = [];
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		act(() =>
			root?.render(
				<UserMsgContent
					content={[
						{ type: "text", text: "对比 [Image #1] 和 [Image #2]" },
						{ type: "image", mimeType: "image/png", data: "AAAA" },
						{ type: "image", mimeType: "image/png", data: "BBBB" },
					]}
					plain
					collapse={false}
					displayContext={[
						{ kind: "attachment-ref", attachmentKind: "image", ordinal: 1, name: "one.png" },
						{ kind: "attachment-ref", attachmentKind: "image", ordinal: 2, name: "two.png" },
					]}
					onPreviewImage={(list, index) => {
						opened.push({ index, count: list.length, srcs: list.map(item => item.src) });
					}}
				/>,
			),
		);
		const chips = [...host.querySelectorAll<HTMLButtonElement>("button.tr-inline-ref--image")];
		expect(chips).toHaveLength(2);
		await act(async () => chips[1]?.click());
		expect(opened).toEqual([
			{
				index: 1,
				count: 2,
				srcs: ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"],
			},
		]);
	});
});
