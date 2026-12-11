import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { electChainWinner, type SlotComponent, SlotComponentHost } from "../src/lib/slot-host";

/**
 * Keyed dispatch and chain election (dsh cardinality parity):
 * `conversation.chat.node` is keyed — the host renders only the entry
 * whose key/entryKinds match the dispatch key; chain election picks the
 * first candidate whose pure `select(owner)` returns non-null.
 */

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

function contribution(slot: string, marker: string, extra: object = {}): object {
	return {
		slot,
		extensionId: `/pkg/${marker}.ts`,
		label: marker,
		order: 0,
		error: undefined,
		code: `document.body.setAttribute(${JSON.stringify(marker)}, "1");\nexport default function Probe() { return null; }`,
		...extra,
	};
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

describe("SlotComponentHost keyed dispatch", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		root = null;
		container?.remove();
		container = null;
		document.body.removeAttribute("data-probe-user");
		document.body.removeAttribute("data-probe-tool");
	});

	function render(element: React.ReactElement): void {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		void act(() => {
			root?.render(element);
		});
	}

	test("renders only the contribution whose entryKinds carry the dispatch key", async () => {
		const fake = fakeRpc();
		render(
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: "conversation.chat.node",
				entryKey: "user",
				sessionId: "s1",
			}),
		);
		fake.setComponents([
			contribution("conversation.chat.node", "data-probe-user", { entryKinds: ["user"] }),
			contribution("conversation.chat.node", "data-probe-tool", { entryKinds: ["tool"] }),
		]);
		await until(() => document.body.hasAttribute("data-probe-user"));
		// Give the tool contribution its chance to (wrongly) mount.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		expect(document.body.hasAttribute("data-probe-tool")).toBe(false);
	});

	test("no matching key falls back instead of rendering another key's entry", async () => {
		const fake = fakeRpc();
		render(
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: "conversation.chat.node",
				entryKey: "steering",
				fallback: createElement("div", { "data-probe": "fallback" }),
			}),
		);
		fake.setComponents([contribution("conversation.chat.node", "data-probe-user", { entryKinds: ["user"] })]);
		await until(() => container!.querySelector('[data-probe="fallback"]') !== null);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		expect(document.body.hasAttribute("data-probe-user")).toBe(false);
	});
});

describe("electChainWinner", () => {
	const owner = { slot: "test.chain", sessionId: "s1", cwd: "/w" };
	const item = (extra: object = {}): SlotComponent =>
		({
			slot: "test.chain",
			extensionId: "/pkg/x.ts",
			code: "export default function Probe() { return null; }",
			...extra,
		}) as SlotComponent;

	test("first non-null select in order wins and carries matched", () => {
		const a = item();
		const b = item();
		const selects = new Map<SlotComponent, (o: typeof owner) => unknown>([
			[a, () => null],
			[b, o => (o.sessionId === "s1" ? { reason: "mine" } : null)],
		]);
		const winner = electChainWinner([a, b], selects, owner);
		expect(winner?.item).toBe(b);
		expect(winner?.matched).toEqual({ reason: "mine" });
	});

	test("missing select, errored entries and throwing selects are skipped", () => {
		const noSelect = item();
		const errored = item({ error: "boom" });
		const throwing = item();
		const last = item();
		const selects = new Map<SlotComponent, (o: typeof owner) => unknown>([
			[errored, () => "x"],
			[
				throwing,
				() => {
					throw new Error("nope");
				},
			],
			[last, () => "hit"],
		]);
		const winner = electChainWinner([noSelect, errored, throwing, last], selects, owner);
		expect(winner?.item).toBe(last);
		expect(winner?.matched).toBe("hit");
	});

	test("no match elects nobody", () => {
		const a = item();
		expect(electChainWinner([a], new Map([[a, () => undefined]]), owner)).toBeNull();
	});
});

describe("SlotComponentHost main pool and scope gate", () => {
	let root: Root | null = null;
	let container: HTMLDivElement | null = null;

	afterEach(async () => {
		if (root) await act(async () => root?.unmount());
		root = null;
		container?.remove();
		container = null;
		for (const attr of [
			"data-probe-user",
			"data-probe-tool",
			"data-probe-legacy",
			"data-probe-keyed",
			"data-probe-mounts",
		]) {
			document.body.removeAttribute(attr);
		}
	});

	function render(element: React.ReactElement): void {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		void act(() => {
			root?.render(element);
		});
	}

	test("main destinations pool legacy exact and keyed registrations; later wins", async () => {
		const fake = fakeRpc();
		render(createElement(SlotComponentHost as never, { rpc: fake.rpc, slot: "main.conversation" }));
		// Render-time markers (not module-load side effects): the registry
		// loader prefetches the legacy module, which must not count as a mount.
		const renderMarker = (marker: string) =>
			`export default function Probe() { document.body.setAttribute(${JSON.stringify(marker)}, "1"); return null; }`;
		fake.setComponents([
			{
				slot: "main.conversation",
				extensionId: "/pkg/legacy.ts",
				label: "legacy",
				order: 0,
				error: undefined,
				code: renderMarker("data-probe-legacy"),
			},
			{
				slot: "main",
				extensionId: "/pkg/keyed.ts",
				label: "keyed",
				order: 0,
				error: undefined,
				key: "conversation",
				code: renderMarker("data-probe-keyed"),
			},
		]);
		await until(() => document.body.hasAttribute("data-probe-keyed"));
		expect(document.body.hasAttribute("data-probe-legacy")).toBe(false);
	});

	test("session-scoped slot without a session renders only the fallback", async () => {
		const fake = fakeRpc();
		render(
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: "conversation.chat.node",
				entryKey: "user",
				fallback: createElement("div", { "data-probe": "fallback" }),
			}),
		);
		fake.setComponents([contribution("conversation.chat.node", "data-probe-user", { entryKinds: ["user"] })]);
		await until(() => container!.querySelector('[data-probe="fallback"]') !== null);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		expect(document.body.hasAttribute("data-probe-user")).toBe(false);
	});

	test("session-maybe mounts adopt the first binding, then remount on later changes", async () => {
		const fake = fakeRpc();
		const mountsCode = [
			"let n = 0;",
			"export default function Probe() {",
			"  window.MusePiReact.useEffect(() => { n++; document.body.setAttribute('data-probe-mounts', String(n)); }, []);",
			"  return null;",
			"}",
		].join("\n");
		const host = (sessionId: string | null) =>
			createElement(SlotComponentHost as never, {
				rpc: fake.rpc,
				slot: "conversation.input.left",
				sessionId,
			});
		render(host(null));
		fake.setComponents([
			{
				slot: "conversation.input.left",
				extensionId: "/pkg/remount.ts",
				label: "remount",
				order: 0,
				error: undefined,
				code: mountsCode,
			},
		]);
		await until(() => document.body.getAttribute("data-probe-mounts") === "1");
		// First binding is adopted without a remount.
		await act(async () => root?.render(host("s1")));
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		expect(document.body.getAttribute("data-probe-mounts")).toBe("1");
		// A later binding change remounts (fresh view state per session).
		await act(async () => root?.render(host("s2")));
		await until(() => document.body.getAttribute("data-probe-mounts") === "2");
		// Dropping to no session is not a binding change for session-maybe.
		await act(async () => root?.render(host(null)));
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 60));
		});
		expect(document.body.getAttribute("data-probe-mounts")).toBe("2");
	});
});
