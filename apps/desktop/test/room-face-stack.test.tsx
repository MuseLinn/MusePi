import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { faceLayoutFor, RoomFaceStack } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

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
		// Three members: the fan shows all three, each still a link.
		expect(faces.map(face => face.dataset.dmFace)).toEqual(["hagen", "leo", "dan"]);
		await act(async () => faces[1]!.click());
		// One bot's chat, not the room's: that is the whole point of the link.
		expect(opened).toEqual(["leo"]);
	});

	it("leads a DM pair with the viewing bot, in both directions (#W219)", async () => {
		const pair = members.slice(0, 2);
		const asLeo = await mount(<RoomFaceStack members={pair} direct viewerId="leo" onOpenBot={() => {}} />);
		expect([...asLeo.querySelectorAll<HTMLElement>("[data-dm-face]")].map(face => face.dataset.dmFace)).toEqual([
			"leo",
			"hagen",
		]);
		const asHagen = await mount(<RoomFaceStack members={pair} direct viewerId="hagen" onOpenBot={() => {}} />);
		expect([...asHagen.querySelectorAll<HTMLElement>("[data-dm-face]")].map(face => face.dataset.dmFace)).toEqual([
			"hagen",
			"leo",
		]);
	});

	it("keeps the stored order without a viewer, and for groups (#W219)", async () => {
		const pair = members.slice(0, 2);
		const cold = await mount(<RoomFaceStack members={pair} direct onOpenBot={() => {}} />);
		expect([...cold.querySelectorAll<HTMLElement>("[data-dm-face]")].map(face => face.dataset.dmFace)).toEqual([
			"hagen",
			"leo",
		]);
		// A fan of three is a group arrangement, viewer or not: stored order.
		const group = await mount(<RoomFaceStack members={members} direct={false} viewerId="leo" />);
		expect([...group.querySelectorAll<HTMLElement>(".gui-room-face")].map(face => face.title)).toEqual([
			"Hagen",
			"Leo",
			"Dan",
		]);
	});

	it("keeps a group's faces decorative", async () => {
		const container = await mount(<RoomFaceStack members={members} direct={false} />);
		// No buttons and no label: a group is not a shortcut to a member.
		expect(container.querySelectorAll("[data-dm-face]").length).toBe(0);
		expect(container.querySelectorAll("button").length).toBe(0);
		// Three members is a fan — the arrangement, not a clip at two.
		expect(container.querySelectorAll(".gui-room-face").length).toBe(3);
		expect(container.querySelector(".gui-room-faces--fan") !== null).toBe(true);
	});

	it("counts past three instead of drawing a fourth sliver", async () => {
		const four = [...members, { id: "fourth", name: "Fourth" }];
		const container = await mount(<RoomFaceStack members={four} direct={false} />);
		// Three faces plus a badge: a fourth 22px face in this slot has no
		// identity left to show.
		expect(container.querySelectorAll(".gui-room-face:not(.gui-room-face--count)").length).toBe(3);
		expect(container.querySelector(".gui-room-face--count")?.textContent).toBe("+1");
	});
});

describe("faceLayoutFor", () => {
	it("arranges by member count instead of clipping a fixed stack", () => {
		// The rule is design, not CSS: four 22px faces in a 40px slot would be
		// three pixels each and carry no identity.
		expect(faceLayoutFor(0)).toEqual({ kind: "single" });
		expect(faceLayoutFor(1)).toEqual({ kind: "single" });
		expect(faceLayoutFor(2)).toEqual({ kind: "pair" });
		expect(faceLayoutFor(3)).toEqual({ kind: "fan" });
		expect(faceLayoutFor(4)).toEqual({ kind: "overflow", shown: 3, rest: 1 });
		expect(faceLayoutFor(9)).toEqual({ kind: "overflow", shown: 3, rest: 6 });
	});

	it("draws a badge instead of a fourth sliver", async () => {
		const many = [...members, { id: "fourth", name: "Fourth" }, { id: "fifth", name: "Fifth" }];
		const container = await mount(<RoomFaceStack members={many} direct={false} />);
		expect(container.querySelectorAll(".gui-room-face:not(.gui-room-face--count)").length).toBe(3);
		// "+2" is information; a six-pixel face is noise.
		expect(container.querySelector(".gui-room-face--count")?.textContent).toBe("+2");
	});

	it("keeps every face in a private chat reachable, even past the badge", async () => {
		const many = [...members, { id: "fourth", name: "Fourth" }];
		const container = await mount(<RoomFaceStack members={many} direct onOpenBot={() => {}} />);
		// A direct room has two members in practice, but a stack that counted
		// instead of linking would silently drop the way into a bot.
		expect(container.querySelectorAll("[data-dm-face]").length).toBeGreaterThan(0);
	});

	it("renders a member's chosen preset face instead of a seeded orb", async () => {
		const withFace = [
			{ id: "hagen", name: "Hagen", avatar: "photo:hh", color: "#123456" },
			{ id: "leo", name: "Leo" },
		];
		const container = await mount(<RoomFaceStack members={withFace} direct onOpenBot={() => {}} />);
		const faces = [...container.querySelectorAll<HTMLElement>(".gui-room-face")];
		// The photo preset with no fetched image yet renders its letter
		// fallback — the visible proof the preset+seed path (botFace) ran,
		// where the old seed-only call drew a generic orb for everyone.
		expect(faces[0]?.querySelector(".gui-agent-avatar-photo-fallback")?.textContent).toBe("H");
		// The chosen tint rides the avatar wrapper style.
		expect(faces[0]?.querySelector(".gui-agent-avatar")?.getAttribute("style") ?? "").toContain("--bot-tint");
		// No chosen face: the seeded orb path, no photo fallback.
		expect(faces[1]?.querySelector(".gui-agent-avatar-photo-fallback") === null).toBe(true);
	});

	it("renders preset faces in a group stack too, not only in private chat", async () => {
		const withFace = [{ id: "hagen", name: "Hagen", avatar: "photo:hh" }];
		const container = await mount(<RoomFaceStack members={withFace} direct={false} />);
		expect(container.querySelector(".gui-agent-avatar-photo-fallback")?.textContent).toBe("H");
	});
});
