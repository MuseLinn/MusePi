import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Exit-content freeze: owners clear their menu items in the same render
 * that flips `open` false (SessionSidebar: `items={sessionCtx ? [...] : ...}`).
 * The hook keeps the wrapper mounted for the 130ms exit fade — but with
 * the content already gone, the wrapper collapsed to its padding+border:
 * a thin horizontal bar fading out in place of the menu (reported on the
 * session right-click menu: 关闭时先变成一个扁条才消失). The hook now
 * freezes the last open children and renders those while closing.
 */

const mounted: Root[] = [];

async function sleep(ms: number): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

function Harness({ open, items }: { open: boolean; items: string[] }): ReactNode {
	const { renderMenu } = useFloatingMenu(open, () => {}, { anchor: { x: 120, y: 120 } });
	return renderMenu(
		<div>
			{items.map(item => (
				<button key={item} type="button">
					{item}
				</button>
			))}
		</div>,
	);
}

function mount(node: ReactNode): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.push(root);
	act(() => root.render(node));
	return host;
}

afterEach(async () => {
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

describe("useFloatingMenu exit", () => {
	test("closing keeps the last content mounted through the exit fade, then unmounts", async () => {
		const host = mount(<Harness open items={["Alpha", "Beta"]} />);
		await sleep(50);
		expect(document.querySelector(".gui-menu-popup")?.textContent).toContain("Alpha");

		// Owner closes AND clears content in one render (the session-menu shape).
		act(() => root0Render(host, <Harness open={false} items={[]} />));
		// During the exit window the frozen content is still there — no strip.
		expect(document.querySelector(".gui-menu-popup")?.textContent).toContain("Alpha");
		expect(document.querySelector(".gui-menu-popup")?.textContent).toContain("Beta");

		await sleep(220);
		expect(document.querySelector(".gui-menu-popup") === null).toBe(true);
	});
});

// `root0Render` kept tiny on purpose: re-render the mounted root in place.
function root0Render(host: HTMLDivElement, node: ReactNode): void {
	// The root rendered into `host` is the last mounted one.
	const root = mounted[mounted.length - 1]!;
	void host;
	act(() => root.render(node));
}
