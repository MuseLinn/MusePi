import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import type { UpdateCheckResult } from "@musepi/client-core/src/lib/electron";
import * as electron from "@musepi/client-core/src/lib/electron";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The update notice arrives over the Electron bridge; capture its callback
 * so the test can raise a notice the way the main process does. Spied on the
 * namespace (never mock.module, which rewrites the registry for every later
 * file in the run) and restored in afterEach.
 */
let noticeCallback: ((result: UpdateCheckResult) => void) | null = null;

const electronSpies = [
	spyOn(electron, "downloadInstaller").mockResolvedValue({ ok: true }),
	spyOn(electron, "downloadUpdate").mockResolvedValue({ ok: true }),
	spyOn(electron, "getUpdateNotes").mockResolvedValue(null),
	spyOn(electron, "onUpdateAvailable").mockImplementation((callback: (result: UpdateCheckResult) => void) => {
		noticeCallback = callback;
		return () => {};
	}),
	spyOn(electron, "onUpdateState").mockImplementation(() => () => {}),
	spyOn(electron, "openExternalUrl").mockResolvedValue(undefined),
	spyOn(electron, "installUpdate").mockResolvedValue({ ok: true, reason: "" }),
];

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

afterAll(() => {
	for (const spy of electronSpies) spy.mockRestore();
});

describe("UpdateToast glass split", () => {
	test("the entrance/exit animation targets the wrapper, the frosted pane rides inside it", async () => {
		// Same rule as the notification deck: animating opacity/transform on
		// the backdrop-filter surface itself makes the real compositor skip
		// its backdrop sampling, so the card arrived as a flat wash and only
		// turned to glass at rest.
		await act(async () => noticeCallback?.({ latest: "9.9.9", current: "1.0.0" }));
		const wrapper = host.querySelector<HTMLElement>(".gui-update-toast");
		expect(wrapper === null).toBe(false);
		const pane = wrapper?.querySelector(".gui-update-toast-pane");
		expect(pane === null || pane === undefined).toBe(false);
		// The pane carries the content the wrapper used to paint directly.
		expect(pane?.textContent).toContain("9.9.9");
	});
});
