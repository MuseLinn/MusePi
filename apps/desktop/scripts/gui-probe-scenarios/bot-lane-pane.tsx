import type { CSSProperties } from "react";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import { CapabilitySidePanel } from "../../src/plugins/capability-panel/CapabilitySidePanel";
import { ScheduledTasksPanel } from "../../src/plugins/scheduled-panel/ScheduledTasksPanel";
import { SidebarToggleButton } from "@musepi/client-ui-sidebar/src/client/SidebarToggleButton";
import BotPanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/**
 * The bot lane's second-tier pane, rendered with the real stylesheets.
 *
 * What this must prove, because the earlier tasks could only assert markup:
 *
 *  1. a `data-panel="bot"` keeper promotes `.gui-contributed-slot` — before the
 *     host change the pane kept `width: 0; height: 0; opacity: 0`;
 *  2. the home pane does NOT promote alongside it (the home selector is a
 *     `:not()` list, so a new pane that is not excluded renders both);
 *  3. the contributed head keeps the 32px inset the fold control reserves, the
 *     same as the task and capability panes.
 */

const PANE_W = 256;

const rail = (
	<div
		className="gui-rail"
		style={{ "--gui-rail-w": "52px" } as CSSProperties}
		aria-label="rail"
	>
		<div className="gui-rail-top" aria-hidden="true" />
		<div className="gui-rail-scroll">
			<button type="button" className="gui-rail-btn" data-rail-destination="home" data-rail-panel="home">
				<span className="gui-rail-icon" />
			</button>
			<button
				type="button"
				className="gui-rail-btn gui-rail-btn--active"
				data-rail-destination="bot"
				data-rail-panel="bot"
				aria-current="page"
			>
				<span className="gui-rail-icon" />
			</button>
		</div>
	</div>
);

const botPane = (
	<BotPanel
		rpc={
			{
				request: async (method: string) =>
					method === "bot.list"
						? [
								{ id: "marvin", name: "Marvin" },
								{ id: "trillian", name: "Trillian" },
							]
						: null,
			} as never
		}
	/>
);

const shell = (panelId: string, extraPane: boolean) => (
	<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
		<div className="gui-main relative flex min-h-0 flex-1">
			{rail}
			<div
				className="gui-side-keeper"
				data-panel={panelId}
				data-docked-panel={panelId}
				style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
			>
				<SidebarToggleButton
					collapsed={false}
					panelId={panelId}
					onToggle={() => {}}
					sessions={[{ id: "demo", label: "Demo session" }]}
					onSelectSession={() => {}}
					onNewSession={() => {}}
				/>
				<div className="gui-pane-side gui-side-panel" data-probe="home-pane">
					<div className="gui-side-panel-head" />
				</div>
				{extraPane ? (
					// Resident contributed panes mount inside the host wrapper; only
					// the active destination's wrapper is promoted (W304).
					<div data-contributed-panel="bot" data-promoted={panelId === "bot" ? "true" : undefined}>
						{botPane}
					</div>
				) : null}
			</div>
			<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
				<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
				<div className="gui-chat-column flex-1" />
			</div>
		</div>
	</div>
);

function paneMeasurements(body: ParentNode): Record<string, unknown> {
	const contributedSlot = body.querySelector(".gui-contributed-slot");
	// The host's resident wrapper carries the promoted/hidden state
	// (`[data-contributed-panel]`); the pane inside always fills it.
	const contributed = contributedSlot?.closest("[data-contributed-panel]") ?? contributedSlot;
	const home = body.querySelector('[data-probe="home-pane"]');
	return {
		paneCount: body.querySelectorAll(".gui-side-keeper > .gui-pane-side").length,
		elements: {
			contributed: readElement(contributed),
			home: readElement(home),
			contributedHead: readElement(contributedSlot?.querySelector(".gui-side-panel-head") ?? null),
		},
	};
}

const scenarios = {
	"bot-pane-docked": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell("bot", true), root);
		},
		async measure(body: ParentNode) {
			return paneMeasurements(body);
		},
		// A hidden pane collapses to its own hairline box, so visibility is the
		// contract, not a zero width; the painted pane must reach the sidebar
		// width and the contributed head must keep the fold-control inset.
		expect: {
			contributed: { "box.w": PANE_W, "box.h": { min: 200 }, opacity: "1" },
			home: { opacity: "0" },
			contributedHead: { "box.w": { min: PANE_W - 40 }, "box.h": { min: 20 } },
		},
	},
	"home-hides-the-contributed-pane": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell("home", true), root);
		},
		async measure(body: ParentNode) {
			return paneMeasurements(body);
		},
		// The home selector is a `:not()` list, so this is the case that would
		// render two panes side by side if the contributed class were missing.
		expect: {
			home: { "box.w": PANE_W, opacity: "1" },
			contributed: { opacity: "0" },
		},
	},
	// The capsule form: the same contributed pane folded to the shared
	// capsule width — a resting pill (current bot's face) over the faces
	// column. Hovering the pill morphs open the full bot list as a floating
	// card (search, rows, create/import/show-full), the reference capsule.
	"bot-lane-capsule": {
		// Viewport capture: the morph card is position:fixed, which element
		// screenshots paint from a stale surface (near-invisible in capture).
		capture: "viewport",
		async render(root: HTMLElement) {
			const capsulePane = (
				<BotPanel
					collapsed
					onExpandPanel={() => {}}
					rpc={
						{
							request: async (method: string) =>
								method === "bot.list"
									? [
											{ id: "marvin", name: "Marvin", purpose: "统筹" },
											{ id: "trillian", name: "Trillian", purpose: "画图" },
										]
									: method === "group.list"
										? []
										: null,
						} as never
					}
				/>
			);
			await mount(
				<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
					<div className="gui-main relative flex min-h-0 flex-1">
						{rail}
						<div
							className="gui-side-keeper"
							data-panel="bot"
							data-capsule="true"
							data-docked-panel="bot"
							style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
						>
							<SidebarToggleButton
								collapsed
								panelId="bot"
								onToggle={() => {}}
								sessions={[]}
								onSelectSession={() => {}}
								onNewSession={() => {}}
							/>
							{/* Resident contributed panes mount inside the host's wrapper;
							 * the capsule width/geometry rules target the wrapper's
							 * promoted child, so the fixture carries that real shape. */}
							<div data-contributed-panel="bot" data-promoted="true">
								{capsulePane}
							</div>
						</div>
						<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
							<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
							<div className="gui-chat-column flex-1" />
						</div>
					</div>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
			// Hover the pill: React's onMouseEnter listens to mouseover.
			const pill = document.body.querySelector<HTMLElement>("[data-bot-capsule-pill]");
			pill?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			// Headless rAF ticks slowly and the enter transition only starts
			// once it fires; the long settle lets it finish before capture.
			await new Promise(resolve => setTimeout(resolve, 3200));
		},
		async measure(body: ParentNode) {
			const contributed = body.querySelector(".gui-contributed-slot");
			const card = body.querySelector<HTMLElement>("[data-bot-capsule-card]");
			return {
				elements: {
					contributed: readElement(contributed),
					pill: readElement(body.querySelector("[data-bot-capsule-pill]")),
					card: readElement(card),
					create: readElement(body.querySelector("[data-bot-capsule-create]")),
				},
				// Resting state is pill-only: no faces column parked behind the
				// morphed card (that read as capsule + panel side by side).
				faceIds: [...body.querySelectorAll<HTMLElement>(".gui-side-capsule-btn[data-bot-id]")].map(
					node => node.dataset.botId ?? "",
				),
				// The morphed card: full bot rows plus the three actions.
				cardRows: [...body.querySelectorAll<HTMLElement>("[data-bot-capsule-row]")].map(
					node => node.dataset.botCapsuleRow ?? "",
				),
				hasExpandAction: body.querySelector("[data-bot-capsule-expand]") !== null,
				hasImportAction: body.querySelector("[data-bot-capsule-import]") !== null,
				toggleCollapsed: body.querySelector<HTMLElement>(".gui-sidebar-toggle")?.dataset.collapsed ?? null,
			};
		},
		expect: {
			contributed: { "box.w": 56, opacity: "1" },
			pill: { "box.w": { min: 30 }, "box.h": { min: 30 } },
			card: { "box.w": { min: 240 } },
			create: { "box.w": { min: 24 }, "box.h": { min: 24 } },
			faceIds: [],
			cardRows: ["marvin", "trillian"],
			hasExpandAction: true,
			hasImportAction: true,
			toggleCollapsed: "true",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
