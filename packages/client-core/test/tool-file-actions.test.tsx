import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { t } from "../src/i18n/index.js";
import {
	canOpenReviewFromChat,
	isOpenableLocalPath,
	openFileInPanel,
	openReviewFromChat,
} from "../src/lib/open-file-panel.js";
import { ToolView } from "../src/tool-render/ToolView";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: React.ReactNode): HTMLDivElement {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	act(() => {
		root!.render(node);
	});
	return container;
}

function setReviewHost(enabled: boolean): void {
	(window as unknown as { __musepiReviewHost?: boolean }).__musepiReviewHost = enabled;
}

beforeEach(() => {
	setReviewHost(true);
});

afterEach(() => {
	if (root) {
		act(() => {
			root!.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
	setReviewHost(false);
});

describe("open-file-panel helpers", () => {
	it("distinguishes local paths from placeholders and non-file schemes", () => {
		expect(isOpenableLocalPath("src/app.ts")).toBe(true);
		expect(isOpenableLocalPath("C:\\repo\\file.tsx")).toBe(true);
		expect(isOpenableLocalPath("/workspace/a.ts")).toBe(true);
		expect(isOpenableLocalPath("")).toBe(false);
		expect(isOpenableLocalPath("…")).toBe(false);
		expect(isOpenableLocalPath("?")).toBe(false);
		expect(isOpenableLocalPath("https://example.com/a")).toBe(false);
		expect(isOpenableLocalPath("xd://browser")).toBe(false);
		expect(isOpenableLocalPath("blob:sha256:abc")).toBe(false);
	});

	it("forwards extended options through musepi-open-file and musepi-open-review", async () => {
		const fileEvents: Record<string, unknown>[] = [];
		const reviewEvents: Record<string, unknown>[] = [];
		const onFile = (ev: Event): void => {
			fileEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		const onReview = (ev: Event): void => {
			reviewEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		window.addEventListener("musepi-open-file", onFile);
		window.addEventListener("musepi-open-review", onReview);
		try {
			await expect(
				openFileInPanel("src/a.ts", {
					line: 12,
					endLine: 20,
					column: 3,
					pin: true,
					quote: "const x = 1",
					imageAnnotationId: "ann-1",
				}),
			).resolves.toEqual({ ok: true });
			expect(fileEvents).toEqual([
				{
					path: "src/a.ts",
					line: 12,
					endLine: 20,
					column: 3,
					pin: true,
					quote: "const x = 1",
					imageAnnotationId: "ann-1",
				},
			]);

			expect(canOpenReviewFromChat()).toBe(true);
			openReviewFromChat("src/a.ts", { diff: "@@ -1 +1 @@\n-a\n+b", line: 1, label: "single" });
			expect(reviewEvents).toEqual([{ path: "src/a.ts", diff: "@@ -1 +1 @@\n-a\n+b", line: 1, label: "single" }]);
		} finally {
			window.removeEventListener("musepi-open-file", onFile);
			window.removeEventListener("musepi-open-review", onReview);
		}
	});
});

describe("tool-render right-panel actions", () => {
	it("wires read rows to open the target file at its starting line without nesting buttons", () => {
		const seen: Record<string, unknown>[] = [];
		const onFile = (ev: Event): void => {
			seen.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		window.addEventListener("musepi-open-file", onFile);
		try {
			const el = mount(
				<ToolView
					name="read"
					args={{ path: "src/demo.ts", offset: 42, limit: 20 }}
					result={{
						content: [{ type: "text", text: "export const x = 1;" }],
						details: { resolvedPath: "/w/src/demo.ts" },
					}}
					host={{}}
				/>,
			);
			const headBtn = el.querySelector("button.tv-head");
			const openBtn = el.querySelector<HTMLButtonElement>(".tv-head-actions button.tv-head-action");
			expect(headBtn).not.toBeNull();
			expect(openBtn).not.toBeNull();
			expect(headBtn!.contains(openBtn!)).toBe(false);
			expect(openBtn!.textContent).toBe(t("tools.openFile"));
			act(() => {
				openBtn!.click();
			});
			expect(seen).toEqual([{ path: "/w/src/demo.ts", line: 42 }]);
		} finally {
			window.removeEventListener("musepi-open-file", onFile);
		}
	});

	it("omits actions on URL reads, device writes, and hostless HTML exports", () => {
		const el = mount(
			<>
				<ToolView name="read" args={{ path: "https://example.com" }} host={{}} />
				<ToolView name="write" args={{ path: "xd://browser", content: "{}" }} host={{}} />
				<ToolView name="read" args={{ path: "src/demo.ts", offset: 1 }} />
				<ToolView name="write" args={{ path: "src/new.ts", content: "hi" }} />
			</>,
		);
		expect(el.querySelectorAll(".tv-head-action").length).toBe(0);
	});

	it("wires single-file edit rows to open single-edit diff and file at firstChangedLine", () => {
		const fileEvents: Record<string, unknown>[] = [];
		const reviewEvents: Record<string, unknown>[] = [];
		const onFile = (ev: Event): void => {
			fileEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		const onReview = (ev: Event): void => {
			reviewEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		window.addEventListener("musepi-open-file", onFile);
		window.addEventListener("musepi-open-review", onReview);
		try {
			const diff = "@@ -10,1 +10,1 @@\n-old\n+new";
			const el = mount(
				<ToolView
					name="edit"
					args={{ path: "src/widget.tsx" }}
					result={{
						content: [{ type: "text", text: "updated" }],
						details: { path: "src/widget.tsx", diff, firstChangedLine: 10 },
					}}
					host={{}}
				/>,
			);
			const buttons = [...el.querySelectorAll<HTMLButtonElement>(".tv-head-actions button.tv-head-action")];
			expect(buttons.map(b => b.textContent)).toEqual([t("tools.openDiff"), t("tools.openFile")]);
			act(() => {
				buttons[0]!.click();
				buttons[1]!.click();
			});
			expect(reviewEvents).toEqual([{ path: "src/widget.tsx", diff, line: 10 }]);
			expect(fileEvents).toEqual([{ path: "src/widget.tsx", line: 10 }]);
		} finally {
			window.removeEventListener("musepi-open-file", onFile);
			window.removeEventListener("musepi-open-review", onReview);
		}
	});

	it("wires multi-file edit body rows to per-file open and single-edit diff actions", () => {
		const fileEvents: Record<string, unknown>[] = [];
		const reviewEvents: Record<string, unknown>[] = [];
		const onFile = (ev: Event): void => {
			fileEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		const onReview = (ev: Event): void => {
			reviewEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		window.addEventListener("musepi-open-file", onFile);
		window.addEventListener("musepi-open-review", onReview);
		try {
			const diffA = "@@ -3,1 +3,1 @@\n-a\n+a2";
			const diffB = "@@ -7,1 +7,1 @@\n-b\n+b2";
			const el = mount(
				<ToolView
					name="edit"
					defaultOpen
					args={{ input: "[src/a.ts]\nreplace\n[src/b.ts]\nreplace" }}
					result={{
						content: [],
						details: {
							perFileResults: [
								{ path: "src/a.ts", diff: diffA, firstChangedLine: 3 },
								{ path: "src/b.ts", diff: diffB, firstChangedLine: 7 },
							],
						},
					}}
					host={{}}
				/>,
			);
			// Multi-file header offers primary file open (not single-edit diff).
			const headButtons = [...el.querySelectorAll<HTMLButtonElement>(".tv-head-actions button.tv-head-action")];
			expect(headButtons.map(b => b.textContent)).toEqual([t("tools.openFile")]);

			const bodyLinks = [...el.querySelectorAll<HTMLButtonElement>(".tv-body button.tv-path--link")];
			const bodyDiffBtns = [...el.querySelectorAll<HTMLButtonElement>(".tv-body button.tv-row-action")];
			expect(bodyLinks.length).toBe(2);
			expect(bodyDiffBtns.length).toBe(2);
			act(() => {
				bodyLinks[1]!.click();
				bodyDiffBtns[1]!.click();
			});
			expect(fileEvents).toEqual([{ path: "src/b.ts", line: 7 }]);
			expect(reviewEvents).toEqual([{ path: "src/b.ts", diff: diffB, line: 7 }]);
		} finally {
			window.removeEventListener("musepi-open-file", onFile);
			window.removeEventListener("musepi-open-review", onReview);
		}
	});
});
