import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { ErrorBoundary, RegionBoundary } from "@musepi/client-ui-layout/src/client/ErrorBoundary";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
	localStorage.removeItem("musepi-gui-error-log");
});

function render(node: ReactNode): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

function Thrower(): ReactNode {
	throw new Error("root boom");
}

describe("desktop ErrorBoundary (root page)", () => {
	it("shows the crash screen with the error, its details and the boot recovery actions", () => {
		const div = render(
			<ErrorBoundary>
				<Thrower />
			</ErrorBoundary>,
		);
		const screen = div.querySelector(".gui-crash-screen");
		expect(screen === null).toBe(false);
		expect(screen!.textContent).toContain(t("general.guiCrashTitle"));
		expect(screen!.textContent).toContain("root boom");
		// Shell-IPC recovery actions ride along (no daemon needed).
		expect(screen!.textContent).toContain(t("general.bootExportDiagnostics"));
		expect(screen!.textContent).toContain(t("general.bootRestartApp"));
		expect(screen!.querySelector(".gui-crash-details pre")?.textContent).toContain("root boom");
		// The catch is in the diagnostic ring the export bundles.
		const ring = JSON.parse(localStorage.getItem("musepi-gui-error-log") ?? "[]") as string[];
		expect(ring.some(line => line.includes("boundary (app)"))).toBe(true);
		expect(ring.some(line => line.includes("root boom"))).toBe(true);
	});

	it("RegionBoundary keeps the failure inside its surface", () => {
		const div = render(
			<div>
				<RegionBoundary scope="settings">
					<Thrower />
				</RegionBoundary>
				<div className="shell-sibling">still here</div>
			</div>,
		);
		expect(div.querySelector(".gui-inline-error--region") === null).toBe(false);
		expect(div.querySelector(".gui-crash-screen") === null).toBe(true);
		expect(div.querySelector(".shell-sibling")?.textContent).toBe("still here");
	});
});
