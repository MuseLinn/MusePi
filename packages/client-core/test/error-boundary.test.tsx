import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	ErrorBoundary,
	formatGuiErrorDetails,
	GUI_ERROR_LOG_KEY,
	reportGuiError,
} from "../src/components/common/error-boundary";
import { t } from "../src/i18n/index.js";
import { WidgetErrorBoundary } from "../src/widgets/error-boundary";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});
beforeEach(() => {
	localStorage.removeItem(GUI_ERROR_LOG_KEY);
});

function render(node: ReactNode): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

function rerender(node: ReactNode): void {
	act(() => root?.render(node));
}

function click(el: Element | null): void {
	expect(el).not.toBeNull();
	act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function Thrower({ shouldThrow, text = "alive" }: { shouldThrow: boolean; text?: string }): ReactNode {
	if (shouldThrow) throw new Error("boom from thrower");
	return <div className="thrower-ok">{text}</div>;
}

describe("ErrorBoundary inline scope", () => {
	it("degrades to an inline face naming the surface, and retries in place", () => {
		let shouldThrow = true;
		const tree = (
			<ErrorBoundary variant="inline" scope="test.slot" label="My Plugin">
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>
		);
		const div = render(tree);
		const face = div.querySelector(".gui-inline-error");
		expect(face).not.toBeNull();
		expect(face!.textContent).toContain("My Plugin");
		expect(face!.textContent).toContain("boom from thrower");
		expect(div.querySelector(".thrower-ok")).toBeNull();

		// Element props are creation-time snapshots: the fix arrives as a new
		// element on the next parent render, then Retry remounts it.
		shouldThrow = false;
		rerender(
			<ErrorBoundary variant="inline" scope="test.slot" label="My Plugin">
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>,
		);
		click(div.querySelector(".gui-inline-error-retry"));
		expect(div.querySelector(".thrower-ok")?.textContent).toBe("alive");
	});

	it("re-arms automatically when resetKey changes (new surface identity)", () => {
		let shouldThrow = true;
		const div = render(
			<ErrorBoundary variant="region" scope="session" resetKey="session-a">
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>,
		);
		expect(div.querySelector(".gui-inline-error--region")).not.toBeNull();

		shouldThrow = false;
		rerender(
			<ErrorBoundary variant="region" scope="session" resetKey="session-b">
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>,
		);
		expect(div.querySelector(".thrower-ok")?.textContent).toBe("alive");
		expect(div.querySelector(".gui-inline-error")).toBeNull();
	});

	it("keeps healthy children mounted when resetKey changes", () => {
		let mounts = 0;
		let unmounts = 0;
		function Counter(): ReactNode {
			useEffect(() => {
				mounts += 1;
				return () => {
					unmounts += 1;
				};
			}, []);
			return <span className="probe">ok</span>;
		}
		render(
			<ErrorBoundary variant="region" scope="session" resetKey="session-a">
				<Counter />
			</ErrorBoundary>,
		);
		rerender(
			<ErrorBoundary variant="region" scope="session" resetKey="session-b">
				<Counter />
			</ErrorBoundary>,
		);
		expect(mounts).toBe(1);
		expect(unmounts).toBe(0);
	});

	it("function fallback receives the error and a working reset", () => {
		let shouldThrow = true;
		const fallback = (info: { error: Error; reset: () => void }): ReactNode => (
			<button type="button" className="custom-face" onClick={info.reset}>
				custom: {info.error.message}
			</button>
		);
		const div = render(
			<ErrorBoundary variant="inline" fallback={fallback}>
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>,
		);
		const face = div.querySelector(".custom-face");
		expect(face?.textContent).toContain("custom: boom from thrower");
		shouldThrow = false;
		rerender(
			<ErrorBoundary variant="inline" fallback={fallback}>
				<Thrower shouldThrow={shouldThrow} />
			</ErrorBoundary>,
		);
		click(div.querySelector(".custom-face"));
		expect(div.querySelector(".thrower-ok")).not.toBeNull();
	});

	it("records every catch into the diagnostic ring", () => {
		render(
			<ErrorBoundary variant="inline" scope="test.ring" label="Ringy">
				<Thrower shouldThrow={true} />
			</ErrorBoundary>,
		);
		const ring = JSON.parse(localStorage.getItem(GUI_ERROR_LOG_KEY) ?? "[]") as string[];
		expect(ring.some(line => line.includes("boundary (test.ring · Ringy)"))).toBe(true);
		expect(ring.some(line => line.includes("boom from thrower"))).toBe(true);
	});
});

describe("ErrorBoundary page scope", () => {
	it("renders the crash screen with message, details and host actions", () => {
		const div = render(
			<ErrorBoundary
				variant="page"
				pageActions={
					<button type="button" className="host-action">
						export
					</button>
				}
			>
				<Thrower shouldThrow={true} />
			</ErrorBoundary>,
		);
		const screen = div.querySelector(".gui-crash-screen");
		expect(screen).not.toBeNull();
		expect(screen!.textContent).toContain(t("general.guiCrashTitle"));
		expect(screen!.textContent).toContain("boom from thrower");
		expect(screen!.querySelector(".host-action")).not.toBeNull();
		const details = screen!.querySelector(".gui-crash-details pre");
		expect(details?.textContent).toContain("boom from thrower");
		expect(screen!.querySelector(".gui-crash-btn--primary")?.textContent).toContain(t("general.guiCrashRetry"));
	});
});

describe("WidgetErrorBoundary", () => {
	it("is the shared boundary pinned to the inline scope", () => {
		let shouldThrow = true;
		const div = render(
			<WidgetErrorBoundary>
				<Thrower shouldThrow={shouldThrow} />
			</WidgetErrorBoundary>,
		);
		const face = div.querySelector(".gui-inline-error");
		expect(face).not.toBeNull();
		expect(face!.textContent).toContain(t("general.guiInlineErrorTitle"));
		shouldThrow = false;
		rerender(
			<WidgetErrorBoundary>
				<Thrower shouldThrow={shouldThrow} />
			</WidgetErrorBoundary>,
		);
		click(div.querySelector(".gui-inline-error-retry"));
		expect(div.querySelector(".thrower-ok")).not.toBeNull();
		// The historic client-side catch contract the transcript relies on.
		expect(ErrorBoundary.getDerivedStateFromError(new Error("boom")).failed).toBe(true);
	});
});

describe("reportGuiError / formatGuiErrorDetails", () => {
	it("appends to the ring and caps it at 100 entries", () => {
		localStorage.setItem(GUI_ERROR_LOG_KEY, JSON.stringify(Array.from({ length: 100 }, (_, i) => `seed-${i}`)));
		reportGuiError("uncaught error", "fresh detail");
		const ring = JSON.parse(localStorage.getItem(GUI_ERROR_LOG_KEY) ?? "[]") as string[];
		expect(ring.length).toBe(100);
		expect(ring.at(-1)).toContain("uncaught error: fresh detail");
		expect(ring[0]).toBe("seed-1");
	});

	it("formats name, message, stack and component stack for the details fold", () => {
		const error = new Error("kaput");
		const text = formatGuiErrorDetails(error, "  at Foo  ");
		expect(text).toContain("Error: kaput");
		expect(text).toContain("Component stack:");
		expect(text).toContain("at Foo");
	});
});
