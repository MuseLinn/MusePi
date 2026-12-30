import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotLaneLanding } from "@musepi/client-ui-agents/src/client/BotLaneLanding";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
/**
 * W457 follow-ups: bot right panel, computer entries, inline edit geometry,
 * settings subpage chrome/controls, bot-lane landing and pinned tiles.
 *
 * Real BotManagePane / BotComputerPane / BotLaneLanding / BotLanePanel and the
 * shipped cascade are what these measurements read. The before run captures
 * the reported defects; the after run must clear every expectation.
 */
import type { CSSProperties, ReactNode } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const bot = {
	id: "hagen",
	name: "Hagen",
	title: "主理人",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "models.listAvailable")
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "bot.persona") return { identity: "身份", soul: "保持每周简报简短。", user: "用户偏好中文。" };
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "memory.workspace") return { supported: true, files: [{ name: "MEMORY.md", size: 240 }] };
		if (method === "notes.list")
			return { notes: [{ id: "brief", body: "Keep the weekly brief short.\nNext: ship 0.8." }] };
		if (method === "computer.capabilities")
			return { capture: true, ax: true, input: true, screen: { width: 1440, height: 900 } };
		if (method === "session.modes") return { computerEnabled: true };
		if (method === "bot.mcpToken") return { token: "mcp-token-demo" };
		if (method === "bot.mcpEndpoint") return { url: "http://127.0.0.1:4123/mcp" };
		if (method === "bot.webhookSecret") return { secret: "whsec-demo" };
		if (method === "bot.webhookEndpoint") return { url: "http://127.0.0.1:4123/webhook" };
		return { ok: true };
	},
} as never;

function stage(children: ReactNode) {
	return (
		<div
			style={
				{
					width: 380,
					height: 760,
					padding: 12,
					boxSizing: "border-box",
					background: "var(--color-background)",
				} as CSSProperties
			}
		>
			<div
				data-w457-panel
				style={
					{
						width: "100%",
						height: "100%",
						overflow: "auto",
						boxSizing: "border-box",
						borderRadius: 16,
						background: "var(--color-surface)",
					} as CSSProperties
				}
			>
				<PromptProvider>{children}</PromptProvider>
			</div>
		</div>
	);
}

function pane() {
	return <BotManagePane rpc={rpc} bot={bot} onOpenKnowledge={() => {}} />;
}

function round(value: number): number {
	return Math.round(value * 10) / 10;
}

function boxOf(el: Element | null | undefined) {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return {
		x: round(r.x),
		y: round(r.y),
		w: round(r.width),
		h: round(r.height),
		right: round(r.right),
		bottom: round(r.bottom),
	};
}

function textMetrics(el: Element | null | undefined) {
	if (!el) return null;
	const s = getComputedStyle(el);
	return {
		fontFamily: s.fontFamily,
		fontSize: s.fontSize,
		fontWeight: s.fontWeight,
		lineHeight: s.lineHeight,
		letterSpacing: s.letterSpacing,
		textAlign: s.textAlign,
		color: s.color,
		padding: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`,
		border: `${s.borderTopWidth} ${s.borderRightWidth} ${s.borderBottomWidth} ${s.borderLeftWidth}`,
	};
}

function overflowOf(el: Element | null | undefined) {
	if (!el) return null;
	const s = getComputedStyle(el);
	return {
		scrollWidth: el.scrollWidth,
		clientWidth: el.clientWidth,
		delta: el.scrollWidth - el.clientWidth,
		overflowX: s.overflowX,
		overflowY: s.overflowY,
		box: boxOf(el),
	};
}

/** Which single subtree, when temporarily hidden, removes the panel's extra
 *  scrollWidth? Restored immediately; diagnostic only. */
function scrollCulprits(panel: HTMLElement | null): string[] {
	if (!panel) return [];
	const base = panel.scrollWidth;
	const out: string[] = [];
	for (const el of [...panel.querySelectorAll<HTMLElement>("*")]) {
		const prev = el.style.display;
		el.style.display = "none";
		const now = panel.scrollWidth;
		el.style.display = prev;
		if (now < base) {
			out.push(
				`${el.tagName.toLowerCase()}.${el.className || "-"} ::${base}->${now} ps=${getComputedStyle(el, "::before").content}/${getComputedStyle(el, "::after").content}`,
			);
		}
	}
	return out.slice(0, 12);
}

/** Elements extending past the panel's right edge (diagnostic for the
 *  horizontal scrollbar: names the culprit instead of just the delta). */
function offenders(panel: HTMLElement | null, root: ParentNode): string[] {
	if (!panel) return [];
	const edge = panel.getBoundingClientRect().right + 0.5;
	return [...root.querySelectorAll<HTMLElement>("*")]
		.filter(el => {
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.right > edge;
		})
		.slice(0, 12)
		.map(el => `${el.tagName.toLowerCase()}.${el.className || "-"}@${round(el.getBoundingClientRect().right)}`);
}

function inlineSnapshot(root: ParentNode, which: "name" | "title") {
	const viewSel = which === "name" ? "[data-bot-manage-name]" : "[data-bot-manage-title]";
	const inputSel = which === "name" ? "[data-bot-manage-name-input]" : "[data-bot-manage-title-input]";
	const view = root.querySelector<HTMLElement>(viewSel);
	const input = root.querySelector<HTMLElement>(inputSel);
	const field = input?.closest<HTMLElement>(".bm-inline-field");
	const ref = input ?? view;
	return {
		editing: Boolean(input),
		box: boxOf(ref),
		viewBox: boxOf(view),
		inputBox: boxOf(input),
		fieldBox: boxOf(field),
		text: view
			? { ...textMetrics(view), text: view.textContent ?? "", align: getComputedStyle(view).textAlign }
			: null,
		inputText: input
			? { ...textMetrics(input), value: (input as HTMLInputElement).value, align: getComputedStyle(input).textAlign }
			: null,
	};
}

function landingFixture(): ReactNode {
	const landingRpc = {
		request: async (method: string) => {
			if (method === "bot.list")
				return [
					{ id: "kimi", name: "Kimi", title: "调研员", avatar: "orbs", color: "#2563eb", main: true },
					{ id: "nova", name: "Nova", title: "画师", avatar: "punk:notes", color: "#c44e9a" },
				];
			return {};
		},
	} as never;
	return (
		<div
			style={
				{
					width: 560,
					height: 620,
					background: "var(--color-surface)",
					display: "flex",
					flexDirection: "column",
				} as CSSProperties
			}
		>
			<BotLaneLanding rpc={landingRpc} onOpenBot={() => {}} />
		</div>
	);
}

function panelFixture(): ReactNode {
	const bots = [
		{
			id: "alice",
			name: "Alice",
			title: "主理人",
			avatar: "orbs",
			color: "#2563eb",
			main: true,
			pinned: true,
			currentSessionId: "session-alice",
			activity: { text: "在整理本周任务", working: false, updatedAt: 2 },
		},
		{
			id: "bob",
			name: "Bob",
			title: "调研员",
			avatar: "punk:notes",
			color: "#4f7cff",
			pinned: true,
			activity: { text: "在核对资料", working: false, updatedAt: 3 },
		},
		{
			id: "carol",
			name: "Carol",
			avatar: "orbs",
			color: "#c44e9a",
			pinned: true,
			activity: { text: "暂无活动", working: false, updatedAt: 1 },
		},
		{
			id: "dave",
			name: "Dave",
			title: "运营",
			avatar: "orbs",
			color: "#3f8f5a",
			activity: { text: "在跟进发布", working: false, updatedAt: 4 },
		},
	];
	const panelRpc = {
		request: async (method: string) => {
			if (method === "bot.list") return bots;
			if (method === "group.list") return [];
			if (method === "bot.sections") return [];
			if (method === "bot.sectionsSave") return [];
			return {};
		},
		addEventListener: () => () => {},
	} as never;
	return (
		<div
			className="gui-shell"
			style={{ display: "flex", width: 420, height: 700, background: "var(--color-background)" }}
		>
			<div
				className="gui-side-keeper"
				data-panel="bot"
				style={{ "--gui-side-w": "300px", height: 700 } as CSSProperties}
			>
				<div data-contributed-panel="" data-promoted="true" style={{ height: 700 }}>
					<BotLanePanel rpc={panelRpc} sessionId="session-alice" />
				</div>
			</div>
		</div>
	);
}

export default {
	"w457-bot-manage-home": {
		capture: "[data-w457-panel]",
		async render(root: HTMLElement) {
			await mount(stage(pane()), root);
			await sleep(420);
		},
		measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>("[data-w457-panel]");
			const manage = body.querySelector<HTMLElement>(".gui-bot-manage");
			const hero = body.querySelector<HTMLElement>(".gui-bot-manage-head");
			const heroTitle = hero?.getAttribute("title") ?? null;
			const heroRole = hero?.getAttribute("role") ?? null;
			const edit = hero?.querySelector<HTMLElement>("[data-bot-look-edit]");
			const inlineName = body.querySelector<HTMLElement>("[data-bot-manage-name]");
			const inlineTitle = body.querySelector<HTMLElement>("[data-bot-manage-title]");
			const editStyle = edit ? getComputedStyle(edit) : null;
			return {
				panel: overflowOf(panel),
				manage: overflowOf(manage),
				overflowOffenders: offenders(panel, panel ?? body),
				scrollCulprits: scrollCulprits(panel),
				headBox: boxOf(body.querySelector(".gui-bot-manage-head")),
				gearBox: boxOf(body.querySelector(".bm-head-gear")),
				gearStyle: (() => {
					const g = body.querySelector<HTMLElement>(".bm-head-gear");
					if (!g) return null;
					const s = getComputedStyle(g);
					return {
						position: s.position,
						top: s.top,
						right: s.right,
						width: s.width,
						height: s.height,
						margin: s.margin,
						padding: s.padding,
						border: s.border,
						boxSizing: s.boxSizing,
					};
				})(),
				headStyle: (() => {
					const h = body.querySelector<HTMLElement>(".gui-bot-manage-head");
					if (!h) return null;
					const s = getComputedStyle(h);
					return {
						width: s.width,
						margin: s.margin,
						padding: s.padding,
						position: s.position,
						boxSizing: s.boxSizing,
					};
				})(),
				tabsBox: boxOf(body.querySelector(".gui-bot-manage-tabs")),
				bodyBox: boxOf(body.querySelector(".bm-tab-body")),
				cardBoxes: [...body.querySelectorAll<HTMLElement>(".bm-tab-body .bm-card")].map(boxOf),
				heroTitle,
				heroRole,
				lookEditCount: hero?.querySelectorAll("[data-bot-look-edit]").length ?? 0,
				lookEditOpacity: editStyle?.opacity ?? null,
				lookEditPointerEvents: editStyle?.pointerEvents ?? null,
				avatarBox: boxOf(hero?.querySelector(".gui-agent-avatar")),
				editBox: boxOf(edit),
				inlineNameTitle: inlineName?.getAttribute("title") ?? null,
				inlineTitleTitle: inlineTitle?.getAttribute("title") ?? null,
				name: inlineSnapshot(body, "name"),
				title: inlineSnapshot(body, "title"),
			};
		},
		expect: {
			lookEditCount: 1,
			heroTitle: null,
			heroRole: null,
			inlineNameTitle: null,
			inlineTitleTitle: null,
		},
	},
	"w457-bot-inline-name-edit": {
		capture: "[data-w457-panel]",
		async render(root: HTMLElement) {
			await mount(stage(pane()), root);
			await sleep(360);
			const view = root.querySelector<HTMLElement>("[data-bot-manage-name]");
			if (view) root.dataset.nameBefore = JSON.stringify(boxOf(view));
			view?.click();
			await sleep(220);
		},
		measure(body: ParentNode) {
			const name = inlineSnapshot(body, "name");
			const before =
				body.querySelector<HTMLElement>("[data-w457-panel]")?.parentElement?.parentElement?.dataset.nameBefore;
			let beforeBox: Record<string, number> | null = null;
			try {
				beforeBox = before ? JSON.parse(before) : null;
			} catch {
				beforeBox = null;
			}
			const box = name.box;
			return {
				...name,
				editing: Boolean(body.querySelector("[data-bot-manage-name-input]")),
				beforeBox,
				sameBox: Boolean(
					beforeBox &&
					box &&
					beforeBox.x === box.x &&
					beforeBox.y === box.y &&
					beforeBox.w === box.w &&
					beforeBox.h === box.h,
				),
				// The title below does not move when name editing swaps in place.
				titleBox: boxOf(body.querySelector("[data-bot-manage-title]")),
			};
		},
		expect: {
			editing: true,
			sameBox: true,
		},
	},
	"w457-bot-inline-title-edit": {
		capture: "[data-w457-panel]",
		async render(root: HTMLElement) {
			await mount(stage(pane()), root);
			await sleep(360);
			root.querySelector<HTMLElement>("[data-bot-manage-title]")?.click();
			await sleep(220);
		},
		measure(body: ParentNode) {
			return {
				...inlineSnapshot(body, "title"),
				editing: Boolean(body.querySelector("[data-bot-manage-title-input]")),
			};
		},
	},
	"w457-bot-computer-page": {
		capture: "[data-w457-panel]",
		async render(root: HTMLElement) {
			await mount(stage(pane()), root);
			await sleep(360);
			root.querySelector<HTMLElement>("[data-bot-computer-open-entry]")?.click();
			await sleep(360);
		},
		measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>("[data-w457-panel]");
			const page = body.querySelector<HTMLElement>(".bm-tab-body");
			const entries = [...body.querySelectorAll<HTMLElement>("[data-computer-entry]")];
			const rows = [...body.querySelectorAll<HTMLElement>('[data-computer-section="entries"] .bm-row')];
			const card = body.querySelector<HTMLElement>('[data-computer-section="entries"] .bm-card');
			return {
				panel: overflowOf(panel),
				page: overflowOf(page),
				overflowOffenders: offenders(panel, panel ?? body),
				entryTabs: entries.map(entry => entry.getAttribute("data-computer-entry")),
				entryLabels: rows.map(row => row.querySelector(".bm-row-label")?.textContent ?? ""),
				entryRowBoxes: rows.map(row => boxOf(row)),
				entryRowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
				entryGoBoxes: rows.map(row => boxOf(row.querySelector(".bm-row-go"))),
				entryIconBoxes: rows.map(row => boxOf(row.querySelector(".bm-row-icon"))),
				entryGoSizes: rows.map(row => {
					const go = row.querySelector<HTMLElement>(".bm-row-go");
					const s = go ? getComputedStyle(go) : null;
					return go && s ? { width: s.width, height: s.height } : null;
				}),
				entryRowOverflow: rows.map(row => row.scrollWidth - row.clientWidth),
				entryCard: card ? { ...overflowOf(card), overflow: getComputedStyle(card).overflow } : null,
				dataEntryPresent: body.querySelector('[data-computer-entry="data"]') !== null,
				previewPresent: body.querySelector('[data-computer-section="preview"]') !== null,
				placePresent: body.querySelector('[data-computer-section="place"]') !== null,
				computerWindowPresent: body.querySelector("[data-computer-disable-toggle]") !== null,
				capsPresent: body.querySelectorAll(".bm-cap-row").length,
			};
		},
	},
	"w457-bot-settings-page": {
		capture: "[data-w457-panel]",
		async render(root: HTMLElement) {
			await mount(stage(pane()), root);
			await sleep(360);
			root.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click();
			await sleep(420);
		},
		measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>("[data-w457-panel]");
			const page = body.querySelector<HTMLElement>('[data-bot-manage-page="settings"]');
			const back = body.querySelector<HTMLElement>("[data-bot-manage-back]");
			const controls = page
				? [...page.querySelectorAll<HTMLElement>("input, textarea, select, [role='switch'], .gui-select-trigger")]
				: [];
			// The workspace field is owned by 补漏 W458; exclude its legacy input
			// from this count so this probe stays valid before and after that lands.
			const legacyInputs = page
				? [...page.querySelectorAll<HTMLElement>(".bm-input, .bm-textarea, .bm-select")].filter(
						el => !(el instanceof HTMLInputElement && el.value === bot.workspace),
					)
				: [];
			return {
				panel: overflowOf(panel),
				overflowOffenders: offenders(panel, panel ?? body),
				heroCount: body.querySelectorAll(".gui-bot-manage-head").length,
				tabsCount: body.querySelectorAll(".gui-bot-manage-tabs").length,
				backText: back?.textContent?.trim() ?? null,
				backPresent: back !== null,
				bmInputCount: legacyInputs.length,
				nativeSelectCount: page?.querySelectorAll("select").length ?? -1,
				nativeCheckboxCount: page?.querySelectorAll("input[type='checkbox']").length ?? -1,
				guiInputCount: page?.querySelectorAll(".gui-input").length ?? -1,
				guiSelectCount: page?.querySelectorAll(".gui-select-trigger").length ?? -1,
				switchCount: page?.querySelectorAll("[role='switch']").length ?? -1,
				segmentedCount: page?.querySelectorAll(".gui-seg").length ?? -1,
				controlClasses: controls.map(
					el => `${el.tagName.toLowerCase()}.${el.className || "-"}:${el.getAttribute("role") ?? ""}`,
				),
				workspacePickerPresent: page?.querySelector("[data-workspace-picker]") !== null,
				workspaceFieldUntouched: page?.querySelectorAll("[data-bot-manage-workspace]").length ?? -1,
			};
		},
		expect: {
			heroCount: 0,
			tabsCount: 0,
			backPresent: true,
			bmInputCount: 0,
			nativeSelectCount: 0,
			nativeCheckboxCount: 0,
			switchCount: 2,
			workspacePickerPresent: true,
		},
	},
	"w457-bot-lane-landing": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(landingFixture(), root);
			await sleep(360);
		},
		measure(body: ParentNode) {
			const landing = body.querySelector<HTMLElement>(".gui-bot-firstrun");
			return {
				markCount: body.querySelectorAll(".gui-bot-firstrun-mark").length,
				avatarCount: landing?.querySelectorAll(":scope > .gui-agent-avatar").length ?? -1,
				title: landing?.querySelector(".gui-bot-firstrun-title")?.textContent ?? null,
				bodyText: landing?.querySelector(".gui-bot-firstrun-body")?.textContent ?? null,
				faceCount: landing?.querySelectorAll("[data-bot-landing-face]").length ?? -1,
				faceNames: [...(landing?.querySelectorAll(".gui-bot-landing-face-name") ?? [])].map(el => el.textContent),
				landingBox: boxOf(landing),
			};
		},
		expect: {
			markCount: 0,
			avatarCount: 0,
			faceCount: 2,
		},
	},
	"w457-bot-panel-tiles": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(panelFixture(), root);
			await sleep(420);
		},
		measure(body: ParentNode) {
			const tiles = [...body.querySelectorAll<HTMLElement>(".gui-bot-tile:not(.gui-bot-tile--ghost)")];
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-bot-row")];
			return {
				tileCount: tiles.length,
				tileTitles: tiles.map(tile => tile.getAttribute("title")),
				rowTitles: rows.map(row => row.getAttribute("title")),
				tileRoleTexts: tiles.map(tile => tile.querySelector("[data-bot-tile-role]")?.textContent ?? null),
				tileRoleCount: tiles.reduce((n, tile) => n + tile.querySelectorAll("[data-bot-tile-role]").length, 0),
				tileRoleBoxes: tiles.map(tile => boxOf(tile.querySelector("[data-bot-tile-role]"))),
				tileNameBoxes: tiles.map(tile => boxOf(tile.querySelector(".gui-bot-tile-name"))),
				tileBoxes: tiles.map(tile => boxOf(tile)),
				tileRoleOverflow: tiles.map(tile => {
					const role = tile.querySelector<HTMLElement>("[data-bot-tile-role]");
					return role ? role.scrollWidth - role.clientWidth : null;
				}),
				tileInside: tiles.every(tile => {
					const role = tile.querySelector<HTMLElement>("[data-bot-tile-role]");
					if (!role) return true;
					const t = tile.getBoundingClientRect();
					const r = role.getBoundingClientRect();
					return r.left >= t.left - 1 && r.right <= t.right + 1 && r.bottom <= t.bottom + 1;
				}),
				gridOverflowX: (() => {
					const grid = body.querySelector<HTMLElement>(".gui-bot-tiles");
					return grid ? grid.scrollWidth - grid.clientWidth : null;
				})(),
			};
		},
		expect: {
			tileCount: 3,
			tileRoleTexts: ["主理人", "调研员", null],
			tileRoleCount: 2,
			tileTitles: [null, null, null],
			rowTitles: [null],
			tileInside: true,
		},
	},
} satisfies Record<string, GuiScenario>;
