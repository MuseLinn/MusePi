import { t } from "@musepi/client-core";
/**
 * W553 preset detail dialog: fixed header + independent body scrolling,
 * grouped tan cards, structured settings overrides (giant tools.disabled
 * array as chips + count, nested objects in bounded inner code scroll),
 * prompt blocks with bounded inline scroll (no expand button), chain/flags
 * cards, warnings and empty states. Wide (1180×760 CSS viewport) + narrow
 * (380×620), dark + light.
 */
import type { ReactNode } from "react";
import AgentPresetPage from "../../src/plugins/ui-agent-preset/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const TOOL_DISABLED = [
	"bash",
	"read",
	"write",
	"edit",
	"grep",
	"glob",
	"list",
	"search",
	"web_search",
	"web_fetch",
	"browser_handoff",
	"browser",
	"computer",
	"eval",
	"task",
	"ask",
	"request_card",
	"request_contact",
	"request_one_time_code",
	"request_secret",
	"secret_request",
	"list_secrets",
	"git",
	"github",
	"mcp__alpha",
	"mcp__beta",
	"mcp__gamma",
	"memory",
	"notes",
	"skills",
	"manage_skill",
	"subagent",
	"workflowz",
	"schedule",
	"image_gen",
	"video_gen",
];

const LONG_PROMPT = [
	"You are the minimal preset: keep the working set small, stay on the task, and never call a tool that is not part of your deliberately narrow slate.",
	"Start by restating the concrete goal in one sentence, then take the smallest next step that produces evidence.",
	"Inspect files only when the user's request depends on their contents; prefer targeted reads over broad scans and never repeat a read without a reason.",
	"When a command fails, read the error, decide whether the failure is environmental or in the change itself, and report exactly what is still unverified.",
	"Keep replies short and factual. Show the command that was run, the relevant result, and the next decision; omit narration about tools you did not use.",
	"Do not expand your own scope: no unsolicited refactors, no speculative helpers, no background agents, and no hidden follow-up work after the answer.",
	"Respect the workspace boundaries. If something must be written outside the project, explain why and wait for explicit confirmation first.",
	"If an instruction conflicts with safety or with the available tools, stop and say what is blocked instead of inventing a workaround.",
	"Before finishing, verify the actual outcome with a focused check, summarize the diff in a few bullets, and list anything you could not verify.",
	"Never claim a test passed unless you observed it pass; never present a remembered API or URL as a verified one.",
	"Long context belongs in files, not in the conversation: point to the exact path and line instead of pasting an entire document back.",
	"Prefer deterministic, repeatable commands over one-off cleverness so the user can rerun the same check tomorrow.",
	"Keep formatting calm: short paragraphs, compact code blocks, no decorative headers unless they help someone scan the answer.",
	"When the task is done, stop. Do not open new workstreams or leave the user with a vague invitation to continue.",
].join("\n\n");

const NESTED_OBJECT = {
	workflow: {
		retries: 3,
		backoffMs: [250, 500, 1000, 2000],
		labels: { primary: "minimal", fallback: "work" },
	},
	nested: {
		deep: {
			flags: [true, false, null],
			note: "A long nested value that must stay readable without pushing the dialog sideways or growing the outer body.",
		},
	},
	limits: {
		maxInputBytes: 1048576,
		maxToolCalls: 24,
		inherited: true,
	},
	"long.nested.key.with.many.segments.that.must.wrap.cleanly":
		"value-with-a-long-token-0123456789abcdefghijklmnopqrstuvwxyz",
};

const rows = [
	{
		id: "minimal",
		label: "极简模式",
		description: "只保留最窄工具面的专注预设。",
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
	{
		id: "work",
		label: "工作模式",
		description: "默认工作预设。",
		extends: [],
		hasPrompt: true,
		promptComplete: false,
		settingsKeys: ["tools.allow"],
		builtin: true,
	},
	{
		id: "custom-chain",
		label: "我的组合",
		description: "基于工作与对话预设。",
		extends: ["work", "chat"],
		hasPrompt: true,
		promptComplete: false,
		settingsKeys: ["concurrency", "extensions.enabled"],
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
	{ id: "blank", label: "空白预设", extends: [], hasPrompt: false, promptComplete: false, settingsKeys: [] },
];

const defs = new Map<string, Record<string, unknown>>([
	[
		"minimal",
		{
			id: "minimal",
			label: "极简模式",
			description: "只保留最窄工具面的专注预设。",
			extends: [],
			prompt: [
				{ name: "minimal:system", order: 10, text: LONG_PROMPT },
				{ name: "minimal:answer-style", order: 20, text: "Keep the final answer short and factual." },
			],
			promptComplete: true,
			runtimeContext: false,
			settings: {
				"tools.disabled": TOOL_DISABLED,
				"tools.allow": ["bash", "ask", "web_search"],
				stream: true,
				temperature: 0.2,
				emptyList: [],
				emptyObject: {},
				nested: NESTED_OBJECT,
				longValue: "a-very-long-scalar-value-with-no-spaces-0123456789abcdefghijklmnopqrstuvwxyz",
			},
		},
	],
	[
		"work",
		{
			id: "work",
			label: "工作模式",
			description: "默认工作预设。",
			extends: [],
			prompt: [{ name: "work:system", order: 10, text: "Work carefully and report what changed." }],
			promptComplete: false,
			runtimeContext: true,
			settings: {
				"tools.allow": ["bash", "ask", "web_search"],
			},
		},
	],
	[
		"chat",
		{
			id: "chat",
			label: "对话模式",
			extends: [],
			prompt: [{ name: "chat:system", order: 12, text: "Answer the question directly." }],
			promptComplete: false,
			settings: {},
		},
	],
	[
		"custom-chain",
		{
			id: "custom-chain",
			label: "我的组合",
			extends: ["work", "chat"],
			prompt: [{ name: "custom:extra", order: 30, text: "Extra guidance for my workflow." }],
			promptComplete: false,
			runtimeContext: true,
			modelRole: "fast",
			extensions: ["ext.alpha", "ext.beta", "ext.gamma"],
			settings: {
				concurrency: 4,
				"extensions.enabled": ["ext.alpha", "ext.beta"],
				"nested.option": { mode: "auto", retries: 2 },
			},
		},
	],
	[
		"cycle-a",
		{
			id: "cycle-a",
			label: "循环预设",
			extends: ["cycle-b"],
			prompt: [],
			promptComplete: false,
			extensions: [],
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
	[
		"blank",
		{
			id: "blank",
			label: "空白预设",
			extends: [],
			prompt: [],
			promptComplete: false,
			runtimeContext: true,
			settings: {},
		},
	],
]);

function stubRpc(): never {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "presets.list") return { modes: rows, modesDir: "/tmp/modes" };
			if (method === "presets.getDefault") return { id: "minimal" };
			if (method === "presets.get") return defs.get((params as { id?: string } | undefined)?.id ?? "") ?? null;
			if (method === "presets.setDefault" || method === "presets.save" || method === "presets.delete") {
				return { ok: true };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

async function openDetail(root: HTMLElement, id: string, scrollToBottom = false): Promise<void> {
	await mount(<AgentPresetPage rpc={stubRpc()} onCreateChat={() => {}} />, root);
	for (let i = 0; i < 60; i++) {
		if (root.querySelectorAll(".gui-agent-card").length >= rows.length) break;
		await sleep(50);
	}
	await sleep(120);
	const card = [...root.querySelectorAll<HTMLElement>(".gui-agent-card")].find(node =>
		node.textContent?.includes(`(${id})`),
	);
	const view = [...(card?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
		button => button.textContent?.trim() === t("settings.modesView"),
	);
	view?.click();
	for (let i = 0; i < 60; i++) {
		if (document.querySelector(".gui-modes-view-dialog .gui-modes-view-body") !== null) break;
		await sleep(50);
	}
	// Wait past the dialog entrance + height-morph spring so the header-top
	// before/after comparison measures scrolling, not the settle animation.
	await sleep(700);
	const dialog = document.querySelector<HTMLElement>(".gui-modes-view-dialog");
	const body = dialog?.querySelector<HTMLElement>(".gui-modes-view-body");
	const head = dialog?.querySelector<HTMLElement>(".gui-dialog-head");
	if (body && head) {
		const before = Math.round(head.getBoundingClientRect().top);
		root.dataset.headerTopBefore = String(before);
		if (scrollToBottom) {
			body.scrollTop = body.scrollHeight;
			await sleep(180);
		}
		root.dataset.headerTopAfter = String(Math.round(head.getBoundingClientRect().top));
	}
	await sleep(80);
}

function detailMetrics(): Record<string, unknown> {
	const root = document.getElementById("root");
	const dialog = document.querySelector<HTMLElement>(".gui-modes-view-dialog");
	const head = dialog?.querySelector<HTMLElement>(".gui-dialog-head");
	const body = dialog?.querySelector<HTMLElement>(".gui-modes-view-body");
	const cards = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-card") ?? [])];
	const flags = dialog?.querySelector<HTMLElement>('[data-modes-section="flags"]');
	const alerts = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-alert") ?? [])];
	const prompts = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-prompt-text") ?? [])];
	const codeBlocks = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-code-block") ?? [])];
	const rect = dialog?.getBoundingClientRect();
	const bodyRect = body?.getBoundingClientRect();
	const flagsRect = flags?.getBoundingClientRect();
	const headRect = head?.getBoundingClientRect();
	const headerBefore = Number(root?.dataset.headerTopBefore ?? "NaN");
	const headerAfter = Number(root?.dataset.headerTopAfter ?? "NaN");
	const containers = [
		body,
		...cards,
		...prompts,
		...codeBlocks,
		...(dialog?.querySelectorAll<HTMLElement>(
			".gui-modes-array-chips, .gui-modes-setting, .gui-modes-setting-value, .gui-modes-chain-row, .gui-modes-prompt-block, .gui-modes-flag-row, .gui-modes-chip-cloud, .gui-modes-empty",
		) ?? []),
	].filter((el): el is HTMLElement => el !== null && el !== undefined);
	let containerOverflowX = 0;
	for (const el of containers) {
		if (el.clientWidth <= 0) continue;
		containerOverflowX = Math.max(containerOverflowX, el.scrollWidth - el.clientWidth);
	}
	const maxScroll = body ? Math.max(0, body.scrollHeight - body.clientHeight) : 0;
	const headerChips = [
		...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-view-summary .gui-provider-chip") ?? []),
	].map(chip => chip.textContent?.trim() ?? "");
	const settingsRows = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-setting") ?? [])];
	const toolsSetting = dialog?.querySelector<HTMLElement>('[data-modes-setting="tools.disabled"]');
	const promptBlocks = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-prompt-block") ?? [])];
	const chainRows = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-chain-row") ?? [])];
	const extChips = [...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-ext-chip") ?? [])];
	const emptyValueKinds = [...(dialog?.querySelectorAll<HTMLElement>("[data-modes-empty]") ?? [])].map(
		el => el.dataset.modesEmpty ?? "",
	);
	const flagValues = Object.fromEntries(
		[...(dialog?.querySelectorAll<HTMLElement>(".gui-modes-flag-row") ?? [])].map(row => [
			row.dataset.modesFlag ?? "",
			row.querySelector(".gui-modes-flag-value")?.textContent?.trim() ?? "",
		]),
	);
	const promptScrollLines = prompts.map(pre => `${Math.round(pre.clientHeight)}/${pre.scrollHeight}`);
	const bodyGap = bodyRect && flagsRect ? Math.round(bodyRect.bottom - flagsRect.bottom) : null;
	return {
		elements: { dialog: readElement(dialog), body: readElement(body ?? null) },
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		dialogRect: rect
			? {
					x: Math.round(rect.x),
					y: Math.round(rect.y),
					w: Math.round(rect.width),
					h: Math.round(rect.height),
					bottom: Math.round(rect.bottom),
				}
			: null,
		dialogOverflowLeft: rect ? Math.max(0, Math.round(-rect.left)) : 0,
		dialogOverflowRight: rect ? Math.max(0, Math.round(rect.right - window.innerWidth)) : 0,
		dialogOverflowTop: rect ? Math.max(0, Math.round(-rect.top)) : 0,
		dialogOverflowBottom: rect ? Math.max(0, Math.round(rect.bottom - window.innerHeight)) : 0,
		dialogViewportGap: rect
			? Math.round(Math.min(rect.left, window.innerWidth - rect.right, rect.top, window.innerHeight - rect.bottom))
			: 0,
		viewportOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
		dialogOverflowX: dialog ? Math.max(0, dialog.scrollWidth - dialog.clientWidth) : 0,
		bodyOverflowX: body ? Math.max(0, body.scrollWidth - body.clientWidth) : 0,
		containerOverflowX,
		headerFixed: head && body && head.nextElementSibling === body ? 1 : 0,
		headerTopBefore: Number.isFinite(headerBefore) ? headerBefore : null,
		headerTopAfter: Number.isFinite(headerAfter) ? headerAfter : null,
		headerTopDelta:
			Number.isFinite(headerBefore) && Number.isFinite(headerAfter) ? Math.abs(headerAfter - headerBefore) : null,
		headBottom: headRect ? Math.round(headRect.bottom) : null,
		bodyClientHeight: body?.clientHeight ?? 0,
		bodyScrollHeight: body?.scrollHeight ?? 0,
		bodyScrolls: body && body.scrollHeight > body.clientHeight + 1 ? 1 : 0,
		bodyScrollTop: body ? Math.round(body.scrollTop) : 0,
		bodyMaxScroll: Math.round(maxScroll),
		bodyAtBottom: body && maxScroll > 0 && body.scrollTop >= maxScroll - 2 ? 1 : 0,
		flagsVisibleAfterScroll:
			flags && bodyRect && flagsRect && flagsRect.top >= bodyRect.top - 1 && flagsRect.bottom <= bodyRect.bottom + 1
				? 1
				: 0,
		bodyBottomGap: bodyGap,
		headerTitle: dialog?.querySelector(".gui-modes-view-title")?.textContent?.trim() ?? "",
		headerName: dialog?.querySelector(".gui-modes-view-name")?.textContent?.trim() ?? "",
		headerId: dialog?.querySelector(".gui-modes-view-id")?.textContent?.trim() ?? "",
		headerChips,
		ariaLabelledBy: dialog?.getAttribute("aria-labelledby") ?? "",
		ariaDescribedBy: dialog?.getAttribute("aria-describedby") ?? "",
		closeButtonLabel:
			dialog?.querySelector<HTMLButtonElement>(".gui-modes-view-close")?.getAttribute("aria-label") ?? "",
		chainRows: chainRows.length,
		chainRootChips: dialog?.querySelectorAll("[data-modes-chain-root] .gui-provider-chip").length ?? 0,
		chainParentLabels: dialog?.querySelectorAll(".gui-modes-chain-rel").length ?? 0,
		chainRow: readElement(chainRows[0] ?? null),
		promptBlocks: promptBlocks.length,
		promptScrolls: prompts.filter(pre => pre.scrollHeight > pre.clientHeight + 1).length,
		maxPromptClientHeight: prompts.reduce((max, pre) => Math.max(max, Math.round(pre.clientHeight)), 0),
		promptScrollLines,
		expandButtons: dialog?.querySelectorAll("[data-modes-prompt-expand]").length ?? 0,
		promptText: readElement(prompts[0] ?? null),
		codeBlockCount: codeBlocks.length,
		codeBlockScrolls: codeBlocks.filter(code => code.scrollHeight > code.clientHeight + 1).length,
		maxCodeClientHeight: codeBlocks.reduce((max, code) => Math.max(max, Math.round(code.clientHeight)), 0),
		settingRows: settingsRows.length,
		settingKeys: settingsRows.map(row => row.dataset.modesSetting ?? ""),
		settingKinds: settingsRows.map(row => row.dataset.modesSettingKind ?? ""),
		toolsChips: toolsSetting?.querySelectorAll(".gui-modes-item-chip").length ?? 0,
		toolsRawJson: body?.textContent?.includes(JSON.stringify(TOOL_DISABLED).slice(0, 36)) ? 1 : 0,
		arrayChipRows: dialog?.querySelectorAll("[data-modes-setting-chips]").length ?? 0,
		emptyValueKinds,
		emptyCopyCount: dialog?.querySelectorAll(".gui-modes-empty").length ?? 0,
		extensionsChips: extChips.length,
		extensionsCoreOnly: dialog
			?.querySelector(".gui-modes-empty--inset")
			?.textContent?.includes(t("settings.modesExtensionsNone"))
			? 1
			: 0,
		extensionsAllNote: dialog
			?.querySelector(".gui-modes-inline-note")
			?.textContent?.includes(t("settings.modesExtensionsAll"))
			? 1
			: 0,
		alerts: alerts.length,
		cycleAlert: dialog?.querySelectorAll('[data-modes-diagnostic="cycle"]').length ?? 0,
		missingAlert: dialog?.querySelectorAll('[data-modes-diagnostic="missing"]').length ?? 0,
		truncatedAlert: dialog?.querySelectorAll('[data-modes-diagnostic="truncated"]').length ?? 0,
		alertRoleCount: body?.querySelectorAll('.gui-modes-diagnostics [role="alert"]').length ?? 0,
		diagnosticsFirst: body?.firstElementChild?.classList.contains("gui-modes-diagnostics") ? 1 : 0,
		diagnosticText: alerts.map(alert => alert.textContent?.trim() ?? ""),
		flagRows: dialog?.querySelectorAll(".gui-modes-flag-row").length ?? 0,
		flagPromptComplete: flagValues.promptComplete ?? "",
		flagRuntimeContext: flagValues.runtimeContext ?? "",
		flagModelRole: flagValues.modelRole ?? "",
		flagSection: readElement(flags ?? null),
		footerNote: dialog?.querySelector(".gui-modes-footnote")?.textContent?.trim() ?? "",
	};
}

export default {
	"w553-minimal-detail": {
		capture: "viewport",
		async render(root) {
			await openDetail(root, "minimal", true);
		},
		measure: detailMetrics,
		expect: {
			headerFixed: 1,
			headerTopDelta: 0,
			bodyScrolls: 1,
			bodyAtBottom: 1,
			flagsVisibleAfterScroll: 1,
			dialogOverflowLeft: 0,
			dialogOverflowRight: 0,
			dialogOverflowTop: 0,
			dialogOverflowBottom: 0,
			viewportOverflowX: 0,
			dialogOverflowX: 0,
			bodyOverflowX: 0,
			containerOverflowX: 0,
			headerTitle: t("settings.modesViewTitle"),
			headerName: "极简模式",
			headerId: "minimal",
			headerChips: [t("settings.modesBuiltinBadge"), t("settings.modesViewDefaultBadge")],
			ariaLabelledBy: "gui-modes-view-title",
			ariaDescribedBy: "gui-modes-view-desc",
			closeButtonLabel: t("settings.close"),
			toolsChips: TOOL_DISABLED.length,
			toolsRawJson: 0,
			arrayChipRows: 2,
			emptyValueKinds: ["array", "object"],
			promptBlocks: 2,
			promptScrolls: 1,
			maxPromptClientHeight: { max: 150 },
			expandButtons: 0,
			codeBlockCount: 1,
			codeBlockScrolls: 1,
			maxCodeClientHeight: { max: 178 },
			settingRows: 8,
			settingKinds: ["array", "array", "boolean", "number", "array", "object", "object", "string"],
			chainRows: 1,
			chainRootChips: 1,
			flagRows: 3,
			alerts: 0,
		},
	},
	"w553-work-detail": {
		capture: "viewport",
		async render(root) {
			await openDetail(root, "work", true);
		},
		measure: detailMetrics,
		expect: {
			headerFixed: 1,
			headerTopDelta: 0,
			flagsVisibleAfterScroll: 1,
			dialogOverflowLeft: 0,
			dialogOverflowRight: 0,
			dialogOverflowTop: 0,
			dialogOverflowBottom: 0,
			viewportOverflowX: 0,
			bodyOverflowX: 0,
			containerOverflowX: 0,
			headerName: "工作模式",
			headerId: "work",
			headerChips: [t("settings.modesBuiltinBadge")],
			promptBlocks: 1,
			promptScrolls: 0,
			expandButtons: 0,
			settingRows: 1,
			arrayChipRows: 1,
			settingKinds: ["array"],
			chainRows: 1,
			extensionsAllNote: 1,
			flagRows: 3,
			alerts: 0,
			emptyCopyCount: 0,
		},
	},
	"w553-custom-chain": {
		capture: "viewport",
		async render(root) {
			await openDetail(root, "custom-chain");
		},
		measure: detailMetrics,
		expect: {
			headerFixed: 1,
			headerTopDelta: 0,
			dialogOverflowLeft: 0,
			dialogOverflowRight: 0,
			dialogOverflowTop: 0,
			dialogOverflowBottom: 0,
			viewportOverflowX: 0,
			dialogOverflowX: 0,
			bodyOverflowX: 0,
			containerOverflowX: 0,
			headerName: "我的组合",
			headerId: "custom-chain",
			headerChips: [t("settings.modesCustomBadge")],
			chainRows: 3,
			chainRootChips: 1,
			chainParentLabels: 2,
			promptBlocks: 3,
			extensionsChips: 3,
			extensionsCoreOnly: 0,
			extensionsAllNote: 0,
			settingRows: 4,
			settingKinds: ["array", "number", "array", "object"],
			flagRows: 3,
			flagPromptComplete: t("settings.modesViewFlagOff"),
			flagRuntimeContext: t("settings.modesViewFlag"),
			flagModelRole: "fast",
			alerts: 0,
		},
	},
	"w553-diagnostics": {
		capture: "viewport",
		async render(root) {
			await openDetail(root, "cycle-a");
		},
		measure: detailMetrics,
		expect: {
			headerFixed: 1,
			headerTopDelta: 0,
			dialogOverflowLeft: 0,
			dialogOverflowRight: 0,
			dialogOverflowTop: 0,
			dialogOverflowBottom: 0,
			viewportOverflowX: 0,
			bodyOverflowX: 0,
			containerOverflowX: 0,
			headerName: "循环预设",
			headerId: "cycle-a",
			headerChips: [t("settings.modesCustomBadge")],
			alerts: 2,
			cycleAlert: 1,
			missingAlert: 1,
			alertRoleCount: 2,
			diagnosticsFirst: 1,
			chainRows: 2,
			promptBlocks: 0,
			promptScrolls: 0,
			settingRows: 0,
			emptyCopyCount: 3,
			extensionsCoreOnly: 1,
			flagRows: 3,
			flagPromptComplete: t("settings.modesViewFlagOff"),
			flagRuntimeContext: t("settings.modesViewFlagOff"),
			flagModelRole: t("settings.modesViewModelRoleNone"),
		},
	},
	"w553-empty-detail": {
		capture: "viewport",
		async render(root) {
			await openDetail(root, "blank");
		},
		measure: detailMetrics,
		expect: {
			headerFixed: 1,
			headerTopDelta: 0,
			bodyScrolls: 0,
			bodyBottomGap: { max: 24 },
			flagsVisibleAfterScroll: 1,
			dialogOverflowLeft: 0,
			dialogOverflowRight: 0,
			dialogOverflowTop: 0,
			dialogOverflowBottom: 0,
			viewportOverflowX: 0,
			bodyOverflowX: 0,
			containerOverflowX: 0,
			headerName: "空白预设",
			headerId: "blank",
			headerChips: [t("settings.modesCustomBadge")],
			chainRows: 1,
			promptBlocks: 0,
			settingRows: 0,
			emptyCopyCount: 2,
			extensionsAllNote: 1,
			alerts: 0,
			flagRows: 3,
		},
	},
} satisfies Record<string, GuiScenario>;
