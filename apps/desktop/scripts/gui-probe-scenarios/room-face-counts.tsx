/**
 * A room's faces at every member count.
 *
 * The arrangement is the design decision: 1 full size, 2 side by side, 3 in a
 * fan, 4+ as `3 + N`. The failure this guards against is a fixed stack that
 * clips: four 22px faces in a 40px slot are three pixels each and carry no
 * identity at all.
 */
import { t } from "@musepi/client-core";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { RoomFaceStack } from "@musepi/client-ui-agents/src/client/RoomFaceStack";

const all = [
	{ id: "hagen", name: "Hagen" },
	{ id: "leo", name: "Leo" },
	{ id: "dan", name: "Dan" },
	{ id: "ruanqing", name: "Ruan" },
	{ id: "fangxu", name: "Fang" },
];

function row(count: number) {
	return (
		<div
			className="gui-probe-faces"
			style={{ display: "flex", alignItems: "center", gap: 12, padding: 8 } as CSSProperties}
		>
			<RoomFaceStack members={all.slice(0, count)} direct={false} />
		</div>
	);
}

const scenarios = {
	// The arrangement is the design rule, and it was only ever photographed —
	// these four scenarios measured the layout class and the face count but
	// asserted nothing, so a regression (a fixed stack that clips, a missing
	// count badge) would have looked identical in a screenshot. Each case now
	// pins all three facts: which layout the count selects, how many faces are
	// drawn, and whether the rest are counted.
	"room-faces-1": {
		capture: ".gui-probe-faces",
		render: r => mount(row(1), r),
		measure: measure("single"),
		expect: { hasLayoutClass: true, faceCount: 1, badge: null },
	},
	"room-faces-2": {
		capture: ".gui-probe-faces",
		render: r => mount(row(2), r),
		measure: measure("pair"),
		expect: { hasLayoutClass: true, faceCount: 2, badge: null },
	},
	"room-faces-3": {
		capture: ".gui-probe-faces",
		render: r => mount(row(3), r),
		measure: measure("fan"),
		// Three in a fan needs no badge: every face is drawn.
		expect: { hasLayoutClass: true, faceCount: 3, badge: null },
	},
	"room-faces-5": {
		capture: ".gui-probe-faces",
		render: r => mount(row(5), r),
		measure: measure("overflow"),
		// Four or more collapse to three faces plus the remainder. A missing
		// badge would silently drop two members from the picture.
		expect: { hasLayoutClass: true, faceCount: 3, badge: "+2" },
	},
	// A private chat's faces are BUTTONS that open that bot's own conversation.
	// The shared stack renders them aria-hidden in a group, so this scenario is
	// what proves the direct variant is still reachable by keyboard and named.
	"room-faces-direct": {
		capture: ".gui-probe-faces",
		async render(root: HTMLElement) {
			const opened: string[] = [];
			await mount(
				<div
					className="gui-probe-faces"
					style={{ display: "flex", alignItems: "center", gap: 12, padding: 8 } as CSSProperties}
				>
					<RoomFaceStack
						members={all.slice(0, 2)}
						direct
						onOpenBot={id => {
							opened.push(id);
						}}
					/>
					<output data-opened hidden />
				</div>,
				root,
			);
			const buttons = [...root.querySelectorAll<HTMLElement>(".gui-room-face--link")];
			buttons[1]?.click();
			await new Promise(resolve => setTimeout(resolve, 40));
			const log = root.querySelector<HTMLElement>("[data-opened]");
			if (log) log.textContent = JSON.stringify(opened);
		},
		async measure(body: ParentNode) {
			const stack = body.querySelector<HTMLElement>(".gui-room-faces")!;
			const buttons = [...body.querySelectorAll<HTMLElement>(".gui-room-face--link")];
			// Focus the first one and read its ring: the island it sits in is
			// itself a button, so a face that cannot take focus is unreachable.
			buttons[0]?.focus();
			const ring = buttons[0] ? getComputedStyle(buttons[0]) : null;
			return {
				elements: { stack: readElement(stack), first: readElement(buttons[0] ?? null) },
				// The group must NOT be aria-hidden in this variant, or the buttons
				// inside it disappear from the accessibility tree entirely.
				groupHidden: stack.getAttribute("aria-hidden"),
				linkCount: buttons.length,
				// Names come from `aria-label`; a fan's middle face is the one most
				// likely to lose it.
				labels: buttons.map(button => button.getAttribute("aria-label") ?? ""),
				focusedTag: document.activeElement?.className ?? "",
				focusRing: ring?.outlineStyle ?? "",
				// Pressing one really opens that bot: a face that renders but does
				// nothing is the failure this reads for.
				opened: body.querySelector<HTMLElement>("[data-opened]")?.textContent ?? "",
			};
		},
		expect: {
			first: { "box.w": { min: 16 }, "box.h": { min: 16 } },
			groupHidden: null,
			linkCount: 2,
			// The face is a way in, so its name says what pressing it does — naming
			// only the bot left the gesture undiscoverable.
			labels: [t("agents.botDirectOpen", { name: "Hagen" }), t("agents.botDirectOpen", { name: "Leo" })],
			opened: "[\"leo\"]",
		},
	},
} satisfies Record<string, GuiScenario>;

function measure(expected: string): (body: ParentNode) => Promise<Record<string, unknown>> {
	return async (body: ParentNode) => {
		const stack = body.querySelector<HTMLElement>(".gui-room-faces")!;
		const faces = [...body.querySelectorAll<HTMLElement>(".gui-room-face")];
		const count = body.querySelector<HTMLElement>(".gui-room-face--count");
		return {
			elements: { stack: readElement(stack), first: readElement(faces[0] ?? null), count: readElement(count) },
			layoutClass: [...stack.classList].find(name => name.startsWith("gui-room-faces--")) ?? "",
			hasLayoutClass: stack.classList.contains(`gui-room-faces--${expected}`),
			faceCount: faces.filter(face => !face.classList.contains("gui-room-face--count")).length,
			badge: count?.textContent ?? null,
		};
	};
}

export default scenarios;
