import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { LibraryApp, LibraryItem, LibraryListResult, LibraryReadResult } from "@musepi/library";
import { LIBRARY_CATEGORIES } from "@musepi/library";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ArtifactsPage } from "../src/plugins/panel-artifacts/page";

setLocale("en-US");

/**
 * W476 — Library page behaviors.
 *
 * Real component tree against the real shared `LibraryDetail`/card code with
 * a stateful in-memory `library.*` RPC stub. Covers catalogue + counts +
 * category filtering, search, jumpDir/jumpId, version pinning, save-as-app
 * reload/selection, update, rename/remove dialogs, install/desktop bridge,
 * board dispatch, invalid artifacts and the empty/error states.
 */

const MIN = 60_000;
const APP1 = "la_aaaaaaaaaaaaaaaa";
const APP2 = "la_bbbbbbbbbbbbbbbb";
const NEW_APP = "la_zzzzzzzzzzzzzzzz";
const APP1_ID = `app:${APP1}`;
const APP2_ID = `app:${APP2}`;
const POSTER_ID = "artifact:/repo::poster";
const LINKED_ARTIFACT_ID = "artifact:/repo::linked";
const BROKEN_ID = "artifact:/repo::broken";
const BOARD_ID = "board:b1";
const DOC_ID = "file:/repo::notes.md";
const IMAGE_ID = "file:/repo::cover.png";
const SKILL_ID = "skill:hagen:release-notes";

interface RpcCall {
	method: string;
	params: Record<string, unknown>;
}
interface TestWorld {
	items: LibraryItem[];
	apps: Map<string, LibraryApp>;
	contents: Map<string, string>;
	calls: RpcCall[];
	failOnce: boolean;
	createdFalse: boolean;
	bridge: {
		calls: string[];
		installed: Set<string>;
		desktop: Set<string>;
	} | null;
	boardEvents: Array<{ id?: string; title?: string }>;
}

const hagenOwner: LibraryItem["owner"] = { kind: "bot", id: "hagen", name: "Hagen", color: "#d9a441" };
const workspaceOwner: LibraryItem["owner"] = { kind: "workspace", path: "/repo", name: "MusePi" };

function appLibraryItem(app: LibraryApp, owner: LibraryItem["owner"], updatedAt: number): LibraryItem {
	const revMeta = app.revisions.find(revision => revision.rev === app.rev);
	return {
		id: `app:${app.id}`,
		kind: "app",
		category: "app",
		title: app.name,
		...(app.description ? { description: app.description } : {}),
		owner,
		createdAt: app.createdAt,
		updatedAt,
		artifact: app.source
			? {
					cwd: app.source.cwd,
					dir: app.source.dir,
					entry: app.source.entry,
					kind: revMeta?.artifactKind ?? "page",
					renderer: revMeta?.renderer ?? "html",
				}
			: undefined,
		app: {
			appId: app.id,
			rev: app.rev,
			...(app.pinnedRev !== undefined ? { pinnedRev: app.pinnedRev } : {}),
			openRev: app.pinnedRev ?? app.rev,
			versionCount: app.revisions.length,
		},
	};
}

function makeWorld(over: Partial<TestWorld> = {}): TestWorld {
	const now = Date.now();
	const revisions = [0, 1, 2].map(rev => ({
		rev,
		at: now - (3 - rev) * 600_000,
		artifactKind: "page" as const,
		renderer: "html" as const,
		bytes: 10 + rev,
	}));
	const app1: LibraryApp = {
		id: APP1,
		name: "Morning Brief",
		description: "Key numbers in one page",
		ownerBotId: "hagen",
		createdAt: now - 3_000_000,
		updatedAt: now - 600_000,
		rev: 2,
		revisions,
		source: { cwd: "/repo", dir: "brief", entry: "index.html" },
		createdBy: "bot",
	};
	const app2: LibraryApp = {
		id: APP2,
		name: "Linked App",
		createdAt: now - 2_500_000,
		updatedAt: now - 500_000,
		rev: 2,
		revisions,
		source: { cwd: "/repo", dir: "linked", entry: "index.html" },
		createdBy: "user",
	};
	const contents = new Map<string, string>([
		[`${APP1}:2`, "<h1>rev 3</h1>"],
		[`${APP1}:1`, "<h1>rev 2</h1>"],
		[`${APP1}:0`, "<h1>rev 1</h1>"],
		[`${APP2}:2`, "<h1>linked</h1>"],
		[POSTER_ID, "<h1>poster</h1>"],
		[LINKED_ARTIFACT_ID, "<h1>linked</h1>"],
	]);
	const items: LibraryItem[] = [
		appLibraryItem(app1, hagenOwner, 9000),
		appLibraryItem(app2, workspaceOwner, 8000),
		{
			id: POSTER_ID,
			kind: "artifact",
			category: "artifact",
			title: "Launch Poster",
			description: "v0.9 countdown",
			owner: workspaceOwner,
			updatedAt: 7000,
			artifact: { cwd: "/repo", dir: "poster", entry: "index.html", kind: "poster", renderer: "html" },
		},
		{
			id: LINKED_ARTIFACT_ID,
			kind: "artifact",
			category: "artifact",
			title: "Linked App",
			owner: workspaceOwner,
			updatedAt: 6500,
			artifact: { cwd: "/repo", dir: "linked", entry: "index.html", kind: "page", renderer: "html" },
		},
		{
			id: BOARD_ID,
			kind: "board",
			category: "board",
			title: "Roadmap",
			owner: { kind: "global" },
			updatedAt: 6000,
			board: { boardId: "b1", widgetCount: 6, builtin: false },
		},
		{
			id: DOC_ID,
			kind: "file",
			category: "doc",
			title: "notes.md",
			owner: workspaceOwner,
			updatedAt: 5000,
			file: { root: "/repo", rel: "notes.md", name: "notes.md", ext: "md", size: 1200, scope: "workspace" },
		},
		{
			id: IMAGE_ID,
			kind: "file",
			category: "image",
			title: "cover.png",
			owner: workspaceOwner,
			updatedAt: 4000,
			file: { root: "/repo", rel: "cover.png", name: "cover.png", ext: "png", size: 2048, scope: "workspace" },
		},
		{
			id: SKILL_ID,
			kind: "skill",
			category: "skill",
			title: "release-notes",
			owner: hagenOwner,
			updatedAt: 3000,
			skill: { name: "release-notes", state: "approved" },
		},
		{
			id: BROKEN_ID,
			kind: "artifact",
			category: "artifact",
			title: "broken",
			owner: workspaceOwner,
			updatedAt: 2000,
			artifact: { cwd: "/repo", dir: "broken", entry: "index.html", kind: "", renderer: "" },
			errors: ['artifact.manifest.json: entry "index.html" not found'],
		},
	];
	return {
		items,
		apps: new Map([
			[APP1, app1],
			[APP2, app2],
		]),
		contents,
		calls: [],
		failOnce: false,
		createdFalse: false,
		bridge: null,
		boardEvents: [],
		...over,
	};
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function ownerNames(item: LibraryItem): string {
	const owner = item.owner;
	if (owner.kind === "bot") return `${owner.name ?? ""} ${owner.id}`;
	if (owner.kind === "workspace") return `${owner.name ?? ""} ${owner.path}`;
	return "";
}

function listResult(world: TestWorld, params: Record<string, unknown>): LibraryListResult {
	const query = String(params.query ?? "")
		.trim()
		.toLowerCase();
	const matched = world.items.filter(
		item =>
			!query ||
			[item.title, item.description ?? "", item.artifact?.dir ?? "", ownerNames(item)]
				.join(" ")
				.toLowerCase()
				.includes(query),
	);
	const counts = Object.fromEntries(
		LIBRARY_CATEGORIES.map(category => [
			category,
			category === "all" ? matched.length : matched.filter(item => item.category === category).length,
		]),
	) as LibraryListResult["counts"];
	return { items: [...matched].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)), counts };
}

function readItem(world: TestWorld, params: Record<string, unknown>): LibraryReadResult {
	const id = String(params.id);
	const item = world.items.find(candidate => candidate.id === id);
	if (!item) throw new Error("not found");
	if (item.kind === "app") {
		const app = world.apps.get(item.app!.appId);
		if (!app) throw new Error("app not found");
		const rev = params.rev !== undefined ? Number(params.rev) : (app.pinnedRev ?? app.rev);
		return {
			kind: "app",
			item,
			app: clone(app),
			rev,
			content: world.contents.get(`${app.id}:${rev}`) ?? `<h1>rev ${rev}</h1>`,
			renderer: "html",
			artifactKind: "page",
			title: app.name,
		};
	}
	if (item.kind === "artifact") {
		if (item.errors?.length) return { kind: "artifact", item, error: item.errors.join("; ") };
		return {
			kind: "artifact",
			item,
			content: world.contents.get(id) ?? "<h1>artifact</h1>",
			renderer: item.artifact?.renderer,
			artifactKind: item.artifact?.kind,
		};
	}
	if (item.kind === "file") {
		if (item.category === "image") return { kind: "file", item, dataUrl: "data:image/png;base64,AAAA" };
		return { kind: "file", item, text: "# Notes\n\nBody" };
	}
	return { kind: "unsupported", item };
}

function syncAppItem(world: TestWorld, app: LibraryApp): void {
	const index = world.items.findIndex(item => item.id === `app:${app.id}`);
	const previous = index >= 0 ? world.items[index] : undefined;
	const updatedAt = Date.now();
	const next = appLibraryItem(app, previous?.owner ?? workspaceOwner, updatedAt);
	if (index >= 0) world.items[index] = next;
	else world.items.unshift(next);
}

function handle(world: TestWorld, method: string, params: Record<string, unknown>): unknown {
	switch (method) {
		case "library.list": {
			if (world.failOnce) {
				world.failOnce = false;
				throw new Error("daemon offline");
			}
			return listResult(world, params);
		}
		case "library.read":
			return readItem(world, params);
		case "library.app.save": {
			const cwd = String(params.cwd);
			const dir = String(params.dir);
			const name = String(params.name ?? "App");
			if (world.createdFalse) {
				const app: LibraryApp = {
					id: "la_savedexisting0000",
					name,
					rev: 2,
					revisions: [0, 1, 2].map(rev => ({
						rev,
						at: Date.now(),
						artifactKind: "html" as const,
						renderer: "html" as const,
						bytes: 10,
					})),
					createdAt: 1,
					updatedAt: Date.now(),
					source: { cwd, dir, entry: "index.html" },
				};
				world.apps.set(app.id, app);
				syncAppItem(world, app);
				return { app: clone(app), created: false };
			}
			const app: LibraryApp = {
				id: NEW_APP,
				name,
				...(typeof params.description === "string" ? { description: params.description } : {}),
				rev: 0,
				revisions: [{ rev: 0, at: Date.now(), artifactKind: "poster", renderer: "html", bytes: 10 }],
				createdAt: Date.now(),
				updatedAt: Date.now(),
				source: { cwd, dir, entry: "index.html" },
				createdBy: "user",
			};
			world.apps.set(app.id, app);
			world.contents.set(`${app.id}:0`, "<h1>poster</h1>");
			syncAppItem(world, app);
			return { app: clone(app), created: true };
		}
		case "library.app.update": {
			const app = world.apps.get(String(params.id));
			if (!app) throw new Error("app not found");
			const rev = app.rev + 1;
			const next: LibraryApp = {
				...app,
				rev,
				updatedAt: Date.now(),
				revisions: [...app.revisions, { rev, at: Date.now(), artifactKind: "html", renderer: "html", bytes: 10 }],
			};
			world.apps.set(next.id, next);
			world.contents.set(`${next.id}:${rev}`, `<h1>updated ${rev + 1}</h1>`);
			syncAppItem(world, next);
			return { app: clone(next) };
		}
		case "library.app.setPinnedRev": {
			const app = world.apps.get(String(params.id));
			if (!app) throw new Error("app not found");
			const next = { ...app };
			if (params.rev === null || params.rev === undefined) delete next.pinnedRev;
			else next.pinnedRev = Number(params.rev);
			world.apps.set(next.id, next);
			syncAppItem(world, next);
			return { app: clone(next) };
		}
		case "library.app.rename": {
			const app = world.apps.get(String(params.id));
			if (!app) throw new Error("app not found");
			const next = { ...app, name: String(params.name ?? app.name).trim() || app.name };
			world.apps.set(next.id, next);
			syncAppItem(world, next);
			return { app: clone(next) };
		}
		case "library.app.remove": {
			const id = String(params.id);
			world.apps.delete(id);
			world.items = world.items.filter(item => item.id !== `app:${id}`);
			return { ok: true };
		}
		default:
			throw new Error(`unhandled ${method}`);
	}
}

function rpcFor(world: TestWorld) {
	return {
		async request(method: string, params?: Record<string, unknown>) {
			const p = params ?? {};
			world.calls.push({ method, params: p });
			return handle(world, method, p);
		},
	};
}

function installBridge(world: TestWorld): void {
	const calls: string[] = [];
	const installed = new Set<string>();
	const desktop = new Set<string>();
	world.bridge = { calls, installed, desktop };
	(window as unknown as { electronAPI?: unknown }).electronAPI = {
		appInstall: {
			list: async () => {
				calls.push("list");
				return {
					available: true,
					canDesktop: true,
					apps: [...installed].map(id => ({ id, name: id, path: `/tmp/${id}`, desktop: desktop.has(id) })),
				};
			},
			install: async (input: { id: string; name: string }) => {
				calls.push(`install:${input.id}`);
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
			openWindow: async (input: { appId: string }) => {
				calls.push(`openWindow:${input.appId}`);
				return { ok: true };
			},
		},
	};
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function flush(frames = 5, ms = 10): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await new Promise(resolve => setTimeout(resolve, ms));
	});
}

interface MountOptions {
	jumpDir?: string | null;
	onJumpConsumed?: () => void;
	jumpId?: string | null;
	onJumpIdConsumed?: () => void;
	rpc?: { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
}

async function mountPage(world: TestWorld, options: MountOptions = {}): Promise<void> {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	const rpc = options.rpc ?? rpcFor(world);
	await act(async () => {
		root!.render(
			createElement(
				PromptProvider,
				null,
				createElement(ArtifactsPage, {
					rpc: rpc as never,
					cwd: "/repo",
					onBack: () => {},
					jumpDir: options.jumpDir ?? null,
					onJumpConsumed: options.onJumpConsumed,
					jumpId: options.jumpId ?? null,
					onJumpIdConsumed: options.onJumpIdConsumed,
				}),
			),
		);
	});
	await flush();
}

async function click(el: Element | null | undefined): Promise<void> {
	expect(el !== null && el !== undefined).toBe(true);
	await act(async () => {
		(el as HTMLElement).click();
	});
	await flush(4);
}

async function clickSelector(selector: string): Promise<void> {
	await click(document.querySelector(selector));
}

function cardEls(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>(".gui-lib-card")];
}
function cardIds(): string[] {
	return cardEls()
		.map(el => el.dataset.libraryId ?? "")
		.sort();
}
function card(id: string): HTMLElement {
	const el = cardEls().find(node => node.dataset.libraryId === id);
	if (!el) throw new Error(`card not rendered: ${id}`);
	return el;
}
function detail(): HTMLElement | null {
	return document.querySelector<HTMLElement>(".gui-lib-detail");
}
function detailId(): string | null {
	return detail()?.dataset.libraryDetail ?? null;
}
function countOf(category: string): string | null {
	return document.querySelector<HTMLElement>(`[data-library-count="${category}"]`)?.textContent?.trim() ?? null;
}
function noticeText(): string {
	return document.querySelector("[data-library-notice]")?.textContent?.trim() ?? "";
}
function firstCardId(): string | null {
	return document.querySelector<HTMLElement>(".gui-lib-card[aria-current='true']")?.dataset.libraryId ?? null;
}

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
	window.localStorage.clear();
	delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

const ALL_IDS = [
	APP1_ID,
	APP2_ID,
	POSTER_ID,
	LINKED_ARTIFACT_ID,
	BOARD_ID,
	DOC_ID,
	IMAGE_ID,
	SKILL_ID,
	BROKEN_ID,
].sort();

describe("Library page · catalogue, categories and search", () => {
	test("loads library.list with cwd, shows every item + counts, and filters by category", async () => {
		const world = makeWorld();
		await mountPage(world);
		expect(world.calls.filter(call => call.method === "library.list").length).toBe(1);
		expect(world.calls[0]?.method).toBe("library.list");
		expect(world.calls[0]?.params).toEqual({ cwd: "/repo" });
		expect(cardIds()).toEqual(ALL_IDS);
		expect(document.querySelector("[data-library-total]")?.textContent?.trim()).toBe("9");
		expect(countOf("all")).toBe("9");
		expect(countOf("app")).toBe("2");
		expect(countOf("board")).toBe("1");
		expect(countOf("artifact")).toBe("3");
		expect(countOf("doc")).toBe("1");
		expect(countOf("image")).toBe("1");
		expect(countOf("file")).toBe("0");
		expect(countOf("skill")).toBe("1");
		expect(document.querySelector('[data-library-category-button="all"]')?.getAttribute("aria-current")).toBe("page");

		// Newer cards are listed first (updatedAt desc).
		expect(cardEls()[0]?.dataset.libraryId).toBe(APP1_ID);

		await clickSelector('[data-library-category-button="app"]');
		expect(cardIds()).toEqual([APP1_ID, APP2_ID].sort());
		expect(document.querySelector('[data-library-category-button="app"]')?.getAttribute("aria-current")).toBe("page");
		expect(
			document.querySelector('[data-library-category-button="all"]')?.getAttribute("aria-current") === null,
		).toBe(true);
		// Counts stay the server-provided totals under the active category.
		expect(countOf("all")).toBe("9");

		await clickSelector('[data-library-category-button="doc"]');
		expect(cardIds()).toEqual([DOC_ID]);
		await clickSelector('[data-library-category-button="all"]');
		expect(cardIds()).toEqual(ALL_IDS);
		// No card repeats its visible name as a hover title.
		for (const el of cardEls()) {
			expect(el.getAttribute("title") === null).toBe(true);
			expect(el.querySelector(".gui-lib-card-title")?.getAttribute("title") === null).toBe(true);
		}
	});

	test("search sends the debounced query to library.list and offers a no-results state + clear", async () => {
		const world = makeWorld();
		await mountPage(world);
		const input = document.querySelector<HTMLInputElement>(".gui-lib-search input");
		expect(input !== null).toBe(true);
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, "zzzzz");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await flush(30, 10);
		const listCalls = world.calls.filter(call => call.method === "library.list");
		expect(listCalls.at(-1)?.params).toEqual({ cwd: "/repo", query: "zzzzz" });
		expect(cardIds()).toEqual([]);
		expect(document.querySelector("[data-library-no-results]") !== null).toBe(true);

		// Clear from the no-results state.
		const clear = document.querySelector<HTMLElement>(".gui-lib-state .gui-lib-act");
		expect(clear !== null).toBe(true);
		await click(clear);
		await flush(30, 10);
		expect(world.calls.filter(call => call.method === "library.list").at(-1)?.params).toEqual({ cwd: "/repo" });
		expect(cardIds()).toEqual(ALL_IDS);
	});
});

describe("Library page · jumps", () => {
	test("jumpId selects the matching card and opens its viewer, then consumes the jump", async () => {
		const world = makeWorld();
		let consumed = 0;
		await mountPage(world, {
			jumpId: APP1_ID,
			onJumpIdConsumed: () => {
				consumed++;
			},
		});
		await flush();
		expect(consumed).toBeGreaterThanOrEqual(1);
		expect(firstCardId()).toBe(APP1_ID);
		expect(detailId()).toBe(APP1_ID);
		expect(document.querySelector(".gui-lib-detail-title")?.textContent).toBe("Morning Brief");
		expect(document.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 3");
	});

	test("a board: jumpId opens the board destination directly instead of the viewer", async () => {
		const world = makeWorld();
		const listener = (event: Event) => {
			world.boardEvents.push((event as CustomEvent<{ id?: string; title?: string }>).detail);
		};
		window.addEventListener("musepi-open-board", listener);
		let consumed = 0;
		try {
			await mountPage(world, {
				jumpId: BOARD_ID,
				onJumpIdConsumed: () => {
					consumed++;
				},
			});
			await flush();
		} finally {
			window.removeEventListener("musepi-open-board", listener);
		}
		expect(consumed).toBeGreaterThanOrEqual(1);
		expect(world.boardEvents).toEqual([{ id: "b1", title: "Roadmap" }]);
		expect(detailId()).toBeNull();
	});

	test("jumpDir selects the artifact/app whose source dir matches and consumes the jump", async () => {
		const world = makeWorld();
		let consumed = 0;
		await mountPage(world, {
			jumpDir: "poster",
			onJumpConsumed: () => {
				consumed++;
			},
		});
		await flush();
		expect(consumed).toBeGreaterThanOrEqual(1);
		expect(detailId()).toBe(POSTER_ID);
		expect(detail()?.dataset.libraryDetailKind).toBe("artifact");

		// Unmount, then jump to a dir shared by an artifact and an app: the artifact wins.
		await act(async () => root!.unmount());
		root = null;
		host?.remove();
		host = null;
		document.body.innerHTML = "";
		let consumed2 = 0;
		await mountPage(world, {
			jumpDir: "linked",
			onJumpConsumed: () => {
				consumed2++;
			},
		});
		await flush();
		expect(consumed2).toBeGreaterThanOrEqual(1);
		expect(detailId()).toBe(LINKED_ARTIFACT_ID);
	});
});

describe("Library page · app and artifact mutations", () => {
	test("save as app reloads the list, selects the new app and shows a success notice", async () => {
		const world = makeWorld();
		await mountPage(world);
		await click(card(POSTER_ID));
		await flush();
		expect(detailId()).toBe(POSTER_ID);
		expect(document.querySelector(".gui-lib-detail-title")?.textContent).toBe("Launch Poster");

		const listCallsBefore = world.calls.filter(call => call.method === "library.list").length;
		await click(document.querySelector('[data-library-action="save-as-app"]'));
		await flush(8);
		const saveCall = world.calls.find(call => call.method === "library.app.save");
		expect(saveCall?.params).toEqual({
			cwd: "/repo",
			dir: "poster",
			name: "Launch Poster",
			description: "v0.9 countdown",
		});
		expect(world.calls.filter(call => call.method === "library.list").length).toBeGreaterThan(listCallsBefore);
		expect(detailId()).toBe(`app:${NEW_APP}`);
		expect(detail()?.dataset.libraryDetailKind).toBe("app");
		expect(firstCardId()).toBe(`app:${NEW_APP}`);
		expect(document.querySelector("[data-library-total]")?.textContent?.trim()).toBe("10");
		expect(noticeText()).toContain("Saved as Version 1");
		expect(document.querySelector("[data-library-notice]")?.getAttribute("role")).toBe("status");
	});

	test("idempotent save reports the updated version and still opens the app", async () => {
		const world = makeWorld({ createdFalse: true });
		await mountPage(world);
		await click(card(POSTER_ID));
		await flush();
		await click(document.querySelector('[data-library-action="save-as-app"]'));
		await flush(8);
		expect(noticeText()).toContain("Updated to Version 3");
		expect(detailId()).toBe("app:la_savedexisting0000");
	});

	test("linked artifact exposes open-app and update-version, which calls library.app.update and refreshes", async () => {
		const world = makeWorld();
		await mountPage(world);
		await click(card(LINKED_ARTIFACT_ID));
		await flush();
		expect(document.querySelector("[data-library-linked-app]")?.textContent ?? "").toContain(
			"Saved as app · Version 3",
		);
		expect(document.querySelector('[data-library-action="save-as-app"]') === null).toBe(true);
		await click(document.querySelector('[data-library-action="update-linked-app"]'));
		await flush(6);
		expect(world.calls.find(call => call.method === "library.app.update")?.params).toEqual({ id: APP2 });
		expect(document.querySelector("[data-library-linked-app]")?.textContent ?? "").toContain(
			"Saved as app · Version 4",
		);
		expect(noticeText()).toContain("Updated to Version 4");
		await click(document.querySelector('[data-library-action="open-linked-app"]'));
		await flush(6);
		expect(detailId()).toBe(APP2_ID);
		expect(document.querySelector(".gui-lib-detail-title")?.textContent).toBe("Linked App");
	});

	test("pinning an older revision calls setPinnedRev, rereads that revision and reloads the list", async () => {
		const world = makeWorld();
		await mountPage(world);
		await click(card(APP1_ID));
		await flush();
		const versionBtn = document.querySelector<HTMLButtonElement>("[data-library-version-button]")!;
		expect(versionBtn.textContent).toContain("Latest · version 3");
		const listCallsBefore = world.calls.filter(call => call.method === "library.list").length;
		await click(versionBtn);
		await click(document.querySelector('[data-library-version="1"]'));
		await flush(8);
		expect(world.calls.find(call => call.method === "library.app.setPinnedRev")?.params).toEqual({
			id: APP1,
			rev: 1,
		});
		expect(world.calls.filter(call => call.method === "library.list").length).toBeGreaterThan(listCallsBefore);
		const btn = document.querySelector<HTMLButtonElement>("[data-library-version-button]")!;
		expect(btn.dataset.libraryPinned).toBe("true");
		expect(btn.textContent).toContain("Pinned · version 2");
		expect(document.querySelector("iframe.gui-app-doc-frame")?.getAttribute("srcdoc")).toContain("rev 2");
	});

	test("rename and delete run through the shared prompt/confirm dialogs", async () => {
		const world = makeWorld();
		await mountPage(world);
		await click(card(APP1_ID));
		await flush();
		await click(document.querySelector('[data-library-action="more"]'));
		await click(document.querySelector('[data-library-action="rename"]'));
		await flush(4);
		const input = document.querySelector<HTMLInputElement>(".gui-dialog--prompt input");
		expect(input !== null).toBe(true);
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, "Morning Digest");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await flush(2);
		await click(document.querySelector(".gui-dialog--prompt .gui-btn-primary"));
		await flush(26, 10);
		expect(world.calls.find(call => call.method === "library.app.rename")?.params).toEqual({
			id: APP1,
			name: "Morning Digest",
		});
		expect(document.querySelector(".gui-lib-detail-title")?.textContent).toBe("Morning Digest");
		expect(card(APP1_ID).querySelector(".gui-lib-card-title")?.textContent).toBe("Morning Digest");

		await click(document.querySelector('[data-library-action="more"]'));
		await click(document.querySelector('[data-library-action="delete"]'));
		await flush(4);
		const confirmDialog = document.querySelector(".gui-dialog--confirm");
		expect(confirmDialog !== null).toBe(true);
		expect(confirmDialog?.textContent ?? "").toContain("Morning Digest");
		await click(confirmDialog?.querySelector(".gui-btn-primary"));
		await flush(28, 10);
		expect(world.calls.find(call => call.method === "library.app.remove")?.params).toEqual({ id: APP1 });
		expect(detailId()).toBeNull();
		expect(world.items.some(item => item.id === APP1_ID)).toBe(false);
		expect(cardIds().includes(APP1_ID)).toBe(false);
	});
});

describe("Library page · bridge, media and states", () => {
	test("install and add-to-desktop drive the bridge and paint badges on the card and viewer", async () => {
		const world = makeWorld();
		installBridge(world);
		await mountPage(world);
		const appCardBadges = () =>
			[...card(APP1_ID).querySelectorAll(".gui-lib-pill")].map(el => el.textContent?.trim() ?? "");
		expect(appCardBadges()).toEqual(["v3"]);

		await click(card(APP1_ID));
		await flush(6);
		expect(document.querySelector('[data-library-action="install"]') !== null).toBe(true);
		await click(document.querySelector('[data-library-action="install"]'));
		await flush(6);
		expect(world.bridge?.calls).toContain(`install:${APP1}`);
		expect(document.querySelector('[data-library-action="uninstall"]') !== null).toBe(true);
		expect(appCardBadges()).toContain("Installed");

		await click(document.querySelector('[data-library-action="add-desktop"]'));
		await flush(6);
		expect(world.bridge?.calls).toContain(`addToDesktop:${APP1}`);
		expect(document.querySelector('[data-library-action="remove-desktop"]') !== null).toBe(true);
		expect(appCardBadges()).toContain("Desktop");

		await click(document.querySelector('[data-library-action="remove-desktop"]'));
		await flush(6);
		expect(world.bridge?.calls).toContain(`removeFromDesktop:${APP1}`);
		expect(world.bridge?.installed.has(APP1)).toBe(true);
		expect(document.querySelector('[data-library-action="add-desktop"]') !== null).toBe(true);
		expect(appCardBadges()).not.toContain("Desktop");
	});

	test("file viewers render markdown, image data URL; invalid artifacts list errors and block save", async () => {
		const world = makeWorld();
		await mountPage(world);
		await click(card(DOC_ID));
		await flush(6);
		expect(document.querySelector(".gui-lib-markdown h1")?.textContent).toBe("Notes");
		await click(card(IMAGE_ID));
		await flush(6);
		const img = document.querySelector<HTMLImageElement>("img.gui-lib-media-img");
		expect(img?.getAttribute("src")).toBe("data:image/png;base64,AAAA");

		await click(card(BROKEN_ID));
		await flush(6);
		expect(document.querySelector(".gui-lib-errors") !== null).toBe(true);
		expect(document.querySelectorAll(".gui-lib-errors-list li").length).toBeGreaterThanOrEqual(1);
		const save = document.querySelector<HTMLButtonElement>('[data-library-action="save-as-app"]');
		expect(save?.disabled).toBe(true);
	});

	test("empty catalogue, load error with retry, and board open dispatch", async () => {
		const emptyWorld = makeWorld({ items: [] });
		await mountPage(emptyWorld);
		expect(document.querySelector("[data-library-empty]") !== null).toBe(true);
		expect(document.querySelector("[data-library-total]")?.textContent?.trim()).toBe("0");

		await act(async () => root!.unmount());
		root = null;
		host?.remove();
		host = null;
		document.body.innerHTML = "";

		const failing = makeWorld({ failOnce: true });
		await mountPage(failing);
		expect(document.querySelector(".gui-lib-state-error")?.textContent ?? "").toContain("daemon offline");
		await click(document.querySelector(".gui-lib-state .gui-lib-act"));
		await flush(6);
		expect(cardIds()).toEqual(ALL_IDS);
		expect(document.querySelector(".gui-lib-state-error") === null).toBe(true);

		// Board viewer → open board dispatches the host event with the board id and title.
		const boardWorld = makeWorld();
		const listener = (event: Event) => {
			boardWorld.boardEvents.push((event as CustomEvent<{ id?: string; title?: string }>).detail);
		};
		window.addEventListener("musepi-open-board", listener);
		try {
			await click(card(BOARD_ID));
			await flush(3);
			expect(document.querySelector(".gui-lib-stat-value")?.textContent).toBe("6");
			await click(document.querySelector('[data-library-action="open-board"]'));
		} finally {
			window.removeEventListener("musepi-open-board", listener);
		}
		expect(boardWorld.boardEvents).toEqual([{ id: "b1", title: "Roadmap" }]);
	});
});
