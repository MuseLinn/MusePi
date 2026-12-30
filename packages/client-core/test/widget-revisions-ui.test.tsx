/**
 * Component tests for superseded widget bars, in-place widget version switching,
 * and collapsed superseded ```ui blocks.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WidgetRevisionInfo } from "../src/components/transcript/artifact-revisions.js";
import { SupersededWidgetBar, WidgetCard } from "../src/components/transcript/widget-standalone.js";
import { applySupersededBlocks } from "../src/ui-blocks/answers.js";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
	void GlobalRegistrator.unregister();
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => {
		root?.unmount();
	});
	root = null;
	container?.remove();
	container = null;
});

function makeRevision(repairedByLater = false): WidgetRevisionInfo {
	const v1 = { type: "html", id: "lever", title: "杠杆原理", data: { html: "<p>version-one</p>" } };
	const v2 = { type: "html", id: "lever", title: "杠杆原理", data: { html: "<p>version-two</p>" } };
	return {
		artifactKey: "id:lever",
		version: 1,
		totalVersions: 2,
		latestVersion: 2,
		latestTitle: "杠杆原理",
		isLatest: false,
		sameTurnSuperseded: false,
		repairedByLater,
		versions: [
			{ toolCallId: "c1", version: 1, payload: v1 },
			{ toolCallId: "c2", version: 2, payload: v2, repaired: repairedByLater },
		],
	};
}

describe("SupersededWidgetBar", () => {
	test("renders collapsed by default and expands to show the old snapshot on click", () => {
		const rev = makeRevision(true);
		const v1 = rev.versions[0]!.payload;
		act(() => {
			root?.render(<SupersededWidgetBar revision={rev} payload={v1} />);
		});
		const button = container?.querySelector<HTMLButtonElement>(".tr-widget-superseded-bar");
		expect(Boolean(button)).toBe(true);
		expect(button?.getAttribute("aria-expanded")).toBe("false");
		expect(Boolean(container?.querySelector(".tv-widget"))).toBe(false);

		act(() => {
			button?.click();
		});
		expect(button?.getAttribute("aria-expanded")).toBe("true");
		expect(Boolean(container?.querySelector(".tv-widget"))).toBe(true);
	});
});

describe("WidgetCard version switcher", () => {
	test("shows version pill for multi-version artifacts and swaps payload in place", () => {
		const rev: WidgetRevisionInfo = { ...makeRevision(false), version: 2, isLatest: true };
		const v2 = rev.versions[1]!.payload;
		act(() => {
			root?.render(<WidgetCard payload={v2} revision={rev} toolCallId="c2" />);
		});
		const pill = container?.querySelector<HTMLButtonElement>(".tv-widget-version-btn");
		expect(Boolean(pill)).toBe(true);
		expect(pill?.textContent?.trim()).toBe("v2");
		expect(container?.querySelector("iframe")?.getAttribute("srcdoc")).toContain("version-two");

		act(() => {
			pill?.click();
		});
		const items = Array.from(
			document.querySelectorAll<HTMLButtonElement>(".tv-widget-version-menu [role='menuitemradio']"),
		);
		expect(items).toHaveLength(2);
		const v1Item = items.find(el => el.textContent?.includes("v1"));
		expect(Boolean(v1Item)).toBe(true);

		act(() => {
			v1Item?.click();
		});
		expect(pill?.textContent?.trim()).toBe("v1");
		expect(pill?.classList.contains("tv-widget-version-btn--history")).toBe(true);
		expect(container?.querySelector("iframe")?.getAttribute("srcdoc")).toContain("version-one");
	});
});

describe("applySupersededBlocks", () => {
	test("wraps superseded ui block once inside a collapsed details disclosure", () => {
		const host = document.createElement("div");
		const block = document.createElement("div");
		block.className = "tr-ui";
		block.setAttribute("data-ui-block", "abc123");
		block.textContent = "broken";
		host.appendChild(block);

		applySupersededBlocks(host, new Set(["abc123"]));
		const details = host.querySelectorAll("details.tr-ui-superseded");
		expect(details).toHaveLength(1);
		expect(details[0]?.hasAttribute("open")).toBe(false);
		expect(details[0]?.contains(block)).toBe(true);

		// Idempotent on re-commit.
		applySupersededBlocks(host, new Set(["abc123"]));
		expect(host.querySelectorAll("details.tr-ui-superseded")).toHaveLength(1);
	});
});
