import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { act } from "react";
import ActivityDockPill from "../src/plugins/style/stats-pills/ui/activity-pill";
import UsageDockPill from "../src/plugins/style/stats-pills/ui/usage-pill";

interface Root {
	render(node: React.ReactNode): void;
	unmount(): void;
}

const { createPortal, flushSync } = require("../../client-core/node_modules/react-dom") as {
	createPortal(children: unknown, container: unknown): unknown;
	flushSync(callback: () => void): void;
};
const { createRoot } = require("../../client-core/node_modules/react-dom/client") as {
	createRoot(container: never): Root;
};

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as Record<string, unknown>).React = { ...React, createPortal };

afterAll(() => {
	GlobalRegistrator.unregister();
	delete (globalThis as Record<string, unknown>).React;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

interface TestElement {
	textContent: string | null;
	style: { transform: string; left: string; top: string; width: string; height: string; borderRadius: string };
	classList: { contains(token: string): boolean; add(token: string): void; remove(token: string): void };
	click(): void;
	dispatchEvent(ev: unknown): boolean;
	getAttribute(name: string): string | null;
	querySelector(selector: string): TestElement | null;
	remove(): void;
}

interface TestDocument {
	documentElement: { classList: { add(token: string): void; remove(token: string): void } };
	body: TestElement & {
		appendChild(child: unknown): void;
		removeChild(child: unknown): unknown;
		contains(element: unknown): boolean;
	};
	head: { appendChild(child: unknown): void };
	createElement(tag: string): TestElement & { appendChild(child: unknown): void };
	querySelector(selector: string): TestElement | null;
	querySelectorAll(selector: string): Iterable<TestElement>;
}

const doc = (globalThis as unknown as { document: TestDocument }).document;
const view = globalThis as unknown as {
	getComputedStyle(element: TestElement): {
		minHeight: string;
		height: string;
		overflow: string;
		transition: string;
		transitionProperty: string;
		animation: string;
	};
};

interface UsageResponse {
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		cost: number;
		cacheHitRate: number | null;
	};
	windowStats: {
		turns: number;
		steps: number;
		llmMs: number;
		toolMs: number;
		ttftMs: number;
		ttftSteps: number;
		decodeMs: number;
		decodeTokens: number;
	};
}

const validResponse: UsageResponse = {
	usage: {
		input: 80,
		output: 20,
		cacheRead: 10,
		cacheWrite: 0,
		totalTokens: 110,
		cost: 0.01,
		cacheHitRate: 50,
	},
	windowStats: {
		turns: 1,
		steps: 2,
		llmMs: 1000,
		toolMs: 0,
		ttftMs: 100,
		ttftSteps: 1,
		decodeMs: 1000,
		decodeTokens: 20,
	},
};

type RpcOutcome =
	| { kind: "value"; value: UsageResponse | null }
	| { kind: "error" }
	| { kind: "promise"; promise: Promise<UsageResponse | null> };

function controlledRpc(outcomes: RpcOutcome[]): { request<T>(method: string): Promise<T> } {
	let index = 0;
	return {
		request<T>(_method: string): Promise<T> {
			const outcome = outcomes[Math.min(index++, outcomes.length - 1)]!;
			if (outcome.kind === "error") return Promise.reject(new Error("temporary RPC failure"));
			if (outcome.kind === "promise") return outcome.promise as Promise<T>;
			return Promise.resolve(outcome.value as T);
		},
	};
}

/** The two dock entries are mounted in the same order the plugin registers
 *  them, so the test sees the row the user sees. */
const ActivityComponent = ActivityDockPill as unknown as (props: {
	rpc: { request<T>(method: string): Promise<T> };
	sessionId: string;
}) => React.ReactNode;
const UsageComponent = UsageDockPill as unknown as (props: {
	rpc: { request<T>(method: string): Promise<T> };
	sessionId: string;
}) => React.ReactNode;

async function mountStats(
	outcomes: RpcOutcome[],
	sessionId = "s1",
): Promise<{
	container: TestElement;
	root: Root;
	render(session: string): Promise<void>;
}> {
	const container = doc.createElement("div");
	doc.body.appendChild(container);
	const root = createRoot(container as never);
	// Each dock entry owns its own read (they are separate seats), so each gets
	// its own RPC cursor over the same scripted outcomes.
	const activityRpc = controlledRpc(outcomes);
	const usageRpc = controlledRpc(outcomes);
	const render = async (session: string): Promise<void> => {
		await act(async () => {
			root.render(
				React.createElement(
					React.Fragment,
					null,
					React.createElement(ActivityComponent, { rpc: activityRpc, sessionId: session }),
					React.createElement(UsageComponent, { rpc: usageRpc, sessionId: session }),
				),
			);
			await Promise.resolve();
		});
	};
	await render(sessionId);
	return { container, root, render };
}

async function unmount(root: Root): Promise<void> {
	await act(async () => root.unmount());
}

describe("stats row session data", () => {
	it("keeps the last valid readings through same-session nulls and failures, then clears on session switch", async () => {
		vi.useFakeTimers();
		const outcomes: RpcOutcome[] = [
			{ kind: "value", value: validResponse },
			{ kind: "error" },
			{ kind: "value", value: null },
			{ kind: "value", value: null },
		];
		const { container, root, render } = await mountStats(outcomes);
		try {
			expect(container.textContent).toContain("110 tokens");
			expect(container.textContent).toContain("20.0 tok/s");

			await act(async () => {
				vi.advanceTimersByTime(3000);
				await Promise.resolve();
			});
			expect(container.textContent).toContain("110 tokens");
			await act(async () => {
				vi.advanceTimersByTime(3000);
				await Promise.resolve();
			});
			expect(container.textContent).toContain("110 tokens");
			expect(container.textContent).toContain("20.0 tok/s");

			await render("s2");
			expect(container.textContent).not.toContain("110 tokens");
			expect(container.textContent).not.toContain("20.0 tok/s");
			expect(container.textContent).not.toContain("—");
			expect(container.querySelector(".mpstats-empty .mpstats-empty-dot")).not.toBeNull();
		} finally {
			await unmount(root);
		}
	});

	it("keeps a mounted, fixed-height row from the initial pending frame through an empty response", async () => {
		vi.useFakeTimers();
		const style = doc.createElement("style");
		style.textContent = await Bun.file(
			new URL("../src/plugins/style/stats-pills/ui/stats-pills.css", import.meta.url),
		).text();
		doc.head.appendChild(style);
		const response = Promise.withResolvers<UsageResponse | null>();
		const { container, root } = await mountStats([
			{ kind: "promise", promise: response.promise },
			{ kind: "value", value: null },
		]);
		try {
			const placeholder = container.querySelector(".mpstats-empty");
			expect(placeholder).not.toBeNull();
			expect(container.textContent).not.toContain("—");
			expect(placeholder!.querySelector(".mpstats-empty-dot")).not.toBeNull();
			expect(view.getComputedStyle(placeholder!).minHeight).toBe("24px");
			await act(async () => {
				response.resolve(null);
				await response.promise;
			});
			expect(container.querySelector(".mpstats-empty")).not.toBeNull();
			expect(container.textContent).not.toContain("—");
			expect(view.getComputedStyle(placeholder!).minHeight).toBe("24px");
			await act(async () => {
				vi.advanceTimersByTime(3000);
				await Promise.resolve();
			});
			expect(container.querySelector(".mpstats-empty")).not.toBeNull();
			expect(view.getComputedStyle(placeholder!).minHeight).toBe("24px");
		} finally {
			await unmount(root);
		}
	});
});

describe("stats popover bidirectional spring morph and mutual exclusion", () => {
	it("morphs one shared glass shell from pill to popover and back while keeping an in-place ghost slot", async () => {
		const { container, root } = await mountStats([{ kind: "value", value: validResponse }]);
		try {
			const anchor = container.querySelector('[data-composer-stat="usage"]');
			const button = container.querySelector('[data-composer-stat="usage"] button');
			expect(anchor).not.toBeNull();
			expect(button).not.toBeNull();

			Object.defineProperty(anchor!, "getBoundingClientRect", {
				configurable: true,
				value: () => ({ left: 420, top: 680, width: 150, height: 24, right: 570, bottom: 704, x: 420, y: 680 }),
			});

			let dialog: TestElement | null = null;
			await act(async () => {
				flushSync(() => button!.click());
				dialog = doc.querySelector(".mpstats-pop");
			});

			// In-place pill stays in layout as an invisible ghost while the shared portal shell morphs open.
			expect(button!.getAttribute("data-pill-ghost")).toBe("true");
			expect(dialog).not.toBeNull();
			expect(dialog!.getAttribute("data-morph-state")).toBe("opening");
			const openingWidth = Number.parseFloat(dialog!.style.width);
			const openingHeight = Number.parseFloat(dialog!.style.height);
			expect(openingWidth).toBeGreaterThanOrEqual(150);
			expect(openingWidth).toBeLessThan(210);
			expect(openingHeight).toBeGreaterThanOrEqual(24);
			expect(openingHeight).toBeLessThan(64);
			expect(dialog!.querySelector(".mpstats-pop-echo")).not.toBeNull();
			expect(dialog!.querySelector(".mpstats-pop-motion")).not.toBeNull();

			// Wait for the opening spring to settle into the expanded popover.
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 480));
			});
			expect(dialog!.getAttribute("data-morph-state")).toBe("open");
			expect(Number.parseFloat(dialog!.style.borderRadius)).toBe(16);
			expect(dialog!.style.width).toBe("");
			expect(dialog!.style.height).toBe("");
			expect(Number.parseFloat(dialog!.style.top)).toBeLessThan(680);

			// Clicking the trigger starts the reverse spring morph back to the pill rect.
			await act(async () => {
				flushSync(() => button!.click());
			});
			expect(dialog!.classList.contains("mpstats-pop--closing")).toBe(true);
			expect(dialog!.getAttribute("data-morph-state")).toBe("closing");
			expect(button!.getAttribute("data-pill-ghost")).toBe("true");

			// Once the closing spring lands on the pill, the portal unmounts and the in-place pill reappears.
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 480));
			});
			expect(doc.querySelector(".mpstats-pop")).toBeNull();
			expect(button!.getAttribute("data-pill-ghost")).toBeNull();
		} finally {
			await unmount(root);
		}
	});

	it("auto-closes an open popover when the user clicks the other pill (mutual exclusion)", async () => {
		const { container, root } = await mountStats([{ kind: "value", value: validResponse }]);
		try {
			const activityBtn = container.querySelector('[data-composer-stat="activity"] button');
			const usageBtn = container.querySelector('[data-composer-stat="usage"] button');
			expect(activityBtn).not.toBeNull();
			expect(usageBtn).not.toBeNull();

			// Open usage popover first.
			await act(async () => {
				flushSync(() => usageBtn!.click());
			});
			expect(usageBtn!.getAttribute("aria-expanded")).toBe("true");
			expect(activityBtn!.getAttribute("aria-expanded")).toBe("false");

			// Simulate real user interaction on activity pill: pointerdown followed by click.
			await act(async () => {
				activityBtn!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
				flushSync(() => activityBtn!.click());
			});
			expect(usageBtn!.getAttribute("aria-expanded")).toBe("false");
			expect(activityBtn!.getAttribute("aria-expanded")).toBe("true");

			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 480));
			});
			const openDialogs = Array.from(doc.querySelectorAll(".mpstats-pop"));
			expect(openDialogs).toHaveLength(1);
			expect(openDialogs[0]?.getAttribute("aria-label")).toContain("1 轮 · 2 步");
		} finally {
			await unmount(root);
		}
	});

	it("skips spring frames cleanly when gui-motion-off is active", async () => {
		const htmlEl = doc.documentElement;
		htmlEl.classList.add("gui-motion-off");
		const { container, root } = await mountStats([{ kind: "value", value: validResponse }]);
		try {
			const button = container.querySelector('[data-composer-stat="usage"] button');
			await act(async () => {
				flushSync(() => button!.click());
			});
			const dialog = doc.querySelector(".mpstats-pop");
			expect(dialog).not.toBeNull();
			expect(dialog!.getAttribute("data-morph-state")).toBe("open");

			await act(async () => {
				flushSync(() => button!.click());
			});
			expect(doc.querySelector(".mpstats-pop")).toBeNull();
			expect(button!.getAttribute("data-pill-ghost")).toBeNull();
		} finally {
			htmlEl.classList.remove("gui-motion-off");
			await unmount(root);
		}
	});

	it("allows hover box-shadow to overflow .gui-composer-below-dock while keeping fixed 24px height", async () => {
		const style = doc.createElement("style");
		style.textContent = await Bun.file(
			new URL("../../../apps/desktop/src/styles/gui-composer.css", import.meta.url),
		).text();
		doc.head.appendChild(style);
		const dock = doc.createElement("div");
		dock.classList.add("gui-composer-below-dock");
		doc.body.appendChild(dock);
		try {
			const computed = view.getComputedStyle(dock);
			expect(computed.height).toBe("24px");
			expect(computed.minHeight).toBe("24px");
			expect(computed.overflow).toBe("visible");
		} finally {
			dock.remove();
			style.remove();
		}
	});

	it("omits opacity transition on .mpstats-pill so ghost removal restores opacity immediately while keeping morph-in animation", async () => {
		const style = doc.createElement("style");
		style.textContent = await Bun.file(
			new URL("../src/plugins/style/stats-pills/ui/stats-pills.css", import.meta.url),
		).text();
		doc.head.appendChild(style);
		const { container, root } = await mountStats([{ kind: "value", value: validResponse }]);
		try {
			const button = container.querySelector('[data-composer-stat="usage"] button');
			expect(button === null).toBe(false);
			const computed = view.getComputedStyle(button!);
			expect(computed.transition).not.toContain("opacity");
			expect(computed.transitionProperty).not.toContain("opacity");

			button!.classList.add("mpstats-pill--morph-in");
			expect(view.getComputedStyle(button!).animation).toContain("mpstats-pill-morph");
		} finally {
			await unmount(root);
			style.remove();
		}
	});

	it("clears pill ghost state atomically in the same commit as portal unmount on animated and reduced-motion close", async () => {
		const container = doc.createElement("div");
		doc.body.appendChild(container);
		const root = createRoot(container as never);
		const htmlEl = doc.documentElement;
		const activityRpc = controlledRpc([{ kind: "value", value: validResponse }]);
		const usageRpc = controlledRpc([{ kind: "value", value: validResponse }]);
		const commitStates: Array<{ hasPortal: boolean; ghostAttr: string | null; hasGhostClass: boolean }> = [];
		const recordCommit = (): void => {
			const btn = container.querySelector('[data-composer-stat="usage"] button');
			if (!btn) return;
			commitStates.push({
				hasPortal: doc.querySelector(".mpstats-pop") !== null,
				ghostAttr: btn.getAttribute("data-pill-ghost"),
				hasGhostClass: btn.classList.contains("mpstats-pill--ghost"),
			});
		};
		try {
			await act(async () => {
				root.render(
					React.createElement(
						React.Profiler,
						{ id: "stats-pills-atomic", onRender: recordCommit },
						React.createElement(ActivityComponent, { rpc: activityRpc, sessionId: "s1" }),
						React.createElement(UsageComponent, { rpc: usageRpc, sessionId: "s1" }),
					),
				);
				await Promise.resolve();
			});

			const button = container.querySelector('[data-composer-stat="usage"] button')!;
			commitStates.length = 0;

			// Animated spring open -> settle -> close -> land: every commit must keep portal & ghost in lockstep.
			await act(async () => {
				flushSync(() => button.click());
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 480));
			});
			await act(async () => {
				flushSync(() => button.click());
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 480));
			});
			expect(commitStates.some(s => s.hasPortal)).toBe(true);
			expect(commitStates.at(-1)).toEqual({ hasPortal: false, ghostAttr: null, hasGhostClass: false });
			for (const state of commitStates) {
				expect(state.ghostAttr === "true").toBe(state.hasPortal);
				expect(state.hasGhostClass).toBe(state.hasPortal);
			}
			expect(doc.querySelector(".mpstats-pop") === null).toBe(true);
			expect(button.getAttribute("data-pill-ghost")).toBeNull();

			// Reduced-motion (gui-motion-off) open -> close: same single-commit atomic invariant.
			commitStates.length = 0;
			htmlEl.classList.add("gui-motion-off");
			await act(async () => {
				flushSync(() => button.click());
			});
			expect(button.getAttribute("data-pill-ghost")).toBe("true");
			expect(doc.querySelector(".mpstats-pop") === null).toBe(false);

			await act(async () => {
				flushSync(() => button.click());
			});
			expect(commitStates.some(s => s.hasPortal)).toBe(true);
			expect(commitStates.at(-1)).toEqual({ hasPortal: false, ghostAttr: null, hasGhostClass: false });
			for (const state of commitStates) {
				expect(state.ghostAttr === "true").toBe(state.hasPortal);
				expect(state.hasGhostClass).toBe(state.hasPortal);
			}
			expect(doc.querySelector(".mpstats-pop") === null).toBe(true);
			expect(button.getAttribute("data-pill-ghost")).toBeNull();
		} finally {
			htmlEl.classList.remove("gui-motion-off");
			await unmount(root);
			container.remove();
		}
	});

	it("interrupts a closing spring cleanly on rapid re-open and unmounts open popovers on session switch", async () => {
		const { container, root, render } = await mountStats([{ kind: "value", value: validResponse }]);
		const rafQueue = new Map<number, (time: number) => void>();
		let nextRafId = 1;
		let now = 0;
		const flushFrame = async (dtMs: number): Promise<void> => {
			now += dtMs;
			const pending = Array.from(rafQueue.entries());
			rafQueue.clear();
			await act(async () => {
				for (const [, cb] of pending) cb(now);
			});
		};
		vi.spyOn(
			globalThis as unknown as { requestAnimationFrame: (cb: (t: number) => void) => number },
			"requestAnimationFrame",
		).mockImplementation(cb => {
			const id = nextRafId++;
			rafQueue.set(id, cb);
			return id;
		});
		vi.spyOn(
			globalThis as unknown as { cancelAnimationFrame: (id: number) => void },
			"cancelAnimationFrame",
		).mockImplementation(id => {
			rafQueue.delete(id);
		});
		try {
			const button = container.querySelector('[data-composer-stat="usage"] button')!;

			// Open and settle via deterministic rAF frames.
			await act(async () => {
				flushSync(() => button.click());
			});
			const initialDialog = doc.querySelector(".mpstats-pop");
			expect(initialDialog === null).toBe(false);
			for (let i = 0; i < 40 && rafQueue.size > 0; i++) {
				await flushFrame(16);
			}
			expect(initialDialog!.getAttribute("data-morph-state")).toBe("open");

			// Start closing, step 2 frames (mid-close), then immediately interrupt to re-open.
			await act(async () => {
				flushSync(() => button.click());
			});
			expect(initialDialog!.getAttribute("data-morph-state")).toBe("closing");
			await flushFrame(16);
			await flushFrame(16);
			expect(doc.querySelector(".mpstats-pop")).toBe(initialDialog);
			expect(button.getAttribute("data-pill-ghost")).toBe("true");

			await act(async () => {
				flushSync(() => button.click());
			});
			// Same portal DOM element stays mounted, immediately leaves closing state, and settles back open.
			expect(doc.querySelector(".mpstats-pop")).toBe(initialDialog);
			expect(initialDialog!.getAttribute("data-morph-state")).toBe("opening");
			expect(button.getAttribute("data-pill-ghost")).toBe("true");

			for (let i = 0; i < 40 && rafQueue.size > 0; i++) {
				await flushFrame(16);
			}
			expect(initialDialog!.getAttribute("data-morph-state")).toBe("open");

			// Session switch cleans up the mounted portal without leaving orphans in document.body.
			await render("s2");
			expect(doc.querySelector(".mpstats-pop") === null).toBe(true);
		} finally {
			await unmount(root);
		}
	});
});
