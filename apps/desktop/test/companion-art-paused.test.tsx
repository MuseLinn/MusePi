import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { BUILTIN_VECTOR_ART_ID, companionArtForId } from "@musepi/client-core/src/lib/companion";
import { CompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
	if (root) {
		act(() => root?.unmount());
		root = null;
	}
	host?.remove();
	host = null;
});

describe("frozen builtin companion", () => {
	test("keeps the note accessory and does not start a frame loop", () => {
		const origRaf = window.requestAnimationFrame;
		let scheduled = 0;
		window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
			scheduled += 1;
			return origRaf.call(window, cb);
		};
		try {
			host = document.createElement("div");
			document.body.appendChild(host);
			root = createRoot(host);
			act(() => {
				root?.render(
					<CompanionArt
						mood="rest"
						art={companionArtForId(BUILTIN_VECTOR_ART_ID)}
						size={40}
						frozen
						accessory="note"
					/>,
				);
			});
			expect(host.querySelector(".gui-pet-svg__accessory") === null).toBe(false);
			expect(host.querySelector(".gui-pet-svg--still") === null).toBe(true);
			expect(scheduled).toBe(0);
		} finally {
			window.requestAnimationFrame = origRaf;
		}
	});
});
