/**
 * Agent browser-action capsule: compact default, action kinds, hover detail.
 *
 * The overlay portals to document.body, so capture is the frame rather than
 * the mount root. Each scenario paints a faux right-panel page so the capsule
 * is judged against a real pane surface in both themes.
 */
import { BrowserControlOverlay } from "../../src/plugins/browser-ui/browser-control-overlay";
import type { GuiScenario } from "../gui-probe-helpers";
import { measure, mount } from "../gui-probe-helpers";

const running = {
	id: "probe",
	action: "click",
	summary: "Click Sign in",
	domain: "example.com",
	status: "dispatched",
	tabId: "tab-probe",
	at: 1_000,
};

function Pane({
	activity,
	inView = true,
	userOwned = false,
	visible,
}: {
	activity: typeof running | (typeof running & { status: string; action: string });
	inView?: boolean;
	userOwned?: boolean;
	visible?: boolean;
}) {
	return (
		<div
			className="gui-browser-pane"
			style={{
				width: "100%",
				height: 420,
				position: "relative",
				background: "var(--color-surface)",
				borderRadius: "var(--radius-lg)",
				overflow: "hidden",
			}}
		>
			<div
				className="gui-browser-slot"
				style={{ position: "absolute", inset: 48, background: "#f4f1ea", color: "#222" }}
			>
				<div style={{ padding: 16, fontSize: 13 }}>example.com</div>
			</div>
			<BrowserControlOverlay
				activity={userOwned ? null : activity}
				visible={visible ?? !userOwned}
				inView={inView}
				now={13_000}
				since={1_000}
				userOwned={userOwned}
				frameRect={{ x: 48, y: 72, width: 520, height: 320 }}
				onTakeover={() => {}}
				onHandBack={() => {}}
				onReveal={() => {}}
			/>
		</div>
	);
}

async function expandCapsule(): Promise<void> {
	const card = document.querySelector<HTMLElement>(".gui-browser-control-card");
	card?.querySelector("button")?.focus();
	await new Promise(resolve => setTimeout(resolve, 40));
}

const scenarios = {
	"capsule-click": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(<Pane activity={running} />, root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, {
					frame: ".gui-browser-control-frame",
					card: ".gui-browser-control-card",
					cue: ".gui-browser-control-cue",
				}),
				action: body.querySelector("[data-browser-action]")?.getAttribute("data-browser-action") ?? "",
				cueText: body.querySelector(".gui-browser-control-cue")?.textContent ?? "",
				expanded: body.querySelector(".gui-browser-control-card")?.getAttribute("data-expanded") ?? "",
			};
		},
		expect: {
			action: "click",
			cueText: "example.com",
			expanded: "",
			card: { "box.h": { min: 28, max: 44 } },
		},
	},
	"capsule-navigate": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(<Pane activity={{ ...running, action: "navigate", summary: "Open example.com" }} />, root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, { card: ".gui-browser-control-card" }),
				action: body.querySelector("[data-browser-action]")?.getAttribute("data-browser-action") ?? "",
			};
		},
		expect: { action: "navigate" },
	},
	"capsule-wait": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(
				<Pane activity={{ ...running, action: "wait", status: "dispatched", summary: "Wait for load" }} />,
				root,
			);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, { card: ".gui-browser-control-card" }),
				action: body.querySelector("[data-browser-action]")?.getAttribute("data-browser-action") ?? "",
			};
		},
		expect: { action: "wait" },
	},
	"capsule-hover-detail": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(<Pane activity={running} />, root);
			await expandCapsule();
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, {
					card: ".gui-browser-control-card",
					detail: ".gui-browser-control-detail",
				}),
				expanded: body.querySelector(".gui-browser-control-card")?.getAttribute("data-expanded") ?? "",
				token: body.querySelector(".gui-browser-control-token")?.textContent ?? "",
			};
		},
		expect: {
			expanded: "true",
			detail: { opacity: "1" },
		},
	},
	"capsule-done": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(
				<Pane activity={{ ...running, action: "click", status: "completed", summary: "Click Sign in" }} visible />,
				root,
			);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, { card: ".gui-browser-control-card" }),
				action: body.querySelector("[data-browser-action]")?.getAttribute("data-browser-action") ?? "",
				phase: body.querySelector("[data-browser-phase]")?.getAttribute("data-browser-phase") ?? "",
			};
		},
		expect: { action: "hold", phase: "holding" },
	},
	"capsule-handoff": {
		capture: ".gui-browser-control-frame",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(<Pane activity={running} userOwned />, root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, { card: ".gui-browser-control-card" }),
				state: body.querySelector("[data-browser-control]")?.getAttribute("data-browser-control") ?? "",
			};
		},
		expect: { state: "user" },
	},
	"capsule-background": {
		capture: ".gui-browser-control-card",
		preset: "desktop" as const,
		width: 640,
		height: 480,
		async render(root: HTMLElement) {
			await mount(<Pane activity={running} inView={false} />, root);
		},
		async measure(body: ParentNode) {
			return {
				elements: measure(body, { card: ".gui-browser-control-card" }),
				state: body.querySelector("[data-browser-control]")?.getAttribute("data-browser-control") ?? "",
				blocker: body.querySelector("[data-browser-control-blocker]") === null,
			};
		},
		expect: { state: "out-of-view", blocker: true },
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
