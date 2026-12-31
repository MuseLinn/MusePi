import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { COMPOSER_MARKDOWN_KEY, writeComposerMarkdown } from "../../lib/composer-markdown-pref";
import type { ComposerEditorHandle } from "./composer-editor-types";
import { ComposerEditor } from "./ComposerEditor";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const mounted: { host: HTMLElement; root: ReturnType<typeof createRoot> }[] = [];

beforeEach(() => {
	localStorage.removeItem(COMPOSER_MARKDOWN_KEY);
});

afterEach(() => {
	for (const { host, root } of mounted.splice(0)) {
		act(() => root.unmount());
		host.remove();
	}
	localStorage.removeItem(COMPOSER_MARKDOWN_KEY);
});

function harness(initial: string) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ host, root });
	let handle: ComposerEditorHandle | null = null;
	const changes: string[] = [];
	const render = (value: string) =>
		act(() =>
			root.render(
				createElement(ComposerEditor, {
					ref: (next: ComposerEditorHandle | null) => {
						handle = next;
					},
					value,
					placeholder: "",
					onChange: (next: string) => changes.push(next),
				}),
			),
		);
	render(initial);
	return {
		host,
		render,
		changes,
		editor: () => handle as ComposerEditorHandle,
		content: () => host.querySelector<HTMLElement>(".cm-content"),
	};
}

it("keeps the raw Markdown value while painting live heading, emphasis and code", () => {
	const draft = "# Title\nuse `code` and **bold** plus *italic*\n```ts\nconst x = 1;\n```";
	const { host, editor } = harness(draft);
	expect(editor().value).toBe(draft);
	expect(host.querySelector(".cm-line.musepi-cm-md-h1") !== null).toBe(true);
	expect(host.querySelector(".musepi-cm-md-code") !== null).toBe(true);
	expect(host.querySelector(".musepi-cm-md-bold") !== null).toBe(true);
	expect(host.querySelector(".musepi-cm-md-italic") !== null).toBe(true);
	expect(host.querySelector(".cm-line.musepi-cm-md-fence") !== null).toBe(true);
	expect(editor().value).toBe(draft);
});

it("falls back to plain text as soon as the setting is turned off", () => {
	const { host } = harness("# Title and **bold**");
	expect(host.querySelector(".cm-line.musepi-cm-md-h1") !== null).toBe(true);
	act(() => writeComposerMarkdown(false));
	expect(host.querySelector(".musepi-composer-editor")?.getAttribute("data-markdown")).toBe("0");
	expect(host.querySelector(".cm-line.musepi-cm-md-h1") === null).toBe(true);
	expect(host.querySelector(".musepi-cm-md-bold") === null).toBe(true);
	expect(host.querySelector(".musepi-composer-editor") !== null).toBe(true);
});

it("does not duplicate or drop characters across a CJK composition", () => {
	const { host, editor, content } = harness("");
	const node = content();
	expect(node !== null).toBe(true);
	act(() => {
		node!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
		editor().insertText("nihao");
	});
	expect(editor().value).toBe("nihao");
	act(() => {
		editor().replaceRange(0, editor().value.length, "你好");
		node!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好" }));
	});
	expect(editor().value).toBe("你好");
	expect(editor().value.includes("你好你好")).toBe(false);
	expect(editor().selectionStart).toBe("你好".length);
});

it("submits the raw Markdown after live formatting", () => {
	const changes: string[] = [];
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push({ host, root });
	let handle: ComposerEditorHandle | null = null;
	act(() =>
		root.render(
			createElement(ComposerEditor, {
				ref: (next: ComposerEditorHandle | null) => {
					handle = next;
				},
				value: "",
				onChange: (next: string) => changes.push(next),
			}),
		),
	);
	act(() => handle!.insertText("# Hello **world**"));
	expect(handle!.value).toBe("# Hello **world**");
	expect(changes.at(-1)).toBe("# Hello **world**");
});
