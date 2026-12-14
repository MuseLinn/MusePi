/**
 * DM island face order (#W219): the island stack leads with the VIEWING
 * bot in a two-person DM (same comparator as the DM capsule head and the
 * flipped room title), so Leo opening the room sees Leo's face first
 * even though the room stores hagen first.
 */
import { RoomFaceStack } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const members = [
	{ id: "hagen", name: "Hagen", avatar: "punk:notes", color: "#4f7cff" },
	{ id: "leo", name: "Leo", avatar: "hex", color: "#22c55e" },
];

function frame() {
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "20px" }}>
			{/* The island avatar slot shape (ChatView): the stack sits where the
			    single bot avatar would, beside the room name pill. */}
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<span className="gui-agent-island-avatar">
					<RoomFaceStack members={members} direct viewerId="leo" onOpenBot={() => {}} />
				</span>
				<span style={{ fontWeight: 600 }}>我 ↔ Hagen</span>
			</div>
		</div>
	);
}

export default {
	"dm-island-viewer-first": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame(), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const faces = [...body.querySelectorAll<HTMLElement>("[data-dm-face]")];
			return {
				order: faces.map(face => face.dataset.dmFace ?? ""),
				firstIsViewer: faces[0]?.dataset.dmFace === "leo",
			};
		},
		expect: {
			order: ["leo", "hagen"],
			firstIsViewer: true,
		},
	},
} satisfies Record<string, GuiScenario>;
