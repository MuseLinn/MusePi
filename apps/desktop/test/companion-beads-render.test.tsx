import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { BuiltinCompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mount(element: ReactElement): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	return container;
}

describe("BuiltinCompanionArt bead paint mode", () => {
	it("renders the smooth shell untouched when bead is off (the default)", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" body="star" />);
		expect(container.querySelector(".gui-pet-svg__beads") === null).toBe(true);
		const shell = container.querySelector<SVGElement>(".gui-pet-svg__shell");
		expect(shell === null).toBe(false);
		expect(shell?.getAttribute("data-bead-silhouette") ?? null).toBe(null);
		expect(shell?.style.fill ?? "").not.toBe("none");
		// Gloss highlights are part of the smooth rendering.
		expect(container.querySelector(".gui-pet-svg__gloss") === null).toBe(false);
	});

	it("paints the bead grid over a non-sphere body and keeps face/gloss contract", async () => {
		const container = await mount(
			<BuiltinCompanionArt mood="rest" body="star" bead beadSize={12} gloss accessory="headphones" />,
		);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads === null).toBe(false);
		const count = Number(beads?.getAttribute("data-bead-count"));
		const ivory = Number(beads?.getAttribute("data-bead-ivory"));
		expect(count).toBeGreaterThan(20);
		expect(beads?.getAttribute("data-bead-size")).toBe("12");
		// Two circles per bead: base colour + shared glass highlight.
		expect(beads?.querySelectorAll("circle").length).toBe((count + ivory) * 2);
		const shell = container.querySelector<SVGElement>(".gui-pet-svg__shell");
		expect(shell?.getAttribute("data-bead-silhouette")).toBe("1");
		expect(shell?.style.fill).toBe("none");
		// The crown gloss ellipses stand down — the per-bead glass is the highlight.
		expect(container.querySelector(".gui-pet-svg__gloss") === null).toBe(true);
		// Headphones never appear off the sphere, bead mode included.
		expect(container.querySelector(".gui-pet-svg__accessory") === null).toBe(true);
	});

	it("paints beads on the default sphere too", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" bead beadSize={16} accessory="headphones" />);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads === null).toBe(false);
		expect(Number(beads?.getAttribute("data-bead-count"))).toBeGreaterThan(20);
		// Headphones stay allowed (and drawn) on the sphere in bead mode.
		expect(container.querySelector(".gui-pet-svg__accessory") === null).toBe(false);
	});

	it("clamps an out-of-range bead size instead of sampling off-grid", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" body="heart" bead beadSize={999} />);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads?.getAttribute("data-bead-size")).toBe("28");
	});
});
