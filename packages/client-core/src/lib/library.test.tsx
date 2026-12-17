import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import type { LibraryListParams, LibraryListResult } from "@musepi/library";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	LIBRARY_CATEGORIES,
	libraryAppRemove,
	libraryAppRename,
	libraryAppSave,
	libraryAppSetPinnedRev,
	libraryAppUpdate,
	libraryRead,
	useLibraryList,
} from "./library";

afterAll(() => {
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let latestReload: (() => void) | null = null;

afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
	latestReload = null;
});

const fixtureA = "Demo App";
const fixtureB = "Demo Artifact";
const fixtureC = "notes";

const emptyList: LibraryListResult = {
	items: [
		{
			id: "app:la_0123456789abcdef",
			kind: "app",
			category: "app",
			title: fixtureA,
			owner: { kind: "global" },
		},
	],
	counts: { all: 1, app: 1, board: 0, artifact: 0, doc: 0, image: 0, video: 0, audio: 0, file: 0, skill: 0 },
};

function Probe({ rpc, params }: { rpc: RpcClient | null; params: LibraryListParams }) {
	const state = useLibraryList(rpc, params);
	latestReload = state.reload;
	return (
		<div
			data-loading={state.loading ? "1" : "0"}
			data-error={state.error ?? ""}
			data-count={state.data?.items.length ?? -1}
			data-first={state.data?.items[0]?.title ?? ""}
		/>
	);
}

function mount(rpc: RpcClient | null, params: LibraryListParams): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root?.render(<Probe rpc={rpc} params={params} />));
	return host;
}

function attr(div: HTMLDivElement, name: string): string | null {
	return div.querySelector("[data-loading]")?.getAttribute(`data-${name}`) ?? null;
}

describe("useLibraryList", () => {
	it("fetches on mount, refetches on filter changes and reload(), and ignores stale responses", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const pending: Array<(value: LibraryListResult) => void> = [];
		const rpc = {
			request: (method: string, params?: unknown) => {
				calls.push({ method, params });
				return new Promise<LibraryListResult>(resolve => pending.push(resolve));
			},
		} as unknown as RpcClient;

		const div = mount(rpc, { cwd: "/ws", botId: "bot-a", category: "app", query: "demo" });
		expect(attr(div, "loading")).toBe("1");
		expect(calls).toEqual([
			{ method: "library.list", params: { cwd: "/ws", botId: "bot-a", category: "app", query: "demo" } },
		]);

		await act(async () => {
			pending[0]!(emptyList);
			await Promise.resolve();
		});
		expect(attr(div, "loading")).toBe("0");
		expect(attr(div, "count")).toBe("1");
		expect(attr(div, "first")).toBe("Demo App");

		// Filter change starts a new request; the old pending response cannot win.
		await act(async () => {
			root?.render(<Probe rpc={rpc} params={{ cwd: "/ws", category: "artifact" }} />);
		});
		expect(calls.at(-1)).toEqual({ method: "library.list", params: { cwd: "/ws", category: "artifact" } });
		expect(calls).toHaveLength(2);

		await act(async () => {
			pending[1]!({
				items: [
					{
						id: "artifact:/ws::demo",
						kind: "artifact",
						category: "artifact",
						title: fixtureB,
						owner: { kind: "global" },
					},
				],
				counts: { ...emptyList.counts, all: 1, app: 0, artifact: 1 },
			});
			await Promise.resolve();
		});
		expect(attr(div, "first")).toBe("Demo Artifact");

		// reload() is the hook's explicit refresh for post-mutation updates.
		await act(async () => {
			latestReload?.();
		});
		expect(calls).toHaveLength(3);
		expect(calls.at(-1)).toEqual({ method: "library.list", params: { cwd: "/ws", category: "artifact" } });
		await act(async () => {
			pending[2]!(emptyList);
			await Promise.resolve();
		});
		expect(attr(div, "first")).toBe("Demo App");
	});

	it("drops a superseded response and surfaces request errors", async () => {
		let resolveFirst: (value: LibraryListResult) => void = () => {};
		let rejectSecond: (reason: unknown) => void = () => {};
		let callIndex = 0;
		const rpc = {
			request: () => {
				callIndex += 1;
				if (callIndex === 1) return new Promise<LibraryListResult>(resolve => (resolveFirst = resolve));
				return new Promise<LibraryListResult>((_, reject) => (rejectSecond = reject));
			},
		} as unknown as RpcClient;
		const div = mount(rpc, { cwd: "/ws" });
		await act(async () => {
			root?.render(<Probe rpc={rpc} params={{ cwd: "/other" }} />);
		});
		await act(async () => {
			resolveFirst(emptyList);
			await Promise.resolve();
		});
		// The first request belonged to /ws and must not paint /other's cards.
		expect(attr(div, "count")).toBe("-1");

		await act(async () => {
			rejectSecond(new Error("daemon offline"));
			await Promise.resolve();
		});
		expect(attr(div, "error")).toBe("daemon offline");
		expect(attr(div, "loading")).toBe("0");
		expect(attr(div, "count")).toBe("-1");
	});

	it("clears state when the rpc client is null", async () => {
		const rpc = {
			request: async () => emptyList,
		} as unknown as RpcClient;
		const div = mount(rpc, { cwd: "/ws" });
		await act(async () => {
			await Promise.resolve();
		});
		expect(attr(div, "count")).toBe("1");
		await act(async () => {
			root?.render(<Probe rpc={null} params={{ cwd: "/ws" }} />);
		});
		expect(attr(div, "count")).toBe("-1");
		expect(attr(div, "loading")).toBe("0");
	});
});

describe("library RPC helpers", () => {
	it("send the exact wire method and params for each operation", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				return { kind: "unsupported", item: { id: "x" } };
			},
		} as unknown as RpcClient;

		await libraryRead(rpc, { id: "app:la_0123456789abcdef", rev: 1 });
		await libraryAppSave(rpc, { cwd: "/ws", dir: "proj/app", name: "Demo" });
		await libraryAppUpdate(rpc, { id: "la_0123456789abcdef", name: "Renamed" });
		await libraryAppSetPinnedRev(rpc, { id: "la_0123456789abcdef", rev: 0 });
		await libraryAppSetPinnedRev(rpc, { id: "la_0123456789abcdef", rev: null });
		await libraryAppRename(rpc, { id: "la_0123456789abcdef", description: fixtureC });
		await libraryAppRemove(rpc, { id: "la_0123456789abcdef" });

		expect(calls).toEqual([
			{ method: "library.read", params: { id: "app:la_0123456789abcdef", rev: 1 } },
			{ method: "library.app.save", params: { cwd: "/ws", dir: "proj/app", name: "Demo" } },
			{ method: "library.app.update", params: { id: "la_0123456789abcdef", name: "Renamed" } },
			{ method: "library.app.setPinnedRev", params: { id: "la_0123456789abcdef", rev: 0 } },
			{ method: "library.app.setPinnedRev", params: { id: "la_0123456789abcdef", rev: null } },
			{ method: "library.app.rename", params: { id: "la_0123456789abcdef", description: fixtureC } },
			{ method: "library.app.remove", params: { id: "la_0123456789abcdef" } },
		]);
	});

	it("re-exports the shared category vocabulary", () => {
		expect(LIBRARY_CATEGORIES[0]).toBe("all");
		expect(LIBRARY_CATEGORIES).toContain("skill");
	});
});
