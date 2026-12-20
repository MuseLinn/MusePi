import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { clearForceConfirm } from "@musepi/client-core/src/lib/update-ux";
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
	expect(dialog === null, "update dialog should be mounted").toBe(false);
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
		expect(notesBox === undefined, "notes viewport should cap at min(256px, 44vh)").toBe(false);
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

	test("busy manual install asks force confirmation before stopping work (#W324)", async () => {
		const installCalls: boolean[] = [];
		(window as unknown as Record<string, unknown>).electronAPI = {
			platform: "win32",
			getUpdateState: async () => ({
				status: "downloaded",
				version: "9.9.9",
				progress: { percent: 100, transferred: 0, total: 0 },
				restart: { auto: true, status: "waiting", inFlight: 2, blockers: ["active-sessions"] },
			}),
			onUpdateState: () => () => {},
			checkUpdates: async () => ({ enabled: true, newer: true, latest: "9.9.9", current: "1.2.3", url: "" }),
			getUpdateNotes: async () => null,
			installUpdate: async (confirmed?: boolean) => {
				installCalls.push(confirmed === true);
				return confirmed === true ? { ok: true } : { ok: false, needsConfirmation: true, inFlight: 2 };
			},
		};
		try {
			await renderDialog();
			await openManualCard();
			const clickByText = async (label: string): Promise<void> => {
				const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
					node => node.textContent?.trim() === label,
				);
				expect(button === undefined, `button "${label}" should exist`).toBe(false);
				await act(async () => button!.click());
				await flush();
				await flush();
			};
			// First click: host refuses (work in flight) → force card.
			await clickByText(t("settings.restartNow"));
			expect(installCalls).toEqual([false]);
			const dialogText = document.querySelector(".gui-dialog")?.textContent ?? "";
			expect(dialogText).toContain(t("update.forceBody", { count: "2" }));
			// Confirm: install re-issued with confirmation.
			await clickByText(t("update.forceConfirm"));
			expect(installCalls).toEqual([false, true]);
		} finally {
			clearForceConfirm();
		}
	});

	test("opening while in error state preserves failure card and technical details", async () => {
		let checkCalls = 0;
		(window as unknown as Record<string, unknown>).electronAPI = {
			platform: "win32",
			getUpdateState: async () => ({
				status: "error",
				version: "9.9.9",
				error: { kind: "download-network", message: "ETIMEDOUT", technicalDetails: "stack-detail-xyz" },
			}),
			onUpdateState: () => () => {},
			checkUpdates: async () => {
				checkCalls += 1;
				return null;
			},
			getUpdateNotes: async () => null,
		};
		await renderDialog();
		const text = await openManualCard();
		expect(checkCalls).toBe(0);
		expect(text).toContain(t("update.updateFailedTitleDownload"));
		expect(text).toContain(t("update.technicalDetails"));
		expect(text).toContain(t("settings.retry"));
	});

	test("renders GPU scaleX progress bar while downloading", async () => {
		(window as unknown as Record<string, unknown>).electronAPI = {
			platform: "win32",
			getUpdateState: async () => ({
				status: "downloading",
				version: "9.9.9",
				progress: { percent: 42, transferred: 42, total: 100, bytesPerSecond: 10 },
			}),
			onUpdateState: () => () => {},
			checkUpdates: async () => null,
			getUpdateNotes: async () => null,
		};
		await renderDialog();
		await openManualCard();
		const bar = document.querySelector<HTMLDivElement>(".gui-dialog .gui-update-toast-progress-bar");
		expect(bar).not.toBeNull();
		expect(bar?.style.transform).toBe("scaleX(0.42)");
	});

	test("falls back to downloadInstaller on non-OTA builds", async () => {
		const installerUrls: string[] = [];
		let otaCalls = 0;
		const releaseUrl = "https://github.com/MuseLinn/MusePi/releases/latest";
		(window as unknown as Record<string, unknown>).electronAPI = {
			platform: "darwin",
			getUpdateState: async () => ({ status: "idle" }),
			onUpdateState: () => () => {},
			checkUpdates: async () => ({
				enabled: true,
				newer: true,
				latest: "9.9.9",
				current: "1.2.3",
				otaCapable: false,
				url: releaseUrl,
			}),
			getUpdateNotes: async () => null,
			downloadUpdate: async () => {
				otaCalls += 1;
				return { ok: true };
			},
			downloadInstaller: async (url: string) => {
				installerUrls.push(url);
				return { ok: true };
			},
		};
		await renderDialog();
		await openManualCard();
		const btn = [...document.querySelectorAll<HTMLButtonElement>(".gui-dialog button")].find(
			node => node.textContent?.trim() === t("settings.downloadInstaller"),
		);
		expect(btn).toBeDefined();
		await act(async () => btn!.click());
		expect(installerUrls).toEqual([releaseUrl]);
		expect(otaCalls).toBe(0);
	});
});
