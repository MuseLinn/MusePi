import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RoomFaceStack } from "../src/components/RoomFaceStack";

/**
 * A room's face stack in the header capsule.
 *
 * Two contracts: in a private chat a face is a way into that bot's own
 * conversation; in a group the faces are decoration, because a group is not a
 * shortcut to any one member.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	return container;
}

const members = [
	{ id: "hagen", name: "Hagen" },
	{ id: "leo", name: "Leo" },
	{ id: "dan", name: "Dan" },
];

describe("RoomFaceStack", () => {
	it("makes each face a link in a private chat", async () => {
		const opened: string[] = [];
		const container = await mount(<RoomFaceStack members={members} direct onOpenBot={id => opened.push(id)} />);
		const faces = [...container.querySelectorAll<HTMLElement>("[data-dm-face]")];
		expect(faces.map(face => face.dataset.dmFace)).toEqual(["hagen", "leo"]);
		await act(async () => faces[1]!.click());
		// One bot's chat, not the room's: that is the whole point of the link.
		expect(opened).toEqual(["leo"]);
	});

	it("keeps a group's faces decorative", async () => {
		const container = await mount(<RoomFaceStack members={members} direct={false} />);
		// No buttons and no label: a group is not a shortcut to a member.
		expect(container.querySelectorAll("[data-dm-face]").length).toBe(0);
		expect(container.querySelectorAll("button").length).toBe(0);
		expect(container.querySelectorAll(".gui-room-face").length).toBe(2);
	});

	it("caps the stack at the capsule's width", async () => {
		const container = await mount(<RoomFaceStack members={members} direct={false} />);
		// Three faces overlapping do not fit the avatar slot; two read as a pair.
		expect(container.querySelectorAll(".gui-room-face").length).toBe(2);
	});
});
