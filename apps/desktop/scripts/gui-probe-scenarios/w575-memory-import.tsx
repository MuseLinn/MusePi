import { setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * W575: Settings → 会话与记忆 → 记忆 import-from-another-assistant entry and
 * dialog states, rendered with the real page/plugin and stylesheets.
 *
 * Scenarios: entry row, Gemini prompt (with copied feedback), Grok prompt
 * switched, pasted reply ready to add, success banner, and error banner.
 */
import type { CSSProperties, ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import MemorySettingsPage from "../../src/plugins/memory/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { readBox, readElement, sleep } from "../gui-probe-helpers";

setLocale("zh-CN");

function makeStatus() {
	return {
		id: "musemem",
		status: {
			backend: "musemem",
			active: true,
			writable: true,
			searchable: false,
			scope: "--proj--",
			projectLessons: 3,
			globalLessons: 4,
			summaryBytes: 18_432,
			globalScope: true,
			message: "Summary: 18.0 KB; project lessons: 3; global lessons: 4.",
			capabilities: { stats: true, diagnose: true, queue: false, clearGlobal: true, entries: true, import: true },
		},
	};
}

function makeRpc(importMode: "success" | "error") {
	return {
		request: async (method: string, params?: { provider?: string; text?: string }) => {
			if (method === "memory.status") return makeStatus();
			if (method === "settings.schema") {
				return {
					memory: [
						{
							key: "memory.backend",
							type: "enum",
							default: "musemem",
							ui: {
								tab: "memory",
								group: "后端",
								label: "记忆后端",
								description: "选择记忆存储后端。",
								options: [{ value: "musemem", label: "MuseMem（推荐）" }],
							},
						},
					],
				};
			}
			if (method === "settings.get") return { "memory.backend": "musemem" };
			if (method === "memory.workspace") {
				return {
					root: "/home/universe/.musepi/memory/_global",
					slug: "proj",
					workspaces: ["proj"],
					files: [{ name: "MEMORY.md", size: 1240, mtimeMs: Date.now() - 120_000 }],
				};
			}
			if (method === "memory.importMemories") {
				if (importMode === "error") {
					throw new Error("Unknown method: memory.importMemories");
				}
				return {
					provider: params?.provider ?? "gemini",
					source: params?.provider === "grok" ? "Grok" : "Gemini",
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
	} as never;
}

function PageWidth({ rpc, children }: { rpc: never; children?: ReactNode }) {
	return (
		<div
			style={
				{
					width: "100%",
					minHeight: 760,
					boxSizing: "border-box",
					padding: "24px clamp(16px, 4vw, 40px)",
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			<div className="gui-settings-content" style={{ width: "100%", overflow: "visible" }}>
				<h2 className="gui-settings-page-title">{t("settings.sessionMemory")}</h2>
				<p className="gui-settings-page-desc">{t("settings.sessionMemoryDescription")}</p>
				<PromptProvider>
					<MemorySettingsPage rpc={rpc} />
				</PromptProvider>
				{children}
			</div>
		</div>
	);
}

async function mountPage(root: HTMLElement, importMode: "success" | "error" = "success"): Promise<never> {
	document.body.style.background = "var(--color-background)";
	document.body.style.margin = "0";
	localStorage.clear();
	const rpc = makeRpc(importMode);
	const reactRoot = createRoot(root);
	flushSync(() => {
		reactRoot.render(<PageWidth rpc={rpc} />);
	});
	await sleep(350);
	return rpc;
}

async function click(root: ParentNode, selector: string, label?: string): Promise<boolean> {
	const nodes = [...root.querySelectorAll<HTMLElement>(selector)];
	const node = label ? nodes.find(item => (item.textContent ?? "").trim() === label) : nodes[0];
	if (!node) return false;
	flushSync(() => {
		// Programmatic .click() does not move focus the way a real pointer
		// does; Segmented tracks a focused option as hover preview, so focus
		// the target first to match a real click's final state.
		node.focus({ preventScroll: true });
		node.click();
	});
	await sleep(160);
	return true;
}

async function spinFrames(ms: number): Promise<void> {
	const end = performance.now() + ms;
	while (performance.now() < end) {
		await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
	}
}

function setTextarea(node: HTMLTextAreaElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(node, value);
	node.dispatchEvent(new Event("input", { bubbles: true }));
	node.dispatchEvent(new Event("change", { bubbles: true }));
}

function dialogMetrics(extra: Record<string, unknown> = {}) {
	const dialog = document.body.querySelector<HTMLElement>(".gui-dialog--memory-import");
	const form = document.body.querySelector<HTMLElement>("[data-memory-import-dialog]");
	const prompt = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-prompt]");
	const copy = document.body.querySelector<HTMLButtonElement>("[data-memory-import-copy]");
	const paste = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]");
	const submit = document.body.querySelector<HTMLButtonElement>("[data-memory-import-submit]");
	const seg = document.body.querySelector<HTMLElement>(".gui-seg");
	const checkedProvider = [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find(
		item => item.getAttribute("aria-checked") === "true",
	);
	const box = readBox(dialog);
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	return {
		elements: {
			dialog: readElement(dialog),
			form: readElement(form),
			prompt: readElement(prompt),
			paste: readElement(paste),
			copy: readElement(copy),
		},
		dialogPresent: dialog !== null,
		fitsViewportWidth: box !== null && box.left >= -1 && box.left + box.w <= vw + 1,
		fitsViewportHeight: box !== null && box.top >= -1 && box.top + box.h <= vh + 1,
		noHorizontalOverflow: dialog !== null && dialog.scrollWidth <= dialog.clientWidth + 1,
		promptFits: prompt !== null && prompt.scrollWidth <= prompt.clientWidth + 1,
		copyVisible: copy !== null && copy.getBoundingClientRect().width > 0,
		copyLabel: (copy?.textContent ?? "").trim(),
		submitVisible: submit !== null,
		submitDisabled: submit ? submit.disabled : null,
		pasteLength: paste?.value.length ?? 0,
		successVisible: document.body.querySelector("[data-memory-import-success]") !== null,
		successText: (document.body.querySelector("[data-memory-import-success]")?.textContent ?? "").trim(),
		errorVisible: document.body.querySelector("[data-memory-import-error]") !== null,
		errorText: (document.body.querySelector("[data-memory-import-error]")?.textContent ?? "").trim(),
		providerChecked: (checkedProvider?.textContent ?? "").trim(),
		segStyle: seg?.getAttribute("style") ?? "",
		...extra,
	};
}

async function openDialog(root: HTMLElement): Promise<void> {
	await click(root, "[data-memory-import-open]");
	await sleep(260);
}

export default {
	"w575-entry": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
		},
		measure(body: ParentNode) {
			const section = body.querySelector<HTMLElement>("[data-memory-import-section]")!;
			const button = section?.querySelector<HTMLButtonElement>("[data-memory-import-open]");
			return {
				elements: { section: readElement(section), button: readElement(button) },
				sectionPresent: section !== null,
				buttonEnabled: Boolean(button && !button.disabled),
				noHorizontalOverflow: section !== null && section.scrollWidth <= section.clientWidth + 1,
			};
		},
		expect: {
			sectionPresent: true,
			buttonEnabled: true,
			noHorizontalOverflow: true,
		},
	},
	"w575-dialog-gemini": {
		capture: "viewport",
		async render(root: HTMLElement) {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: { writeText: async () => {} },
			});
			await mountPage(root);
			await openDialog(root);
			await click(document.body, "[data-memory-import-copy]");
			await sleep(160);
		},
		measure() {
			const prompt = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-prompt]");
			return dialogMetrics({
				promptIsGemini: (prompt?.value ?? "").startsWith("帮我把一个 AI 助理中的上下文导入到另一个 AI 助理。"),
				promptHasEnding: (prompt?.value ?? "").includes("回答必须以这句话结束。"),
				copiedFeedback: (document.body.querySelector("[data-memory-import-copy]")?.textContent ?? "").includes(
					t("settings.memoryImportCopied"),
				),
			});
		},
		expect: {
			dialogPresent: true,
			fitsViewportWidth: true,
			noHorizontalOverflow: true,
			promptFits: true,
			copyVisible: true,
			promptIsGemini: true,
			promptHasEnding: true,
			providerChecked: "Gemini",
			copiedFeedback: true,
			submitDisabled: true,
		},
	},
	"w575-dialog-grok": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
			await openDialog(root);
			await click(document.body, "button", "Grok Bot");
			await spinFrames(700);
		},
		measure() {
			const prompt = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-prompt]");
			return dialogMetrics({
				promptIsGrok: (prompt?.value ?? "").startsWith(
					"Export all of my stored memories and any context you've learned about me",
				),
				promptIsNotGemini: !(prompt?.value ?? "").startsWith("帮我把一个 AI 助理中的上下文导入到另一个 AI 助理。"),
			});
		},
		expect: {
			dialogPresent: true,
			fitsViewportWidth: true,
			noHorizontalOverflow: true,
			promptFits: true,
			copyVisible: true,
			promptIsGrok: true,
			promptIsNotGemini: true,
			providerChecked: "Grok Bot",
			submitDisabled: true,
		},
	},
	"w575-paste-ready": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
			await openDialog(root);
			const paste = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
			flushSync(() => {
				setTextarea(
					paste,
					[
						"1. 人口统计信息：常用名字、职业、教育程度和常住地。",
						"* 用户的名字是Whale。",
						"    * 证据：用户说“叫我Whale”。日期：[2026-01-02]。",
						"* 用户常住上海，喜欢本地优先的工具。",
						"",
						"导入来源：ChatGPT。",
					].join("\n"),
				);
			});
			await sleep(120);
		},
		measure() {
			return dialogMetrics({
				pasteFits: (() => {
					const paste = document.body.querySelector<HTMLElement>("[data-memory-import-paste]");
					return paste !== null && paste.scrollWidth <= paste.clientWidth + 1;
				})(),
			});
		},
		expect: {
			dialogPresent: true,
			fitsViewportWidth: true,
			noHorizontalOverflow: true,
			promptFits: true,
			pasteFits: true,
			copyVisible: true,
			submitVisible: true,
			submitDisabled: false,
			pasteLength: { min: 50 },
		},
	},
	"w575-success": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root, "success");
			await openDialog(root);
			const paste = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
			flushSync(() => {
				setTextarea(paste, "1. 人口统计信息：常用名字、职业、教育程度和常住地。\n* 用户的名字是Whale。");
			});
			await sleep(80);
			await click(document.body, "[data-memory-import-submit]");
			await sleep(260);
		},
		measure() {
			return dialogMetrics();
		},
		expect: {
			dialogPresent: true,
			fitsViewportWidth: true,
			noHorizontalOverflow: true,
			successVisible: true,
			errorVisible: false,
			pasteLength: 0,
			submitDisabled: true,
		},
	},
	"w575-error": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root, "error");
			await openDialog(root);
			const paste = document.body.querySelector<HTMLTextAreaElement>("[data-memory-import-paste]")!;
			flushSync(() => {
				setTextarea(paste, "1. 人口统计信息：常用名字、职业、教育程度和常住地。\n* 用户的名字是Whale。");
			});
			await sleep(80);
			await click(document.body, "[data-memory-import-submit]");
			await sleep(260);
		},
		measure() {
			return dialogMetrics();
		},
		expect: {
			dialogPresent: true,
			fitsViewportWidth: true,
			noHorizontalOverflow: true,
			successVisible: false,
			errorVisible: true,
			pasteLength: { min: 20 },
			submitDisabled: false,
		},
	},
} satisfies Record<string, GuiScenario>;
