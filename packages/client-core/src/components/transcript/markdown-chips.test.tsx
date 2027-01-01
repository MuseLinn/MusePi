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
	it("chipifies explicit prose paths and keeps ordinary inline code and fenced code plain", () => {
		const div = renderMarkdown(
			[
				"结果在 variant-padfix/front-end-board.kicad_pcb 与 src/main.ts:42，普通行内代码 `fill_zones.py` 和 `markdown-chips.test.tsx` 保持 Markdown 原样。",
				"",
				"```",
				"src/not-chipified.ts",
				"```",
			].join("\n"),
		);
		const chips = [...div.querySelectorAll<HTMLElement>("[data-open-path]")].map(el => el.dataset.openPath);
		expect(chips).toContain("variant-padfix/front-end-board.kicad_pcb");
		expect(chips).toContain("src/main.ts");
		expect(chips).not.toContain("fill_zones.py");
		expect(chips).not.toContain("markdown-chips.test.tsx");
		expect(chips).not.toContain("src/not-chipified.ts");
		const inlineCodes = [...div.querySelectorAll("code")].map(el => el.textContent);
		expect(inlineCodes).toContain("fill_zones.py");
		expect(inlineCodes).toContain("markdown-chips.test.tsx");
		// Explicit prose path chip carries its line anchor for the open channel.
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
		const div = renderMarkdown("看 src/main.ts:42");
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

	it("uses standardized icon attributes for known types and glyph fallback only for unknown ones", () => {
		const div = renderMarkdown(
			"查看 [file-badge.ts](file:///D:/repo/src/file-badge.ts)、src/App.tsx、variant/board.kicad_pcb 与 [说明](file:///D:/repo/README.md)，以及 `plain.ts`",
		);
		const tsChip = div.querySelector<HTMLElement>("span.tr-path[data-open-path='D:/repo/src/file-badge.ts']");
		expect(tsChip?.dataset.fileKind).toBe("ts");
		expect(tsChip?.dataset.fileIcon).toBe("ts");
		expect(tsChip?.dataset.fileGlyph).toBeUndefined();
		expect(tsChip?.textContent).toBe("file-badge.ts");

		const tsxChip = div.querySelector<HTMLButtonElement>("button[data-open-path='src/App.tsx']");
		expect(tsxChip?.dataset.fileKind).toBe("tsx");
		expect(tsxChip?.dataset.fileIcon).toBe("react");
		expect(tsxChip?.dataset.fileGlyph).toBeUndefined();

		const fallbackChip = div.querySelector<HTMLButtonElement>("button[data-open-path='variant/board.kicad_pcb']");
		expect(fallbackChip?.dataset.fileKind).toBe("fallback");
		expect(fallbackChip?.dataset.fileIcon).toBeUndefined();
		expect(fallbackChip?.dataset.fileGlyph).toBe("PCB");

		const linkChip = div.querySelector<HTMLElement>("span.tr-path[data-open-path='D:/repo/README.md']");
		expect(linkChip?.dataset.fileKind).toBe("md");
		expect(linkChip?.dataset.fileIcon).toBe("md");
		expect(linkChip?.dataset.fileGlyph).toBeUndefined();
		expect(linkChip?.textContent).toBe("说明");

		expect(div.querySelector("[data-open-path='plain.ts']")).toBeNull();
		expect([...div.querySelectorAll("code")].map(el => el.textContent)).toContain("plain.ts");

		const pathLink = renderMarkdown("[changelog.d/README.md](file:///D:/repo/changelog.d/README.md)");
		const outer = pathLink.querySelector<HTMLElement>("span.tr-path[data-open-path='D:/repo/changelog.d/README.md']");
		expect(outer?.dataset.fileIcon).toBe("md");
		expect(outer?.querySelectorAll(".tr-inline-ref").length).toBe(0);
	});

	it("makes standalone inline-code http(s) URLs clickable without affecting ordinary code or outer links", async () => {
		const div = renderMarkdown(
			"打开 `http://127.0.0.1:4173/` 或 `https://example.com/?a=1&b=2`，运行 `node app/scripts/serve.mjs` 或 `fill_zones.py`，以及 [`http://127.0.0.1:4173/`](https://other.test)。",
		);
		const urlCodes = [...div.querySelectorAll<HTMLElement>("code.tr-code-url")];
		expect(urlCodes.map(el => el.dataset.openUrl)).toEqual([
			"http://127.0.0.1:4173/",
			"https://example.com/?a=1&b=2",
			"http://127.0.0.1:4173/",
		]);
		const allCodes = [...div.querySelectorAll("code")].map(el => el.textContent);
		expect(allCodes).toContain("node app/scripts/serve.mjs");
		expect(allCodes).toContain("fill_zones.py");
		// No nested anchor tags when a URL codespan appears inside a Markdown link.
		expect(div.querySelector("a a")).toBeNull();
		const nestedCode = div.querySelector<HTMLElement>("a[href='https://other.test'] code.tr-code-url");
		expect(nestedCode).toBeTruthy();

		const opened: string[] = [];
		const onUrl = (ev: Event): void => {
			opened.push((ev as CustomEvent<{ url: string }>).detail.url);
		};
		window.addEventListener("musepi-open-url", onUrl);
		try {
			await act(async () => urlCodes[0]?.click());
			await act(async () => urlCodes[1]?.click());
			await act(async () => nestedCode?.click());
			await act(async () => {
				urlCodes[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
		} finally {
			window.removeEventListener("musepi-open-url", onUrl);
		}
		expect(opened).toEqual([
			"http://127.0.0.1:4173/",
			"https://example.com/?a=1&b=2",
			"https://other.test",
			"http://127.0.0.1:4173/",
		]);
	});
});
