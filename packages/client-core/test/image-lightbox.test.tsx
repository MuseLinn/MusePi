import { afterAll, afterEach, describe, expect, test, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ImageSideOpenContext } from "../src/components/image-actions-menu";
import { ImageLightbox } from "../src/components/image-lightbox";
import { t } from "../src/i18n";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Root[] = [];

function mount(node: ReactNode): Root {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
	return root;
}

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

describe("ImageLightbox", () => {
	test("only the top lightbox handles Escape", () => {
		const closed: string[] = [];
		const items = [{ src: "data:image/png;base64,", alt: "preview" }];
		mount(
			<>
				<ImageLightbox items={items} index={0} onClose={() => closed.push("bottom")} onIndexChange={() => {}} />
				<ImageLightbox items={items} index={0} onClose={() => closed.push("top")} onIndexChange={() => {}} />
			</>,
		);

		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});

		expect(closed).toEqual(["top"]);
	});

	test("hides the origin element while open and restores it when the exit lands", () => {
		vi.useFakeTimers();
		try {
			const origin = document.createElement("img");
			document.body.appendChild(origin);
			const root = mount(
				<ImageLightbox
					items={[{ src: "data:image/png;base64,", alt: "preview" }]}
					index={0}
					originEl={origin}
					onClose={() => {}}
					onIndexChange={() => {}}
				/>,
			);
			expect(origin.getAttribute("data-image-origin-hidden")).toBe("");
			act(() => {
				root.render(
					<ImageLightbox
						items={[{ src: "data:image/png;base64,", alt: "preview" }]}
						index={null}
						originEl={origin}
						onClose={() => {}}
						onIndexChange={() => {}}
					/>,
				);
			});
			// Still hidden during the exit flight; restored at landing.
			expect(origin.getAttribute("data-image-origin-hidden")).toBe("");
			act(() => {
				vi.advanceTimersByTime(150);
			});
			expect(origin.getAttribute("data-image-origin-hidden") === null).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	test("moves the origin mark when the shown origin changes (gallery step)", () => {
		const first = document.createElement("img");
		const second = document.createElement("img");
		document.body.appendChild(first);
		document.body.appendChild(second);
		const root = mount(
			<ImageLightbox
				items={[{ src: "data:image/png;base64,", alt: "a" }]}
				index={0}
				originEl={first}
				onClose={() => {}}
				onIndexChange={() => {}}
			/>,
		);
		act(() => {
			root.render(
				<ImageLightbox
					items={[{ src: "data:image/png;base64,", alt: "b" }]}
					index={0}
					originEl={second}
					onClose={() => {}}
					onIndexChange={() => {}}
				/>,
			);
		});
		expect(first.getAttribute("data-image-origin-hidden") === null).toBe(true);
		expect(second.getAttribute("data-image-origin-hidden")).toBe("");
	});

	test("names backdrop and chrome as their own VT surfaces beside the stage", () => {
		mount(
			<ImageLightbox
				items={[{ src: "data:image/png;base64,", alt: "preview" }]}
				index={0}
				stageName="transcript-image"
				onClose={() => {}}
				onIndexChange={() => {}}
			/>,
		);
		const backdrop = document.querySelector<HTMLElement>(".tr-img-lb-backdrop");
		const chrome = document.querySelector<HTMLElement>(".tr-img-lb-chrome");
		const stage = document.querySelector<HTMLElement>("[data-image-stage]");
		expect(backdrop === null).toBe(false);
		expect(chrome === null).toBe(false);
		expect(stage === null).toBe(false);
		expect(backdrop?.style.viewTransitionName).toBe("transcript-image-backdrop");
		expect(chrome?.style.viewTransitionName).toBe("transcript-image-chrome");
		expect(stage?.style.viewTransitionName).toBe("transcript-image");
	});

	test("offers Open in side panel via context and closes on click", () => {
		const sideOpened: { src: string; alt?: string }[] = [];
		let closed = false;
		mount(
			<ImageSideOpenContext.Provider value={item => sideOpened.push(item)}>
				<ImageLightbox
					items={[{ src: "data:image/png;base64,DDDD", alt: "shot.png" }]}
					index={0}
					onClose={() => {
						closed = true;
					}}
					onIndexChange={() => {}}
				/>
			</ImageSideOpenContext.Provider>,
		);
		const btn = [...document.querySelectorAll<HTMLButtonElement>(".tr-img-lb-x")].find(
			el => el.getAttribute("aria-label") === t("settings.openImageInTab"),
		);
		expect(btn).toBeDefined();
		act(() => btn!.click());
		expect(sideOpened).toEqual([{ src: "data:image/png;base64,DDDD", alt: "shot.png" }]);
		expect(closed).toBe(true);
	});
});
