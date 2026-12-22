import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DEEP_LINK_EVENT, type ParsedDeepLink } from "../../lib/deep-link/registry";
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

function renderMarkdown(text: string): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<Markdown text={text} repair="off" />));
	return host;
}

describe("Markdown deep links & controlled cards", () => {
	it("renders app:// links as interactive capsule buttons and dispatches DEEP_LINK_EVENT", async () => {
		const div = renderMarkdown("去 [连接器设置](app://settings/connectors) 配置 MCP。");
		const chip = div.querySelector<HTMLButtonElement>(
			"button.tr-deeplink-chip[data-deeplink='app://settings/connectors']",
		);
		expect(chip).toBeTruthy();
		expect(div.querySelector("a[href^='app://']")).toBeNull();

		const seen: ParsedDeepLink[] = [];
		const onEvent = (ev: Event): void => {
			seen.push((ev as CustomEvent<ParsedDeepLink>).detail);
		};
		window.addEventListener(DEEP_LINK_EVENT, onEvent);
		try {
			await act(async () => chip?.click());
		} finally {
			window.removeEventListener(DEEP_LINK_EVENT, onEvent);
		}
		expect(seen).toHaveLength(1);
		expect(seen[0]?.kind).toBe("settings");
		expect(seen[0]?.params.section).toBe("connectors");
	});

	it("parses file:// links with #L10-L20 line anchors", () => {
		const div = renderMarkdown("查看 [源码](file:///D:/repo/src/index.ts#L10-L20)");
		const span = div.querySelector<HTMLElement>("[data-open-path='D:/repo/src/index.ts']");
		expect(span).toBeTruthy();
		expect(span?.dataset.openLine).toBe("10");
		expect(span?.dataset.openEndLine).toBe("20");
	});

	it("renders valid <action-card> and <plugin-card> safely", () => {
		const div = renderMarkdown(
			[
				'<action-card href="app://project/proj-1/budget" title="Token 预算超限" description="点击清理" tone="warning" cta="去治理" />',
				"",
				'<plugin-card id="@scope/demo-plugin" action="configure" project="proj-1" note="该项目已禁用" />',
			].join("\n"),
		);
		const actionBtn = div.querySelector<HTMLButtonElement>(".tr-action-card-cta");
		expect(actionBtn?.dataset.deeplink).toBe("app://project/proj-1/budget");
		expect(div.querySelector(".tr-action-card--warning")).toBeTruthy();
		const pluginBtn = div.querySelector<HTMLButtonElement>(".tr-plugin-card-cta");
		expect(pluginBtn?.dataset.deeplink).toBe("app://plugin/@scope/demo-plugin?project=proj-1");
		expect(div.querySelector(".tr-plugin-card-title")?.textContent).toBe("@scope/demo-plugin");
	});

	it("neutralizes XSS attempts in cards and rejected link schemes", () => {
		const div = renderMarkdown(
			[
				"[click](javascript:alert(1))",
				"",
				'<action-card href="javascript:alert(1)" title="<img src=x onerror=alert(1)>" onclick="alert(2)" />',
				"",
				'<plugin-card id="demo" onclick="alert(1)" style="position:fixed" />',
				"",
				'<action-card href="app://settings/general" title="partial',
			].join("\n"),
		);
		expect(div.querySelector("a[href^='javascript:']")).toBeNull();
		expect(div.querySelector("[onclick]")).toBeNull();
		expect(div.querySelector("[style]")).toBeNull();
		expect(div.querySelector("img")).toBeNull();
		// Valid plugin card kept safe without dangerous attrs
		const pluginCard = div.querySelector(".tr-plugin-card");
		expect(pluginCard).toBeTruthy();
		expect(pluginCard?.getAttribute("onclick")).toBeNull();
		expect(pluginCard?.getAttribute("style")).toBeNull();
		// Rejected action card falls back to text, never executable DOM
		expect(div.querySelector("[data-deeplink^='javascript:']")).toBeNull();
	});
});
