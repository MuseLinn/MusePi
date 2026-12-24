import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Markdown } from "./Markdown";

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

function renderMarkdown(text: string, onOpenBot?: (name: string) => void): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<Markdown text={text} repair="off" onOpenBot={onOpenBot} />));
	return host;
}

describe("assistant markdown chipify (#W375)", () => {
	it("chipifies prose paths and strict inline-code files, never fenced code", () => {
		const div = renderMarkdown(
			[
				"结果在 variant-padfix/front-end-board.kicad_pcb，运行 `fill_zones.py` 后看 `src/main.ts:42`。",
				"",
				"```",
				"src/not-chipified.ts",
				"```",
			].join("\n"),
		);
		const chips = [...div.querySelectorAll<HTMLElement>("[data-open-path]")].map(el => el.dataset.openPath);
		expect(chips).toContain("variant-padfix/front-end-board.kicad_pcb");
		expect(chips).toContain("fill_zones.py");
		expect(chips).toContain("src/main.ts");
		expect(chips).not.toContain("src/not-chipified.ts");
		// Inline-code path chip carries its line anchor for the open channel.
		const lined = div.querySelector<HTMLElement>("[data-open-line='42']");
		expect(lined?.dataset.openPath).toBe("src/main.ts");
	});

	it("chipifies @mentions only when the host supplies an opener", () => {
		const withOpener = renderMarkdown("问问 @marvin 看看 src/a.ts", () => {});
		expect(withOpener.querySelector("[data-open-bot='marvin']")).toBeTruthy();
		act(() => root?.unmount());
		host?.remove();
		root = null;
		host = null;

		const without = renderMarkdown("问问 @marvin 看看 src/a.ts");
		expect(without.querySelector("[data-open-bot]")).toBeNull();
		// Paths chipify regardless of the mention opener.
		expect(without.querySelector("[data-open-path='src/a.ts']")).toBeTruthy();
	});

	it("a path chip click dispatches musepi-open-file with path and line", async () => {
		const div = renderMarkdown("看 `src/main.ts:42`");
		const chip = div.querySelector<HTMLButtonElement>("[data-open-path]");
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
		expect(seen).toEqual([{ path: "src/main.ts", line: 42 }]);
	});

	it("attaches per-file-type badge data attributes without polluting textContent", () => {
		const div = renderMarkdown("查看 `src/index.ts` 与 [说明](file:///D:/repo/README.md)");
		const inlineChip = div.querySelector<HTMLButtonElement>("button[data-open-path='src/index.ts']");
		expect(inlineChip?.dataset.fileKind).toBe("ts");
		expect(inlineChip?.dataset.fileGlyph).toBe("TS");
		expect(inlineChip?.textContent).toBe("index.ts");

		const linkChip = div.querySelector<HTMLElement>("span.tr-path[data-open-path='D:/repo/README.md']");
		expect(linkChip?.dataset.fileKind).toBe("md");
		expect(linkChip?.dataset.fileGlyph).toBe("M↓");
		expect(linkChip?.textContent).toBe("说明");

		const pathLink = renderMarkdown("[changelog.d/README.md](file:///D:/repo/changelog.d/README.md)");
		const outer = pathLink.querySelector<HTMLElement>("span.tr-path[data-open-path='D:/repo/changelog.d/README.md']");
		expect(outer?.dataset.fileGlyph).toBe("M↓");
		expect(outer?.querySelectorAll(".tr-inline-ref").length).toBe(0);
	});
});
