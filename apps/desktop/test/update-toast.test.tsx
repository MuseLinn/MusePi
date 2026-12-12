import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UpdateCheckResult } from "@musepi/client-core/src/lib/electron";

/**
 * The update notice arrives over the Electron bridge; capture its callback
 * so the test can raise a notice the way the main process does.
 */
let noticeCallback: ((result: UpdateCheckResult) => void) | null = null;

mock.module("@musepi/client-core/src/lib/electron", () => ({
	downloadInstaller: async () => ({ ok: true }),
	downloadUpdate: async () => ({ ok: true }),
	getUpdateNotes: async () => null,
	onUpdateAvailable: (callback: (result: UpdateCheckResult) => void) => {
		noticeCallback = callback;
		return () => {};
	},
	onUpdateState: () => () => {},
	openExternalUrl: async () => {},
	installUpdate: async () => ({ ok: true, reason: "" }),
}));

const { UpdateToast } = await import("@musepi/client-ui-layout/src/client/UpdateToast");

let host: HTMLDivElement;
let root: Root;
let previousLocale: string;

beforeEach(async () => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	noticeCallback = null;
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root.render(<UpdateToast />));
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	setLocale(previousLocale);
});

describe("UpdateToast glass split", () => {
	test("the entrance/exit animation targets the wrapper, the frosted pane rides inside it", async () => {
		// Same rule as the notification deck: animating opacity/transform on
		// the backdrop-filter surface itself makes the real compositor skip
		// its backdrop sampling, so the card arrived as a flat wash and only
		// turned to glass at rest.
		await act(async () => noticeCallback?.({ latest: "9.9.9", current: "1.0.0" }));
		const wrapper = host.querySelector<HTMLElement>(".gui-update-toast");
		expect(wrapper).not.toBeNull();
		const pane = wrapper?.querySelector(".gui-update-toast-pane");
		expect(pane).not.toBeNull();
		// The pane carries the content the wrapper used to paint directly.
		expect(pane?.textContent).toContain("9.9.9");
	});
});
