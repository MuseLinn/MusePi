import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { InvisibleInk } = await import("../src/client/InvisibleInk");

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

afterEach(async () => {
	while (roots.length > 0) {
		const root = roots.pop()!;
		await act(async () => {
			root.unmount();
		});
	}
	while (hosts.length > 0) hosts.pop()!.remove();
	document.documentElement.classList.remove("gui-motion-off");
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

describe("InvisibleInk", () => {
	it("mounts a concealed veil, reveals on click, and cleans up on unmount", async () => {
		document.documentElement.classList.add("gui-motion-off");
		const host = document.createElement("div");
		document.body.appendChild(host);
		hosts.push(host);
		const root = createRoot(host);
		roots.push(root);

		let revealed = 0;
		await act(async () => {
			root.render(
				<InvisibleInk onReveal={() => (revealed += 1)}>
					<span>Hidden preview text</span>
				</InvisibleInk>,
			);
		});
		const veil = host.querySelector<HTMLButtonElement>(".mp-ink-veil");
		expect(veil).not.toBeNull();
		expect(veil!.dataset.revealed).toBe("false");

		await act(async () => {
			veil!.click();
		});
		expect(veil!.dataset.revealed).toBe("true");
		expect(revealed).toBe(1);

		await act(async () => {
			root.unmount();
		});
		roots.pop();
		expect(host.querySelector(".mp-ink-veil")).toBeNull();
	});
});
