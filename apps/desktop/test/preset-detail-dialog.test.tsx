import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentPresetPage from "../src/plugins/ui-agent-preset/page";

const mounted = new Set<Root>();

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(8);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

async function until(probe: () => boolean, label: string, ticks = 160): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(8);
		});
	}
	throw new Error(`until(${label}) timed out`);
}

interface RowLike {
	id: string;
	label: string;
	description?: string;
	extends: string[];
	hasPrompt: boolean;
	promptComplete: boolean;
	settingsKeys: string[];
	builtin?: boolean;
}

interface DefLike {
	id: string;
	label?: string;
	description?: string;
	extends?: string[];
	prompt?: Array<{ name: string; order: number; text: string }>;
	promptComplete?: boolean;
	runtimeContext?: boolean;
	modelRole?: string;
	extensions?: string[];
	settings?: Record<string, unknown>;
}

const TOOLS = [
	"bash",
	"read",
	"write",
	"edit",
	"grep",
	"glob",
	"browser",
	"computer",
	"eval",
	"task",
	"ask",
	"request_card",
	"request_contact",
	"request_secret",
	"git",
	"github",
	"memory",
	"skills",
];

const LONG_PROMPT = Array.from(
	{ length: 14 },
	(_, index) => `Line ${index + 1}: keep the working set small and verify every claim with real output.`,
).join("\n");

const NESTED = {
	workflow: { retries: 3, backoffMs: [250, 500, 1000] },
	deep: { note: "a long nested value that must wrap inside the bounded code preview" },
	limits: { maxInputBytes: 1048576, maxToolCalls: 24 },
};

function minimalFixture(): { rows: RowLike[]; defs: Map<string, DefLike> } {
	const rows: RowLike[] = [
		{
			id: "minimal",
			label: "极简模式",
			extends: [],
			hasPrompt: true,
			promptComplete: true,
			settingsKeys: [
				"tools.disabled",
				"tools.allow",
				"stream",
				"temperature",
				"emptyList",
				"emptyObject",
				"nested",
				"longValue",
			],
			builtin: true,
		},
	];
	const defs = new Map<string, DefLike>([
		[
			"minimal",
			{
				id: "minimal",
				label: "极简模式",
				extends: [],
				prompt: [
					{ name: "minimal:system", order: 10, text: LONG_PROMPT },
					{ name: "minimal:answer-style", order: 20, text: "Keep the reply short." },
				],
				promptComplete: true,
				runtimeContext: false,
				settings: {
					"tools.disabled": TOOLS,
					"tools.allow": ["bash", "ask", "web_search"],
					stream: true,
					temperature: 0.2,
					emptyList: [],
					emptyObject: {},
					nested: NESTED,
					longValue: "a-very-long-scalar-value-0123456789abcdefghijklmnopqrstuvwxyz",
				},
			},
		],
	]);
	return { rows, defs };
}

function chainFixture(): { rows: RowLike[]; defs: Map<string, DefLike> } {
	const rows: RowLike[] = [
		{
			id: "work",
			label: "工作模式",
			extends: [],
			hasPrompt: true,
			promptComplete: false,
			settingsKeys: ["tools.allow"],
			builtin: true,
		},
		{
			id: "chat",
			label: "对话模式",
			extends: [],
			hasPrompt: true,
			promptComplete: false,
			settingsKeys: [],
			builtin: true,
		},
		{
			id: "custom-chain",
			label: "我的组合",
			extends: ["work", "chat"],
			hasPrompt: true,
			promptComplete: true,
			settingsKeys: ["concurrency", "extensions.enabled", "nested.option"],
		},
		{ id: "blank", label: "空白预设", extends: [], hasPrompt: false, promptComplete: false, settingsKeys: [] },
		{ id: "core-only", label: "核心预设", extends: [], hasPrompt: false, promptComplete: false, settingsKeys: [] },
		{
			id: "cycle-a",
			label: "循环预设",
			extends: ["cycle-b"],
			hasPrompt: false,
			promptComplete: false,
			settingsKeys: [],
		},
		{
			id: "cycle-b",
			label: "循环预设 B",
			extends: ["cycle-a", "ghost"],
			hasPrompt: false,
			promptComplete: false,
			settingsKeys: [],
		},
	];
	const defs = new Map<string, DefLike>([
		[
			"work",
			{
				id: "work",
				label: "工作模式",
				extends: [],
				prompt: [{ name: "work:system", order: 10, text: "Work carefully." }],
				settings: { "tools.allow": ["bash", "ask"] },
			},
		],
		[
			"chat",
			{
				id: "chat",
				label: "对话模式",
				extends: [],
				prompt: [{ name: "chat:system", order: 12, text: "Answer directly." }],
				settings: {},
			},
		],
		[
			"custom-chain",
			{
				id: "custom-chain",
				label: "我的组合",
				extends: ["work", "chat"],
				prompt: [{ name: "custom:extra", order: 30, text: "Extra guidance." }],
				promptComplete: false,
				runtimeContext: true,
				modelRole: "fast",
				extensions: ["ext.alpha", "ext.beta"],
				settings: {
					concurrency: 4,
					"extensions.enabled": ["ext.alpha"],
					"nested.option": { mode: "auto" },
				},
			},
		],
		["blank", { id: "blank", label: "空白预设", extends: [], prompt: [], promptComplete: false, settings: {} }],
		[
			"core-only",
			{
				id: "core-only",
				label: "核心预设",
				extends: [],
				prompt: [],
				extensions: [],
				promptComplete: false,
				settings: {},
			},
		],
		[
			"cycle-a",
			{
				id: "cycle-a",
				label: "循环预设",
				extends: ["cycle-b"],
				prompt: [],
				extensions: [],
				promptComplete: false,
				settings: {},
			},
		],
		[
			"cycle-b",
			{
				id: "cycle-b",
				label: "循环预设 B",
				extends: ["cycle-a", "ghost"],
				promptComplete: false,
				runtimeContext: false,
				settings: {},
			},
		],
	]);
	return { rows, defs };
}

function stubRpc(rows: RowLike[], defs: Map<string, DefLike>, defaultId: string): never {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "presets.list") return { modes: rows, modesDir: "/tmp/modes" };
			if (method === "presets.getDefault") return { id: defaultId };
			if (method === "presets.get") return defs.get((params as { id?: string } | undefined)?.id ?? "") ?? null;
			if (method === "presets.setDefault" || method === "presets.save" || method === "presets.delete") {
				return { ok: true };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

async function mountPage(rows: RowLike[], defs: Map<string, DefLike>, defaultId = "minimal"): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(<AgentPresetPage rpc={stubRpc(rows, defs, defaultId)} onCreateChat={() => {}} />));
	await until(() => container.querySelectorAll(".gui-agent-card").length >= rows.length, "preset cards");
	return container;
}

async function openView(container: HTMLElement, id: string): Promise<HTMLElement> {
	const card = [...container.querySelectorAll<HTMLElement>(".gui-agent-card")].find(node =>
		node.textContent?.includes(`(${id})`),
	);
	expect(card !== undefined).toBe(true);
	const button = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
		item => item.textContent?.trim() === t("settings.modesView"),
	);
	expect(button !== undefined).toBe(true);
	await act(async () => button?.click());
	await until(() => document.querySelector(".gui-modes-view-dialog .gui-modes-view-body") !== null, "detail body");
	await flush(4);
	return document.querySelector<HTMLElement>(".gui-modes-view-dialog")!;
}

async function closeDialog(): Promise<void> {
	await act(async () => {
		await Bun.sleep(220);
	});
	await flush(2);
}

describe("preset detail dialog (W553)", () => {
	it("keeps a fixed head over one independently scrolling body with linked aria, close button and Escape", async () => {
		const { rows, defs } = minimalFixture();
		const container = await mountPage(rows, defs, "minimal");
		const dialog = await openView(container, "minimal");

		expect(dialog.getAttribute("role")).toBe("dialog");
		expect(dialog.getAttribute("aria-modal")).toBe("true");
		expect(dialog.getAttribute("aria-labelledby")).toBe("gui-modes-view-title");
		expect(dialog.getAttribute("aria-describedby")).toBe("gui-modes-view-desc");
		const title = dialog.querySelector<HTMLElement>("#gui-modes-view-title")!;
		expect(title.textContent?.trim()).toBe(t("settings.modesViewTitle"));
		const desc = dialog.querySelector<HTMLElement>("#gui-modes-view-desc")!;
		expect(desc.textContent).toContain("极简模式");
		expect(desc.textContent).toContain("minimal");
		expect(desc.textContent).toContain(t("settings.modesBuiltinBadge"));
		expect(desc.textContent).toContain(t("settings.modesViewDefaultBadge"));
		expect(desc.querySelectorAll(".gui-provider-chip").length).toBe(2);

		const morph = dialog.querySelector<HTMLElement>(".gui-dialog-morph")!;
		const head = morph.querySelector<HTMLElement>(".gui-dialog-head")!;
		const body = morph.querySelector<HTMLElement>(".gui-fade-scroll.gui-modes-view-body")!;
		expect(body !== null).toBe(true);
		// Fixed head + scrolling body are siblings inside the flex-column morph wrapper.
		expect(head.nextElementSibling).toBe(body);
		expect(head.classList.contains("gui-modes-view-head")).toBe(true);
		expect(body.classList.contains("gui-fade-scroll")).toBe(true);
		expect(body.querySelector("[data-modes-section='chain']") !== null).toBe(true);
		expect(body.querySelector("[data-modes-section='flags']") !== null).toBe(true);

		const close = dialog.querySelector<HTMLButtonElement>(".gui-modes-view-close")!;
		expect(close.getAttribute("aria-label")).toBe(t("settings.close"));
		await act(async () => close.click());
		await closeDialog();
		expect(document.querySelector(".gui-modes-view-dialog") === null).toBe(true);

		// Escape still closes through DialogFrame's window/document capture listener.
		await openView(container, "minimal");
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		await closeDialog();
		expect(document.querySelector(".gui-modes-view-dialog") === null).toBe(true);

		// Source-level layout contract: auto height up to the ceiling, fixed-head
		// flex column, body as the only scroller with both axes declared, and
		// bounded inner scroll blocks for prompt text and formatted objects.
		const css = readFileSync(fileURLToPath(new URL("../src/styles/gui-settings.css", import.meta.url)), "utf8");
		expect(css).toMatch(
			/\.gui-dialog\.gui-modes-view-dialog\s*\{[^}]*height:\s*auto[^}]*max-height:\s*min\(660px,\s*calc\(100vh - 32px\)\)/s,
		);
		expect(css).toMatch(
			/\.gui-dialog\.gui-modes-view-dialog\s*>\s*\.gui-dialog-morph\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*min-height:\s*0[^}]*overflow:\s*hidden/s,
		);
		expect(css).toMatch(
			/\.gui-modes-view-body\s*\{[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0[^}]*overflow-y:\s*auto[^}]*overflow-x:\s*hidden/s,
		);
		expect(css).toMatch(
			/\.gui-modes-prompt-text\s*\{[^}]*max-height:\s*148px[^}]*overflow-y:\s*auto[^}]*overflow-x:\s*hidden/s,
		);
		expect(css).toMatch(
			/\.gui-modes-code-block\s*\{[^}]*max-height:\s*176px[^}]*overflow-y:\s*auto[^}]*overflow-x:\s*hidden/s,
		);
	});

	it("renders settings overrides by shape: giant array chips, scalar chips, nested code and explicit empty containers", async () => {
		const { rows, defs } = minimalFixture();
		const container = await mountPage(rows, defs, "minimal");
		const dialog = await openView(container, "minimal");
		const section = dialog.querySelector<HTMLElement>("[data-modes-section='settings']")!;
		expect(section !== null).toBe(true);
		expect(
			dialog.querySelector("[data-modes-section='settings'] [data-modes-setting='tools.disabled']") !== null,
		).toBe(true);

		const tools = dialog.querySelector<HTMLElement>("[data-modes-setting='tools.disabled']")!;
		expect(tools.dataset.modesSettingKind).toBe("array");
		expect(tools.querySelector(".gui-modes-type-pill")?.textContent).toBe(t("settings.modesViewTypeArray"));
		expect(tools.querySelector(".gui-modes-count-note")?.textContent).toBe(
			t("settings.modesViewArrayCount", { count: String(TOOLS.length) }),
		);
		const chips = [...tools.querySelectorAll<HTMLElement>(".gui-modes-item-chip")];
		expect(chips.map(chip => chip.textContent)).toEqual(TOOLS);
		// The giant tools.disabled array must never be emitted as one raw JSON blob.
		expect(tools.textContent).not.toContain(JSON.stringify(TOOLS));
		expect(tools.textContent).not.toContain('["');
		expect(tools.textContent?.replace(/\s+/g, "")).toContain(TOOLS.join(""));

		const bool = dialog.querySelector<HTMLElement>("[data-modes-setting='stream']")!;
		expect(bool.dataset.modesSettingKind).toBe("boolean");
		expect(bool.querySelector(".gui-modes-type-pill")?.textContent).toBe(t("settings.modesViewTypeBoolean"));
		const boolChip = bool.querySelector<HTMLElement>(".gui-modes-value-chip--boolean")!;
		expect(boolChip.textContent).toBe("true");
		expect(boolChip.dataset.modesBool).toBe("true");

		const number = dialog.querySelector<HTMLElement>("[data-modes-setting='temperature']")!;
		expect(number.querySelector(".gui-modes-type-pill")?.textContent).toBe(t("settings.modesViewTypeNumber"));
		expect(number.querySelector(".gui-modes-value-chip")?.textContent).toBe("0.2");

		const longValue = dialog.querySelector<HTMLElement>("[data-modes-setting='longValue']")!;
		expect(longValue.querySelector(".gui-modes-type-pill")?.textContent).toBe(t("settings.modesViewTypeString"));
		expect(longValue.textContent).toContain("a-very-long-scalar-value-0123456789abcdefghijklmnopqrstuvwxyz");

		const emptyList = dialog.querySelector<HTMLElement>("[data-modes-setting='emptyList']")!;
		expect(emptyList.querySelector("[data-modes-empty='array']")?.textContent).toContain("[]");
		expect(emptyList.querySelector("[data-modes-empty='array']")?.textContent).toContain(
			t("settings.modesViewEmptyArray"),
		);
		expect(emptyList.querySelector(".gui-modes-count-note")?.textContent).toBe(
			t("settings.modesViewArrayCount", { count: "0" }),
		);
		const emptyObject = dialog.querySelector<HTMLElement>("[data-modes-setting='emptyObject']")!;
		expect(emptyObject.querySelector("[data-modes-empty='object']")?.textContent).toContain("{}");
		expect(emptyObject.querySelector("[data-modes-empty='object']")?.textContent).toContain(
			t("settings.modesViewEmptyObject"),
		);
		expect(emptyObject.querySelector(".gui-modes-count-note")?.textContent).toBe(
			t("settings.modesViewObjectCount", { count: "0" }),
		);

		const nested = dialog.querySelector<HTMLElement>("[data-modes-setting='nested']")!;
		expect(nested.dataset.modesSettingKind).toBe("object");
		expect(nested.querySelector(".gui-modes-count-note")?.textContent).toBe(
			t("settings.modesViewObjectCount", { count: String(Object.keys(NESTED).length) }),
		);
		const code = nested.querySelector<HTMLPreElement>(".gui-modes-code-block")!;
		expect(code !== null).toBe(true);
		expect(code.getAttribute("tabindex")).toBe("0");
		expect(code.textContent).toContain('{\n  "workflow": {');
		expect(code.textContent).toContain('"maxInputBytes": 1048576');
		expect(code.textContent).toContain('"note": "a long nested value');
		// The same object is not also printed as a one-line JSON value chip.
		expect(nested.querySelector(".gui-modes-value-chip") === null).toBe(true);
	});

	it("shows prompt sections with order badges and bounded text previews, never expand buttons", async () => {
		const { rows, defs } = minimalFixture();
		const container = await mountPage(rows, defs, "minimal");
		const dialog = await openView(container, "minimal");
		const blocks = [...dialog.querySelectorAll<HTMLElement>(".gui-modes-prompt-block")];
		expect(blocks.length).toBe(2);
		expect(blocks[0]?.querySelector(".gui-modes-order-badge")?.textContent).toContain(t("settings.modesPromptOrder"));
		expect(blocks[0]?.querySelector(".gui-modes-order-value")?.textContent).toBe("10");
		expect(blocks[0]?.querySelector(".gui-modes-prompt-name")?.textContent).toBe("minimal:system");
		const pre = blocks[0]?.querySelector<HTMLPreElement>(".gui-modes-prompt-text");
		expect(pre?.textContent).toBe(LONG_PROMPT);
		expect(pre?.getAttribute("tabindex")).toBe("0");
		expect(pre?.getAttribute("aria-label")).toBe("minimal:system");
		// No truncation-by-button: every prompt block has zero buttons.
		expect(dialog.querySelector("[data-modes-prompt-expand]") === null).toBe(true);
		expect(blocks.every(block => block.querySelectorAll("button").length === 0)).toBe(true);
		expect(dialog.textContent).not.toContain("展开");
		// The section body lives inside the scrolling region, so the fixed head
		// stays put when the long prompt scrolls.
		expect(blocks[0]?.closest(".gui-modes-view-body") !== null).toBe(true);
	});

	it("shows inheritance chain, extensions whitelist and compact flag rows", async () => {
		const { rows, defs } = chainFixture();
		const container = await mountPage(rows, defs, "minimal");
		const dialog = await openView(container, "custom-chain");
		const desc = dialog.querySelector<HTMLElement>("#gui-modes-view-desc")!;
		expect(desc.textContent).toContain("我的组合");
		expect(desc.textContent).toContain("custom-chain");
		expect(desc.textContent).toContain(t("settings.modesCustomBadge"));
		expect(desc.textContent).not.toContain(t("settings.modesViewDefaultBadge"));

		const chainRows = [...dialog.querySelectorAll<HTMLElement>(".gui-modes-chain-row")];
		expect(chainRows.length).toBe(3);
		expect(chainRows[0]?.dataset.modesChainRoot).toBe("");
		expect(chainRows[0]?.querySelector(".gui-modes-chain-name")?.textContent).toBe("我的组合");
		expect(chainRows[0]?.querySelector(".gui-provider-chip")?.textContent).toBe(t("settings.modesViewChainRoot"));
		expect(chainRows[0]?.querySelector(".gui-modes-chain-id")?.textContent).toBe("custom-chain");
		expect(chainRows[1]?.dataset.modesChainRoot).toBeUndefined();
		expect(chainRows[1]?.querySelector(".gui-modes-chain-rel")?.textContent).toBe(t("settings.modesViewChainParent"));
		expect(chainRows.map(row => row.querySelector(".gui-modes-chain-id")?.textContent)).toEqual([
			"custom-chain",
			"chat",
			"work",
		]);

		const extChips = [
			...dialog.querySelectorAll<HTMLElement>("[data-modes-section='extensions'] .gui-modes-ext-chip"),
		];
		expect(extChips.map(chip => chip.textContent)).toEqual(["ext.alpha", "ext.beta"]);
		expect(dialog.querySelector("[data-modes-section='extensions'] .gui-modes-count-pill")?.textContent).toBe(
			t("settings.modesViewArrayCount", { count: "2" }),
		);

		const flags = [...dialog.querySelectorAll<HTMLElement>(".gui-modes-flag-row")];
		expect(flags.map(row => row.dataset.modesFlag)).toEqual(["promptComplete", "runtimeContext", "modelRole"]);
		expect(flags[0]?.textContent).toContain(t("settings.modesViewFlagOff"));
		expect(flags[1]?.textContent).toContain(t("settings.modesViewFlag"));
		expect(flags[2]?.textContent).toContain("fast");
		expect(dialog.querySelectorAll(".gui-modes-flag-row .gui-tool-btn").length).toBe(0);

		// The inherited `tools.allow` from work is merged beside the child's own keys.
		const settingKeys = [...dialog.querySelectorAll<HTMLElement>(".gui-modes-setting")].map(
			row => row.dataset.modesSetting,
		);
		expect(settingKeys).toEqual(["tools.allow", "concurrency", "extensions.enabled", "nested.option"]);
	});

	it("shows explicit empty states for prompts, settings and core-only extensions", async () => {
		const { rows, defs } = chainFixture();
		const container = await mountPage(rows, defs, "minimal");
		const blank = await openView(container, "blank");
		expect(blank.querySelector("[data-modes-section='prompt'] .gui-modes-empty")?.textContent).toBe(
			t("settings.modesViewPromptEmpty"),
		);
		expect(blank.querySelector("[data-modes-section='settings'] .gui-modes-empty")?.textContent).toBe(
			t("settings.modesViewSettingsEmpty"),
		);
		expect(blank.querySelector("[data-modes-section='extensions'] .gui-modes-inline-note")?.textContent).toContain(
			t("settings.modesExtensionsAll"),
		);
		expect(blank.querySelectorAll(".gui-modes-empty").length).toBe(2);
		expect(blank.querySelectorAll(".gui-modes-setting").length).toBe(0);
		expect(blank.querySelectorAll(".gui-modes-prompt-block").length).toBe(0);
		expect(blank.querySelectorAll(".gui-modes-flag-row").length).toBe(3);

		await act(async () => {
			blank.querySelector<HTMLButtonElement>(".gui-modes-view-close")?.click();
		});
		await closeDialog();
		const core = await openView(container, "core-only");
		expect(core.querySelector("[data-modes-section='extensions'] .gui-modes-empty--inset")?.textContent).toBe(
			t("settings.modesExtensionsNone"),
		);
		expect(core.querySelector("[data-modes-section='extensions'] .gui-modes-count-pill")?.textContent).toBe(
			t("settings.modesViewArrayCount", { count: "0" }),
		);
	});

	it("puts cycle and missing diagnostics in alert callouts at the top, before the cards", async () => {
		const { rows, defs } = chainFixture();
		const container = await mountPage(rows, defs, "minimal");
		const dialog = await openView(container, "cycle-a");
		const body = dialog.querySelector<HTMLElement>(".gui-modes-view-body")!;
		const diagnostics = body.firstElementChild as HTMLElement;
		expect(diagnostics.classList.contains("gui-modes-diagnostics")).toBe(true);
		const alerts = [...diagnostics.querySelectorAll<HTMLElement>(".gui-modes-alert")];
		expect(alerts.length).toBe(2);
		expect(alerts[0]?.dataset.modesDiagnostic).toBe("cycle");
		expect(alerts[0]?.getAttribute("role")).toBe("alert");
		expect(alerts[0]?.textContent).toContain("cycle-a → cycle-b → cycle-a");
		expect(alerts[0]?.textContent).toBe(t("settings.modesViewCycleWarning", { path: "cycle-a → cycle-b → cycle-a" }));
		expect(alerts[1]?.dataset.modesDiagnostic).toBe("missing");
		expect(alerts[1]?.getAttribute("role")).toBe("alert");
		expect(alerts[1]?.textContent).toBe(t("settings.modesViewMissing", { id: "ghost" }));
		const firstCard = body.querySelector<HTMLElement>(".gui-modes-card")!;
		expect(diagnostics.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(body.querySelectorAll(".gui-modes-chain-row").length).toBe(2);
		expect(dialog.querySelector("[data-modes-section='extensions'] .gui-modes-empty--inset")?.textContent).toBe(
			t("settings.modesExtensionsNone"),
		);
		expect(dialog.querySelector("[data-modes-section='prompt'] .gui-modes-empty")?.textContent).toBe(
			t("settings.modesViewPromptEmpty"),
		);
	});

	it("renders a truncated-chain warning as a status callout", async () => {
		const rows: RowLike[] = [];
		const defs = new Map<string, DefLike>();
		for (let index = 0; index < 20; index++) {
			const id = `deep-${index}`;
			const parent = index + 1 < 20 ? [`deep-${index + 1}`] : [];
			rows.push({
				id,
				label: id,
				extends: parent,
				hasPrompt: false,
				promptComplete: false,
				settingsKeys: [],
			});
			defs.set(id, { id, label: id, extends: parent, prompt: [], promptComplete: false, settings: {} });
		}
		const container = await mountPage(rows, defs, "deep-0");
		const dialog = await openView(container, "deep-0");
		const truncated = dialog.querySelector<HTMLElement>('[data-modes-diagnostic="truncated"]')!;
		expect(truncated !== null).toBe(true);
		expect(truncated.getAttribute("role")).toBe("status");
		expect(truncated.textContent).toContain("16");
		expect(dialog.querySelector(".gui-modes-diagnostics")?.firstElementChild).toBe(truncated);
	});
});
