import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { CompanionArtDescriptor, SpritePackage } from "@musepi/client-core/src/lib/companion";
import { CompanionArt, SpriteSheetArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { CompanionCapsule } from "@musepi/client-ui-composer/src/composer/CompanionCapsule";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PetCapsule } from "../src/pet-capsule";

const URLS = {
	idle: "data:image/svg+xml;base64,aWRsZQ==",
	working: "data:image/svg+xml;base64,d29ya2luZw==",
	waiting: "data:image/svg+xml;base64,d2FpdGluZw==",
	failed: "data:image/svg+xml;base64,ZmFpbGVk",
	running_left: "data:image/svg+xml;base64,bGVmdA==",
	running_right: "data:image/svg+xml;base64,cmlnaHQ=",
	idle_random_1: "data:image/svg+xml;base64,aWRsZTE=",
};

const pkg: SpritePackage = {
	id: "agent-moss-fox",
	displayName: "Moss Fox",
	spritesheet: URLS.idle,
	width: 64,
	height: 64,
	format: "svgset",
	rows: [1],
	svgStates: URLS,
	contentH: 64,
	smooth: true,
	importedAt: 1,
	provenance: { source: "agent", id: "moss-fox" },
};

const art: CompanionArtDescriptor = { mode: "vector", kind: "petdex", pkg };
const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

function mount(element: ReactNode): HTMLDivElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	act(() => root.render(element));
	return container;
}

describe("svgset multi-state rendering across hosts (W556)", () => {
	it("SpriteSheetArt selects the per-state SVG for state/mood/action and falls back to idle", () => {
		const working = mount(
			createElement(SpriteSheetArt, {
				mood: "rest",
				state: "working",
				src: URLS.idle,
				width: 64,
				height: 64,
				format: "svgset",
				svgStates: URLS,
				contentH: 64,
			}),
		);
		expect(working.innerHTML).toContain(URLS.working);
		expect(working.innerHTML).not.toContain(URLS.idle);

		const failed = mount(
			createElement(SpriteSheetArt, {
				mood: "error",
				src: URLS.idle,
				width: 64,
				height: 64,
				format: "svgset",
				svgStates: URLS,
			}),
		);
		expect(failed.innerHTML).toContain(URLS.failed);

		const waiting = mount(
			createElement(SpriteSheetArt, {
				mood: "rest",
				state: "notifying",
				src: URLS.idle,
				width: 64,
				height: 64,
				format: "svgset",
				svgStates: URLS,
			}),
		);
		expect(waiting.innerHTML).toContain(URLS.waiting);

		const idle = mount(
			createElement(SpriteSheetArt, {
				mood: "rest",
				src: URLS.idle,
				width: 64,
				height: 64,
				format: "svgset",
				svgStates: URLS,
			}),
		);
		expect(idle.innerHTML).toContain(URLS.idle);

		const action = mount(
			createElement(SpriteSheetArt, {
				mood: "rest",
				action: { name: "idle_random_1", nonce: 1 },
				src: URLS.idle,
				width: 64,
				height: 64,
				format: "svgset",
				svgStates: URLS,
			}),
		);
		expect(action.innerHTML).toContain(URLS.idle_random_1);
	});

	it("desktop CompanionArt and composer host render by 31-state, not only mood", () => {
		const container = mount(
			createElement(CompanionArt, {
				mood: "rest",
				state: "working",
				art,
				size: 48,
			}),
		);
		expect(container.innerHTML).toContain(URLS.working);
		expect(container.innerHTML).not.toContain(URLS.idle);
	});

	it("CompanionCapsule forwards state so pure/muse capsules switch face", () => {
		const container = mount(
			createElement(CompanionCapsule, {
				kind: "muse",
				art,
				name: "Moss Fox",
				mood: "rest",
				state: "notifying",
			}),
		);
		expect(container.innerHTML).toContain(URLS.waiting);
		const idle = mount(createElement(CompanionCapsule, { kind: "pure", art, mood: "rest" }));
		expect(idle.innerHTML).toContain(URLS.idle);
	});

	it("PetCapsule renders the waiting/failed SVG for the pushed session state", () => {
		const noop = (): void => {};
		const container = mount(
			createElement(PetCapsule, {
				kind: "pure",
				art,
				name: "Moss Fox",
				expanded: false,
				hideLabel: "hide",
				onHide: noop,
				mood: "rest",
				state: "alerting",
				onPointerDown: noop,
				onPointerMove: noop,
				onPointerUp: noop,
				onPointerCancel: noop,
				onLostPointerCapture: noop,
				onContextMenu: noop,
			}),
		);
		expect(container.innerHTML).toContain(URLS.failed);
		expect(container.innerHTML).not.toContain(URLS.idle);
	});
});
