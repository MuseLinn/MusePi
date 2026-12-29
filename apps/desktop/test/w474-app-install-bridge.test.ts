import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createAppOpenBridge, openInstalledAppFromLibrary } from "../src/lib/app-install";

const ID = "la_0123456789abcdef";

/** Minimal daemon stub: logs every RPC and answers library.read. */
function stubRpc(reply: unknown | (() => Promise<unknown>) | (() => unknown)) {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	return {
		calls,
		rpc: {
			async request(method: string, params?: Record<string, unknown>) {
				calls.push({ method, params });
				const value = typeof reply === "function" ? await (reply as () => unknown)() : reply;
				return value;
			},
		},
	};
}

const APP_READ = {
	kind: "app",
	item: { id: `app:${ID}`, kind: "app", title: "Notes" },
	app: { id: ID, name: "Notes", revisions: [{ rev: 0 }, { rev: 1 }] },
	rev: 1,
	content: "<h1>Hi</h1>",
	renderer: "html",
	artifactKind: "page",
	title: "My Notes",
};

afterEach(() => {
	delete (globalThis as Record<string, unknown>).window;
});

describe("openInstalledAppFromLibrary", () => {
	it("reads library.read and opens the app window with the document payload", async () => {
		const { rpc, calls } = stubRpc(APP_READ);
		const opened: unknown[] = [];
		const api = {
			openWindow: async (input: unknown) => {
				opened.push(input);
				return { ok: true, windowId: 7, updated: false };
			},
		};
		const res = await openInstalledAppFromLibrary(rpc, ID, api);
		expect(res).toEqual({ ok: true, windowId: 7, updated: false });
		expect(calls).toEqual([{ method: "library.read", params: { id: ID } }]);
		expect(opened).toEqual([
			{
				appId: ID,
				name: "Notes",
				renderer: "html",
				content: "<h1>Hi</h1>",
				title: "My Notes",
				artifactKind: "page",
				rev: 1,
				versionCount: 2,
			},
		]);
	});

	it("reports malformed, non-app and failed reads without throwing", async () => {
		const api = { openWindow: async () => ({ ok: true as const }) };
		const notApp = stubRpc({ kind: "file", content: "x" });
		expect(await openInstalledAppFromLibrary(notApp.rpc, ID, api)).toEqual({ ok: false, error: "not-an-app" });
		const badDoc = stubRpc({ ...APP_READ, content: 42 });
		expect(await openInstalledAppFromLibrary(badDoc.rpc, ID, api)).toEqual({ ok: false, error: "invalid-document" });
		const throws = stubRpc(() => {
			throw new Error("daemon offline");
		});
		expect(await openInstalledAppFromLibrary(throws.rpc, ID, api)).toEqual({ ok: false, error: "daemon offline" });
		expect(await openInstalledAppFromLibrary(notApp.rpc, ID, null)).toEqual({ ok: false, error: "unavailable" });
		const refused = {
			openWindow: async () => ({ ok: false, error: "no-window" }),
		};
		const okRpc = stubRpc(APP_READ);
		expect(await openInstalledAppFromLibrary(okRpc.rpc, ID, refused)).toEqual({ ok: false, error: "no-window" });
	});
});

describe("createAppOpenBridge", () => {
	it("queues launches until rpc is ready, then resolves each and opens the app window", async () => {
		let currentRpc: ReturnType<typeof stubRpc>["rpc"] | null = null;
		const { rpc, calls } = stubRpc(APP_READ);
		const opened: unknown[] = [];
		const errors: string[] = [];
		const bridge = createAppOpenBridge({
			getRpc: () => currentRpc,
			api: {
				openWindow: async input => {
					opened.push(input);
					return { ok: true, windowId: 1 };
				},
			},
			onError: (error, id) => errors.push(`${id}:${error}`),
		});
		await bridge.handle(ID);
		await bridge.handle(ID);
		expect(bridge.pending()).toEqual([ID]);
		expect(calls).toEqual([]);
		expect(opened).toEqual([]);

		currentRpc = rpc;
		await bridge.flush();
		expect(bridge.pending()).toEqual([]);
		expect(calls).toEqual([{ method: "library.read", params: { id: ID } }]);
		expect(opened).toHaveLength(1);
		expect(errors).toEqual([]);

		// ready immediately: opens directly without queueing
		await bridge.handle(ID);
		expect(opened).toHaveLength(2);
		expect(bridge.pending()).toEqual([]);
	});

	it("keeps failures as reported errors and continues draining later launches", async () => {
		let attempt = 0;
		const { rpc } = stubRpc(() => {
			attempt += 1;
			if (attempt === 1) throw new Error("busy");
			return APP_READ;
		});
		const opened: unknown[] = [];
		const errors: string[] = [];
		let ready = false;
		const bridge = createAppOpenBridge({
			getRpc: () => (ready ? rpc : null),
			api: {
				openWindow: async input => {
					opened.push(input);
					return { ok: true };
				},
			},
			onError: (error, id) => errors.push(`${id}:${error}`),
		});
		await bridge.handle("la_aaaaaaaaaaaaaaaa");
		await bridge.handle("la_bbbbbbbbbbbbbbbb");
		ready = true;
		await bridge.flush();
		expect(await bridge.flush()).toBeUndefined();
		expect(errors).toEqual([`la_aaaaaaaaaaaaaaaa:busy`]);
		expect(opened).toHaveLength(1);
		expect(bridge.pending()).toEqual([]);
	});
});

describe("W474 wiring", () => {
	it("connects the main renderer app:open listener and app-window entry lists", () => {
		const appSource = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf8");
		expect(appSource).toContain("createAppOpenBridge");
		expect(appSource).toContain("api.onOpenApp");
		expect(appSource).toContain("appOpenBridgeRef.current?.flush()");
		const envSource = readFileSync(new URL("../src/env.d.ts", import.meta.url), "utf8");
		expect(envSource).toContain("appInstall?:");
		expect(envSource).toContain("appWindowPayload?(): Promise<unknown>");
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		expect(pkg.scripts["build:bundle"]).toBe("bun scripts/build-bundle.ts");
		const buildBundle = readFileSync(new URL("../scripts/build-bundle.ts", import.meta.url), "utf8");
		expect(buildBundle).toContain('"./app-window.html"');
		const runner = readFileSync(new URL("../scripts/desktop-run.mjs", import.meta.url), "utf8");
		expect(runner).toContain('"app-window.html"');
		const windowMain = readFileSync(new URL("../src/app-window-main.tsx", import.meta.url), "utf8");
		expect(windowMain).toContain("AppDocumentView");
		expect(windowMain).toContain("appWindowPayload");
		expect(windowMain).toContain("onAppWindowPayload");
		const html = readFileSync(new URL("../app-window.html", import.meta.url), "utf8");
		expect(html).toContain("src/app-window-main.tsx");
	});
});
