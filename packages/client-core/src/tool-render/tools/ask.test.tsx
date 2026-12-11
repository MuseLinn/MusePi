import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { t } from "../../i18n/index.js";
import type { ToolRenderProps } from "../types";
import { askRenderer } from "./ask";

/**
 * Result-card parity with the TUI ask renderer: the per-question note the
 * person attached is shown (it used to be parsed by nobody in the GUI),
 * and a chat-redirect answer gets its own frame instead of Q&A rows.
 */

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

function render(node: ReactNode): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

const Body = askRenderer.Body as ComponentType<ToolRenderProps>;

const ARGS = {
	questions: [
		{
			id: "q1",
			question: "先做哪块？",
			options: [{ label: "先定目标", description: "把目标说清楚" }, { label: "直接开工" }],
		},
	],
};

describe("ask tool result card", () => {
	it("renders the attached note under the answer", () => {
		const el = render(
			<Body
				name="ask"
				args={ARGS}
				result={{
					content: [],
					details: {
						results: [
							{
								id: "q1",
								question: "先做哪块？",
								options: ["先定目标"],
								selectedOptions: ["先定目标"],
								note: "周五前要",
							},
						],
					},
				}}
			/>,
		);
		expect(el.textContent).toContain("先定目标");
		expect(el.textContent).toContain("周五前要");
	});

	it("renders the chat-redirect frame with the offered questions and no option list", () => {
		const el = render(
			<Body
				name="ask"
				args={ARGS}
				result={{
					content: [],
					details: { chatRedirect: true, questions: ["先做哪块？", "验收标准是什么？"] },
				}}
			/>,
		);
		expect(el.textContent).toContain(t("settings.chatAbout"));
		expect(el.textContent).toContain("先做哪块？");
		expect(el.textContent).toContain("验收标准是什么？");
		// No picked/unpicked option rows in a redirect frame.
		expect(el.textContent).not.toContain("○");
		expect(el.textContent).not.toContain("●");
	});

	it("still shows the timeout auto-select note", () => {
		const el = render(
			<Body
				name="ask"
				args={ARGS}
				result={{
					content: [],
					details: {
						results: [
							{
								id: "q1",
								question: "先做哪块？",
								options: ["先定目标"],
								selectedOptions: ["先定目标"],
								timedOut: true,
							},
						],
					},
				}}
			/>,
		);
		expect(el.textContent).toContain(t("composer.autoSelectedAfterTimeout"));
	});
});
