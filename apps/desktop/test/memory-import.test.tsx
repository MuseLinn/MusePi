import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GEMINI_MEMORY_IMPORT_PROMPT, GENERIC_MEMORY_IMPORT_PROMPT } from "../src/plugins/memory/import-providers";
import MemorySettingsPage from "../src/plugins/memory/page";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

const mounted = new Set<Root>();
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");

afterAll(() => {
	setLocale(previousLocale);
	if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
	else Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
	if (originalExecCommand) Object.defineProperty(document, "execCommand", originalExecCommand);
});

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(textarea, value);
	textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
	textarea.dispatchEvent(new window.Event("change", { bubbles: true }));
}

interface StatusOptions {
	backend?: string;
	importCapability?: boolean;
	globalScope?: boolean;
}

function makeRpc(
	calls: Array<{ method: string; params: Record<string, unknown> }>,
	options: {
		status?: StatusOptions;
		importImpl?: (params: Record<string, unknown>) => Promise<unknown>;
	} = {},
) {
	const statusOptions = options.status ?? {};
	const status = {
		id: statusOptions.backend ?? "musemem",
		status: {
			backend: statusOptions.backend ?? "musemem",
			active: true,
			writable: true,
			searchable: false,
			scope: "proj",
			projectLessons: 2,
			globalLessons: 1,
			globalScope: statusOptions.globalScope !== false,
			capabilities: {
				stats: true,
				diagnose: true,
				queue: false,
				clearGlobal: true,
				...(statusOptions.importCapability === false ? {} : { import: true }),
			},
		},
	};
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "memory.status") return status;
			if (method === "settings.schema") return { memory: [] };
			if (method === "settings.get") return { "memory.backend": statusOptions.backend ?? "musemem" };
			if (method === "memory.workspace") {
				return { root: "/tmp/memory", slug: "proj", workspaces: ["proj"], files: [] };
			}
			if (method === "memory.importMemories") {
				if (options.importImpl) return await options.importImpl(params);
				return {
					provider: params.provider,
					source: "Gemini",
					added: 3,
					skipped: 1,
					section: "Gemini · 2026-12-19",
					importedAt: "2026-12-19T08:00:00.000Z",
					file: "memories/_global/imported.md",
				};
			}
			return {};
		},
		addEventListener: () => () => {},
	};
	return rpc as never;
}

async function mountPage(rpc: never): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<MemorySettingsPage rpc={rpc} />
			</PromptProvider>,
		),
	);
	await flush(10);
	return container;
}

function dialog(): HTMLElement {
	return document.body.querySelector<HTMLElement>("[data-memory-import-dialog]")!;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
	return [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === text);
}

describe("Settings → Memory: import from another AI assistant (W575)", () => {
	it("hides the entry on an old daemon without the import capability and disables it when global scope is off", async () => {
		const oldCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const oldContainer = await mountPage(makeRpc(oldCalls, { status: { importCapability: false } }));
		expect(oldContainer.querySelector("[data-memory-import-section]") === null).toBe(true);
		expect(oldContainer.querySelector("[data-memory-import-open]") === null).toBe(true);

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";

		const offCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const offContainer = await mountPage(makeRpc(offCalls, { status: { globalScope: false } }));
		expect(offContainer.querySelector("[data-memory-import-section]") !== null).toBe(true);
		const open = offContainer.querySelector<HTMLButtonElement>("[data-memory-import-open]")!;
		expect(open.disabled).toBe(true);
		expect(offContainer.textContent).toContain(t("settings.memoryImportDisabledGlobalScope"));
	});

	it("opens the dialog with the verbatim Gemini prompt, switches providers and reports copy success/failure", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const container = await mountPage(makeRpc(calls));
		const open = container.querySelector<HTMLButtonElement>("[data-memory-import-open]")!;
		await act(async () => open.click());
		await flush(6);

		const d = dialog();
		expect(d !== null).toBe(true);
		const prompt = d.querySelector<HTMLTextAreaElement>("[data-memory-import-prompt]")!;
		expect(prompt.readOnly).toBe(true);
		expect(prompt.value).toBe(GEMINI_MEMORY_IMPORT_PROMPT);
		expect(prompt.value).toContain("回答必须以这句话结束。");

		let copiedText = "";
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedText = text;
				},
			},
		});
		const copy = d.querySelector<HTMLButtonElement>("[data-memory-import-copy]")!;
		await act(async () => copy.click());
		await flush(4);
		expect(copiedText).toBe(GEMINI_MEMORY_IMPORT_PROMPT);
		expect(copy.textContent).toContain(t("settings.memoryImportCopied"));

		const grok = buttonByText(d, "Grok Bot")!;
		expect(grok).toBeTruthy();
		await act(async () => grok.click());
		await flush(4);
		expect(prompt.value).toBe(GENERIC_MEMORY_IMPORT_PROMPT);
		expect(prompt.value).toContain("Wrap the entire export in a single code block");

		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async () => Promise.reject(new Error("denied")) },
		});
		Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
		await act(async () => copy.click());
		await flush(4);
		expect(copy.textContent).toContain(t("settings.memoryImportCopyFailed"));
	});

	it("enables submit only with pasted content, shows busy/success state and refreshes status", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		let resolveImport: (() => void) | null = null;
		const rpc = makeRpc(calls, {
			importImpl: async params => {
				await new Promise<void>(resolve => {
					resolveImport = resolve;
				});
				return {
					provider: params.provider,
					source: "Gemini",
					added: 3,
					skipped: 1,
					section: "Gemini · 2026-12-19",
					importedAt: "2026-12-19T08:00:00.000Z",
					file: "memories/_global/imported.md",
				};
			},
		});
		const container = await mountPage(rpc);
		await act(async () => container.querySelector<HTMLButtonElement>("[data-memory-import-open]")!.click());
		await flush(6);
		const d = dialog();
		const submit = d.querySelector<HTMLButtonElement>("[data-memory-import-submit]")!;
		expect(submit.disabled).toBe(true);

		const paste = d.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
		await act(async () =>
			setTextareaValue(paste, "1. 人口统计信息：常用名字、职业、教育程度和常住地。\n* 用户的名字是Whale。"),
		);
		await flush(2);
		expect(submit.disabled).toBe(false);

		const statusCallsBefore = calls.filter(call => call.method === "memory.status").length;
		await act(async () => submit.click());
		await flush(4);
		expect(submit.disabled).toBe(true);
		expect(submit.textContent).toContain(t("settings.memoryImportBusy"));
		expect(calls).toContainEqual({
			method: "memory.importMemories",
			params: {
				provider: "gemini",
				text: "1. 人口统计信息：常用名字、职业、教育程度和常住地。\n* 用户的名字是Whale。",
			},
		});

		await act(async () => resolveImport?.());
		await flush(10);
		const success = d.querySelector<HTMLElement>("[data-memory-import-success]")!;
		expect(success !== null).toBe(true);
		expect(success.textContent).toContain(
			t("settings.memoryImportSuccess", { count: "3", source: "Gemini", skipped: "1" }),
		);
		expect(paste.value).toBe("");
		expect(calls.filter(call => call.method === "memory.status").length).toBeGreaterThan(statusCallsBefore);
	});

	it("shows success for all-duplicate imports and surfaces RPC failures while keeping the pasted text", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const duplicateRpc = makeRpc(calls, {
			importImpl: async params => ({
				provider: params.provider,
				source: "Claude",
				added: 0,
				skipped: 2,
				section: "Claude · 2026-12-19",
				importedAt: "2026-12-19T08:00:00.000Z",
				file: "memories/_global/imported.md",
			}),
		});
		const container = await mountPage(duplicateRpc);
		await act(async () => container.querySelector<HTMLButtonElement>("[data-memory-import-open]")!.click());
		await flush(6);
		let d = dialog();
		let paste = d.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
		await act(async () => setTextareaValue(paste, "- Fact A\n- Fact B"));
		await act(async () => d.querySelector<HTMLButtonElement>("[data-memory-import-submit]")!.click());
		await flush(8);
		expect(d.querySelector("[data-memory-import-success]")?.textContent).toContain(
			t("settings.memoryImportAllDuplicates", { skipped: "2" }),
		);

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";

		const failingCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const failingRpc = makeRpc(failingCalls, {
			importImpl: async () => {
				throw new Error("Unknown method: memory.importMemories");
			},
		});
		const failingContainer = await mountPage(failingRpc);
		await act(async () => failingContainer.querySelector<HTMLButtonElement>("[data-memory-import-open]")!.click());
		await flush(6);
		d = dialog();
		paste = d.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
		await act(async () => setTextareaValue(paste, "- Keep this text"));
		await act(async () => d.querySelector<HTMLButtonElement>("[data-memory-import-submit]")!.click());
		await flush(8);
		expect(d.querySelector("[data-memory-import-error]")?.textContent).toContain(
			"Unknown method: memory.importMemories",
		);
		expect(paste.value).toBe("- Keep this text");
	});

	it("blocks over-limit input with an inline error and disabled submit", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const container = await mountPage(makeRpc(calls));
		await act(async () => container.querySelector<HTMLButtonElement>("[data-memory-import-open]")!.click());
		await flush(6);
		const d = dialog();
		const paste = d.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
		await act(async () => setTextareaValue(paste, "x".repeat(100_001)));
		await flush(4);
		expect(d.querySelector("[data-memory-import-too-long]")?.textContent).toContain("100000");
		expect(d.querySelector<HTMLButtonElement>("[data-memory-import-submit]")!.disabled).toBe(true);
		expect(calls.some(call => call.method === "memory.importMemories")).toBe(false);
	});
});
