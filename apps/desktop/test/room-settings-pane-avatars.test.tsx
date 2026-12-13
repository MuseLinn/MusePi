import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { RoomSettingsPane, type RoomSettingsValue } from "@musepi/client-ui-agents/src/client/RoomSettingsPane";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The settings pane's faces used to be seed-only: the `bots` prop carried
 * just {id, name}, so a bot's chosen preset face (and tint) never reached
 * the hero or the member rows — the same identity rendered three different
 * ways across the DM capsule, the island stack, and this pane. The pane
 * now takes the full identity and renders through the BotDmCapsule
 * botFace path; the photo-preset letter fallback is the DOM-visible proof.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mountPane(): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	const room = {
		id: "dm-hagen-leo",
		name: "Hagen ↔ Leo",
		memberIds: ["hagen", "leo"],
		members: [
			{ id: "hagen", name: "Hagen" },
			{ id: "leo", name: "Leo" },
		],
		dm: true,
		responder: { kind: "member", botId: "hagen" },
	} as unknown as RoomSettingsValue;
	await act(async () => {
		root.render(
			<RoomSettingsPane
				rpc={{ request: async () => null } as never}
				room={room}
				bots={[
					{ id: "hagen", name: "Hagen", avatar: "photo:hh", color: "#123456" },
					{ id: "leo", name: "Leo" },
				]}
				onClose={() => {}}
			/>,
		);
	});
	return container;
}

describe("RoomSettingsPane faces", () => {
	it("hero faces render the member's chosen preset and tint", async () => {
		const container = await mountPane();
		const heroFaces = [...container.querySelectorAll<HTMLElement>(".gui-room-settings-face")];
		expect(heroFaces.length).toBe(2);
		expect(heroFaces[0]?.querySelector(".gui-agent-avatar-photo-fallback")?.textContent).toBe("H");
		expect(heroFaces[0]?.querySelector(".gui-agent-avatar")?.getAttribute("style") ?? "").toContain("--bot-tint");
		expect(heroFaces[1]?.querySelector(".gui-agent-avatar-photo-fallback") === null).toBe(true);
	});

	it("member rows render the candidate's chosen preset face", async () => {
		const container = await mountPane();
		const hagenRow = container.querySelector('[data-member="hagen"]');
		const leoRow = container.querySelector('[data-member="leo"]');
		expect(hagenRow?.querySelector(".gui-agent-avatar-photo-fallback")?.textContent).toBe("H");
		expect(leoRow?.querySelector(".gui-agent-avatar-photo-fallback") === null).toBe(true);
	});
});
