import { publishCapabilityNav } from "@musepi/client-core/src/lib/capability-nav";
import { publishTaskNav } from "@musepi/client-core/src/lib/scheduled-task-nav";
import { morphSurfaceClip, withViewTransition } from "@musepi/client-core/src/lib/view-transition";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";
import { SidebarToggleButton } from "@musepi/client-ui-sidebar/src/client/SidebarToggleButton";
import type { CSSProperties, ReactNode } from "react";
import { CapabilitySidePanel } from "../../src/plugins/capability-panel/CapabilitySidePanel";
import { ScheduledTasksPanel } from "../../src/plugins/scheduled-panel/ScheduledTasksPanel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const PANE_W = 256;

type TransitionRecord = { entered: boolean; classes: string[]; finished: boolean };

function installStub(sink: TransitionRecord): void {
	const doc = document as unknown as {
		startViewTransition?: (update: () => void) => { finished: Promise<void> };
	};
	doc.startViewTransition = (update: () => void) => {
		sink.entered = true;
		update();
		sink.classes = Array.from(document.documentElement.classList);
		sink.finished = true;
		return { finished: Promise.resolve() };
	};
}

const rail = (expanded: boolean) => (
	<AppRail
		destinations={[
			{ id: "home", label: "general.home", icon: "home", active: true, panelId: "home", onSelect: () => {} },
			{ id: "board", label: "settings.board", icon: "layout-column", onSelect: () => {} },
		]}
		panelAvailable
		onTogglePanel={() => {}}
		expanded={expanded}
		onToggleExpanded={() => {}}
	/>
);

const shell = (collapsed: boolean, wide: boolean, peek = false, panelId: string = "scheduled"): ReactNode => (
	<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
		<div className="gui-main relative flex min-h-0 flex-1">
			{rail(wide)}
			<div
				className={`gui-side-keeper${collapsed ? " gui-side-keeper--peek" : ""}`}
				data-panel={collapsed ? (peek ? panelId : undefined) : panelId}
				data-docked-panel={panelId}
				data-peek={collapsed ? "true" : undefined}
				data-peek-open={collapsed && peek ? "true" : undefined}
				style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
			>
				<SidebarToggleButton
					collapsed={collapsed}
					panelId={panelId}
					onToggle={() => {}}
					sessions={[{ id: "demo", label: "Demo session" }]}
					onSelectSession={() => {}}
					onNewSession={() => {}}
				/>
				{panelId === "capability" ? (
					<CapabilitySidePanel width={PANE_W} collapsed={collapsed && !peek} />
				) : (
					<ScheduledTasksPanel width={PANE_W} collapsed={collapsed && !peek} />
				)}
			</div>
			<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
				<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
				<div className="gui-chat-column flex-1" />
			</div>
		</div>
	</div>
);

function panelMeasurements(body: ParentNode): Record<string, unknown> {
	return {
		elements: {
			toggle: readElement(body.querySelector(".gui-sidebar-toggle")),
			pane: readElement(body.querySelector(".gui-pane-side")),
		},
	};
}

const scenarios = {
	"rail-expand-transition": {
		capture: ".gui-main",
		async render(root: HTMLElement) {},
		async measure() {
			const sink: TransitionRecord = { entered: false, classes: [], finished: false };
			installStub(sink);
			withViewTransition(() => {}, { surfaceOnly: true, extraClass: "gui-vt-left-col" });
			await sleep(30);
			return {
				entered: sink.entered,
				hasOwnClass: sink.classes.includes("gui-vt-left-col"),
				hasSurfaceOnly: sink.classes.includes("gui-vt-surface-only"),
				finished: sink.finished,
			};
		},
	},
	"pane-folded": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false), root);
		},
		async measure(body: ParentNode) {
			return panelMeasurements(body);
		},
	},
	"pane-docked": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(false, false), root);
		},
		async measure(body: ParentNode) {
			return panelMeasurements(body);
		},
	},
	"quick-scheduled-menu": {
		capture: "body",
		async render(root: HTMLElement) {
			publishTaskNav({
				tasks: [
					{ id: "nightly", name: "Nightly build", enabled: true, cwd: "/work/demo" },
					{ id: "report", name: "Weekly report", enabled: false, cwd: "/work/demo" },
				],
				botNames: {},
				selectedId: "nightly",
				view: "tasks",
				busy: false,
			});
			await mount(shell(true, false, false), root);
		},
		async measure(body: ParentNode) {
			body.querySelector(".gui-sidebar-toggle")?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			await sleep(80);
			return {
				...panelMeasurements(body),
				quickMenu: readElement(body.querySelector(".gui-session-quick-menu")),
				quickRows: Array.from(body.querySelectorAll(".gui-session-quick-row")).map(row => row.textContent?.trim()),
			};
		},
	},
	"quick-capability-menu": {
		capture: "body",
		async render(root: HTMLElement) {
			publishCapabilityNav({ tab: "plugins", skillsCount: 4, pluginsCount: 2 });
			await mount(shell(true, false, false, "capability"), root);
		},
		async measure(body: ParentNode) {
			body.querySelector(".gui-sidebar-toggle")?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			await sleep(80);
			return {
				...panelMeasurements(body),
				quickMenu: readElement(body.querySelector(".gui-session-quick-menu")),
				quickRows: Array.from(body.querySelectorAll(".gui-session-quick-row")).map(row => row.textContent?.trim()),
			};
		},
	},
	"panel-clip-midframe": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(false, false), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.removeAttribute("data-panel");
					pane.classList.add("gui-pane-side--collapsed");
					pane.style.width = "0px";
					anchor.dataset.collapsed = "true";
				},
				{ direction: "to-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			await sleep(90);
			return {
				...panelMeasurements(body),
				clip: document.documentElement.style.getPropertyValue("--gui-vt-anchor-clip"),
				transitioning: document.documentElement.classList.contains("gui-vt-clip-to-anchor"),
			};
		},
	},
	"bot-face-suppressed-during-clip": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
					<div className="gui-main relative flex min-h-0 flex-1">
						{rail(false)}
						<div
							className="gui-side-keeper"
							data-panel="bot"
							data-docked-panel="bot"
							style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
						>
							<SidebarToggleButton
								collapsed={false}
								panelId="bot"
								onToggle={() => {}}
								sessions={[]}
								onSelectSession={() => {}}
								onNewSession={() => {}}
							/>
							<aside className="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden">
								<span data-bot-face="bot-a" style={{ viewTransitionName: "bot-face-bot-a" }}>
									A
								</span>
							</aside>
						</div>
					</div>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const face = body.querySelector<HTMLElement>("[data-bot-face]")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			pane.style.viewTransitionName = "gui-sidebar-surface";
			const before = getComputedStyle(face).viewTransitionName;
			document.documentElement.classList.add("gui-vt-clip-to-anchor");
			const duringCollapse = getComputedStyle(face).viewTransitionName;
			const paneDuringCollapse = pane.style.viewTransitionName;
			document.documentElement.classList.remove("gui-vt-clip-to-anchor");
			document.documentElement.classList.add("gui-vt-clip-from-anchor");
			const duringExpand = getComputedStyle(face).viewTransitionName;
			const paneDuringExpand = pane.style.viewTransitionName;
			document.documentElement.classList.remove("gui-vt-clip-from-anchor");
			pane.style.viewTransitionName = "";
			return {
				before,
				duringCollapse,
				duringExpand,
				paneDuringCollapse,
				paneDuringExpand,
			};
		},
		expect: {
			before: "bot-face-bot-a",
			duringCollapse: "none",
			duringExpand: "none",
			paneDuringCollapse: "gui-sidebar-surface",
			paneDuringExpand: "gui-sidebar-surface",
		},
	},
	"panel-clip-group-geometry": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(false, false), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			const paneRect = pane.getBoundingClientRect();
			const readPseudo = (pseudo: string) => {
				const style = getComputedStyle(document.documentElement, pseudo);
				return {
					top: style.top,
					left: style.left,
					width: style.width,
					height: style.height,
					transform: style.transform,
					clipPath: style.clipPath,
					animationName: style.animationName,
					opacity: style.opacity,
				};
			};
			const sample = () => ({
				group: readPseudo("::view-transition-group(gui-sidebar-surface)"),
				pair: readPseudo("::view-transition-image-pair(gui-sidebar-surface)"),
				old: readPseudo("::view-transition-old(gui-sidebar-surface)"),
				fresh: readPseudo("::view-transition-new(gui-sidebar-surface)"),
			});
			/** The group must sit exactly on the pinned rect and carry NO transform:
			 *  a non-`none` transform is the browser's own group animation walking the
			 *  panel to the collapsed origin — the reported "jumps right and down". */
			const groupPinned = (frame: ReturnType<typeof sample>) => {
				const box = document.documentElement.style;
				return {
					transform: frame.group.transform,
					top: frame.group.top === box.getPropertyValue("--gui-vt-surface-top"),
					left: frame.group.left === box.getPropertyValue("--gui-vt-surface-left"),
					width: frame.group.width === box.getPropertyValue("--gui-vt-surface-w"),
					height: frame.group.height === box.getPropertyValue("--gui-vt-surface-h"),
				};
			};
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.removeAttribute("data-panel");
					pane.classList.add("gui-pane-side--collapsed");
					pane.style.width = "0px";
					anchor.dataset.collapsed = "true";
				},
				{ direction: "to-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			const first = sample();
			await sleep(120);
			const mid = sample();
			// Freeze at the mid frame so the screenshot shows the geometry the
			// assertions describe instead of the settled end state.
			for (const animation of document.getAnimations()) {
				const pseudo = (animation as unknown as { effect?: { pseudoElement?: string | null } }).effect
					?.pseudoElement;
				if (pseudo && pseudo.includes("view-transition")) {
					animation.pause();
					animation.currentTime = 140;
				}
			}
			const midPinned = groupPinned(mid);
			return {
				pane: {
					top: Math.round(paneRect.top),
					left: Math.round(paneRect.left),
					w: Math.round(paneRect.width),
					h: Math.round(paneRect.height),
				},
				surfaceBox: {
					top: document.documentElement.style.getPropertyValue("--gui-vt-surface-top"),
					left: document.documentElement.style.getPropertyValue("--gui-vt-surface-left"),
					width: document.documentElement.style.getPropertyValue("--gui-vt-surface-w"),
					height: document.documentElement.style.getPropertyValue("--gui-vt-surface-h"),
				},
				groupPinnedFirst: groupPinned(first).transform,
				groupPinnedMid: midPinned,
				clipDrivesMorph: mid.old.animationName === "gui-sidebar-clip-to-anchor" && mid.old.clipPath !== "none",
				freshHidden: mid.fresh.opacity === "0",
			};
		},
		expect: {
			groupPinnedFirst: "none",
			groupPinnedMid: { transform: "none", top: true, left: true, width: true, height: true },
			clipDrivesMorph: true,
			freshHidden: true,
		},
	},
	"panel-expand-group-geometry": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			// A FOLDED keeper: no `--peek` (that is the floating hover card with
			// `height: auto`), no `data-panel`, and the pane already collapsed to
			// zero width — the exact state the fold control expands FROM.
			await mount(
				<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
					<div className="gui-main relative flex min-h-0 flex-1">
						{rail(false)}
						<div
							className="gui-side-keeper"
							data-docked-panel="scheduled"
							style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
						>
							<SidebarToggleButton
								collapsed={true}
								panelId="scheduled"
								onToggle={() => {}}
								sessions={[{ id: "demo", label: "Demo session" }]}
								onSelectSession={() => {}}
								onNewSession={() => {}}
							/>
							<ScheduledTasksPanel width={PANE_W} collapsed={true} />
						</div>
						<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
							<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
							<div className="gui-chat-column flex-1" />
						</div>
					</div>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			const readGroup = () => {
				const style = getComputedStyle(document.documentElement, "::view-transition-group(gui-sidebar-surface)");
				return {
					top: style.top,
					left: style.left,
					width: style.width,
					height: style.height,
					transform: style.transform,
				};
			};
			const readClip = () => {
				const style = getComputedStyle(document.documentElement, "::view-transition-new(gui-sidebar-surface)");
				return { animationName: style.animationName, clipPath: style.clipPath };
			};
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.setAttribute("data-panel", "scheduled");
					pane.classList.remove("gui-pane-side--collapsed");
					pane.style.width = "";
					anchor.dataset.collapsed = "false";
				},
				{ direction: "from-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			await sleep(120);
			const midGroup = readGroup();
			const midClip = readClip();
			for (const animation of document.getAnimations()) {
				const pseudo = (animation as unknown as { effect?: { pseudoElement?: string | null } }).effect
					?.pseudoElement;
				if (pseudo && pseudo.includes("view-transition")) {
					animation.pause();
					animation.currentTime = 140;
				}
			}
			return {
				midGroup,
				midTransform: midGroup.transform,
				clipDrivesMorph: midClip.animationName === "gui-sidebar-clip-from-anchor" && midClip.clipPath !== "none",
			};
		},
		expect: {
			midTransform: "none",
			clipDrivesMorph: true,
		},
	},
	"peek-vs-docked-x": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false, true), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const railBox = body.querySelector<HTMLElement>(".gui-rail")!;
			const geometry = () => {
				const box = (el: Element) => {
					const r = el.getBoundingClientRect();
					return {
						left: Math.round(r.left),
						top: Math.round(r.top),
						w: Math.round(r.width),
						h: Math.round(r.height),
					};
				};
				const style = getComputedStyle(pane);
				return {
					rail: box(railBox),
					keeper: box(keeper),
					pane: box(pane),
					margin: style.margin,
					position: style.position,
				};
			};
			// The floating card, settled.
			await sleep(260);
			const peek = geometry();
			// Now dock it exactly the way `toggleSidebar` does, and compare.
			keeper.removeAttribute("data-peek");
			keeper.removeAttribute("data-peek-open");
			keeper.classList.remove("gui-side-keeper--peek");
			keeper.setAttribute("data-panel", "scheduled");
			pane.classList.remove("gui-pane-side--collapsed");
			await sleep(400);
			const docked = geometry();
			return {
				peek,
				docked,
				deltaLeft: peek.pane.left - docked.pane.left,
				deltaTop: peek.pane.top - docked.pane.top,
				deltaWidth: peek.pane.w - docked.pane.w,
			};
		},
		expect: {
			deltaLeft: 0,
			deltaTop: 0,
			deltaWidth: 0,
		},
	},
	/** The reported expand bug: the panel appears left of its final seat and
	 *  then snaps right. Run it from the PEEK state (a folded panel whose rail
	 *  row is hovered), which is how a user expands after looking at a preview.
	 */
	"panel-expand-from-peek-frames": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false, true), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			await sleep(260);
			const readGroup = () => {
				const style = getComputedStyle(document.documentElement, "::view-transition-group(gui-sidebar-surface)");
				return {
					top: style.top,
					left: style.left,
					width: style.width,
					height: style.height,
					transform: style.transform,
				};
			};
			const readPane = () => {
				const box = pane.getBoundingClientRect();
				return {
					left: Math.round(box.left),
					top: Math.round(box.top),
					w: Math.round(box.width),
					h: Math.round(box.height),
				};
			};
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					// Exactly what the app's update does on expand.
					keeper.removeAttribute("data-peek");
					keeper.removeAttribute("data-peek-open");
					keeper.classList.remove("gui-side-keeper--peek");
					keeper.setAttribute("data-panel", "scheduled");
					pane.classList.remove("gui-pane-side--collapsed");
					pane.style.width = "";
					anchor.dataset.collapsed = "false";
				},
				{ direction: "from-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			const frames: Array<Record<string, unknown>> = [];
			for (let i = 0; i < 9; i++) {
				await sleep(40);
				frames.push({
					at: (i + 1) * 40,
					group: readGroup(),
					pane: readPane(),
					// Once the transition class leaves, the group goes back to
					// `auto`/`none` — that is the settled state, not a mismatch.
					active: document.documentElement.classList.contains("gui-vt-clip-from-anchor"),
				});
			}
			const surface = {
				top: document.documentElement.style.getPropertyValue("--gui-vt-surface-top"),
				left: document.documentElement.style.getPropertyValue("--gui-vt-surface-left"),
				width: document.documentElement.style.getPropertyValue("--gui-vt-surface-w"),
				height: document.documentElement.style.getPropertyValue("--gui-vt-surface-h"),
			};
			// The snapshot must sit on the pane's real seat from the first frame:
			// a group one gutter left of the pane is the panel snapping right at
			// the end of the animation.
			const mismatched = frames.filter(frame => {
				if (!frame.active) return false;
				const group = frame.group as { left: string; top: string };
				const paneNow = frame.pane as { left: number; top: number };
				return Number.parseFloat(group.left) !== paneNow.left || Number.parseFloat(group.top) !== paneNow.top;
			});
			return { surface, frames, mismatchedFrames: mismatched.length, firstFrame: frames[0] };
		},
		expect: {
			mismatchedFrames: 0,
		},
	},
	"panel-expand-frames": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-workspace-keeper" style={{ width: 1100, height: 640 }}>
					<div className="gui-main relative flex min-h-0 flex-1">
						{rail(false)}
						<div
							className="gui-side-keeper"
							data-docked-panel="scheduled"
							style={{ "--gui-side-w": `${PANE_W}px` } as CSSProperties}
						>
							<SidebarToggleButton
								collapsed={true}
								panelId="scheduled"
								onToggle={() => {}}
								sessions={[{ id: "demo", label: "Demo session" }]}
								onSelectSession={() => {}}
								onNewSession={() => {}}
							/>
							<ScheduledTasksPanel width={PANE_W} collapsed={true} />
						</div>
						<div className="gui-chat-col flex min-w-0 flex-1 flex-col">
							<div className="gui-header flex h-12 flex-shrink-0 items-center px-4" />
							<div className="gui-chat-column flex-1" />
						</div>
					</div>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			const read = (pseudo: string) => {
				const style = getComputedStyle(document.documentElement, pseudo);
				return {
					top: style.top,
					left: style.left,
					width: style.width,
					height: style.height,
					transform: style.transform,
					inset: style.inset,
					objectFit: style.objectFit,
					objectPosition: style.objectPosition,
					clipPath: style.clipPath,
					animationName: style.animationName,
					animationDuration: style.animationDuration,
				};
			};
			const samplePseudo = () => ({
				group: read("::view-transition-group(gui-sidebar-surface)"),
				pair: read("::view-transition-image-pair(gui-sidebar-surface)"),
				old: read("::view-transition-old(gui-sidebar-surface)"),
				fresh: read("::view-transition-new(gui-sidebar-surface)"),
			});
			const paneRect = () => {
				const box = pane.getBoundingClientRect();
				return { left: Math.round(box.left), w: Math.round(box.width) };
			};
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.setAttribute("data-panel", "scheduled");
					pane.classList.remove("gui-pane-side--collapsed");
					pane.style.width = "";
					anchor.dataset.collapsed = "false";
				},
				{ direction: "from-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			const frames: Array<Record<string, unknown>> = [];
			for (const at of [0, 30, 60, 90, 120, 160, 220]) {
				await sleep(at === 0 ? 0 : 30);
				frames.push({ at, pane: paneRect(), ...samplePseudo() });
			}
			return {
				frames,
				surfaceBox: {
					top: document.documentElement.style.getPropertyValue("--gui-vt-surface-top"),
					left: document.documentElement.style.getPropertyValue("--gui-vt-surface-left"),
					width: document.documentElement.style.getPropertyValue("--gui-vt-surface-w"),
				},
			};
		},
	},
	"peek-frames": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false, false), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const read = () => {
				const box = pane.getBoundingClientRect();
				const style = getComputedStyle(pane);
				return {
					left: Math.round(box.left * 10) / 10,
					top: Math.round(box.top * 10) / 10,
					w: Math.round(box.width * 10) / 10,
					position: style.position,
					transform: style.transform,
					opacity: style.opacity,
				};
			};
			keeper.setAttribute("data-panel", "scheduled");
			keeper.setAttribute("data-peek-open", "true");
			const frames: Array<Record<string, unknown>> = [];
			for (let i = 0; i < 8; i++) {
				frames.push({ at: i * 40, ...read() });
				await sleep(40);
			}
			return { frames };
		},
	},
	/** Mid-expand screenshot WITH the transition frozen, so the frame the user
	 *  sees when a folded panel opens is evidence instead of inference. */
	"panel-expand-frozen": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false, true), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			await sleep(260);
			const before = (() => {
				const r = pane.getBoundingClientRect();
				return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width) };
			})();
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.removeAttribute("data-peek");
					keeper.removeAttribute("data-peek-open");
					keeper.classList.remove("gui-side-keeper--peek");
					keeper.setAttribute("data-panel", "scheduled");
					pane.classList.remove("gui-pane-side--collapsed");
					pane.style.width = "";
					anchor.dataset.collapsed = "false";
				},
				{ direction: "from-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			await sleep(90);
			for (const animation of document.getAnimations()) {
				const pseudo = (animation as unknown as { effect?: { pseudoElement?: string | null } }).effect
					?.pseudoElement;
				if (pseudo && pseudo.includes("view-transition")) {
					animation.pause();
					animation.currentTime = 90;
				}
			}
			const group = getComputedStyle(document.documentElement, "::view-transition-group(gui-sidebar-surface)");
			const fresh = getComputedStyle(document.documentElement, "::view-transition-new(gui-sidebar-surface)");
			return {
				before,
				surfaceBox: {
					top: document.documentElement.style.getPropertyValue("--gui-vt-surface-top"),
					left: document.documentElement.style.getPropertyValue("--gui-vt-surface-left"),
					width: document.documentElement.style.getPropertyValue("--gui-vt-surface-w"),
				},
				group: { top: group.top, left: group.left, width: group.width, height: group.height },
				freshClip: fresh.clipPath,
				anchorClipVar: document.documentElement.style.getPropertyValue("--gui-vt-anchor-clip"),
			};
		},
	},
	/** High-density sampling of the expand: the report is a LEFT-then-RIGHT
	 *  jump, so read the pane and the chat column every ~8ms instead of every
	 *  40ms. A left edge that starts left of its final seat is the bug.
	 */
	"panel-expand-early-frames": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, false, true), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			const chat = body.querySelector<HTMLElement>(".gui-chat-col")!;
			const anchor = body.querySelector<HTMLButtonElement>(".gui-sidebar-toggle")!;
			await sleep(300);
			const read = (el: HTMLElement) => {
				const box = el.getBoundingClientRect();
				return {
					left: Math.round(box.left * 10) / 10,
					right: Math.round(box.right * 10) / 10,
					w: Math.round(box.width * 10) / 10,
				};
			};
			const samples: Array<Record<string, unknown>> = [];
			morphSurfaceClip(
				pane,
				anchor,
				"gui-sidebar-surface",
				() => {
					keeper.removeAttribute("data-peek");
					keeper.removeAttribute("data-peek-open");
					keeper.classList.remove("gui-side-keeper--peek");
					keeper.setAttribute("data-panel", "scheduled");
					pane.classList.remove("gui-pane-side--collapsed");
					pane.style.width = "";
					anchor.dataset.collapsed = "false";
				},
				{ direction: "from-anchor", surfaceOnly: true, extraClass: "gui-vt-left-col" },
			);
			for (let i = 0; i < 40; i++) {
				samples.push({ at: i * 8, pane: read(pane), chat: read(chat) });
				await sleep(8);
			}
			const settled = samples[samples.length - 1].pane as { left: number; right: number };
			// Any frame whose pane left edge sits LEFT of the final seat is the
			// reported "opens slightly left, then snaps right".
			const leftOfSeat = samples.filter(sample => {
				const box = sample.pane as { left: number };
				return box.left < settled.left - 0.5;
			});
			return {
				settled,
				first: samples[0],
				minPaneLeft: Math.min(...samples.map(sample => (sample.pane as { left: number }).left)),
				minChatLeft: Math.min(...samples.map(sample => (sample.chat as { left: number }).left)),
				leftOfSeatFrames: leftOfSeat.length,
				samples,
			};
		},
		expect: {
			leftOfSeatFrames: 0,
		},
	},
	/** Wide rail + peek: the floating card must follow the keeper (no rail-width
	 *  token to keep in sync), and it must still paint ABOVE the chat column —
	 *  `position: fixed` used to place it in the root stacking context, so the
	 *  keeper-local box needs `z-index` to win against a sibling column.
	 */
	"peek-wide-rail": {
		capture: ".gui-main",
		async render(root: HTMLElement) {
			await mount(shell(true, true, true), root);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper")!;
			const pane = body.querySelector<HTMLElement>(".gui-pane-side")!;
			await sleep(300);
			const peek = (() => {
				const box = pane.getBoundingClientRect();
				return { left: Math.round(box.left), top: Math.round(box.top), w: Math.round(box.width) };
			})();
			// Topmost element at the card's centre must be inside the card.
			const centre = pane.getBoundingClientRect();
			const hit = document.elementFromPoint(
				Math.round(centre.left + centre.width / 2),
				Math.round(centre.top + centre.height / 2),
			);
			const paintsAboveChat = hit !== null && pane.contains(hit);
			keeper.removeAttribute("data-peek");
			keeper.removeAttribute("data-peek-open");
			keeper.classList.remove("gui-side-keeper--peek");
			keeper.setAttribute("data-panel", "scheduled");
			pane.classList.remove("gui-pane-side--collapsed");
			await sleep(400);
			const docked = (() => {
				const box = pane.getBoundingClientRect();
				return { left: Math.round(box.left), top: Math.round(box.top), w: Math.round(box.width) };
			})();
			return {
				peek,
				docked,
				deltaLeft: peek.left - docked.left,
				deltaTop: peek.top - docked.top,
				paintsAboveChat,
				hitTag: hit?.className?.toString().slice(0, 60) ?? null,
			};
		},
		expect: {
			deltaLeft: 0,
			deltaTop: 0,
			paintsAboveChat: true,
		},
	},

	// The sidebar resize grip must follow ANY docked pane. It used to key on
	// an enumerated home/scheduled/capability list, so the bot panel
	// (data-panel="bot") kept its band in the DOM at opacity:0 — the width
	// handle simply was not there in the bot interface.
	"side-grip-follows-docked-panel": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(
				<div
					className="gui-side-keeper"
					data-panel="bot"
					style={{ "--gui-side-w": "280px", width: 280, height: 560 } as CSSProperties}
				>
					<div className="gui-resize-x gui-resize-x--side" role="separator" aria-label="resize">
						<SplitterGrip />
					</div>
					<div className="gui-pane-side" style={{ width: 280, height: 560 } as CSSProperties} />
				</div>,
				root,
			);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const keeper = body.querySelector<HTMLElement>(".gui-side-keeper");
			const band = body.querySelector<HTMLElement>(".gui-resize-x--side");
			if (!keeper || !band) return { present: false };
			const docked = getComputedStyle(band);
			const dockedRead = {
				opacity: docked.opacity,
				visibility: docked.visibility,
				pointerEvents: docked.pointerEvents,
			};
			keeper.removeAttribute("data-panel");
			await sleep(250);
			const undocked = getComputedStyle(band);
			return {
				present: true,
				dockedOpacity: dockedRead.opacity,
				dockedVisibility: dockedRead.visibility,
				dockedPointerEvents: dockedRead.pointerEvents,
				undockedOpacity: undocked.opacity,
				undockedVisibility: undocked.visibility,
			};
		},
		expect: {
			present: true,
			dockedOpacity: "1",
			dockedVisibility: "visible",
			dockedPointerEvents: "auto",
			undockedOpacity: "0",
			undockedVisibility: "hidden",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
