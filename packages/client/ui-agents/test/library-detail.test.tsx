import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { setLocale } = await import("@musepi/client-core");
const { PromptProvider } = await import("@musepi/client-core/src/lib/prompt-dialog");
const { LibraryDetail } = await import("../src/client/library/LibraryDetail");
const { LibraryItemCard } = await import("../src/client/library/LibraryItemCard");
setLocale("en-US");

afterAll(() => {
	void GlobalRegistrator.unregister();
});

type Handler = (params: Record<string, unknown>) => unknown | Promise<unknown>;
interface RpcCall {
	method: string;
	params: Record<string, unknown>;
}
function makeRpc(handlers: Record<string, Handler>): {
	request(method: string, params?: Record<string, unknown>): Promise<unknown>;
	calls: RpcCall[];
} {
	const calls: RpcCall[] = [];
	return {
		calls,
		async request(method: string, params?: Record<string, unknown>) {
			const p = params ?? {};
			calls.push({ method, params: p });
			const handler = handlers[method];
			if (!handler) throw new Error(`unhandled rpc: ${method}`);
			return handler(p);
		},
	};
}

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
async function mount(node: ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(createElement(PromptProvider, null, node));
	});
	return host;
}
async function flush(frames = 4, ms = 10): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await new Promise(resolve => setTimeout(resolve, ms));
	});
}
async function click(el: Element | null | undefined): Promise<void> {
	expect(el !== null && el !== undefined).toBe(true);
	await act(async () => {
		(el as HTMLElement).click();
	});
	await flush(3);
}
async function typeInto(input: HTMLInputElement | null, value: string): Promise<void> {
	expect(input !== null).toBe(true);
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input!.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await flush(2);
}

afterEach(async () => {
	for (const root of roots.splice(0)) await act(async () => root.unmount());
	for (const host of hosts.splice(0)) host.remove();
	document.body.innerHTML = "";
	delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

// ── Fixtures ─────────────────────────────────────────────────────────

function makeApp(over: Partial<Record<string, unknown>> = {}) {
	const now = Date.now();
	return {
		id: "la_aaaaaaaaaaaaaaaa",
		name: "Morning Brief",
		description: "Key numbers in one page",
		ownerBotId: "hagen",
		createdAt: now - 500_000,
		updatedAt: now - 100_000,
		rev: 2,
		revisions: [
			{ rev: 0, at: now - 400_000, artifactKind: "page", renderer: "html", bytes: 10 },
			{ rev: 1, at: now - 300_000, artifactKind: "page", renderer: "html", bytes: 12 },
			{ rev: 2, at: now - 100_000, artifactKind: "page", renderer: "html", bytes: 14 },
		],
		source: { cwd: "/repo/demo", dir: "morning-brief", entry: "index.html" },
		createdBy: "user",
		...over,
	};
}
function appItem(app: ReturnType<typeof makeApp>) {
	return {
		id: `app:${app.id}`,
		kind: "app" as const,
		category: "app" as const,
		title: app.name,
		description: app.description,
		owner: { kind: "bot" as const, id: "hagen", name: "Hagen", color: "#d9a441" },
		createdAt: app.createdAt,
		updatedAt: app.updatedAt,
		artifact: { cwd: app.source.cwd, dir: app.source.dir, entry: app.source.entry, kind: "page", renderer: "html" },
		app: {
			appId: app.id,
			rev: app.rev,
			...(app.pinnedRev !== undefined ? { pinnedRev: app.pinnedRev } : {}),
			openRev: app.pinnedRev ?? app.rev,
			versionCount: app.revisions.length,
		},
	};
}
function artifactItem(over: Record<string, unknown> = {}) {
	return {
		id: "artifact:/repo/demo::poster",
		kind: "artifact" as const,
		category: "artifact" as const,
		title: "Launch Poster",
		description: "v0.9 countdown",
		owner: { kind: "workspace" as const, path: "/repo/demo", name: "Demo" },
		updatedAt: Date.now() - 50_000,
		artifact: {
			cwd: "/repo/demo",
			dir: "poster",
			entry: "index.html",
			kind: "poster",
			renderer: "html",
			exports: ["default"],
		},
		...over,
	};
}

function bridgeRpc(app: ReturnType<typeof makeApp>, item: ReturnType<typeof appItem>) {
	let pinned: number | undefined;
	return makeRpc({
		"library.read": () => {
			const rev = pinned ?? app.rev;
			return {
				kind: "app",
				item,
				app: { ...app, ...(pinned !== undefined ? { pinnedRev: pinned } : {}) },
				rev,
				content: `<h1>rev ${rev}</h1>`,
				renderer: "html",
				artifactKind: "page",
			};
		},
		"library.app.setPinnedRev": (params: Record<string, unknown>) => {
			pinned = params.rev === null ? undefined : Number(params.rev);
			return { app: { ...app, pinnedRev: pinned } };
		},
	});
}

// ── App viewer ───────────────────────────────────────────────────────

describe("LibraryDetail · app viewer", () => {
	test("reads the opened revision and pinning an older revision calls setPinnedRev then rereads", async () => {
		const app = makeApp();
		const item = appItem(app);
		let pinned: number | undefined;
		const rpc = makeRpc({
			"library.read": () => {
				const rev = pinned ?? app.rev;
				return {
					kind: "app",
					item,
					app: { ...app, ...(pinned !== undefined ? { pinnedRev: pinned } : {}) },
					rev,
					content: `<h1>rev ${rev}</h1>`,
					renderer: "html",
					artifactKind: "page",
				};
			},
			"library.app.setPinnedRev": (params: Record<string, unknown>) => {
				pinned = params.rev === null ? undefined : Number(params.rev);
				return { app: { ...app, pinnedRev: pinned } };
			},
		});
		let changed = 0;
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: rpc as never,
				item: item as never,
				onChanged: () => {
					changed++;
				},
			}),
		);
		await flush(4);
		expect(host.querySelector(".gui-lib-detail-title")?.textContent).toBe("Morning Brief");
		expect(host.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 2");
		const versionBtn = host.querySelector<HTMLButtonElement>("[data-library-version-button]")!;
		expect(versionBtn.textContent).toContain("Latest · version 3");
		expect(versionBtn.dataset.libraryPinned).toBe("false");

		await click(versionBtn);
		expect(document.querySelectorAll("[data-library-version]").length).toBe(4);
		expect(document.querySelector('[data-library-version="latest"]')?.getAttribute("aria-checked")).toBe("true");

		await click(document.querySelector('[data-library-version="1"]'));
		await flush(4);
		const pinCall = rpc.calls.find(call => call.method === "library.app.setPinnedRev");
		expect(pinCall?.params).toEqual({ id: app.id, rev: 1 });
		expect(rpc.calls.filter(call => call.method === "library.read").length).toBeGreaterThanOrEqual(2);
		expect(versionBtn.textContent).toContain("Pinned · version 2");
		expect(versionBtn.dataset.libraryPinned).toBe("true");
		expect(host.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 1");
		expect(changed).toBeGreaterThanOrEqual(1);

		// Following latest again passes rev: null.
		await click(versionBtn);
		await click(document.querySelector('[data-library-version="latest"]'));
		await flush(4);
		expect(rpc.calls.filter(call => call.method === "library.app.setPinnedRev")[1]?.params).toEqual({
			id: app.id,
			rev: null,
		});
		expect(versionBtn.dataset.libraryPinned).toBe("false");
		expect(host.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 2");
	});

	test("rename uses the shared prompt and updates the title", async () => {
		const app = makeApp();
		const item = appItem(app);
		let currentName = app.name;
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "app",
				item,
				app: { ...app, name: currentName },
				rev: app.rev,
				content: "<p>x</p>",
				renderer: "html",
				artifactKind: "page",
			}),
			"library.app.rename": (params: Record<string, unknown>) => {
				currentName = String(params.name);
				return { app: { ...app, name: currentName } };
			},
		});
		const host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: item as never }));
		await flush(4);
		await click(host.querySelector('[data-library-action="more"]'));
		await click(document.querySelector('[data-library-action="rename"]'));
		await flush(3);
		const promptInput = document.querySelector<HTMLInputElement>(".gui-dialog--prompt input");
		expect(promptInput !== null).toBe(true);
		expect(promptInput?.value).toBe("Morning Brief");
		await typeInto(promptInput, "Morning Digest");
		await click(document.querySelector(".gui-dialog--prompt .gui-btn-primary"));
		await flush(24, 10);
		expect(rpc.calls.find(call => call.method === "library.app.rename")?.params).toEqual({
			id: app.id,
			name: "Morning Digest",
		});
		expect(host.querySelector(".gui-lib-detail-title")?.textContent).toBe("Morning Digest");
	});

	test("delete confirms with the shared destructive dialog and then removes the app", async () => {
		const app = makeApp();
		const item = appItem(app);
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "app",
				item,
				app,
				rev: app.rev,
				content: "<p>x</p>",
				renderer: "html",
				artifactKind: "page",
			}),
			"library.app.remove": () => ({ ok: true }),
		});
		const removed: string[] = [];
		let changed = 0;
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: rpc as never,
				item: item as never,
				onRemoved: (id: string) => removed.push(id),
				onChanged: () => {
					changed++;
				},
			}),
		);
		await flush(4);
		await click(host.querySelector('[data-library-action="more"]'));
		await click(document.querySelector('[data-library-action="delete"]'));
		await flush(3);
		const dialog = document.querySelector(".gui-dialog--confirm");
		expect(dialog !== null).toBe(true);
		expect(dialog?.textContent ?? "").toContain("Morning Brief");
		await click(dialog?.querySelector(".gui-btn-primary"));
		await flush(24, 10);
		expect(rpc.calls.find(call => call.method === "library.app.remove")?.params).toEqual({ id: app.id });
		expect(removed).toEqual([item.id]);
		expect(changed).toBeGreaterThanOrEqual(1);
		expect(host.textContent ?? "").toContain("Removed");
	});

	test("more menu update version calls library.app.update and reloads the read", async () => {
		const app = makeApp();
		const item = appItem(app);
		let rev = app.rev;
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "app",
				item,
				app: { ...app, rev },
				rev,
				content: `<h1>rev ${rev}</h1>`,
				renderer: "html",
				artifactKind: "page",
			}),
			"library.app.update": () => {
				rev = app.rev + 1;
				return { app: { ...app, rev } };
			},
		});
		const host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: item as never }));
		await flush(4);
		await click(host.querySelector('[data-library-action="more"]'));
		await click(document.querySelector('[data-library-action="update-version"]'));
		await flush(5);
		expect(rpc.calls.find(call => call.method === "library.app.update")?.params).toEqual({ id: app.id });
		expect(host.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 3");
		expect(host.querySelector("[data-library-notice]")?.textContent ?? "").toContain("Updated to Version 4");
	});
});

// ── Desktop bridge ───────────────────────────────────────────────────

describe("LibraryDetail · install and desktop bridge", () => {
	test("install, add-to-desktop (auto-installing first), remove-from-desktop and open-window drive the bridge", async () => {
		const app = makeApp();
		const item = appItem(app);
		const rpc = bridgeRpc(app, item);
		const calls: string[] = [];
		const installed = new Set<string>();
		const desktop = new Set<string>();
		const bridge = {
			list: async () => {
				calls.push("list");
				return {
					available: true,
					canDesktop: true,
					apps: [...installed].map(id => ({ id, name: id, path: `/tmp/${id}`, desktop: desktop.has(id) })),
				};
			},
			install: async (input: { id: string; name: string }) => {
				calls.push(`install:${input.id}:${input.name}`);
				installed.add(input.id);
				return { ok: true };
			},
			uninstall: async (id: string) => {
				calls.push(`uninstall:${id}`);
				installed.delete(id);
				desktop.delete(id);
				return { ok: true };
			},
			addToDesktop: async (id: string) => {
				calls.push(`addToDesktop:${id}`);
				if (!installed.has(id)) return { ok: false, error: "not-installed" };
				desktop.add(id);
				return { ok: true };
			},
			removeFromDesktop: async (id: string) => {
				calls.push(`removeFromDesktop:${id}`);
				desktop.delete(id);
				return { ok: true };
			},
			openWindow: async (input: { appId: string; name: string; content: string; renderer: string }) => {
				calls.push(`openWindow:${input.appId}:${input.name}:${input.renderer}`);
				return { ok: true };
			},
		};
		const host = await mount(
			createElement(LibraryDetail, { rpc: rpc as never, item: item as never, appInstall: bridge as never }),
		);
		await flush(5);
		const action = (name: string) => host.querySelector<HTMLButtonElement>(`[data-library-action="${name}"]`);
		expect(action("install") !== null).toBe(true);
		expect(action("add-desktop") !== null).toBe(true);
		expect(action("open-window") !== null).toBe(true);

		// Add to desktop straight away: installs first, then places it.
		await click(action("add-desktop"));
		await flush(5);
		expect(calls.filter(call => call.startsWith("install:") || call.startsWith("addToDesktop:"))).toEqual([
			`install:${app.id}:${app.name}`,
			`addToDesktop:${app.id}`,
		]);
		expect(action("uninstall") !== null).toBe(true);
		expect(action("remove-desktop") !== null).toBe(true);
		expect(host.querySelector("[data-library-notice]")?.textContent ?? "").toContain("Added to desktop");

		await click(action("remove-desktop"));
		await flush(5);
		expect(calls).toContain(`removeFromDesktop:${app.id}`);
		// Removing the desktop entry keeps the app installed.
		expect(action("uninstall") !== null).toBe(true);
		expect(action("add-desktop") !== null).toBe(true);

		await click(action("open-window"));
		await flush(4);
		expect(calls).toContain(`openWindow:${app.id}:Morning Brief:html`);

		await click(action("uninstall"));
		await flush(5);
		expect(calls).toContain(`uninstall:${app.id}`);
		expect(action("install") !== null).toBe(true);
	});

	test("no bridge hides install and desktop actions", async () => {
		const app = makeApp();
		const item = appItem(app);
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: bridgeRpc(app, item) as never,
				item: item as never,
				appInstall: null,
			}),
		);
		await flush(4);
		expect(host.querySelector('[data-library-action="install"]') === null).toBe(true);
		expect(host.querySelector('[data-library-action="add-desktop"]') === null).toBe(true);
		expect(host.querySelector('[data-library-action="open-window"]') === null).toBe(true);
		expect(host.querySelector('[data-library-action="more"]') !== null).toBe(true);
	});
});

// ── Artifacts ────────────────────────────────────────────────────────

describe("LibraryDetail · artifacts", () => {
	test("save as app calls library.app.save, reloads, then opens the new app", async () => {
		const item = artifactItem();
		const order: string[] = [];
		const notices: Array<[string, string]> = [];
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "artifact",
				item,
				content: "<h1>Poster</h1>",
				renderer: "html",
				artifactKind: "poster",
			}),
			"library.app.save": (params: Record<string, unknown>) => {
				order.push("save");
				expect(params).toEqual({
					cwd: "/repo/demo",
					dir: "poster",
					name: "Launch Poster",
					description: "v0.9 countdown",
					botId: "hagen",
				});
				return {
					app: {
						id: "la_cccccccccccccccc",
						name: "Launch Poster",
						rev: 0,
						revisions: [],
						createdAt: 1,
						updatedAt: 1,
					},
					created: true,
				};
			},
		});
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: rpc as never,
				item: item as never,
				saveBotId: "hagen",
				onChanged: async () => {
					order.push("changed");
				},
				onOpenApp: (id: string) => order.push(`open:${id}`),
				onNotice: (tone: string, text: string) => notices.push([tone, text]),
			}),
		);
		await flush(4);
		expect(host.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("Poster");
		await click(host.querySelector('[data-library-action="save-as-app"]'));
		await flush(5);
		expect(order).toEqual(["save", "changed", "open:la_cccccccccccccccc"]);
		expect(notices[0]?.[0]).toBe("ok");
		expect(notices[0]?.[1]).toContain("Saved as Version 1");
	});

	test("idempotent save reports the updated version instead of a new app", async () => {
		const item = artifactItem();
		const notices: string[] = [];
		let opened = 0;
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "artifact",
				item,
				content: "<h1>Poster</h1>",
				renderer: "html",
				artifactKind: "poster",
			}),
			"library.app.save": () => ({
				app: {
					id: "la_aaaaaaaaaaaaaaaa",
					name: "Launch Poster",
					rev: 2,
					revisions: [],
					createdAt: 1,
					updatedAt: 1,
				},
				created: false,
			}),
		});
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: rpc as never,
				item: item as never,
				onNotice: (_tone: string, text: string) => notices.push(text),
				onOpenApp: () => {
					opened++;
				},
			}),
		);
		await flush(4);
		await click(host.querySelector('[data-library-action="save-as-app"]'));
		await flush(5);
		expect(notices[0]).toContain("Updated to Version 3");
		expect(opened).toBe(1);
	});

	test("an existing linked app shows its version with open and update actions", async () => {
		const item = artifactItem();
		const linked = { ...appItem(makeApp({ name: "Launch Poster", rev: 2 })), id: "app:la_aaaaaaaaaaaaaaaa" };
		const rpc = makeRpc({
			"library.read": () => ({
				kind: "artifact",
				item,
				content: "<h1>Poster</h1>",
				renderer: "html",
				artifactKind: "poster",
			}),
			"library.app.update": () => ({
				app: {
					id: "la_aaaaaaaaaaaaaaaa",
					name: "Launch Poster",
					rev: 3,
					revisions: [],
					createdAt: 1,
					updatedAt: 1,
				},
			}),
		});
		const opened: string[] = [];
		const host = await mount(
			createElement(LibraryDetail, {
				rpc: rpc as never,
				item: item as never,
				linkedApp: linked as never,
				onOpenApp: (id: string) => opened.push(id),
			}),
		);
		await flush(4);
		expect(host.querySelector("[data-library-linked-app]")?.textContent ?? "").toContain("Saved as app · Version 3");
		expect(host.querySelector('[data-library-action="save-as-app"]') === null).toBe(true);
		await click(host.querySelector('[data-library-action="open-linked-app"]'));
		expect(opened).toEqual(["la_aaaaaaaaaaaaaaaa"]);
		await click(host.querySelector('[data-library-action="update-linked-app"]'));
		await flush(5);
		expect(rpc.calls.find(call => call.method === "library.app.update")?.params).toEqual({
			id: "la_aaaaaaaaaaaaaaaa",
		});
		expect(host.querySelector("[data-library-notice]")?.textContent ?? "").toContain("Updated to Version 4");
	});

	test("invalid artifact shows manifest errors and disables save", async () => {
		const item = artifactItem({
			id: "artifact:/repo/demo::broken",
			title: "broken",
			artifact: { cwd: "/repo/demo", dir: "broken", entry: "index.html", kind: "", renderer: "" },
			errors: ["entry not found", "bad kind"],
		});
		const rpc = makeRpc({
			"library.read": () => ({ kind: "artifact", item, error: "entry not found" }),
		});
		const host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: item as never }));
		await flush(4);
		expect(host.querySelector(".gui-lib-errors") !== null).toBe(true);
		// item errors are kept; the read error repeats one message only once per unique text.
		expect(host.querySelectorAll(".gui-lib-errors-list li").length).toBeGreaterThanOrEqual(2);
		const save = host.querySelector<HTMLButtonElement>('[data-library-action="save-as-app"]');
		expect(save?.disabled).toBe(true);
	});
});

// ── Files, boards, skills ────────────────────────────────────────────

function fileItem(category: string, name: string, ext: string) {
	return {
		id: `file:memory::${name}`,
		kind: "file" as const,
		category: category as never,
		title: name,
		owner: { kind: "bot" as const, id: "hagen", name: "Hagen" },
		updatedAt: Date.now() - 20_000,
		file: { root: "memory", rel: name, name, ext, size: 2048, scope: "memory" as const },
	};
}

describe("LibraryDetail · files, boards and skills", () => {
	test("image, audio and video data URLs render native media elements", async () => {
		for (const [category, tag] of [
			["image", "img.gui-lib-media-img"],
			["audio", "audio.gui-lib-audio-player"],
			["video", "video.gui-lib-media-video"],
		] as const) {
			const item = fileItem(
				category,
				`sample.${category === "image" ? "png" : category === "audio" ? "mp3" : "mp4"}`,
				category,
			);
			const dataUrl = category === "image" ? "data:image/png;base64,AAAA" : `data:${category}/mp4;base64,AAAA`;
			const rpc = makeRpc({
				"library.read": () => ({
					kind: "file",
					item,
					dataUrl,
					mime: category === "image" ? "image/png" : `${category}/mp4`,
				}),
			});
			const host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: item as never }));
			await flush(4);
			const el = host.querySelector(tag) as HTMLImageElement | HTMLAudioElement | HTMLVideoElement | null;
			expect(el !== null).toBe(true);
			expect(el?.getAttribute("src")).toBe(dataUrl);
			if (category === "audio" || category === "video") expect(el?.hasAttribute("controls")).toBe(true);
			for (const root of roots.splice(0)) await act(async () => root.unmount());
			for (const h of hosts.splice(0)) h.remove();
			document.body.innerHTML = "";
		}
	});

	test("markdown file renders Markdown; plain text renders a pre; tooLarge and read errors have dedicated states", async () => {
		const md = fileItem("doc", "MEMORY.md", "md");
		const mdRpc = makeRpc({ "library.read": () => ({ kind: "file", item: md, text: "# Heading\n\nBody" }) });
		let host = await mount(createElement(LibraryDetail, { rpc: mdRpc as never, item: md as never }));
		await flush(4);
		expect(host.querySelector(".gui-lib-markdown h1")?.textContent).toBe("Heading");
		expect(host.textContent ?? "").toContain("Memory");
		for (const root of roots.splice(0)) await act(async () => root.unmount());
		for (const h of hosts.splice(0)) h.remove();
		document.body.innerHTML = "";

		const txt = fileItem("file", "notes.log", "log");
		const txtRpc = makeRpc({ "library.read": () => ({ kind: "file", item: txt, text: "line one\nline two" }) });
		host = await mount(createElement(LibraryDetail, { rpc: txtRpc as never, item: txt as never }));
		await flush(4);
		expect(host.querySelector("pre.gui-lib-source")?.textContent).toContain("line one");
		for (const root of roots.splice(0)) await act(async () => root.unmount());
		for (const h of hosts.splice(0)) h.remove();
		document.body.innerHTML = "";

		const big = fileItem("file", "export.bin", "bin");
		const bigRpc = makeRpc({ "library.read": () => ({ kind: "file", item: big, tooLarge: true }) });
		host = await mount(createElement(LibraryDetail, { rpc: bigRpc as never, item: big as never }));
		await flush(4);
		expect(host.querySelector('[data-library-file-state="too-large"]') !== null).toBe(true);
		expect(host.textContent ?? "").toContain("Too large to preview");
	});

	test("board shows its card count and the open button dispatches musepi-open-board", async () => {
		const item = {
			id: "board:b1",
			kind: "board" as const,
			category: "board" as const,
			title: "Roadmap",
			owner: { kind: "global" as const },
			updatedAt: Date.now(),
			board: { boardId: "b1", widgetCount: 7, builtin: true },
		};
		const rpc = makeRpc({});
		const events: Array<{ id?: string; title?: string }> = [];
		const listener = (event: Event) => events.push((event as CustomEvent<{ id?: string; title?: string }>).detail);
		window.addEventListener("musepi-open-board", listener);
		const host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: item as never }));
		await flush(3);
		expect(host.querySelector(".gui-lib-stat-value")?.textContent).toBe("7");
		await click(host.querySelector('[data-library-action="open-board"]'));
		expect(events).toEqual([{ id: "b1", title: "Roadmap" }]);
		window.removeEventListener("musepi-open-board", listener);
	});

	test("skill shows its approval state", async () => {
		const rpc = makeRpc({});
		const pending = {
			id: "skill:hagen:changelog",
			kind: "skill" as const,
			category: "skill" as const,
			title: "changelog",
			owner: { kind: "bot" as const, id: "hagen", name: "Hagen" },
			skill: { name: "changelog", state: "pending" as const },
		};
		let host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: pending as never }));
		await flush(3);
		expect(host.querySelector(".gui-lib-skill-badge")?.textContent).toContain("Pending");
		for (const root of roots.splice(0)) await act(async () => root.unmount());
		for (const h of hosts.splice(0)) h.remove();
		document.body.innerHTML = "";
		const approved = {
			id: "skill:hagen:release-notes",
			kind: "skill" as const,
			category: "skill" as const,
			title: "release-notes",
			owner: { kind: "bot" as const, id: "hagen", name: "Hagen" },
			skill: { name: "release-notes", state: "approved" as const },
		};
		host = await mount(createElement(LibraryDetail, { rpc: rpc as never, item: approved as never }));
		await flush(3);
		expect(host.querySelector(".gui-lib-skill-badge")?.textContent).toContain("Approved");
	});
});

// ── Shared card ──────────────────────────────────────────────────────

describe("LibraryItemCard", () => {
	test("app card carries version, installed and desktop badges and reports selection without a redundant title", async () => {
		const app = makeApp();
		const item = appItem(app);
		const picked: string[] = [];
		const host = await mount(
			createElement(LibraryItemCard, {
				item: item as never,
				selected: true,
				installed: true,
				desktop: true,
				onSelect: (next: { id: string }) => picked.push(next.id),
			}),
		);
		const card = host.querySelector<HTMLButtonElement>(".gui-lib-card")!;
		expect(card.getAttribute("aria-current")).toBe("true");
		expect(card.getAttribute("title") === null).toBe(true);
		expect(host.querySelector(".gui-lib-card-title")?.getAttribute("title") === null).toBe(true);
		const badges = [...host.querySelectorAll(".gui-lib-pill")].map(el => el.textContent?.trim());
		expect(badges).toEqual(["v3", "Installed", "Desktop"]);
		await act(async () => card.click());
		expect(picked).toEqual([item.id]);
	});

	test("invalid artifacts and memory files carry their badges", async () => {
		const invalid = artifactItem({ id: "artifact:/repo/demo::broken", title: "broken", errors: ["entry not found"] });
		let host = await mount(createElement(LibraryItemCard, { item: invalid as never, onSelect: () => {} }));
		expect(host.querySelector(".gui-lib-card--invalid") !== null).toBe(true);
		expect(host.querySelector(".gui-lib-pill--danger")?.textContent).toContain("Invalid manifest");
		for (const root of roots.splice(0)) await act(async () => root.unmount());
		for (const h of hosts.splice(0)) h.remove();
		document.body.innerHTML = "";
		const memory = fileItem("doc", "MEMORY.md", "md");
		host = await mount(createElement(LibraryItemCard, { item: memory as never, onSelect: () => {} }));
		expect(host.textContent ?? "").toContain("Memory");
		expect(host.textContent ?? "").toContain("Hagen");
	});
});
