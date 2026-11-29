import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { INSERT_TEXT_EVENT, prefillComposer } from "../src/lib/composer-prefill";

/**
 * The hand-off contract: text reaches the composer through the one channel both
 * composer skins listen on, and it survives a view swap that mounts the
 * composer a moment later.
 *
 * These tests drive the EVENT, not a hand-written DOM fixture. The previous
 * version asserted against `.gui-composer`, a class no running surface renders,
 * which is how it passed while every real press did nothing.
 */

let received: string[] = [];
let listener: ((event: Event) => void) | null = null;

/** Stand in for a composer skin: record what the channel delivers. */
function mountComposerStub(): void {
	listener = (event: Event) => {
		const detail = (event as CustomEvent<{ text?: string }>).detail;
		if (detail?.text) received.push(detail.text);
	};
	window.addEventListener(INSERT_TEXT_EVENT, listener);
	const host = document.createElement("div");
	// The class `ComposerEditor` always renders; the session skin adds the
	// marker, the welcome skin does not — and the welcome surface is where the
	// hand-off usually lands.
	host.className = "gui-composer-editor gui-composer-editor--session";
	document.body.appendChild(host);
}

function unmountComposerStub(): void {
	if (listener) window.removeEventListener(INSERT_TEXT_EVENT, listener);
	listener = null;
	document.body.innerHTML = "";
}

beforeEach(() => {
	received = [];
});

afterEach(() => {
	unmountComposerStub();
});

describe("prefillComposer", () => {
	test("delivers through the shared channel when a composer is mounted", () => {
		mountComposerStub();
		expect(prefillComposer("fix this")).toBe(true);
		expect(received).toEqual(["fix this"]);
	});

	test("an empty text is a no-op", () => {
		mountComposerStub();
		expect(prefillComposer("")).toBe(false);
		expect(received).toEqual([]);
	});

	test("stages the text until a composer appears", async () => {
		// The real sequence: the caller switches views, and the composer mounts
		// a frame or two later. The text must still arrive.
		expect(prefillComposer("staged")).toBe(true);
		expect(received).toEqual([]);
		mountComposerStub();
		await new Promise(resolve => setTimeout(resolve, 250));
		expect(received).toEqual(["staged"]);
	});

	test("does not keep trying forever when no composer ever mounts", async () => {
		expect(prefillComposer("orphan")).toBe(true);
		await new Promise(resolve => setTimeout(resolve, 120));
		expect(received).toEqual([]);
		// Let the staged window lapse before the next test mounts a composer,
		// or its late delivery would land in that test's stub.
		await new Promise(resolve => setTimeout(resolve, 4200));
	}, 10_000);

	test("reaches the welcome skin, which omits the session marker", async () => {
		// A fresh session has no `data-composer-input`; the hand-off must still
		// find it, which is what a marker-only check missed.
		const welcome = document.createElement("div");
		welcome.className = "gui-composer-editor gui-composer-editor--welcome";
		const sink = (event: Event) => {
			const detail = (event as CustomEvent<{ text?: string }>).detail;
			if (detail?.text) received.push(detail.text);
		};
		window.addEventListener(INSERT_TEXT_EVENT, sink);
		document.body.appendChild(welcome);
		expect(prefillComposer("welcome")).toBe(true);
		await new Promise(resolve => setTimeout(resolve, 100));
		window.removeEventListener(INSERT_TEXT_EVENT, sink);
		expect(received).toEqual(["welcome"]);
	});

	test("never reaches a surface that does not carry the composer class", async () => {
		// A `.gui-composer` wrapper is not a composer — the exact assumption the
		// old selector made, and the app never renders it.
		const decoy = document.createElement("div");
		decoy.className = "gui-composer";
		decoy.innerHTML = '<div contenteditable="true"></div>';
		document.body.appendChild(decoy);
		expect(prefillComposer("x")).toBe(true);
		await new Promise(resolve => setTimeout(resolve, 120));
		expect(received).toEqual([]);
	});
});
