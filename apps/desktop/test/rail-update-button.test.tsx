import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import type { UpdateCheckResult, UpdaterState } from "@musepi/client-core/src/lib/electron";
import { RailUpdateButton } from "@musepi/client-ui-layout/src/client/RailUpdateButton";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: string;
let pushState: ((s: UpdaterState) => void) | null = null;
let pushAvailable: ((r: UpdateCheckResult) => void) | null = null;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.removeItem("musepi-update-skip-version");
	pushState = null;
	pushAvailable = null;
	(window as unknown as Record<string, unknown>).electronAPI = {
		platform: "win32",
		getUpdateState: async () => ({ status: "idle" }),
		onUpdateState: (cb: (s: UpdaterState) => void) => {
			pushState = cb;
			return () => {
				pushState = null;
			};
		},
		onUpdateAvailable: (cb: (r: UpdateCheckResult) => void) => {
			pushAvailable = cb;
			return () => {
				pushAvailable = null;
			};
		},
	};
});

afterEach(() => {
	while (mounted.length > 0) {
		const root = mounted.pop();
		if (root) act(() => root.unmount());
	}
	while (hosts.length > 0) hosts.pop()?.remove();
	delete (window as unknown as Record<string, unknown>).electronAPI;
	localStorage.removeItem("musepi-update-skip-version");
	setLocale(previousLocale);
});

async function mountButton(): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	mounted.push(root);
	await act(async () => {
		root.render(<RailUpdateButton />);
		await Promise.resolve();
	});
	return host;
}

describe("RailUpdateButton", () => {
	test("stays hidden when idle or checking", async () => {
		const host = await mountButton();
		expect(host.querySelector("[data-rail-action='update-status']")).toBeNull();

		await act(async () => {
			pushState?.({ status: "checking" });
		});
		expect(host.querySelector("[data-rail-action='update-status']")).toBeNull();
	});

	test("renders available badge and respects skipped version until downloaded", async () => {
		const host = await mountButton();
		await act(async () => {
			pushAvailable?.({ current: "0.7.0", latest: "0.8.0", newer: true });
		});
		const btn = host.querySelector<HTMLButtonElement>("[data-rail-action='update-status']");
		expect(btn).not.toBeNull();
		expect(btn?.dataset.updateStatus).toBe("available");
		expect(btn?.querySelector(".gui-rail-update-dot")).not.toBeNull();

		// Skipping the version hides the passive available indicator.
		localStorage.setItem("musepi-update-skip-version", "0.8.0");
		await act(async () => {
			pushState?.({ status: "available", version: "0.8.0" });
		});
		expect(host.querySelector("[data-rail-action='update-status']")).toBeNull();

		// Once downloaded, the button always shows regardless of skip preference.
		await act(async () => {
			pushState?.({ status: "downloaded", version: "0.8.0" });
		});
		const readyBtn = host.querySelector<HTMLButtonElement>("[data-rail-action='update-status']");
		expect(readyBtn?.dataset.updateStatus).toBe("downloaded");
		expect(readyBtn?.querySelector(".gui-rail-update-ring-arc")?.getAttribute("stroke-dashoffset")).toBe("0");
	});

	test("spins during preparing/verifying and tracks determinate ring progress during downloading", async () => {
		const host = await mountButton();

		await act(async () => {
			pushState?.({ status: "preparing", version: "0.8.0" });
		});
		expect(host.querySelector(".gui-rail-update-ring--spin")).not.toBeNull();

		await act(async () => {
			pushState?.({
				status: "downloading",
				version: "0.8.0",
				progress: { percent: 50, transferred: 50, total: 100, bytesPerSecond: 10 },
			});
		});
		expect(host.querySelector(".gui-rail-update-ring--spin")).toBeNull();
		const btn = host.querySelector<HTMLButtonElement>("[data-rail-action='update-status']");
		expect(btn?.getAttribute("aria-label")).toContain("50%");
		const arc = host.querySelector(".gui-rail-update-ring-arc");
		const offset = Number(arc?.getAttribute("stroke-dashoffset"));
		expect(offset).toBeGreaterThan(30);
		expect(offset).toBeLessThan(36);
	});

	test("dispatches musepi-open-update when clicked", async () => {
		const host = await mountButton();
		await act(async () => {
			pushState?.({
				status: "error",
				version: "0.8.0",
				error: { kind: "download-network", message: "timeout" },
			});
		});
		let opened = 0;
		const onOpen = (): void => {
			opened += 1;
		};
		window.addEventListener("musepi-open-update", onOpen);
		try {
			const btn = host.querySelector<HTMLButtonElement>("[data-rail-action='update-status']");
			expect(btn?.dataset.updateStatus).toBe("error");
			await act(async () => {
				btn?.click();
			});
			expect(opened).toBe(1);
		} finally {
			window.removeEventListener("musepi-open-update", onOpen);
		}
	});
});
