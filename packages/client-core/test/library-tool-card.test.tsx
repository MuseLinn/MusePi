import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ComponentType, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { openLibraryFromChat } from "../src/components/transcript/canvas-jump";
import { isArtifactTool } from "../src/components/transcript/tool-media";
import { ToolCard } from "../src/components/transcript/ToolCard";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n/index.js";
import { TOOL_RENDER_CARD_LABELS, TOOL_RENDER_CARD_TOOLS } from "../src/tool-render/card-tools";
import { resolveToolRenderer, toolCallTitle } from "../src/tool-render/registry";
import { libraryRenderer } from "../src/tool-render/tools/library";
import { ToolView } from "../src/tool-render/ToolView";
import type { ToolRenderProps, ToolResultLike } from "../src/tool-render/types";

const INITIAL_LOCALE = getLocaleSnapshot();
let root: Root | null = null;
let host: HTMLDivElement | null = null;

const APP_ID = "la_0123456789abcdef";
const APP_ID_2 = "la_fedcba9876543210";

function app(overrides: Record<string, unknown> = {}) {
	return {
		id: APP_ID,
		name: "晨间简报",
		description: "把昨天的进展整理成一页",
		rev: 0,
		revisions: [],
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		...overrides,
	};
}

function details(detailsBody: unknown): ToolResultLike {
	return { content: [], details: detailsBody };
}

function props(args: Record<string, unknown>, result?: ToolResultLike): ToolRenderProps {
	return { name: "library", args, ...(result ? { result } : {}) };
}

function render(node: ReactNode): HTMLDivElement {
	if (root) act(() => root!.unmount());
	host?.remove();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root!.render(node));
	return host;
}

const Body = libraryRenderer.Body as ComponentType<ToolRenderProps>;
const Summary = libraryRenderer.Summary as ComponentType<ToolRenderProps>;

/** Text a sighted user can read: skips aria-hidden decoration/icons. */
function shownText(element: HTMLElement): string {
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	const parts: string[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = node.parentElement;
		if (!parent || parent.closest("[hidden], [aria-hidden='true'], style, script")) continue;
		const text = node.nodeValue?.trim();
		if (text) parts.push(text);
	}
	return parts.join(" ");
}

function listenerCalls(run: () => void): Array<{ type: string; id: string }> {
	const seen: Array<{ type: string; id: string }> = [];
	const listener = (event: Event): void => {
		const detail = (event as CustomEvent<{ id?: unknown }>).detail;
		seen.push({ type: event.type, id: typeof detail?.id === "string" ? detail.id : "" });
	};
	window.addEventListener("musepi-open-library", listener);
	try {
		act(run);
	} finally {
		window.removeEventListener("musepi-open-library", listener);
	}
	return seen;
}

function assertNoNestedButtons(scope: HTMLElement): void {
	expect(scope.querySelectorAll("button button").length).toBe(0);
	for (const button of scope.querySelectorAll<HTMLButtonElement>("button")) {
		expect(button.parentElement?.closest("button")).toBeNull();
	}
}

beforeEach(() => {
	setLocale("zh-CN");
});

afterEach(() => {
	if (root) act(() => root!.unmount());
	host?.remove();
	root = null;
	host = null;
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale(INITIAL_LOCALE);
	void GlobalRegistrator.unregister();
});

describe("library tool renderer registration", () => {
	it("registers the card, its inventory entry and localized tool title", () => {
		expect(TOOL_RENDER_CARD_TOOLS).toContain("library");
		// The card is the deliverable: it stays open and out of the process fold.
		expect(isArtifactTool("library")).toBe(true);
		expect(TOOL_RENDER_CARD_LABELS.library).toBe("tools.toolLibrary");
		expect(resolveToolRenderer("library")).toBe(libraryRenderer);
		expect(toolCallTitle("library", libraryRenderer)).toBe("资料库");
		setLocale("en-US");
		expect(toolCallTitle("library", libraryRenderer)).toBe("Library");
		setLocale("zh-CN");
	});
});

describe("library tool summary", () => {
	it("names the action and the app or item count, in both locales", () => {
		const save = render(
			createElement(Summary, props({ action: "save" }, details({ action: "save", app: app({ name: "周报助手" }) }))),
		);
		expect(shownText(save)).toBe("保存应用 · 周报助手");

		const list = render(
			createElement(
				Summary,
				props(
					{ action: "list" },
					details({ action: "list", counts: { all: 5 }, items: [{ id: "a", title: "A" }] }),
				),
			),
		);
		expect(shownText(list)).toBe(`${t("tools.libraryActionList")} · ${t("tools.libraryItemsTotal", { count: "5" })}`);

		const remove = render(
			createElement(Summary, props({ action: "remove", name: "旧日报" }, details({ action: "remove" }))),
		);
		expect(shownText(remove)).toBe("移除应用 · 旧日报");

		setLocale("en-US");
		const english = render(
			createElement(Summary, props({ action: "list" }, details({ action: "list", counts: { all: 3 }, items: [] }))),
		);
		expect(shownText(english)).toBe("Viewed library · 3 items");
		setLocale("zh-CN");
	});
});

describe("library app snapshot card", () => {
	it("save shows the app card, latest version pill, status and opens the app", () => {
		const host = render(createElement(Body, props({ action: "save" }, details({ action: "save", app: app() }))));
		const text = shownText(host);
		expect(text).toContain("晨间简报");
		expect(text).toContain("最新 · 版本 1");
		expect(text).toContain("新应用已保存");
		expect(text).toContain("把昨天的进展整理成一页");
		expect(text).toContain("打开应用");
		expect(host.querySelector("[data-library-app='save']") === null).toBe(false);
		expect(host.querySelector("[data-library-version='latest']") === null).toBe(false);
		expect(host.querySelector("[data-library-version='pinned']")).toBeNull();

		const button = host.querySelector<HTMLButtonElement>("[data-library-open-app]");
		expect(button === null).toBe(false);
		expect(button?.getAttribute("data-library-open-app")).toBe(APP_ID);
		expect(listenerCalls(() => button!.click())).toEqual([{ type: "musepi-open-library", id: `app:${APP_ID}` }]);
		assertNoNestedButtons(host);
	});

	it("update distinguishes the latest version from a pinned version", () => {
		const latest = render(
			createElement(Body, props({ action: "update" }, details({ action: "update", app: app({ rev: 2 }) }))),
		);
		expect(shownText(latest)).toContain("最新 · 版本 3");
		expect(shownText(latest)).toContain("已保存为新版本");
		expect(latest.querySelector("[data-library-version='latest']") === null).toBe(false);

		const pinned = render(
			createElement(
				Body,
				props(
					{ action: "update" },
					details({ action: "update", app: app({ id: APP_ID_2, rev: 4, pinnedRev: 1 }) }),
				),
			),
		);
		expect(shownText(pinned)).toContain("固定 · 版本 2");
		expect(shownText(pinned)).toContain("已保存为新版本");
		expect(pinned.querySelector("[data-library-version='pinned']") === null).toBe(false);
		expect(listenerCalls(() => pinned.querySelector<HTMLButtonElement>("[data-library-open-app]")!.click())).toEqual([
			{ type: "musepi-open-library", id: `app:${APP_ID_2}` },
		]);
	});

	it("rename shows the new name, status and pinned capsule", () => {
		const host = render(
			createElement(
				Body,
				props(
					{ action: "rename" },
					details({ action: "rename", app: app({ name: "新名字", rev: 1, pinnedRev: 1 }) }),
				),
			),
		);
		const text = shownText(host);
		expect(text).toContain("新名字");
		expect(text).toContain("固定 · 版本 2");
		expect(text).toContain("已重命名");
		expect(text).toContain("打开应用");
		assertNoNestedButtons(host);
	});

	it("pin shows the pinned phrase, or the following-latest phrase when unpinned", () => {
		const pinned = render(
			createElement(Body, props({ action: "pin" }, details({ action: "pin", app: app({ rev: 2, pinnedRev: 2 }) }))),
		);
		expect(shownText(pinned)).toContain("固定 · 版本 3");
		expect(shownText(pinned)).toContain("已固定此版本");

		const unpinned = render(
			createElement(Body, props({ action: "pin" }, details({ action: "pin", app: app({ rev: 2 }) }))),
		);
		expect(shownText(unpinned)).toContain("最新 · 版本 3");
		expect(shownText(unpinned)).toContain("已跟随最新版本");
	});
});

describe("library list and removed states", () => {
	const items = Array.from({ length: 10 }, (_, index) => ({
		id: index === 0 ? `app:${APP_ID}` : `item-${index}`,
		kind: index === 0 ? "app" : index === 1 ? "board" : index === 2 ? "artifact" : "file",
		category: index === 0 ? "app" : index === 1 ? "board" : index === 2 ? "artifact" : "file",
		title: `条目 ${index + 1}`,
		owner:
			index === 0
				? { kind: "bot", id: "xiaoyan", name: "小研" }
				: index === 1
					? { kind: "workspace", path: "/repo", name: "项目工作区" }
					: { kind: "global" },
	}));

	it("lists at most 8 rows with category/source badges and opens the clicked item", () => {
		const host = render(
			createElement(
				Body,
				props(
					{ action: "list" },
					details({
						action: "list",
						counts: {
							all: 12,
							app: 4,
							board: 2,
							artifact: 1,
							doc: 1,
							image: 0,
							video: 0,
							audio: 0,
							file: 2,
							skill: 2,
						},
						items,
					}),
				),
			),
		);
		const rows = [...host.querySelectorAll<HTMLButtonElement>(".tv-library-item")];
		expect(rows).toHaveLength(8);
		expect(rows.map(row => row.dataset.libraryItem)).toEqual(items.slice(0, 8).map(item => item.id));
		const first = shownText(rows[0]!);
		expect(first).toContain("条目 1");
		expect(first).toContain("应用");
		expect(first).toContain("小研");
		const second = shownText(rows[1]!);
		expect(second).toContain("条目 2");
		expect(second).toContain("看板");
		expect(second).toContain("项目工作区");
		const third = shownText(rows[2]!);
		expect(third).toContain("产物");
		expect(third).toContain("全局");
		expect(shownText(host)).toContain("共 12 项");
		assertNoNestedButtons(host);

		expect(listenerCalls(() => rows[1]!.click())).toEqual([{ type: "musepi-open-library", id: items[1]!.id }]);
	});

	it("uses the item count when counts are absent, and shows the empty state", () => {
		const counted = render(
			createElement(Body, props({ action: "list" }, details({ action: "list", items: items.slice(0, 2) }))),
		);
		expect(shownText(counted)).toContain("共 2 项");
		expect(counted.querySelectorAll(".tv-library-item")).toHaveLength(2);

		const empty = render(createElement(Body, props({ action: "list" }, details({ action: "list", items: [] }))));
		expect(shownText(empty)).toContain("资料库里还没有内容");
		expect(empty.querySelectorAll(".tv-library-item")).toHaveLength(0);
		expect(empty.querySelector(".tv-library-empty") === null).toBe(false);
	});

	it("shows details.error and does not pretend the list succeeded", () => {
		const host = render(
			createElement(
				Body,
				props({ action: "list" }, details({ action: "list", items: [], error: "scan failed: permission denied" })),
			),
		);
		const alert = host.querySelector<HTMLElement>("[role='alert']");
		expect(alert === null).toBe(false);
		expect(shownText(alert!)).toContain("资料库调用失败：scan failed: permission denied");
		expect(host.querySelector(".tv-library-empty")).toBeNull();
	});

	it("remove names the removed app from args or details", () => {
		const fromArgs = render(
			createElement(Body, props({ action: "remove", name: "旧日报" }, details({ action: "remove" }))),
		);
		expect(shownText(fromArgs)).toContain("已移除应用 旧日报");

		const fromDetails = render(
			createElement(
				Body,
				props({ action: "remove" }, details({ action: "remove", app: { id: APP_ID, name: "详情里的应用" } })),
			),
		);
		expect(shownText(fromDetails)).toContain("已移除应用 详情里的应用");

		const unnamed = render(createElement(Body, props({ action: "remove" }, details({ action: "remove" }))));
		expect(shownText(unnamed)).toContain("已从资料库移除应用");
	});
});

describe("library card is a complete deliverable card (W487)", () => {
	const PREVIEW_HTML = "<!doctype html><html><body><h1>Morning brief</h1></body></html>";

	it("renders a complete card with no fold chrome (ToolView + ToolCard, any taskCardStyle)", () => {
		const result = details({
			action: "save",
			created: true,
			app: app(),
			preview: { renderer: "html", content: PREVIEW_HTML, rev: 0, artifactKind: "page" },
		});
		const direct = render(
			createElement(ToolView, { name: "library", defaultOpen: true, args: { action: "save" }, result }),
		);
		expect(direct.querySelector(".tv-card--library") === null).toBe(false);
		expect(direct.querySelector(".tv-head") === null).toBe(true);
		expect(direct.querySelector(".tv-body") === null).toBe(true);
		expect(direct.querySelector(".tv-chev") === null).toBe(true);
		expect(direct.querySelector("[aria-expanded]") === null).toBe(true);
		expect(direct.querySelector("[data-library-app='save']") === null).toBe(false);

		const viaToolCard = render(
			createElement(ToolCard, {
				toolCallId: "lib-save",
				name: "library",
				args: { action: "save" },
				result: result as never,
			}),
		);
		expect(viaToolCard.querySelector(".tv-card--library") === null).toBe(false);
		expect(viaToolCard.querySelector(".tv-head") === null).toBe(true);
		expect(viaToolCard.querySelector(".tv-body") === null).toBe(true);
		// Even the legacy "classic" task card style cannot fold the static card.
		const classic = render(
			createElement(ToolCard, {
				toolCallId: "lib-save-classic",
				name: "library",
				taskCardStyle: "classic",
				args: { action: "save" },
				result: result as never,
			}),
		);
		expect(classic.querySelector(".tv-card--library") === null).toBe(false);
		expect(classic.querySelector(".tv-head") === null).toBe(true);
	});

	it("previews a real page through the shared sandboxed AppDocumentView", () => {
		const host = render(
			createElement(
				Body,
				props(
					{ action: "save" },
					details({
						action: "save",
						created: true,
						app: app(),
						preview: { renderer: "html", content: PREVIEW_HTML, rev: 0, artifactKind: "page" },
					}),
				),
			),
		);
		const preview = host.querySelector<HTMLElement>("[data-library-preview='html']");
		expect(preview === null).toBe(false);
		expect(preview?.getAttribute("aria-hidden")).toBe("true");
		expect(preview?.hasAttribute("inert")).toBe(true);
		const iframe = preview?.querySelector<HTMLIFrameElement>("iframe.gui-app-doc-frame");
		expect(iframe === null || iframe === undefined).toBe(false);
		expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
		expect(iframe?.getAttribute("srcdoc")).toBe(PREVIEW_HTML);
		expect(iframe?.getAttribute("title")).toBe("晨间简报");
		expect(host.querySelector(".tv-library-cover") === null).toBe(true);
		// Preview cards keep the real meta + primary action.
		expect(shownText(host)).toContain("最新 · 版本 1");
		expect(shownText(host)).toContain("打开应用");
	});

	it("falls back to an icon cover whenever no valid visual preview is attached", () => {
		const coverCases = [
			details({ action: "save", app: app() }),
			details({ action: "save", app: app(), preview: { renderer: "react-component", content: "<div/>" } }),
			details({ action: "save", app: app(), preview: { renderer: "html", content: "   " } }),
			details({ action: "save", app: app(), preview: { renderer: "html", content: "x".repeat(90_000) } }),
		];
		for (const result of coverCases) {
			const host = render(createElement(Body, props({ action: "save" }, result)));
			expect(host.querySelector(".tv-library-cover") === null).toBe(false);
			expect(host.querySelector("[data-library-preview]") === null).toBe(true);
			expect(host.querySelector("iframe") === null).toBe(true);
			expect(shownText(host)).toContain("打开应用");
		}
	});

	it("renders a markdown preview through the same shared viewer", () => {
		const host = render(
			createElement(
				Body,
				props(
					{ action: "update" },
					details({
						action: "update",
						app: app({ rev: 1 }),
						preview: { renderer: "markdown", content: "# 标题\n\n正文", rev: 1, artifactKind: "page" },
					}),
				),
			),
		);
		const preview = host.querySelector<HTMLElement>("[data-library-preview='markdown']");
		expect(preview === null).toBe(false);
		expect(preview?.querySelector(".gui-app-doc--markdown") === null).toBe(false);
		expect(preview?.querySelector("iframe") === null).toBe(true);
	});
});

describe("tool card design-language CSS contract (W487)", () => {
	const css = readFileSync(join(import.meta.dir, "../src/tool-render/tool-render.css"), "utf8");
	function block(selector: string): string {
		const head = `${selector} {`;
		const i = css.indexOf(head);
		if (i < 0) return "";
		const start = css.indexOf("{", i);
		let depth = 0;
		for (let k = start; k < css.length; k++) {
			if (css[k] === "{") depth++;
			else if (css[k] === "}") {
				depth--;
				if (depth === 0) return css.slice(start + 1, k);
			}
		}
		return "";
	}

	it("generic process rows are borderless non-mono 12px+ rows with 28px heads and 13px names", () => {
		const tokens = block(".tv-card,\n.tv-swarm-card,\n.tv-scope");
		expect(tokens).toContain("font-family: var(--tv-font)");
		expect(tokens).not.toContain("font-family: var(--tv-mono)");
		expect(tokens).toMatch(/font-size:\s*13px/);
		const card = block(".tv-card");
		expect(card).toContain("border: 0");
		expect(card).toContain("border-radius: var(--radius-lg)");
		expect(card).toContain("background: transparent");
		const head = block(".tv-head");
		expect(head).toMatch(/min-height:\s*28px/);
		const name = block(".tv-name");
		expect(name).toMatch(/font-size:\s*13px/);
		const sum = block(".tv-sum");
		expect(sum).toMatch(/font-size:\s*13px/);
		const meta = block(".tv-meta");
		expect(meta).toContain("border-radius: var(--radius-full)");
	});

	it("the generic body hangs from a 2px left rail and has no horizontal border-top", () => {
		const body = block(".tv-body");
		expect(body).not.toMatch(/border-top\s*:/);
		expect(body).toMatch(/padding:\s*4px 10px 10px 23px/);
		// Fold animation contract: height is driven by the --h custom property
		// through the shared height/padding transition.
		expect(body).toMatch(/height:\s*var\(--h, 0px\)/);
		expect(body).toMatch(/transition:[\s\S]*height 220ms/);
		const closed = block(".tv-body--closed");
		expect(closed).not.toMatch(/border-top/);
		const rail = block(".tv-body::before");
		expect(rail).toMatch(/width:\s*2px/);
		expect(rail).toContain("background:");
		const stream = block(".tv-card > .tr-stream");
		expect(stream).not.toMatch(/border-top\s*:/);
		expect(stream).toMatch(/border-radius:\s*var\(--radius-lg\)/);
		const transcriptCss = readFileSync(join(import.meta.dir, "../src/components/transcript/transcript.css"), "utf8");
		expect(transcriptCss).not.toMatch(/\.tr-stream\s*\{[^}]*border-top/);
	});

	it("the library card is a 16px complete card with a 16:10 bounded preview", () => {
		const card = block(".tv-card--library");
		expect(card).toContain("border-radius: var(--radius-2xl)");
		const preview = block(".tv-library-preview");
		expect(preview).toMatch(/aspect-ratio:\s*16 \/ 10/);
		expect(preview).toMatch(/max-height:\s*220px/);
		expect(preview).toContain("pointer-events: none");
		const name = block(".tv-library-app-name");
		expect(name).toMatch(/font-size:\s*15px/);
		expect(block(".tv-library-app-desc")).toMatch(/font-size:\s*13px/);
		expect(block(".tv-library-open")).toMatch(/font-size:\s*13px/);
		expect(block(".tv-library-cover")).toContain("height: 132px");
	});
});

describe("library renderer fallback and locale", () => {
	it("degrades to a short summary when details are missing or the action is unknown", () => {
		const missing = render(createElement(Body, props({ action: "save", name: "草稿" })));
		expect(shownText(missing)).toBe("保存应用 · 草稿");
		expect(missing.querySelector(".tv-library-app")).toBeNull();

		const nonRecord = render(
			createElement(Body, props({ action: "save" }, { content: [], details: ["not", "a", "record"] })),
		);
		expect(shownText(nonRecord)).toBe("保存应用");

		const unknown = render(createElement(Body, props({ action: "mystery" }, details({ action: "mystery" }))));
		expect(shownText(unknown)).toBe("资料库");

		const saveWithoutApp = render(
			createElement(Body, props({ action: "save" }, details({ action: "save", error: "bad name" }))),
		);
		expect(shownText(saveWithoutApp.querySelector("[role='alert']")!)).toContain("资料库调用失败：bad name");
		expect(saveWithoutApp.querySelector(".tv-library-app")).toBeNull();
	});

	it("renders English copy and dispatches the same open event", () => {
		setLocale("en-US");
		const host = render(
			createElement(
				Body,
				props({ action: "update" }, details({ action: "update", app: app({ rev: 1, pinnedRev: 0 }) })),
			),
		);
		const text = shownText(host);
		expect(text).toContain("Pinned · version 1");
		expect(text).toContain("Saved as a new version");
		expect(text).toContain("Open app");
		expect(listenerCalls(() => host.querySelector<HTMLButtonElement>("[data-library-open-app]")!.click())).toEqual([
			{ type: "musepi-open-library", id: `app:${APP_ID}` },
		]);

		const empty = render(createElement(Body, props({ action: "list" }, details({ action: "list", items: [] }))));
		expect(shownText(empty)).toContain("Nothing in the library yet");

		const failed = render(
			createElement(Body, props({ action: "remove" }, details({ action: "remove", error: "not found" }))),
		);
		expect(shownText(failed)).toContain("Library request failed: not found");

		const removed = render(
			createElement(Body, props({ action: "remove", name: "Old app" }, details({ action: "remove" }))),
		);
		expect(shownText(removed)).toContain("Removed app Old app");

		const list = render(
			createElement(
				Body,
				props(
					{ action: "list" },
					details({
						action: "list",
						counts: { all: 3 },
						items: [{ id: "i1", title: "Fresh item", category: "app", owner: { kind: "workspace" } }],
					}),
				),
			),
		);
		expect(shownText(list)).toContain("3 items");
		expect(shownText(list)).toContain("Fresh item");
		expect(shownText(list)).toContain("App");
		expect(shownText(list)).toContain("Workspace");
	});

	it("openLibraryFromChat dispatches a window-level event with the exact id", () => {
		const received: string[] = [];
		const listener = (event: Event): void => {
			received.push((event as CustomEvent<{ id: string }>).detail.id);
		};
		window.addEventListener("musepi-open-library", listener);
		try {
			openLibraryFromChat("app:la_0123456789abcdef");
		} finally {
			window.removeEventListener("musepi-open-library", listener);
		}
		expect(received).toEqual(["app:la_0123456789abcdef"]);
	});
});
