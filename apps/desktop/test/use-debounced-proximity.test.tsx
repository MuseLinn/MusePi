import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useDebouncedProximity } from "../src/lib/use-debounced-proximity";

let root: Root;
let host: HTMLDivElement;
const seen: boolean[] = [];

function Harness({ raw }: { raw: boolean }): ReactNode {
	const value = useDebouncedProximity(raw);
	seen.push(value);
	return <div data-near={String(value)} />;
}

function render(raw: boolean): void {
	act(() => root.render(<Harness raw={raw} />));
}

function near(): boolean {
	return host.querySelector("[data-near]")?.getAttribute("data-near") === "true";
}

beforeEach(() => {
	vi.useFakeTimers();
	seen.length = 0;
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.useRealTimers();
});

describe("useDebouncedProximity", () => {
	test("a pass-through sweep never expands (raw flips back before the enter delay)", () => {
		render(false);
		expect(near()).toBe(false);
		render(true);
		act(() => vi.advanceTimersByTime(100));
		render(false);
		act(() => vi.advanceTimersByTime(500));
		expect(near()).toBe(false);
	});

	test("a dwell expands after the enter delay, and collapse waits the exit delay", () => {
		render(false);
		render(true);
		act(() => vi.advanceTimersByTime(139));
		expect(near()).toBe(false);
		act(() => vi.advanceTimersByTime(1));
		expect(near()).toBe(true);
		render(false);
		act(() => vi.advanceTimersByTime(219));
		expect(near()).toBe(true);
		act(() => vi.advanceTimersByTime(1));
		expect(near()).toBe(false);
	});
});
