import { PunkAvatar } from "@musepi/client-ui-composer/src/composer/avatar-presets";
/**
 * A room's header island: the room IS its members.
 *
 * A single avatar would claim the room is one identity, which is the one thing
 * a room is not. The stack has to fit the island's avatar slot, so three faces
 * must overlap rather than push the name out.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const members = [
	{ id: "hagen", name: "Hagen·统筹" },
	{ id: "ruanqing", name: "阮青·画师" },
];

const island = (
	<div
		className="gui-probe-room-host"
		// `position: relative` because the island is absolutely placed with
		// `left: 50%` — without a containing block it overflows the probe.
		style={
			{
				width: 460,
				height: 64,
				position: "relative",
				display: "flex",
				alignItems: "center",
				background: "var(--color-background)",
				padding: "0 12px",
			} as CSSProperties
		}
	>
		<div
			className="gui-chat-head"
			style={{ flex: 1, height: 44, display: "flex", alignItems: "center" } as CSSProperties}
		>
			<div className="gui-chat-head-left" />
			<button type="button" className="gui-agent-island" data-agent-role="group">
				<span className="gui-agent-island-avatar">
					<span className="gui-room-faces">
						{members.map(member => (
							<span key={member.id} className="gui-room-face">
								<PunkAvatar size={22} seed={member.id} />
							</span>
						))}
					</span>
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">设计组</span>
					</span>
					<span className="gui-agent-island-meta">
						<span className="gui-agent-island-dot" aria-hidden="true" />
						<span className="gui-agent-island-status">空闲</span>
					</span>
				</span>
			</button>
		</div>
	</div>
);

/** A private chat: the same stack, but each face is a link to its bot. */
const directIsland = (
	<div
		className="gui-probe-room-host"
		style={
			{
				width: 460,
				height: 64,
				position: "relative",
				display: "flex",
				alignItems: "center",
				background: "var(--color-background)",
				padding: "0 12px",
			} as CSSProperties
		}
	>
		<div
			className="gui-chat-head"
			style={{ flex: 1, height: 44, display: "flex", alignItems: "center" } as CSSProperties}
		>
			<button type="button" className="gui-agent-island" data-agent-role="group">
				<span className="gui-agent-island-avatar">
					<span className="gui-room-faces">
						{members.map(member => (
							<button
								key={member.id}
								type="button"
								className="gui-room-face gui-room-face--link"
								data-dm-face={member.id}
								aria-label={member.name}
							>
								<PunkAvatar size={22} seed={member.id} />
							</button>
						))}
					</span>
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">Hagen ↔ 阮青</span>
					</span>
					<span className="gui-agent-island-meta">
						<span className="gui-agent-island-dot" aria-hidden="true" />
						<span className="gui-agent-island-status">空闲</span>
					</span>
				</span>
			</button>
		</div>
	</div>
);

const scenarios = {
	"bot-room-direct-island": {
		capture: ".gui-probe-room-host",
		async render(root: HTMLElement) {
			await mount(directIsland, root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const faces = Array.from(body.querySelectorAll<HTMLElement>("[data-dm-face]"));
			return {
				elements: { first: readElement(faces[0] ?? null) },
				faceCount: faces.length,
				// Each face is a real control here, not a picture.
				areButtons: faces.every(face => face.tagName === "BUTTON"),
				cursor: faces[0] ? getComputedStyle(faces[0]).cursor : "",
			};
		},
		expect: {
			first: { "box.w": { min: 16, max: 40 } },
		},
	},
	"bot-room-island": {
		capture: ".gui-probe-room-host",
		async render(root: HTMLElement) {
			await mount(island, root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const faces = Array.from(body.querySelectorAll<HTMLElement>(".gui-room-face"));
			const boxes = faces.map(face => face.getBoundingClientRect());
			const name = body.querySelector<HTMLElement>(".gui-agent-island-name");
			return {
				elements: {
					island: readElement(body.querySelector(".gui-agent-island")),
					faces: readElement(body.querySelector(".gui-room-faces")),
					name: readElement(name),
				},
				faceCount: faces.length,
				// Overlap: the second face starts before the first one ends.
				overlapped: boxes.length > 1 ? boxes[1]!.left < boxes[0]!.right : false,
				// The stack must not push the room's name out of the island.
				nameVisible: Boolean(name && name.textContent?.trim()),
				faceSize: boxes[0] ? Math.round(boxes[0].width) : 0,
			};
		},
		expect: {
			faces: { "box.w": { min: 30, max: 80 } },
			island: { "box.h": { min: 28 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
