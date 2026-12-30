import { ToolCard } from "@musepi/client-core/src/components/transcript/ToolCard";
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core/src/i18n/index.js";
import { ToolView } from "@musepi/client-core/src/tool-render/ToolView";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
/**
 * W487 — tool card visual language probe.
 *
 * Real components + real stylesheets (`tool-render.css`, `transcript.css`,
 * `app-document-view.css` via the probe's shared sheet list):
 *  - library-*: real `ToolCard` for library app cards (save / update / pin),
 *    fallback icon cover, catalogue list and error state;
 *  - bash-*: real `ToolView` generic tool card, running / succeeded / failed;
 *  - round-collapsed: real `Transcript` with a closed round — the process
 *    tool hides inside the round fold while the library deliverable stays.
 *
 * Frames are captured at desktop (~1180) and narrow (~640) widths, light and
 * dark. `--dsf 1` keeps the sandboxed preview iframe at real scale.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const APP_ID = "la_0123456789abcdef";
const APP_ID_2 = "la_fedcba9876543210";
const APP_DESC = "把昨天的进展整理成一页，打开就能看。";

const PREVIEW_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#2a241c;background:#f6f1e7}
body{padding:18px 22px;display:flex;flex-direction:column;gap:10px}
header{display:flex;align-items:baseline;justify-content:space-between}
h1{margin:0;font-size:21px;font-weight:650;letter-spacing:-.02em}
.date{font-size:11px;color:#8a7c69}
.hero{border-radius:13px;padding:11px 14px;background:linear-gradient(135deg,#f5d690,#e9b457);color:#2c1f0c;display:flex;justify-content:space-between;align-items:center;box-shadow:0 6px 16px rgba(120,80,20,.16)}
.hero .k{font-size:17px;font-weight:650}.hero .s{font-size:11px;opacity:.75;margin-top:2px}
.hero .pill{font-size:10px;padding:3px 9px;border-radius:999px;background:rgba(255,255,255,.55);font-weight:600;white-space:nowrap}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:9px}
.card{border-radius:11px;padding:8px 11px;background:#fffdf8;border:1px solid #eadfce}
.card b{display:block;font-size:17px;font-weight:650}.card span{font-size:10.5px;color:#8b7d69}
.rows{display:flex;flex-direction:column;gap:5px;margin-top:1px}
.row{display:flex;align-items:center;gap:8px;font-size:11.5px;color:#4b4032}
.dot{width:6px;height:6px;border-radius:50%;background:#d9a441;flex:none}
</style></head><body><header><h1>晨间简报</h1><span class="date">12 月 17 日 · 周四</span></header><section class="hero"><div><div class="k">3 项进展 · 1 项待确认</div><div class="s">昨日完成 6 个任务，发布说明已就绪</div></div><span class="pill">已同步</span></section><div class="grid"><div class="card"><b>6</b><span>已完成任务</span></div><div class="card"><b>2</b><span>进行中</span></div><div class="card"><b>1</b><span>需要你确认</span></div></div><div class="rows"><div class="row"><span class="dot"></span>发布说明：测试结果已补齐</div><div class="row"><span class="dot"></span>设计走查：资料库卡视觉升级</div></div></body></html>`;

function app(overrides: Record<string, unknown> = {}) {
	return {
		id: APP_ID,
		name: "晨间简报",
		description: APP_DESC,
		rev: 2,
		revisions: [],
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		...overrides,
	};
}

function preview(rev: number) {
	return { renderer: "html", content: PREVIEW_HTML, rev, artifactKind: "page" };
}

const SAVE = {
	args: { action: "save", dir: "artifacts/morning-brief", name: "晨间简报", description: APP_DESC },
	result: {
		content: [{ type: "text", text: "Saved 晨间简报 (v3)." }],
		details: { action: "save", created: true, app: app(), preview: preview(2) },
	},
};

const UPDATE = {
	args: { action: "update", id: APP_ID },
	result: {
		content: [{ type: "text", text: "Updated app 晨间简报 — Version 4" }],
		details: {
			action: "update",
			app: app({
				name: "晨间简报 · 周报",
				description: "每周一把本周进展汇成一页，含指标与待办。",
				rev: 3,
				pinnedRev: 2,
			}),
			preview: preview(2),
		},
	},
};

const PIN = {
	args: { action: "pin", id: APP_ID, rev: 1 },
	result: {
		content: [{ type: "text", text: "Pinned 晨间简报 to Version 2" }],
		details: { action: "pin", app: app({ rev: 3, pinnedRev: 1 }), preview: preview(1) },
	},
};

const SAVE_FALLBACK = {
	args: SAVE.args,
	result: {
		content: [{ type: "text", text: "Saved 晨间简报 (v1)." }],
		details: { action: "save", created: true, app: app({ rev: 0, revisions: [] }) },
	},
};

const LIST = {
	args: { action: "list", query: "", category: "all" },
	result: {
		content: [{ type: "text", text: "Library (12 items)" }],
		details: {
			action: "list",
			counts: { all: 12, app: 3, board: 2, artifact: 2, doc: 1, image: 0, video: 0, audio: 0, file: 1, skill: 3 },
			items: [
				{
					id: `app:${APP_ID}`,
					kind: "app",
					category: "app",
					title: "晨间简报",
					owner: { kind: "bot", name: "小研" },
				},
				{
					id: `app:${APP_ID_2}`,
					kind: "app",
					category: "app",
					title: "发布清单",
					owner: { kind: "bot", name: "排障" },
				},
				{
					id: "artifact:/proj::artifacts/status",
					kind: "artifact",
					category: "artifact",
					title: "项目周报",
					owner: { kind: "workspace", name: "proj" },
				},
				{ id: "board:main", kind: "board", category: "board", title: "指挥官看板", owner: { kind: "global" } },
				{
					id: "file:/proj::notes/roadmap.md",
					kind: "file",
					category: "doc",
					title: "路线图",
					owner: { kind: "workspace", name: "proj" },
				},
				{
					id: "skill:bot-a:design-review",
					kind: "skill",
					category: "skill",
					title: "视觉走查",
					owner: { kind: "bot", name: "小研" },
				},
				{
					id: "app:la_bbbbbbbbbbbbbbbb",
					kind: "app",
					category: "app",
					title: "周报助手",
					owner: { kind: "bot", name: "小研" },
				},
				{ id: "board:ops", kind: "board", category: "board", title: "发布节奏", owner: { kind: "global" } },
				{
					id: "file:/proj::assets/cover.png",
					kind: "file",
					category: "image",
					title: "封面图",
					owner: { kind: "workspace", name: "proj" },
				},
			],
		},
	},
};

const LIBRARY_ERROR = {
	args: { action: "save", dir: "artifacts/missing", name: "晨间简报" },
	result: {
		content: [{ type: "text", text: "library: save needs dir (the artifact directory relative to the session cwd)" }],
		details: { action: "save", error: "save needs dir (the artifact directory relative to the session cwd)" },
		isError: true,
	},
};

const BASH_RUNNING = {
	args: { command: "bun test packages/client-core/test/tool-view.test.tsx" },
	partial:
		"$ bun test packages/client-core/test/tool-view.test.tsx\n(pass) ToolView xd:// dispatches > renders successful execute-mode xdev writes",
};

const BASH_OK = {
	args: { command: "git status --short" },
	result: {
		content: [
			{
				type: "text",
				text: " M apps/desktop/src/app.tsx\n M packages/client-core/src/tool-render/ToolView.tsx\n?? packages/client-core/src/tool-render/tools/library.tsx\n?? apps/desktop/scripts/gui-probe-scenarios/w487-tool-cards.tsx",
			},
		],
		details: { exitCode: 0 },
	},
};

const BASH_ERROR = {
	args: { command: "bun test packages/client-core/test/tool-view.test.tsx" },
	result: {
		content: [
			{
				type: "text",
				text: '(fail) ToolView xd:// dispatches > renders xd://resolve apply cards\nerror: expect(received).toContain(expected)\nExpected to contain: "tv-badge--ok"\nReceived: "tv-badge--warn"\n  at tool-view.test.tsx:61:24\n\n 1 fail\n 15 pass',
			},
		],
		isError: true,
		details: { exitCode: 1 },
	},
};

function Stage({ children }: { children: ReactNode }) {
	return (
		<div
			data-w487-stage
			style={
				{
					width: "100%",
					maxWidth: 720,
					padding: "18px 20px 22px",
					boxSizing: "border-box",
					background: "var(--color-bg)",
					color: "var(--color-text)",
					display: "flex",
					flexDirection: "column",
					gap: 12,
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

function Cards({ children }: { children: ReactNode }) {
	return (
		<div className="gui-transcript">
			<div
				className="tr-root"
				data-message-layout="flat"
				style={{ display: "flex", flexDirection: "column", gap: 10 }}
			>
				<div style={{ fontSize: 12.5, color: "var(--color-text-muted)" }}>小研 · 刚刚</div>
				{children}
			</div>
		</div>
	);
}

function prepareRoot(root: HTMLElement): void {
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	document.body.style.background = "var(--color-bg)";
	const maxWidth = getComputedStyle(root).maxWidth;
	root.style.width = maxWidth;
	root.style.maxWidth = "none";
	root.style.background = "var(--color-bg)";
	root.style.color = "var(--color-text)";
}

async function renderLibrary(root: HTMLElement, fixture: { args: unknown; result: unknown }): Promise<void> {
	prepareRoot(root);
	setLocale(getLocaleSnapshot());
	await mount(
		<Stage>
			<Cards>
				<ToolCard toolCallId="call_lib" name="library" args={fixture.args} result={fixture.result as never} />
			</Cards>
		</Stage>,
		root,
	);
	await sleep(320);
}

async function renderBash(root: HTMLElement, mode: "running" | "ok" | "error"): Promise<void> {
	prepareRoot(root);
	setLocale(getLocaleSnapshot());
	const fixture = mode === "running" ? BASH_RUNNING : mode === "error" ? BASH_ERROR : BASH_OK;
	await mount(
		<Stage>
			<Cards>
				{mode === "running" ? (
					<ToolView
						name="bash"
						running
						defaultOpen
						startedAt={Date.now() - 4200}
						args={fixture.args}
						partial={BASH_RUNNING.partial}
					/>
				) : (
					<ToolView
						name="bash"
						defaultOpen
						args={fixture.args}
						result={(fixture as { result: unknown }).result as never}
					/>
				)}
			</Cards>
		</Stage>,
		root,
	);
	await sleep(320);
}

/* ── real Transcript fixture for a closed round ─────────────────────────── */

let seq = 0;
const BASE = 1_700_000_000_000;
const ts = () => BASE + ++seq * 1000;
const iso = () => new Date(ts()).toISOString();
function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0.02 } };
}

function roundEntries(): SessionEntry[] {
	seq = 0;
	const list: SessionEntry[] = [];
	list.push({
		type: "message",
		id: "w487-u1",
		parentId: null,
		timestamp: iso(),
		message: { role: "user", content: "把晨间简报保存成应用，顺手确认一下测试改动。", timestamp: ts() },
	} as unknown as SessionEntry);
	list.push({
		type: "message",
		id: "w487-a1",
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			content: [
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "git status --short" } },
				{ type: "toolCall", id: "c2", name: "library", arguments: SAVE.args },
			],
			model: "deepseek/deepseek-v4.1",
			usage: usage(),
			stopReason: "toolUse",
			timestamp: ts(),
		},
	} as unknown as SessionEntry);
	for (const tool of [
		{ id: "c1", name: "bash", result: BASH_OK.result },
		{ id: "c2", name: "library", result: SAVE.result },
	]) {
		list.push({
			type: "message",
			id: `w487-r-${tool.id}`,
			parentId: null,
			timestamp: iso(),
			message: {
				role: "toolResult",
				toolCallId: tool.id,
				toolName: tool.name,
				content: tool.result.content,
				details: tool.result.details,
				isError: false,
				timestamp: ts(),
			},
		} as unknown as SessionEntry);
	}
	list.push({
		type: "message",
		id: "w487-a2",
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "已保存为应用，测试文件也改好了。" }],
			model: "deepseek/deepseek-v4.1",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts(),
		},
	} as unknown as SessionEntry);
	return list;
}

async function renderRoundCollapsed(root: HTMLElement): Promise<void> {
	prepareRoot(root);
	setLocale(getLocaleSnapshot());
	const entries = roundEntries();
	await mount(
		<Stage>
			<div
				className="gui-transcript"
				style={{ display: "flex", flexDirection: "column", minHeight: 0 } as CSSProperties}
			>
				<div className="tr-root" data-message-layout="flat">
					<Transcript
						entries={entries}
						stream={null}
						streamDone
						activeTools={new Map()}
						working={false}
						sessionKey="w487-tool-cards-probe"
						onOpenTrace={() => {}}
						defaultRoundFoldExpanded={false}
					/>
				</div>
			</div>
		</Stage>,
		root,
	);
	await sleep(900);
}

/* ── measurements ───────────────────────────────────────────────────────── */

function shownText(scope: ParentNode | null): string {
	if (!scope) return "";
	const walker = document.createTreeWalker(scope as Node, NodeFilter.SHOW_TEXT);
	const parts: string[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = (node as Text).parentElement;
		if (!parent || parent.closest("[hidden], [aria-hidden='true'], style, script")) continue;
		const text = node.nodeValue?.trim();
		if (text) parts.push(text);
	}
	return parts.join(" ");
}

function boxOf(el: Element | null | undefined) {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}

function measureCommon(body: ParentNode) {
	const stage = body.querySelector<HTMLElement>("[data-w487-stage]");
	const card = body.querySelector<HTMLElement>(".tv-card");
	const head = body.querySelector<HTMLElement>(".tv-head");
	const bodyEl = body.querySelector<HTMLElement>(".tv-body");
	const cardStyle = card ? getComputedStyle(card) : null;
	const headStyle = head ? getComputedStyle(head) : null;
	const bodyStyle = bodyEl ? getComputedStyle(bodyEl) : null;
	const railStyle = bodyEl ? getComputedStyle(bodyEl, "::before") : null;
	const nameEl = body.querySelector<HTMLElement>(".tv-name");
	const nameStyle = nameEl ? getComputedStyle(nameEl) : null;
	const iconEl = body.querySelector<HTMLElement>(".tv-tool-icon svg");
	const metaEl = body.querySelector<HTMLElement>(".tv-meta");
	const metaStyle = metaEl ? getComputedStyle(metaEl) : null;
	const libraryCard = body.querySelector<HTMLElement>(".tv-card--library");
	const preview = body.querySelector<HTMLElement>("[data-library-preview]");
	const iframe = preview?.querySelector<HTMLIFrameElement>("iframe");
	const previewStyle = preview ? getComputedStyle(preview) : null;
	return {
		stageWidth: stage ? Math.round(stage.getBoundingClientRect().width) : 0,
		stageHeight: stage ? Math.round(stage.getBoundingClientRect().height) : 0,
		stageOverflowX: stage ? stage.scrollWidth > stage.clientWidth + 1 : false,
		bodyOverflowX: document.body.scrollWidth > document.body.clientWidth + 1,
		cardCount: body.querySelectorAll(".tv-card").length,
		libraryCard: libraryCard !== null,
		cardClass: card?.className ?? "",
		cardRadius: cardStyle?.borderTopLeftRadius ?? "",
		cardBackground: cardStyle?.backgroundColor ?? "",
		cardFontFamily: cardStyle?.fontFamily ?? "",
		cardBorderTopWidth: cardStyle?.borderTopWidth ?? "",
		headPresent: head !== null,
		headAriaExpanded: head?.getAttribute("aria-expanded") ?? null,
		headHeight: head ? Math.round(head.getBoundingClientRect().height) : 0,
		headPadding: headStyle?.padding ?? "",
		chevronCount: body.querySelectorAll(".tv-chev").length,
		foldButtonCount: body.querySelectorAll(".tv-head[aria-expanded], button.tv-head").length,
		bodyPresent: bodyEl !== null,
		bodyBorderTopWidth: bodyStyle?.borderTopWidth ?? "",
		bodyBorderTopStyle: bodyStyle?.borderTopStyle ?? "",
		bodyPaddingLeft: bodyStyle?.paddingLeft ?? "",
		bodyPaddingTop: bodyStyle?.paddingTop ?? "",
		bodyRailWidth: railStyle?.width ?? "",
		bodyRailBg: railStyle?.backgroundColor ?? "",
		bodyRailContent: railStyle?.content ?? "",
		nameFontSize: nameStyle?.fontSize ?? "",
		nameFontFamily: nameStyle?.fontFamily ?? "",
		nameFontWeight: nameStyle?.fontWeight ?? "",
		toolIconSize: iconEl ? Math.round(iconEl.getBoundingClientRect().width) : 0,
		metaText: metaEl?.textContent?.trim() ?? "",
		metaFontSize: metaStyle?.fontSize ?? "",
		metaRadius: metaStyle?.borderTopLeftRadius ?? "",
		metaBackground: metaStyle?.backgroundColor ?? "",
		spinPresent: body.querySelector(".tv-spin") !== null,
		statusPresent: body.querySelector(".tv-status") !== null,
		libraryHead: body.querySelector("[data-library-card] .tv-head") !== null,
		libraryBodyWrap: body.querySelector("[data-library-card] .tv-body") !== null,
		libraryChevron: body.querySelector("[data-library-card] .tv-chev") !== null,
		libraryAriaExpanded: body.querySelector("[data-library-card] [aria-expanded]") !== null,
		previewPresent: preview !== null,
		previewRenderer: preview?.getAttribute("data-library-preview") ?? "",
		previewBox: boxOf(preview),
		previewRatio:
			preview && previewStyle
				? +(preview.getBoundingClientRect().width / Math.max(1, preview.getBoundingClientRect().height)).toFixed(2)
				: 0,
		previewIframe: iframe != null,
		previewSandbox: iframe?.getAttribute("sandbox") ?? "",
		previewIframeSize: iframe
			? { w: Math.round(iframe.getBoundingClientRect().width), h: Math.round(iframe.getBoundingClientRect().height) }
			: null,
		coverPresent: body.querySelector(".tv-library-cover") !== null,
		coverBox: boxOf(body.querySelector<HTMLElement>(".tv-library-cover")),
		appName: body.querySelector(".tv-library-app-name")?.textContent?.trim() ?? "",
		versionText: body.querySelector(".tv-library-app-version")?.textContent?.trim() ?? "",
		versionKind: body.querySelector(".tv-library-app-version")?.getAttribute("data-library-version") ?? "",
		statusText: body.querySelector(".tv-library-app-status")?.textContent?.trim() ?? "",
		descText: body.querySelector(".tv-library-app-desc")?.textContent?.trim() ?? "",
		openButtonText: body.querySelector(".tv-library-open")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
		openButtonBox: boxOf(body.querySelector<HTMLElement>(".tv-library-open")),
		openButtonRadius: body.querySelector(".tv-library-open")
			? getComputedStyle(body.querySelector(".tv-library-open")!).borderTopLeftRadius
			: "",
		openButtonFontSize: body.querySelector(".tv-library-open")
			? getComputedStyle(body.querySelector(".tv-library-open")!).fontSize
			: "",
		listRows: body.querySelectorAll(".tv-library-item").length,
		totalText: body.querySelector(".tv-library-total")?.textContent?.trim() ?? "",
		emptyText: body.querySelector(".tv-library-empty")?.textContent?.trim() ?? "",
		errorText: body.querySelector(".tv-library-error")?.textContent?.trim() ?? "",
		cardError: card?.classList.contains("tv-card--error") ?? false,
		roundFoldPresent: body.querySelector(".tr-round-fold") !== null,
		roundFoldText: body.querySelector(".tr-round-fold")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 120) ?? "",
		roundFoldCards: body.querySelectorAll(".tr-round-fold .tv-card, .tr-fold-slot .tv-card").length,
		visibleLibraryInClosedRound: (() => {
			const el = body.querySelector<HTMLElement>("[data-library-card]");
			if (!el) return false;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
		})(),
		visibleGenericInClosedRound: (() => {
			const el = body.querySelector<HTMLElement>(".tv-card:not(.tv-card--library)");
			if (!el) return false;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
		})(),
		shownText: shownText(stage).slice(0, 260),
	};
}

function libraryScenario(fixture: { args: unknown; result: unknown }) {
	return {
		render: (root: HTMLElement) => renderLibrary(root, fixture),
		measure: measureCommon,
	};
}

function bashScenario(mode: "running" | "ok" | "error") {
	return {
		render: (root: HTMLElement) => renderBash(root, mode),
		measure: measureCommon,
	};
}

// Each entry carries its literal `capture` beside the scenario key: the probe
// reads that selector from source rather than importing the module.
export default {
	"w487-library-save": {
		capture: "[data-w487-stage]",
		...libraryScenario(SAVE),
		expect: {
			libraryCard: true,
			libraryHead: false,
			libraryBodyWrap: false,
			libraryChevron: false,
			libraryAriaExpanded: false,
			headPresent: false,
			bodyPresent: false,
			cardRadius: "16px",
			previewPresent: true,
			previewRenderer: "html",
			previewIframe: true,
			previewSandbox: "allow-scripts",
			coverPresent: false,
			appName: "晨间简报",
			versionText: "最新 · 版本 3",
			versionKind: "latest",
			statusText: "新应用已保存",
			openButtonText: "打开应用→",
			openButtonRadius: "9999px",
			openButtonFontSize: "13px",
			stageOverflowX: false,
		},
	},
	"w487-library-update": {
		capture: "[data-w487-stage]",
		...libraryScenario(UPDATE),
		expect: {
			libraryCard: true,
			libraryHead: false,
			previewPresent: true,
			previewRenderer: "html",
			appName: "晨间简报 · 周报",
			versionText: "固定 · 版本 3",
			versionKind: "pinned",
			statusText: "已保存为新版本",
			openButtonText: "打开应用→",
			stageOverflowX: false,
		},
	},
	"w487-library-pin": {
		capture: "[data-w487-stage]",
		...libraryScenario(PIN),
		expect: {
			libraryCard: true,
			libraryHead: false,
			previewPresent: true,
			versionText: "固定 · 版本 2",
			versionKind: "pinned",
			statusText: "已固定此版本",
			openButtonText: "打开应用→",
			stageOverflowX: false,
		},
	},
	"w487-library-fallback": {
		capture: "[data-w487-stage]",
		...libraryScenario(SAVE_FALLBACK),
		expect: {
			libraryCard: true,
			libraryHead: false,
			previewPresent: false,
			previewIframe: false,
			coverPresent: true,
			appName: "晨间简报",
			versionText: "最新 · 版本 1",
			statusText: "新应用已保存",
			openButtonText: "打开应用→",
			stageOverflowX: false,
		},
	},
	"w487-library-list": {
		capture: "[data-w487-stage]",
		...libraryScenario(LIST),
		expect: {
			libraryCard: true,
			libraryHead: false,
			libraryBodyWrap: false,
			listRows: 8,
			totalText: "共 12 项",
			previewPresent: false,
			stageOverflowX: false,
		},
	},
	"w487-library-error": {
		capture: "[data-w487-stage]",
		...libraryScenario(LIBRARY_ERROR),
		expect: {
			libraryCard: true,
			libraryHead: false,
			cardError: true,
			errorText: "资料库调用失败：save needs dir (the artifact directory relative to the session cwd)",
			stageOverflowX: false,
		},
	},
	"w487-bash-running": {
		capture: "[data-w487-stage]",
		...bashScenario("running"),
		expect: {
			libraryCard: false,
			cardCount: 1,
			headPresent: true,
			headHeight: 28,
			headAriaExpanded: "true",
			chevronCount: 1,
			bodyPresent: true,
			bodyBorderTopWidth: "0px",
			bodyRailWidth: "2px",
			bodyPaddingLeft: "23px",
			cardClass: "tv-card",
			cardRadius: "8px",
			nameFontSize: "13px",
			spinPresent: true,
			metaFontSize: "11.5px",
			metaRadius: "9999px",
			stageOverflowX: false,
		},
	},
	"w487-bash-ok": {
		capture: "[data-w487-stage]",
		...bashScenario("ok"),
		expect: {
			libraryCard: false,
			headPresent: true,
			headHeight: 28,
			headAriaExpanded: "true",
			chevronCount: 1,
			bodyBorderTopWidth: "0px",
			bodyRailWidth: "2px",
			cardRadius: "8px",
			nameFontSize: "13px",
			nameFontWeight: "600",
			stageOverflowX: false,
		},
	},
	"w487-bash-error": {
		capture: "[data-w487-stage]",
		...bashScenario("error"),
		expect: {
			libraryCard: false,
			cardError: true,
			headPresent: true,
			headAriaExpanded: "true",
			metaText: "失败",
			metaRadius: "9999px",
			bodyBorderTopWidth: "0px",
			bodyRailWidth: "2px",
			stageOverflowX: false,
		},
	},
	"w487-round-collapsed": {
		capture: "[data-w487-stage]",
		render: (root: HTMLElement) => renderRoundCollapsed(root),
		measure: measureCommon,
		expect: {
			roundFoldPresent: true,
			visibleLibraryInClosedRound: true,
			visibleGenericInClosedRound: false,
			libraryCard: true,
			libraryHead: false,
			libraryAriaExpanded: false,
			previewPresent: true,
			previewIframe: true,
			stageOverflowX: false,
		},
	},
} satisfies Record<string, GuiScenario>;
