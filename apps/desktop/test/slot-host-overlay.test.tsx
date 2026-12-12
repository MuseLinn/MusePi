import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SlotComponentHost } from "../src/lib/slot-host";

/**
 * `overlay`:一个持有状态的 fallback 必须在插件接管时**活下来**。
 *
 * 守的是一处会丢用户输入的失败:输入卡的 fallback 就是真正的 Composer,草稿住在
 * 它里面。宿主若在出现贡献时把 fallback 卸载,正在打的字就没了。参考实现
 * (dsh 的 `overlay`)对这条的要求是「隐藏,不卸载」。
 *
 * 断言的是**同一个 DOM 节点**在贡献出现前后仍然是它自己 —— 卸载重挂会换节点。
 * 贡献是否真的挂上,看它渲染出的标记节点:模块按源码缓存后只求值一次,
 *  模块顶层副作用不会在第二次挂载时重演,以渲染为凭才是缓存下的真相。
 */

const SLOT = "conversation.composer.bar";
const MARKER = "data-probe-contribution";

/** A fake rpc whose `extensions.list` can be swapped mid-test. */
function fakeRpc() {
	let components: unknown[] = [];
	const listeners = new Set<(event: unknown) => void>();
	return {
		setComponents(next: unknown[]) {
			components = next;
			for (const listener of listeners) listener({ payload: { type: "extensions.changed" } });
		},
		rpc: {
			request: async (method: string) => {
				if (method !== "extensions.list") return null;
				return { version: String(components.length), components };
			},
			addEventListener: (listener: (event: unknown) => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		} as never,
	};
}

/** The contribution renders a marker node (module imports are source-cached
 *  and evaluate once, so a top-level side effect would not re-fire). */
const CONTRIBUTION = {
	slot: SLOT,
	extensionId: "/pkg/index.ts",
	label: "probe",
	order: 0,
	error: undefined,
	code: `export default function Probe() { return window.MusePiReact.createElement("div", { "${MARKER}": "1" }); }`,
};

/** A stateful fallback: its node is captured so a remount is detectable. */
function StatefulFallback({ onMount }: { onMount: (node: HTMLDivElement) => void }) {
	return createElement("div", {
		"data-probe": "fallback",
		ref: (node: HTMLDivElement | null) => {
			if (node) onMount(node);
		},
	});
}

async function until(predicate: () => boolean, budgetMs = 4000): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < budgetMs) {
		if (predicate()) return;
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
	}
	throw new Error("condition not met within budget");
}

describe("SlotComponentHost overlay", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		root = null;
		container?.remove();
		container = null;
	});

	function render(element: React.ReactElement): void {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		void act(() => {
			root?.render(element);
		});
	}

	test("keeps the same fallback node mounted, hidden, once a contribution arrives", async () => {
		const fake = fakeRpc();
		let fallbackNode: HTMLDivElement | null = null;
		render(
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: SLOT,
				fallback: createElement(StatefulFallback, {
					onMount: (node: HTMLDivElement) => {
						fallbackNode = node;
					},
				}),
				overlay: true,
			}),
		);

		await until(() => container!.querySelector('[data-probe="fallback"]') !== null);
		const firstNode = container!.querySelector<HTMLDivElement>('[data-probe="fallback"]');
		expect(firstNode !== null).toBe(true);
		expect((firstNode!.parentElement as HTMLElement).style.display).toBe("contents");

		fake.setComponents([CONTRIBUTION]);
		await until(() => container!.querySelector(`[${MARKER}]`) !== null);

		const stillThere = container!.querySelector<HTMLDivElement>('[data-probe="fallback"]');
		expect(stillThere).toBe(firstNode); // same node: hidden, not remounted
		expect(stillThere).toBe(fallbackNode);
		const wrapper = stillThere!.parentElement as HTMLElement;
		expect(wrapper.hasAttribute("data-slot-overlay-fallback")).toBe(true);
		expect(wrapper.style.display).toBe("none");
	});

	test("without overlay the fallback unmounts when a contribution arrives", async () => {
		const fake = fakeRpc();
		render(
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: SLOT,
				fallback: createElement(StatefulFallback, { onMount: () => undefined }),
			}),
		);
		await until(() => container!.querySelector('[data-probe="fallback"]') !== null);

		fake.setComponents([CONTRIBUTION]);
		await until(() => container!.querySelector(`[${MARKER}]`) !== null);
		// This is the loss overlay exists to prevent; asserted so the difference
		// between the two modes cannot quietly disappear.
		expect(container!.querySelector('[data-probe="fallback"]') === null).toBe(true);
	});
});
