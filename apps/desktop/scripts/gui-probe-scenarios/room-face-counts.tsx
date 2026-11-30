/**
 * A room's faces at every member count.
 *
 * The arrangement is the design decision: 1 full size, 2 side by side, 3 in a
 * fan, 4+ as `3 + N`. The failure this guards against is a fixed stack that
 * clips: four 22px faces in a 40px slot are three pixels each and carry no
 * identity at all.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { RoomFaceStack } from "../../src/components/RoomFaceStack";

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
	"room-faces-1": { capture: ".gui-probe-faces", render: r => mount(row(1), r), measure: measure("single") },
	"room-faces-2": { capture: ".gui-probe-faces", render: r => mount(row(2), r), measure: measure("pair") },
	"room-faces-3": { capture: ".gui-probe-faces", render: r => mount(row(3), r), measure: measure("fan") },
	"room-faces-5": { capture: ".gui-probe-faces", render: r => mount(row(5), r), measure: measure("overflow") },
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
