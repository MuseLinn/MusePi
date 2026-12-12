import "../../test/happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { usePointerDrag } from "@musepi/client-core/src/lib/use-pointer-drag";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Drag-move coalescing contract. Width drags regressed to stutter when every
 * hardware pointermove (100–1000Hz) committed React state, so moves are
 * delivered once per animation frame with the latest position — and flushed
 * before `dragEnd`, because the release's snap/clamp reads the final
 * position.
 */

const mounted = new Set<Root>();
afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

type RunFrame = (time: number) => void;
type Frame = { id: number; run: RunFrame };
const liveFrames = new Map<number, Frame>();
let nextFrameId = 0;
const realRaf = globalThis.requestAnimationFrame;
const realCancel = globalThis.cancelAnimationFrame;

function stubFrames(): void {
	globalThis.requestAnimationFrame = (run: RunFrame): number => {
		const id = ++nextFrameId;
		liveFrames.set(id, { id, run });
		return id;
	};
	globalThis.cancelAnimationFrame = (id: number): void => {
		liveFrames.delete(id);
	};
}

function runFrames(): void {
	const frames = [...liveFrames.values()];
	liveFrames.clear();
	for (const frame of frames) frame.run(0);
}

afterEach(() => {
	globalThis.requestAnimationFrame = realRaf;
	globalThis.cancelAnimationFrame = realCancel;
	liveFrames.clear();
});

async function mountDrag(calls: string[]): Promise<HTMLElement> {
	stubFrames();
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	function Probe() {
		const drag = usePointerDrag({
			onDragStart: () => calls.push("start"),
			onDragMove: ({ x }) => calls.push(`move:${x}`),
			onDragEnd: ({ dx }) => calls.push(`end:${dx}`),
			onTap: () => calls.push("tap"),
		});
		return createElement("div", { ...drag, "data-probe": "drag" });
	}
	await act(async () => root.render(createElement(Probe)));
	const el = container.querySelector<HTMLElement>("[data-probe]")!;
	// happy-dom has no pointer capture; the hook's capture calls are not the
	// behaviour under test.
	el.setPointerCapture = (): void => {};
	el.hasPointerCapture = (): boolean => false;
	el.releasePointerCapture = (): void => {};
	return el;
}

function fire(el: HTMLElement, type: string, clientX: number): void {
	act(() => {
		el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
	});
}

describe("usePointerDrag move coalescing", () => {
	it("delivers one move per frame with the latest position, start synchronous", async () => {
		const calls: string[] = [];
		const el = await mountDrag(calls);
		fire(el, "pointerdown", 100);
		fire(el, "pointermove", 120);
		fire(el, "pointermove", 130);
		fire(el, "pointermove", 150);
		// Threshold crossing started the drag synchronously; the moves
		// themselves wait for the frame.
		expect(calls).toEqual(["start"]);
		runFrames();
		expect(calls).toEqual(["start", "move:150"]);
	});

	it("flushes the pending move before dragEnd so the release sees the final position", async () => {
		const calls: string[] = [];
		const el = await mountDrag(calls);
		fire(el, "pointerdown", 100);
		fire(el, "pointermove", 180);
		fire(el, "pointerup", 180);
		expect(calls).toEqual(["start", "move:180", "end:80"]);
		// The cancelled frame must not deliver a second move afterwards.
		runFrames();
		expect(calls).toEqual(["start", "move:180", "end:80"]);
	});

	it("keeps taps move-free", async () => {
		const calls: string[] = [];
		const el = await mountDrag(calls);
		fire(el, "pointerdown", 100);
		fire(el, "pointerup", 101);
		expect(calls).toEqual(["tap"]);
		runFrames();
		expect(calls).toEqual(["tap"]);
	});
});
