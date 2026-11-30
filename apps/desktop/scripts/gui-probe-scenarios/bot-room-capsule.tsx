/**
 * A room's header capsule: the room IS its members.
 *
 * A single avatar would claim the room is one identity, which is the one thing
 * a room is not. The stack has to fit the capsule's avatar slot, so three faces
 * must overlap rather than push the name out.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { PunkAvatar } from "../../src/components/avatar-presets";

const members = [
	{ id: "hagen", name: "Hagen·统筹" },
	{ id: "ruanqing", name: "阮青·画师" },
];

const capsule = (
	<div
		className="gui-probe-room-host"
		// `position: relative` because the capsule is absolutely placed with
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
		<div className="gui-chat-head" style={{ flex: 1, height: 44, display: "flex", alignItems: "center" } as CSSProperties}>
		<div className="gui-chat-head-left" />
		<button type="button" className="gui-agent-capsule" data-agent-role="group">
			<span className="gui-agent-capsule-avatar">
				<span className="gui-room-faces">
					{members.map(member => (
						<span key={member.id} className="gui-room-face">
							<PunkAvatar size={22} seed={member.id} />
						</span>
					))}
				</span>
			</span>
			<span className="gui-agent-capsule-copy">
				<span className="gui-agent-capsule-line">
					<span className="gui-agent-capsule-name">设计组</span>
				</span>
				<span className="gui-agent-capsule-meta">
					<span className="gui-agent-capsule-dot" aria-hidden="true" />
					<span className="gui-agent-capsule-status">空闲</span>
				</span>
			</span>
		</button>
		</div>
	</div>
);

/** A private chat: the same stack, but each face is a link to its bot. */
const directCapsule = (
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
		<div className="gui-chat-head" style={{ flex: 1, height: 44, display: "flex", alignItems: "center" } as CSSProperties}>
			<button type="button" className="gui-agent-capsule" data-agent-role="group">
				<span className="gui-agent-capsule-avatar">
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
				<span className="gui-agent-capsule-copy">
					<span className="gui-agent-capsule-line">
						<span className="gui-agent-capsule-name">Hagen ↔ 阮青</span>
					</span>
					<span className="gui-agent-capsule-meta">
						<span className="gui-agent-capsule-dot" aria-hidden="true" />
						<span className="gui-agent-capsule-status">空闲</span>
					</span>
				</span>
			</button>
		</div>
	</div>
);

const scenarios = {
	"bot-room-direct-capsule": {
		capture: ".gui-probe-room-host",
		async render(root: HTMLElement) {
			await mount(directCapsule, root);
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
	"bot-room-capsule": {
		capture: ".gui-probe-room-host",
		async render(root: HTMLElement) {
			await mount(capsule, root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const faces = Array.from(body.querySelectorAll<HTMLElement>(".gui-room-face"));
			const boxes = faces.map(face => face.getBoundingClientRect());
			const name = body.querySelector<HTMLElement>(".gui-agent-capsule-name");
			return {
				elements: {
					capsule: readElement(body.querySelector(".gui-agent-capsule")),
					faces: readElement(body.querySelector(".gui-room-faces")),
					name: readElement(name),
				},
				faceCount: faces.length,
				// Overlap: the second face starts before the first one ends.
				overlapped: boxes.length > 1 ? boxes[1]!.left < boxes[0]!.right : false,
				// The stack must not push the room's name out of the capsule.
				nameVisible: Boolean(name && name.textContent?.trim()),
				faceSize: boxes[0] ? Math.round(boxes[0].width) : 0,
			};
		},
		expect: {
			faces: { "box.w": { min: 30, max: 80 } },
			capsule: { "box.h": { min: 28 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
