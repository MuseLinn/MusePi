import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { UpdateDialog } from "@musepi/client-ui-layout/src/client/UpdateDialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Manual update card (account menu → `musepi-open-update`).
 *
 * Three contracts pinned here:
 * 1. Up to date via the missing-feed path (`latest: null`): the version line
 *    falls back to `current`, so the card is not a bare title + one-liner.
 * 2. No bridge answered (web build): the check never ran, so the card must
 *    say the check failed instead of claiming the app is up to date.
 * 3. Release notes render in a readable viewport (min(256px, 44vh)), not the
 *    old 112px slit that made the auto-height dialog look truncated.
 */

const mounted: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: string;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
});

afterEach(async () => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 200));
	});
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	while (hosts.length > 0) hosts.pop()?.remove();
	delete (window as unknown as Record<string, unknown>).electronAPI;
	setLocale(previousLocale);
});

interface StubOptions {
	checkResult: Record<string, unknown> | null;
	notes: string | null;
}

function stubElectron({ checkResult, notes }: StubOptions): void {
	(window as unknown as Record<string, unknown>).electronAPI = {
		platform: "win32",
		getUpdateState: async () => ({ status: "idle" }),
		onUpdateState: () => () => {},
		checkUpdates: async () => checkResult,
		getUpdateNotes: async () => notes,
	};
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

async function renderDialog(): Promise<void> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	mounted.push(root);
	await act(async () => {
		root.render(<UpdateDialog />);
	});
	await flush();
}

async function openManualCard(): Promise<string> {
	await act(async () => {
		window.dispatchEvent(new Event("musepi-open-update"));
	});
	await flush();
	await flush();
	const dialog = document.querySelector(".gui-dialog");
	expect(dialog, "update dialog should be mounted" === null).toBe(false);
	return dialog!.textContent ?? "";
}

describe("manual update card", () => {
	test("up-to-date via missing feed shows the current version line and notes viewport", async () => {
		stubElectron({
			checkResult: { enabled: true, newer: false, latest: null, current: "1.2.3", missingFeed: true, url: "" },
			notes: "## [1.2.3]\n\n说明第一段出现了。",
		});
		await renderDialog();
		const text = await openManualCard();

		expect(text).toContain("v1.2.3");
		expect(text).toContain(t("update.upToDate"));
		expect(text).toContain("说明第一段出现了。");
		const notesBox = Array.from(document.querySelectorAll<HTMLDivElement>(".gui-dialog div")).find(div =>
			div.style.maxHeight.includes("256px"),
		);
		expect(notesBox, "notes viewport should cap at min(256px, 44vh)" === undefined).toBe(false);
		expect(notesBox!.style.maxHeight).toContain("44vh");
	});

	test("without a bridge the card reports the check failed instead of up to date", async () => {
		delete (window as unknown as Record<string, unknown>).electronAPI;
		await renderDialog();
		const text = await openManualCard();

		expect(text).toContain(t("update.updateErrorCheck"));
		expect(text).not.toContain(t("update.upToDate"));
	});

	test("available update still shows the target version", async () => {
		stubElectron({
			checkResult: { enabled: true, newer: true, latest: "9.9.9", current: "1.2.3", url: "" },
			notes: null,
		});
		await renderDialog();
		const text = await openManualCard();

		expect(text).toContain("v9.9.9");
		expect(text).toContain(t("update.updateAvailableBody", { version: "9.9.9" }));
	});
});
