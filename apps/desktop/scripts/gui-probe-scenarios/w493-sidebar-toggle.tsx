/**
 * Second-tier panel fold/expand toggle (#W493): real `SidebarToggleButton`
 * inside real shell-pane markup and the real cascade, covering the four
 * interfaces that own a panel (home, task center, capability center,
 * contributed/bot) plus the folded page-header lane and overlay coverage.
 *
 * Run: bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/w493-sidebar-toggle.tsx --theme dark,light --width 1180 --height 760
 */
import type { CSSProperties, ReactNode } from "react";
import { SidebarToggleButton } from "@musepi/client-ui-sidebar/src/client/SidebarToggleButton";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const TOGGLE = (collapsed: boolean, panelId: string): ReactNode => (
	<SidebarToggleButton
		collapsed={collapsed}
		panelId={panelId}
		onToggle={() => {}}
		sessions={[{ id: "demo", label: "Demo session" }]}
		onSelectSession={() => {}}
		onNewSession={() => {}}
	/>
);

const HOME_PANE = (
	<aside
		className="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden"
		style={{ width: 256 }}
	>
		<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
		<div className="gui-sidebar-header">
			<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
			<span className="gui-sidebar-title">会话</span>
		</div>
	</aside>
);

const SCHEDULED_PANE = (
	<aside
		className="gui-pane-side gui-pane-side--immersive gui-scheduled-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
		style={{ width: 256 }}
	>
		<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
		<div className="gui-side-panel-head">
			<button
				type="button"
				className="gui-side-panel-primary"
				style={{ height: "var(--gui-side-panel-control-h)" }}
			>
				＋ 新建例行任务
			</button>
		</div>
	</aside>
);

const CONTRIBUTED_PANE = (
	<aside
		className="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
		style={{ width: 256 }}
	>
		<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
		<div className="gui-side-panel-head gui-bot-head">
			<span className="gui-bot-head-title">Bot</span>
			<button type="button" className="gui-bot-add">
				+
			</button>
		</div>
	</aside>
);

const CHAT_COLUMN = (
	<div className="gui-chat-col relative flex min-w-0 flex-1 flex-col">
		<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
		<div
			className="gui-chat-surface flex min-h-0 flex-1 flex-col"
			style={{ margin: "var(--gui-card-gutter)" }}
		>
			<div className="gui-page-card flex min-h-0 flex-1 flex-col">
				<header className="gui-workspace-header">
					<div className="gui-workspace-header-main">
						<span className="gui-workspace-header-icon">◷</span>
						<span className="gui-workspace-header-title">任务中心</span>
					</div>
				</header>
			</div>
		</div>
	</div>
);

function shell(keeper: ReactNode, mainAttr?: "folded"): ReactNode {
	return (
		<div className="gui-workspace-keeper flex flex-col" style={{ width: 1100, height: 640 }}>
			<div
				className="gui-main relative flex min-h-0 flex-1"
				data-side-folded={mainAttr === "folded" ? "true" : undefined}
			>
				<div className="gui-rail" style={{ width: 68, flex: "none" }} />
				{keeper}
				{CHAT_COLUMN}
			</div>
		</div>
	);
}

const sideW = { "--gui-side-w": "256px" } as CSSProperties;

function box(el: Element | null) {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return {
		x: Math.round(r.x * 10) / 10,
		y: Math.round(r.y * 10) / 10,
		w: Math.round(r.width * 10) / 10,
		h: Math.round(r.height * 10) / 10,
		cx: Math.round((r.x + r.width / 2) * 10) / 10,
		cy: Math.round((r.y + r.height / 2) * 10) / 10,
		right: Math.round((r.x + r.width) * 10) / 10,
	};
}

function measure(body: ParentNode) {
	const q = (sel: string) => body.querySelector<HTMLElement>(sel);
	const toggle = q(".gui-sidebar-toggle");
	const keeper = q(".gui-side-keeper");
	const panes = [...(body.querySelectorAll<HTMLElement>(".gui-pane-side") ?? [])].filter(
		p => p.getBoundingClientRect().width > 40,
	);
	const pane = panes[0] ?? null;
	const head = pane?.querySelector<HTMLElement>(".gui-sidebar-header, .gui-side-panel-head") ?? null;
	const control = head?.querySelector<HTMLElement>("button") ?? null;
	const drag = pane?.querySelector<HTMLElement>(".gui-pane-drag") ?? null;
	const workspaceHeader = q(".gui-workspace-header");
	const title = q(".gui-workspace-header-title");
	const toggleBox = box(toggle);
	const headBox = box(head);
	const controlBox = box(control);
	const titleBox = box(title);
	const tStyle = toggle ? getComputedStyle(toggle) : null;
	const kStyle = keeper ? getComputedStyle(keeper) : null;
	const hitAtToggle = toggleBox ? document.elementFromPoint(toggleBox.cx, toggleBox.cy) : null;

	// Overlay witness: add a transient full-window layer below the old global
	// overlay token and above the slot's own context, then read the hit target.
	const overlayHit = (z: number): string => {
		if (!toggleBox) return "";
		const overlay = document.createElement("div");
		overlay.style.cssText = `position:fixed;inset:0;z-index:${z};background:#000`;
		document.body.appendChild(overlay);
		const hit = document.elementFromPoint(toggleBox.cx, toggleBox.cy);
		const result = hit === overlay ? "overlay" : hit?.closest(".gui-sidebar-toggle") ? "toggle" : "other";
		overlay.remove();
		return result;
	};

	return {
		toggleZ: tStyle?.zIndex ?? "",
		keeperIsolation: kStyle?.isolation ?? "",
		keeperZ: kStyle?.zIndex ?? "",
		toggleBox,
		headBox,
		toggleCenteredOnControlLine:
			!!toggleBox && !!headBox && Math.abs(toggleBox.cy - (headBox.y + 15)) <= 1.5,
		controlClearsToggle: !!controlBox && !!toggleBox && controlBox.x >= toggleBox.right + 5,
		controlCenterY: controlBox?.cy ?? null,
		headPadLeft: head ? getComputedStyle(head).paddingLeft : null,
		dragH: drag ? getComputedStyle(drag).height : null,
		paneZ: pane ? getComputedStyle(pane).zIndex : null,
		hitAtToggle: hitAtToggle?.closest(".gui-sidebar-toggle")
			? "toggle"
			: hitAtToggle?.className
				? "other"
				: "",
		overlay400Covers: overlayHit(400),
		overlay2500Covers: overlayHit(2500),
		workspaceHeaderPadLeft: workspaceHeader ? getComputedStyle(workspaceHeader).paddingLeft : null,
		titleStartsAfterToggle: !!titleBox && !!toggleBox && titleBox.x >= toggleBox.right + 5,
		titleX: titleBox?.x ?? null,
		paneBox: box(pane),
	};
}

export default {
	"w493-docked-home": {
		capture: ".gui-main",
		async render(root) {
			await mount(
				shell(
					<div className="gui-side-keeper" data-panel="home" style={sideW}>
						{TOGGLE(false, "home")}
						{HOME_PANE}
					</div>,
				),
				root,
			);
		},
		measure,
		expect: {
			toggleZ: "2",
			keeperIsolation: "isolate",
			keeperZ: "auto",
			toggleCenteredOnControlLine: true,
			hitAtToggle: "toggle",
			overlay400Covers: "overlay",
		},
	},
	"w493-docked-scheduled": {
		capture: ".gui-main",
		async render(root) {
			await mount(
				shell(
					<div className="gui-side-keeper" data-panel="scheduled" style={sideW}>
						{TOGGLE(false, "scheduled")}
						{SCHEDULED_PANE}
					</div>,
				),
				root,
			);
		},
		measure,
		expect: {
			toggleZ: "2",
			dragH: "8px",
			toggleCenteredOnControlLine: true,
			controlClearsToggle: true,
			headPadLeft: "42px",
			overlay400Covers: "overlay",
		},
	},
	"w493-docked-contributed": {
		capture: ".gui-main",
		async render(root) {
			await mount(
				shell(
					<div className="gui-side-keeper" data-panel="bot" style={sideW}>
						{TOGGLE(false, "bot")}
						<div data-contributed-panel="bot" data-promoted="true">
							{CONTRIBUTED_PANE}
						</div>
					</div>,
				),
				root,
			);
		},
		measure,
		expect: {
			toggleZ: "2",
			dragH: "8px",
			toggleCenteredOnControlLine: true,
			controlClearsToggle: true,
			headPadLeft: "42px",
			overlay400Covers: "overlay",
		},
	},
	"w493-folded-page": {
		capture: ".gui-main",
		async render(root) {
			await mount(
				shell(
					<div className="gui-side-keeper gui-side-keeper--peek" data-peek="true" style={sideW}>
						{TOGGLE(true, "home")}
					</div>,
					"folded",
				),
				root,
			);
		},
		measure,
		expect: {
			toggleZ: "2",
			keeperIsolation: "isolate",
			keeperZ: "1000",
			workspaceHeaderPadLeft: "42px",
			titleStartsAfterToggle: true,
			overlay2500Covers: "overlay",
		},
	},
	"w493-page-without-panel": {
		capture: ".gui-main",
		async render(root) {
			await mount(
				shell(
					<div className="gui-side-keeper" style={sideW}>
						{TOGGLE(true, "home")}
					</div>,
				),
				root,
			);
		},
		measure,
		expect: {
			workspaceHeaderPadLeft: "20px",
		},
	},
} satisfies Record<string, GuiScenario>;
