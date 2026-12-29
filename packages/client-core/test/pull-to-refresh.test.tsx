import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
	MAX_PULL,
	PULL_DECAY,
	PULL_THRESHOLD,
	PullToRefresh,
	rubberBandPull,
} from "../src/components/shell/PullToRefresh";
import { SessionsSheet } from "../src/components/shell/SessionsSheet";
import type { SessionClient } from "../src/lib/client";
import * as haptics from "../src/lib/haptics";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	vi.restoreAllMocks();
	document.documentElement.classList.remove("gui-motion-off");
});

interface MockMediaOptions {
	coarse?: boolean;
	hoverNone?: boolean;
	reducedMotion?: boolean;
}

function mockMatchMedia({ coarse = true, hoverNone = false, reducedMotion = false }: MockMediaOptions = {}): {
	setReducedMotion(next: boolean): void;
} {
	let reduced = reducedMotion;
	const listeners = new Set<(event: MediaQueryListEvent) => void>();

	vi.spyOn(window, "matchMedia").mockImplementation((query: string): MediaQueryList => {
		const isReduced = query === "(prefers-reduced-motion: reduce)";
		return {
			get matches(): boolean {
				return query === "(pointer: coarse)"
					? coarse
					: query === "(hover: none)"
						? hoverNone
						: isReduced
							? reduced
							: false;
			},
			media: query,
			onchange: null,
			addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
				if (isReduced && typeof cb === "function") listeners.add(cb as (event: MediaQueryListEvent) => void);
			},
			removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
				if (isReduced && typeof cb === "function") listeners.delete(cb as (event: MediaQueryListEvent) => void);
			},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		} as unknown as MediaQueryList;
	});

	return {
		setReducedMotion(next: boolean): void {
			reduced = next;
			const event = { matches: next, media: "(prefers-reduced-motion: reduce)" } as MediaQueryListEvent;
			for (const listener of listeners) listener(event);
		},
	};
}

function makeTouchEvent(type: string, clientY: number, clientX = 0): TouchEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
	const touches = type === "touchend" || type === "touchcancel" ? [] : [{ clientX, clientY }];
	Object.defineProperty(event, "touches", { value: touches, configurable: true });
	return event;
}

function configureScroller(
	el: HTMLElement,
	{
		scrollHeight,
		clientHeight,
		scrollTop,
	}: {
		scrollHeight: number;
		clientHeight: number;
		scrollTop: number;
	},
): void {
	el.style.overflowY = "auto";
	Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
	Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
	Object.defineProperty(el, "scrollTop", { value: scrollTop, writable: true, configurable: true });
}

describe("rubberBandPull exponential damping curve", () => {
	it("returns 0 for non-positive or non-finite input", () => {
		expect(rubberBandPull(0)).toBe(0);
		expect(rubberBandPull(-40)).toBe(0);
		expect(rubberBandPull(Number.NaN)).toBe(0);
		expect(rubberBandPull(Number.POSITIVE_INFINITY)).toBe(0);
	});

	it("follows MAX_PULL * (1 - exp(-dy / 140)) monotonically and caps below MAX_PULL", () => {
		const samples = [10, 40, 120, 140, 260, 800, 5000];
		let prev = 0;
		for (const dy of samples) {
			const pulled = rubberBandPull(dy);
			expect(pulled).toBeCloseTo(MAX_PULL * (1 - Math.exp(-dy / PULL_DECAY)), 8);
			expect(pulled).toBeGreaterThan(prev);
			expect(pulled).toBeLessThanOrEqual(MAX_PULL);
			prev = pulled;
		}
		// Diminishing marginal pull: the second 100px moves less than the first 100px.
		const first100 = rubberBandPull(100);
		const second100 = rubberBandPull(200) - first100;
		expect(second100).toBeLessThan(first100);
	});
});

describe("PullToRefresh touch gesture contract", () => {
	it("does not arm when the active vertical scroller has scrollTop > 0", async () => {
		mockMatchMedia({ coarse: true });
		const onRefresh = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={onRefresh}>
						<div className="tr-root">
							<div className="row">Message</div>
						</div>
					</PullToRefresh>,
				);
			});
			const pullHost = host.querySelector<HTMLElement>(".ptr-host");
			const scroller = host.querySelector<HTMLElement>(".tr-root");
			const row = host.querySelector<HTMLElement>(".row");
			expect(pullHost !== null && scroller !== null && row !== null).toBe(true);
			if (!pullHost || !scroller || !row) return;

			configureScroller(scroller, { scrollHeight: 1200, clientHeight: 400, scrollTop: 120 });

			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchstart", 100));
				row.dispatchEvent(makeTouchEvent("touchmove", 320));
				row.dispatchEvent(makeTouchEvent("touchend", 320));
			});

			expect(pullHost.dataset.dragging).toBe("false");
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");
			expect(onRefresh).toHaveBeenCalledTimes(0);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("fires hapticSemantic('tick') once per threshold crossing, resets below threshold, and triggers refresh on release", async () => {
		mockMatchMedia({ coarse: true });
		const hapticSpy = vi.spyOn(haptics, "hapticSemantic").mockImplementation(() => {});
		const pending = Promise.withResolvers<void>();
		const onRefresh = vi.fn(() => pending.promise);

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={onRefresh} variant="list">
						<div className="ss-list">
							<div className="row">Session</div>
						</div>
					</PullToRefresh>,
				);
			});
			const pullHost = host.querySelector<HTMLElement>(".ptr-host");
			const scroller = host.querySelector<HTMLElement>(".ss-list");
			const row = host.querySelector<HTMLElement>(".row");
			expect(pullHost !== null && scroller !== null && row !== null).toBe(true);
			if (!pullHost || !scroller || !row) return;
			expect(pullHost.dataset.pullVariant).toBe("list");

			configureScroller(scroller, { scrollHeight: 900, clientHeight: 400, scrollTop: 0 });

			// Pull short of threshold (dy = 60 -> ~33.4px < 56px): dragging active, not armed, no haptic.
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchstart", 100));
				row.dispatchEvent(makeTouchEvent("touchmove", 160));
			});
			expect(pullHost.dataset.dragging).toBe("true");
			expect(pullHost.dataset.armed).toBe("false");
			expect(hapticSpy).toHaveBeenCalledTimes(0);
			const partialPx = Number.parseFloat(pullHost.style.getPropertyValue("--pull-px"));
			expect(partialPx).toBeCloseTo(rubberBandPull(60), 1);

			// Cross threshold (dy = 160 -> ~65.4px >= 56px): armed + single hapticSemantic("tick").
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchmove", 260));
				row.dispatchEvent(makeTouchEvent("touchmove", 320));
			});
			expect(pullHost.dataset.armed).toBe("true");
			expect(hapticSpy).toHaveBeenCalledTimes(1);
			expect(hapticSpy).toHaveBeenLastCalledWith("tick");

			// Drag back below threshold (dy = 40 -> ~23.9px < 56px): latch resets.
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchmove", 140));
			});
			expect(pullHost.dataset.armed).toBe("false");

			// Cross threshold again (dy = 180 -> ~69.5px >= 56px): fires hapticSemantic("tick") a second time.
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchmove", 280));
			});
			expect(pullHost.dataset.armed).toBe("true");
			expect(hapticSpy).toHaveBeenCalledTimes(2);
			expect(hapticSpy).toHaveBeenLastCalledWith("tick");

			// Release past threshold -> enters busy state, snaps to threshold height, triggers onRefresh.
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchend", 280));
			});
			expect(onRefresh).toHaveBeenCalledTimes(1);
			expect(pullHost.dataset.dragging).toBe("false");
			expect(pullHost.dataset.busy).toBe("true");
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe(`${PULL_THRESHOLD.toFixed(2)}px`);
			expect(pullHost.style.getPropertyValue("--pull-progress")).toBe("1.0000");

			// Touch gestures while busy are ignored.
			await act(async () => {
				row.dispatchEvent(makeTouchEvent("touchstart", 100));
				row.dispatchEvent(makeTouchEvent("touchmove", 320));
				row.dispatchEvent(makeTouchEvent("touchend", 320));
			});
			expect(onRefresh).toHaveBeenCalledTimes(1);

			// Resolving refresh snaps back cleanly to rest.
			await act(async () => {
				pending.resolve();
				await pending.promise;
			});
			expect(pullHost.dataset.busy).toBe("false");
			expect(pullHost.dataset.dragging).toBe("false");
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");
			expect(pullHost.style.getPropertyValue("--pull-progress")).toBe("0.0000");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("snaps back without refreshing when released below threshold or interrupted by touchcancel", async () => {
		mockMatchMedia({ hoverNone: true, coarse: false });
		const onRefresh = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={onRefresh}>
						<div className="child">Item</div>
					</PullToRefresh>,
				);
			});
			const pullHost = host.querySelector<HTMLElement>(".ptr-host");
			const child = host.querySelector<HTMLElement>(".child");
			expect(pullHost !== null && child !== null).toBe(true);
			if (!pullHost || !child) return;

			// Sub-threshold release snaps back.
			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchstart", 50));
				child.dispatchEvent(makeTouchEvent("touchmove", 110));
			});
			expect(pullHost.dataset.dragging).toBe("true");
			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchend", 110));
			});
			expect(pullHost.dataset.dragging).toBe("false");
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");
			expect(onRefresh).toHaveBeenCalledTimes(0);

			// Past-threshold touchcancel snaps back WITHOUT refreshing.
			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchstart", 50));
				child.dispatchEvent(makeTouchEvent("touchmove", 320));
			});
			expect(pullHost.dataset.armed).toBe("true");
			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchcancel", 320));
			});
			expect(pullHost.dataset.dragging).toBe("false");
			expect(pullHost.dataset.armed).toBe("false");
			expect(pullHost.dataset.busy).toBe("false");
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");
			expect(onRefresh).toHaveBeenCalledTimes(0);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("ignores touch input on fine-pointer desktop surfaces and when disabled", async () => {
		mockMatchMedia({ coarse: false, hoverNone: false });
		const onRefresh = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={onRefresh}>
						<div className="child">Desktop</div>
					</PullToRefresh>,
				);
			});
			const pullHost = host.querySelector<HTMLElement>(".ptr-host");
			const child = host.querySelector<HTMLElement>(".child");
			expect(pullHost !== null && child !== null).toBe(true);
			if (!pullHost || !child) return;

			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchstart", 40));
				child.dispatchEvent(makeTouchEvent("touchmove", 300));
				child.dispatchEvent(makeTouchEvent("touchend", 300));
			});
			expect(onRefresh).toHaveBeenCalledTimes(0);
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");

			// Even on coarse touch surfaces, disabled={true} blocks pull-to-refresh.
			mockMatchMedia({ coarse: true });
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={onRefresh} disabled>
						<div className="child">Disabled</div>
					</PullToRefresh>,
				);
			});
			expect(pullHost.dataset.disabled).toBe("true");
			await act(async () => {
				child.dispatchEvent(makeTouchEvent("touchstart", 40));
				child.dispatchEvent(makeTouchEvent("touchmove", 300));
				child.dispatchEvent(makeTouchEvent("touchend", 300));
			});
			expect(onRefresh).toHaveBeenCalledTimes(0);
			expect(pullHost.style.getPropertyValue("--pull-px")).toBe("0.00px");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("tracks prefers-reduced-motion and .gui-motion-off on data-reduced-motion", async () => {
		const media = mockMatchMedia({ coarse: true, reducedMotion: false });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<PullToRefresh onRefresh={() => {}}>
						<div>Body</div>
					</PullToRefresh>,
				);
			});
			const pullHost = host.querySelector<HTMLElement>(".ptr-host");
			expect(pullHost !== null).toBe(true);
			if (!pullHost) return;
			expect(pullHost.dataset.reducedMotion).toBe("false");

			await act(async () => {
				media.setReducedMotion(true);
			});
			expect(pullHost.dataset.reducedMotion).toBe("true");

			await act(async () => {
				media.setReducedMotion(false);
			});
			expect(pullHost.dataset.reducedMotion).toBe("false");

			await act(async () => {
				document.documentElement.classList.add("gui-motion-off");
				await Promise.resolve();
			});
			expect(pullHost.dataset.reducedMotion).toBe("true");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("wires PullToRefresh around SessionsSheet's scrollable session list", async () => {
		mockMatchMedia({ coarse: true });
		const rpcCalls: string[] = [];
		const client = {
			rpc: async (method: string) => {
				rpcCalls.push(method);
				return { states: [] };
			},
		} as unknown as SessionClient;
		const sessions: WorkspaceSessionInfo[] = [
			{
				id: "s1",
				title: "Alpha session",
				cwd: "/repo",
				messageCount: 2,
				working: false,
				paused: false,
				live: true,
				updatedAt: 1_751_791_200_000,
			},
		];
		const onRefresh = vi.fn();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SessionsSheet
						client={client}
						sessions={sessions}
						currentId="s1"
						onSelect={() => {}}
						open
						onClose={() => {}}
						onRefresh={onRefresh}
					/>,
				);
			});
			const pullHost = document.querySelector<HTMLElement>(".ss-card .ptr-host[data-pull-variant='list']");
			const list = pullHost?.querySelector<HTMLElement>(".ss-list") ?? null;
			expect(pullHost !== null && list !== null).toBe(true);
			if (!pullHost || !list) return;

			const beforeRpcCount = rpcCalls.length;
			await act(async () => {
				list.dispatchEvent(makeTouchEvent("touchstart", 80));
				list.dispatchEvent(makeTouchEvent("touchmove", 320));
				list.dispatchEvent(makeTouchEvent("touchend", 320));
			});

			expect(onRefresh).toHaveBeenCalledTimes(1);
			expect(rpcCalls.slice(beforeRpcCount)).toContain("sessionStatus.list");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
