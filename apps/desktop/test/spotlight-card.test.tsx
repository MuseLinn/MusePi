import "./happy-dom-shim";
import { afterEach, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SpotlightCard } from "../../../packages/client-core/src/components/shell/SpotlightCard";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

it("lets a composer hide the resting glow while preserving hover feedback", async () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () =>
		root.render(
			<SpotlightCard restingOpacity={0}>
				<textarea />
			</SpotlightCard>,
		),
	);
	const card = host.querySelector<HTMLElement>(".gui-spotlight")!;
	const glow = host.querySelector<HTMLElement>(".gui-spotlight-glow")!;
	card.getBoundingClientRect = () =>
		({
			x: 10,
			y: 20,
			left: 10,
			top: 20,
			width: 300,
			height: 100,
			right: 310,
			bottom: 120,
			toJSON: () => ({}),
		}) as DOMRect;
	// Resting glow is driven by the shared pointer-light var (seeded at the
	// resting opacity); the inline opacity is only its fallback.
	expect(glow.style.opacity).toBe("var(--gui-ptr-strength, 0)");
	expect(card.style.getPropertyValue("--gui-ptr-strength")).toBe("0");
	await act(async () => {
		card.dispatchEvent(new PointerEvent("pointermove", { clientX: 110, clientY: 60, bubbles: true }));
		await Bun.sleep(60);
	});
	expect(card.style.getPropertyValue("--gui-ptr-strength")).toBe("1");
	await act(async () => {
		card.dispatchEvent(new PointerEvent("pointermove", { clientX: 10, clientY: 400, bubbles: true }));
		await Bun.sleep(60);
	});
	expect(card.style.getPropertyValue("--gui-ptr-strength")).toBe("0");
});

it("moves the glow without rerendering the card children", async () => {
	let childRenders = 0;
	function Child(): React.ReactNode {
		childRenders++;
		return <textarea />;
	}
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () =>
		root.render(
			<SpotlightCard>
				<Child />
			</SpotlightCard>,
		),
	);
	const card = host.querySelector<HTMLElement>(".gui-spotlight");
	const glow = host.querySelector<HTMLElement>(".gui-spotlight-glow");
	expect(card === null).toBe(false);
	expect(glow === null).toBe(false);
	expect(childRenders).toBe(1);
	card!.getBoundingClientRect = () => ({ left: 10, top: 20, width: 300, height: 100 }) as DOMRect;

	await act(async () => {
		card!.dispatchEvent(new PointerEvent("pointermove", { clientX: 110, clientY: 60, bubbles: true }));
		await Bun.sleep(60);
	});

	// The glow follows the pointer through CSS vars on the card (the shared
	// pointer-light bus), never through a re-render.
	expect(card!.style.getPropertyValue("--gui-ptr-x")).toBe("100px");
	expect(card!.style.getPropertyValue("--gui-ptr-y")).toBe("40px");
	expect(glow!.style.background).toContain("240px");
	expect(card!.style.getPropertyValue("--gui-ptr-strength")).toBe("1");
	expect(childRenders).toBe(1);
});
