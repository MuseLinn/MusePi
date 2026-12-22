import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setLocale, t } from "../../i18n/index.js";
import { TurnFilesCard } from "./turn-files-card";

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

function renderCard(files: Parameters<typeof TurnFilesCard>[0]["files"]): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<TurnFilesCard files={files} />));
	return host;
}

describe("turn files card (#W380)", () => {
	it("marks failed writes in head and row, with no per-row open button", () => {
		const div = renderCard([
			{ path: "src/main.ts", added: 12, removed: 3, hasDiff: true },
			{ path: "src/broken.ts", added: 0, removed: 0, hasDiff: false, failed: true },
		]);
		expect(div.querySelector(".tr-turn-files-failed")?.textContent).toBe(
			t("transcript.turnFilesFailedWithCount", { count: "1" }),
		);
		const failedRow = div.querySelector(".tr-turn-file--failed");
		expect(failedRow?.textContent).toContain(t("transcript.turnFilesFailed"));
		expect(failedRow?.querySelector("button")).toBeNull();
		// The old per-row outlined button is gone everywhere.
		expect(div.querySelector(".tr-turn-file-open")).toBeNull();
		// The successful row stays a whole-row button.
		expect(div.querySelectorAll("button.tr-turn-file-main")).toHaveLength(1);
	});

	it("collapses successful plain-write turns to a single header bar until expanded", () => {
		const div = renderCard([{ path: "docs/new.md", added: 0, removed: 0, hasDiff: false }]);
		expect(div.querySelector(".tr-turn-file-main")).toBeNull();
		const toggle = div.querySelector<HTMLButtonElement>(".tr-turn-files-toggle");
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		act(() => toggle?.click());
		expect(div.querySelector(".tr-turn-file-nodiff")?.textContent).toBe(t("transcript.turnFilesNoDiffShort"));
		expect(div.querySelector(".tr-turn-file-stats")).toBeNull();
	});
});
