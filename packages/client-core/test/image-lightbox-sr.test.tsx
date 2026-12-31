import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ImageLightbox } from "../src/components/image-lightbox";
import { resetImageSrCacheForTest } from "../src/lib/image-sr";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Root[] = [];

function mount(node: ReactNode): void {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
}

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
	resetImageSrCacheForTest();
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

const ITEMS = [{ src: "data:image/png;base64,abc", alt: "preview" }];

describe("ImageLightbox super-resolution UX", () => {
	test("hides the enhance control when the native capability is unavailable", async () => {
		mount(<ImageLightbox items={ITEMS} index={0} onClose={() => {}} onIndexChange={() => {}} />);
		await act(async () => {
			await Bun.sleep(10);
		});
		expect(document.querySelector("[data-image-sr-enhance]") === null).toBe(true);
		expect(document.querySelector("[data-image-sr-status]") === null).toBe(true);
	});

	test("shows enhance, reports output size, and toggles original versus enhanced", async () => {
		(
			window as unknown as {
				harmonyNative?: {
					getImageSrCapability: () => string;
					superResolveImage: (dataUrl: string) => Promise<string>;
				};
			}
		).harmonyNative = {
			getImageSrCapability: () => JSON.stringify({ available: true, api: 26, reason: "ok" }),
			superResolveImage: async () =>
				JSON.stringify({
					ok: true,
					dataUrl: "data:image/jpeg;base64,enhanced",
					width: 400,
					height: 320,
				}),
		};
		mount(<ImageLightbox items={ITEMS} index={0} onClose={() => {}} onIndexChange={() => {}} />);
		await act(async () => {
			await Bun.sleep(20);
		});
		const enhance = document.querySelector<HTMLButtonElement>("[data-image-sr-enhance]");
		expect(enhance !== null).toBe(true);
		await act(async () => {
			enhance?.click();
			await Bun.sleep(20);
		});
		expect(document.querySelector("[data-image-sr-status]")?.textContent).toContain("400×320");
		const img = document.querySelector<HTMLImageElement>(".tr-img-lb-img");
		expect(img?.getAttribute("src")).toBe("data:image/jpeg;base64,enhanced");
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-image-sr-toggle]")?.click();
		});
		expect(document.querySelector<HTMLImageElement>(".tr-img-lb-img")?.getAttribute("src")).toBe(ITEMS[0]!.src);
	});
});
