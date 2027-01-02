import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import {
	archiveSession,
	clearArchivedSessions,
	getLocaleSnapshot,
	readArchivedSessions,
	setLocale,
	t,
} from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { cleanupCandidates } from "../src/lib/session-cleanup";
import { apply } from "../src/plugins/session-manager/index";
import SessionManagerPage from "../src/plugins/session-manager/page";
import type { SessionListRow, SessionMessage } from "../src/plugins/session-manager/types";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";

type RpcRequest = (method: string, params?: unknown) => Promise<unknown>;

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

setLocale("zh-CN");

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	clearArchivedSessions();
	localStorage.removeItem("musepi-gui-autoclean");
	localStorage.removeItem("musepi-gui-autoclean-days");
	localStorage.removeItem("musepi-gui-autoclean-action");
	localStorage.removeItem("musepi-gui-autotitle");
	localStorage.removeItem("musepi-gui-confirm-delete");
});

afterAll(() => setLocale(previousLocale));

interface Served {
	sessions: SessionListRow[];
	prompts?: Record<string, string>;
	matches?: SessionMessage[];
	transcripts?: Record<string, SessionMessage[]>;
	seedResults?: Record<string, { seeded: boolean; afterMessages?: SessionMessage[] }>;
	failDelete?: Set<string>;
	failList?: boolean;
}

interface FakeRpc {
	request: RpcRequest;
	calls: Array<{ method: string; params?: unknown }>;
}

function serve(options: Served): FakeRpc {
	const calls: Array<{ method: string; params?: unknown }> = [];
	const seeded = new Set<string>();
	let listAttempts = 0;
	const request: RpcRequest = async (method, params) => {
		calls.push({ method, params });
		if (method === "session.list") {
			listAttempts += 1;
			if (options.failList === true && listAttempts === 1) throw new Error("daemon unavailable");
			return options.sessions;
		}
		if (method === "session.lastPrompts") {
			return options.prompts ?? {};
		}
		if (method === "session.search") {
			const query = (params as { query?: string }).query ?? "";
			return {
				matches: (options.matches ?? []).filter(
					match => match.content.toLowerCase().includes(query.toLowerCase()) || query === "",
				),
				sessions: [],
			};
		}
		if (method === "session.searchSeed") {
			const sessionId = (params as { sessionId?: string }).sessionId ?? "";
			const plan = options.seedResults?.[sessionId];
			if (plan?.seeded) {
				seeded.add(sessionId);
				return { seeded: true };
			}
			return { seeded: false };
		}
		if (method === "history.messages") {
			const sessionId = (params as { sessionId?: string }).sessionId ?? "";
			if (seeded.has(sessionId) && options.seedResults?.[sessionId]?.afterMessages) {
				return options.seedResults[sessionId]!.afterMessages!;
			}
			return options.transcripts?.[sessionId] ?? [];
		}
		if (method === "session.delete") {
			const sessionId = (params as { sessionId?: string }).sessionId ?? "";
			if (options.failDelete?.has(sessionId) === true) throw new Error("session is streaming");
			return { ok: true };
		}
		if (method === "session.close") return { ok: true };
		if (method === "session.compress")
			return { result: { compressedSessions: 0, compressedArtifacts: 0 }, errors: [] };
		if (method === "storage.usage") {
			return {
				agentDir: "D:/tmp/agent",
				scannedAt: Date.now(),
				totalBytes: 3 * 1024 * 1024,
				sessions: { bytes: 1024 * 1024, files: 5, compressedFiles: 2, plainFiles: 3 },
				artifacts: { bytes: 512 * 1024, files: 3, spillFiles: 1, compressedFiles: 1 },
				blobs: { bytes: 1024 * 1024, files: 4 },
				databases: { bytes: 256 * 1024, files: 2, walBytes: 0 },
				archives: { bytes: 128 * 1024, files: 1 },
				logsAndReports: { bytes: 128 * 1024, files: 2 },
				lastAutoGcAt: null,
			};
		}
		if (method === "storage.gc") {
			return {
				result: {
					compress: { compressedSessions: 1, compressedArtifacts: 1, savedBytes: 512 * 1024 },
					spills: { deleted: 1, bytes: 128 * 1024 },
					blobs: { deleted: 0, bytes: 0 },
					wal: { databases: [] },
				},
				errors: [],
				usage: {
					agentDir: "D:/tmp/agent",
					scannedAt: Date.now(),
					totalBytes: 2 * 1024 * 1024,
					sessions: { bytes: 512 * 1024, files: 5, compressedFiles: 3, plainFiles: 2 },
					artifacts: { bytes: 256 * 1024, files: 2, spillFiles: 0, compressedFiles: 1 },
					blobs: { bytes: 1024 * 1024, files: 4 },
					databases: { bytes: 128 * 1024, files: 2, walBytes: 0 },
					archives: { bytes: 64 * 1024, files: 1 },
					logsAndReports: { bytes: 64 * 1024, files: 2 },
					lastAutoGcAt: Date.now(),
				},
			};
		}
		throw new Error(`unexpected RPC: ${method}`);
	};
	return { request, calls };
}

async function mount(
	rpc: FakeRpc,
	sessionId: string | null = null,
	onOpenSession?: (id: string) => void,
): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<SessionManagerPage rpc={rpc as never} sessionId={sessionId} onOpenSession={onOpenSession} />
			</PromptProvider>,
		),
	);
	await act(async () => Bun.sleep(40));
	return container;
}

function rowEls(container: HTMLElement): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>("[data-session-row]")];
}

function rowCount(container: HTMLElement): number {
	return rowEls(container).length;
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
	const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!button) throw new Error(`button "${text}" did not render`);
	return button;
}

function laneButton(container: HTMLElement, label: string): HTMLButtonElement {
	const group = container.querySelector<HTMLElement>(`[aria-label="${t("settings.sessionManager.laneLabel")}"]`);
	if (!group) throw new Error("lane segmented control did not render");
	const button = [...group.querySelectorAll<HTMLButtonElement>("button")].find(candidate =>
		candidate.textContent?.includes(label),
	);
	if (!button) throw new Error(`lane button "${label}" did not render`);
	return button;
}

async function clickButton(button: HTMLButtonElement): Promise<void> {
	await act(async () => button.click());
}

async function chooseGuiSelect(container: HTMLElement, ariaLabel: string, optionLabel: string): Promise<void> {
	const trigger = container.querySelector<HTMLButtonElement>(`button.gui-select-trigger[aria-label="${ariaLabel}"]`);
	if (!trigger) throw new Error(`GuiSelect trigger "${ariaLabel}" did not render`);
	await clickButton(trigger);
	const listbox = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${ariaLabel}"]`);
	if (!listbox) throw new Error(`GuiSelect listbox "${ariaLabel}" did not open`);
	const opt = [...listbox.querySelectorAll<HTMLButtonElement>(`[role="option"]`)].find(
		candidate => candidate.textContent?.trim() === optionLabel,
	);
	if (!opt) throw new Error(`GuiSelect option "${optionLabel}" not found in "${ariaLabel}"`);
	await clickButton(opt);
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	const props = propsKey
		? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
		: undefined;
	if (!props?.onChange) throw new Error("input has no React onChange handler");
	await act(async () => {
		input.value = value;
		props.onChange?.({ target: input, currentTarget: input });
	});
}

function searchInput(container: HTMLElement): HTMLInputElement {
	const input = container.querySelector<HTMLInputElement>(
		`input[aria-label="${t("settings.sessionManager.searchPlaceholder")}"]`,
	);
	if (!input) throw new Error("search input did not render");
	return input;
}

function sessionNameButton(container: HTMLElement, title: string): HTMLButtonElement {
	const button = container.querySelector<HTMLButtonElement>(
		`button[title="${t("settings.sessionManager.expandRow", { title })}"]`,
	);
	if (!button) throw new Error(`session row "${title}" did not render`);
	return button;
}

async function confirmDialog(): Promise<void> {
	await act(async () => Bun.sleep(90));
	const confirmButton = document.querySelector<HTMLButtonElement>(".gui-dialog .gui-btn-primary");
	if (!confirmButton) throw new Error("confirm dialog did not open");
	await act(async () => confirmButton.click());
	await act(async () => Bun.sleep(220));
	await act(async () => Bun.sleep(20));
}

function session(id: string, overrides: Partial<SessionListRow> = {}): SessionListRow {
	return {
		id,
		title: `Session ${id}`,
		cwd: "D:/work/alpha",
		timestamp: "2026-10-01T08:00:00.000Z",
		updatedAt: "2026-10-20T08:00:00.000Z",
		messageCount: 4,
		...overrides,
	};
}

function message(
	sessionId: string,
	seq: number,
	role: string,
	content: string,
	timestamp = Date.UTC(2026, 9, 20, 8, 0, seq),
): SessionMessage {
	return { sessionId, seq, role, model: null, content, timestamp };
}

describe("session-manager Cordis plugin", () => {
	it("registers the settings.section entry with id sessions as 会话", () => {
		const registrations: unknown[] = [];
		apply({
			setLabel() {},
			slots: {
				register(component) {
					registrations.push(component);
				},
			},
		});
		expect(registrations).toEqual([
			{
				slot: "settings.section",
				id: "sessions",
				moduleUrl: "./page.tsx",
				label: "会话",
				availability: "always",
			},
		]);
		const items = navGroups([{ id: "sessions", label: "会话" }]).flatMap(group => group.items);
		expect(items.some(item => item.id === "ext:sessions")).toBe(false);
		expect(items.find(item => item.id === "session-memory")?.label).toBe(t("settings.sessionMemory"));
		expect(items.some(item => item.id === "history")).toBe(false);
	});

	it("separates workbench and bot sessions and hides raw bot-* folder ids", async () => {
		const container = await mount(
			serve({
				sessions: [
					session("w1", { title: "Fix parser", cwd: "D:/work/MusePi" }),
					session("b1", {
						title: "Musepi小紫",
						cwd: "D:/musepi/bot-01a2be0e-4f99-90ab",
						kind: "bot",
						owner: { kind: "bot", id: "bot-01a2be0e" },
						agentRole: { id: "bot", name: "Musepi小紫", ownerId: "bot-01a2be0e" },
					}),
				],
			}),
		);
		// Default lane is Workbench: Bot session stays out until switched.
		expect(rowCount(container)).toBe(1);
		expect(container.textContent).toContain("Fix parser");
		expect(container.querySelector('[data-session-row="b1"]') === null).toBe(true);
		expect(container.textContent).not.toContain("bot-01a2be0e-4f99");

		await clickButton(laneButton(container, t("settings.sessionManager.laneBot")));
		expect(rowCount(container)).toBe(1);
		expect(container.textContent).toContain("Musepi小紫");
		expect(container.textContent).toContain(t("settings.sessionManager.botSessionNote"));
		expect(container.textContent).not.toContain("bot-01a2be0e-4f99");
	});

	it("renders project basenames, disambiguates duplicates, and paginates", async () => {
		const sessions: SessionListRow[] = [];
		for (let index = 0; index < 23; index++) {
			sessions.push(
				session(`a${index}`, {
					cwd: "D:/work/demo",
					updatedAt: `2026-10-${String(20 - (index % 10)).padStart(2, "0")}T08:00:00.000Z`,
				}),
			);
		}
		sessions.push(session("b1", { cwd: "D:/other/demo" }));
		sessions.push(session("c1", { cwd: "D:/solo/project" }));
		const container = await mount(serve({ sessions }));

		expect(rowCount(container)).toBe(20);
		expect(container.textContent).toContain(t("settings.sessionManager.totalCount", { count: 25 }));
		expect(container.textContent).toContain("work/demo");
		expect(container.textContent).toContain("other/demo");
		expect(container.textContent).toContain("project");

		await clickButton(buttonByText(container, t("settings.sessionManager.nextPage")));
		expect(rowCount(container)).toBe(5);
		expect(container.textContent).toContain(t("settings.sessionManager.pageInfo", { page: 2, pages: 2 }));
	});

	it("filters by status and last activity through GuiSelect", async () => {
		const day = 86_400_000;
		const now = Date.now();
		const sessions = [
			session("running", { working: true, updatedAt: new Date(now - day).toISOString() }),
			session("done", { updatedAt: new Date(now - 2 * day).toISOString() }),
			session("old", { updatedAt: new Date(now - 300 * day).toISOString() }),
		];
		const container = await mount(serve({ sessions }));
		expect(rowCount(container)).toBe(3);
		expect(container.querySelectorAll("select")).toHaveLength(0);

		await chooseGuiSelect(container, t("settings.sessionManager.status"), t("settings.inProgress"));
		expect(rowCount(container)).toBe(1);
		expect(container.textContent).toContain("Session running");
		expect(container.textContent).not.toContain("Session done");

		await chooseGuiSelect(container, t("settings.sessionManager.status"), t("settings.sessionManager.allStatuses"));
		await chooseGuiSelect(
			container,
			t("settings.sessionManager.updatedWithin"),
			t("settings.sessionManager.last30Days"),
		);
		expect(rowCount(container)).toBe(2);
		expect(container.textContent).not.toContain("Session old");

		await clickButton(buttonByText(container, t("settings.sessionManager.reset")));
		expect(rowCount(container)).toBe(3);
	});

	it("sorts by message count via GuiSelect", async () => {
		const container = await mount(
			serve({
				sessions: [
					session("few", { title: "Few msgs", messageCount: 2, updatedAt: "2026-11-05T08:00:00.000Z" }),
					session("many", { title: "Many msgs", messageCount: 99, updatedAt: "2026-10-01T08:00:00.000Z" }),
				],
			}),
		);
		expect(rowEls(container)[0]?.dataset.sessionRow).toBe("few");
		await chooseGuiSelect(
			container,
			t("settings.sessionManager.sortLabel"),
			t("settings.sessionManager.sortMessages"),
		);
		expect(rowEls(container)[0]?.dataset.sessionRow).toBe("many");
	});

	it("searches titles and projects live and shows cross-lane match hints", async () => {
		const container = await mount(
			serve({
				sessions: [
					session("alpha", { title: "Fix parser" }),
					session("beta", { title: "Write docs", cwd: "D:/work/beta" }),
					session("b1", {
						title: "Docs Helper",
						kind: "bot",
						owner: { kind: "bot", id: "bot-docs" },
						agentRole: { id: "bot", name: "Docs Helper", ownerId: "bot-docs" },
					}),
				],
			}),
		);
		await typeInto(searchInput(container), "docs");
		expect(rowCount(container)).toBe(1);
		expect(container.textContent).toContain("Write docs");
		expect(container.textContent).toContain(t("settings.sessionManager.crossLaneHint", { count: 1 }));

		await typeInto(searchInput(container), "missing");
		expect(rowCount(container)).toBe(0);
		expect(container.textContent).toContain(t("settings.sessionManager.emptyFiltered"));
		await clickButton(buttonByText(container, t("settings.sessionManager.reset")));
		expect(rowCount(container)).toBe(2);
	});

	it("shows the transcript verdict instead of a blanket 已完成", async () => {
		const container = await mount(
			serve({ sessions: [session("cut", { status: "interrupted" }), session("fine", { status: "complete" })] }),
		);
		const rows = rowEls(container).map(el => el.textContent ?? "");
		expect(rows.some(cell => cell.includes(t("session status interrupted")))).toBe(true);
		expect(rows.some(cell => cell.includes(t("session status complete")))).toBe(true);
	});

	it("reads one page of last prompts with one batched RPC and hides empty prompt lines", async () => {
		const rpc = serve({
			sessions: [session("s1"), session("s2")],
			prompts: {
				s1: "fix   the parser",
				s2: JSON.stringify([{ type: "text", text: "write docs" }]),
			},
		});
		const container = await mount(rpc);
		expect(container.textContent).toContain("fix the parser");
		expect(container.textContent).toContain("write docs");
		const batched = rpc.calls.filter(call => call.method === "session.lastPrompts");
		expect(batched).toHaveLength(1);
		expect(batched[0]?.params).toEqual({ sessionIds: ["s1", "s2"] });
		expect(rpc.calls.some(call => call.method === "session.search")).toBe(false);
	});

	it("finds sessions by message content and expands only the hits", async () => {
		const rpc = serve({
			sessions: [session("alpha", { title: "Fix parser" }), session("beta", { title: "Write docs" })],
			matches: [message("beta", 7, "user", "the login flow is broken")],
			transcripts: {
				beta: [message("beta", 1, "user", "start here"), message("beta", 7, "user", "the login flow is broken")],
			},
		});
		const container = await mount(rpc);
		await typeInto(searchInput(container), "login");
		await act(async () => Bun.sleep(400));

		expect(rowCount(container)).toBe(1);
		expect(container.textContent).toContain("Write docs");
		expect(container.textContent).toContain(t("settings.sessionManager.messageHits", { count: 1 }));

		await clickButton(sessionNameButton(container, "Write docs"));
		await act(async () => Bun.sleep(20));
		expect(container.textContent).toContain("the login flow is broken");
		expect(rpc.calls.some(call => call.method === "history.messages")).toBe(false);

		await clickButton(buttonByText(container, t("settings.sessionManager.allMessages")));
		await act(async () => Bun.sleep(20));
		expect(rpc.calls.find(call => call.method === "history.messages")?.params).toEqual({
			sessionId: "beta",
			limit: 200,
			tail: true,
		});
		expect(container.textContent).toContain("start here");
	});

	it("recovers unmaterialized transcripts once via session.searchSeed", async () => {
		const rpc = serve({
			sessions: [session("cli1", { title: "CLI session", messageCount: 2 })],
			seedResults: {
				cli1: { seeded: true, afterMessages: [message("cli1", 1, "user", "seeded message body")] },
			},
		});
		const container = await mount(rpc);
		await clickButton(sessionNameButton(container, "CLI session"));
		await act(async () => Bun.sleep(40));
		expect(rpc.calls.filter(call => call.method === "session.searchSeed")).toEqual([
			{ method: "session.searchSeed", params: { sessionId: "cli1" } },
		]);
		expect(container.textContent).toContain("seeded message body");
	});

	it("expands a row into its transcript, copies session id, and opens the session", async () => {
		let opened: string | null = null;
		const rpc = serve({
			sessions: [session("s1-full-id", { title: "Fix parser" })],
			transcripts: {
				"s1-full-id": [
					message("s1-full-id", 1, "user", "hello there"),
					message("s1-full-id", 2, "assistant", "on it"),
				],
			},
		});
		const container = await mount(rpc, null, id => {
			opened = id;
		});
		await clickButton(sessionNameButton(container, "Fix parser"));
		await act(async () => Bun.sleep(20));

		expect(rpc.calls.find(call => call.method === "history.messages")?.params).toEqual({
			sessionId: "s1-full-id",
			limit: 200,
			tail: true,
		});
		expect(container.textContent).toContain("hello there");
		expect(container.textContent).toContain("on it");

		const copyBtn = container.querySelector<HTMLButtonElement>(
			`button[aria-label="${t("settings.sessionManager.copyId")}"]`,
		);
		if (!copyBtn) throw new Error("copy id button did not render");
		await clickButton(copyBtn);
		expect(container.querySelector(`button[aria-label="${t("settings.sessionManager.copiedId")}"]`) === null).toBe(
			false,
		);

		await clickButton(buttonByText(container, t("settings.sessionManager.openSession")));
		expect(opened as string | null).toBe("s1-full-id");

		await clickButton(sessionNameButton(container, "Fix parser"));
		expect(container.textContent).not.toContain("hello there");
	});

	it("archives selected sessions only after the bulk confirmation", async () => {
		const sessions = [session("s1"), session("s2"), session("s3")];
		const container = await mount(serve({ sessions }));
		const checkboxes = [
			...container.querySelectorAll<HTMLButtonElement>('[data-session-row] button[role="checkbox"]'),
		];
		await clickButton(checkboxes[0]!);
		await clickButton(checkboxes[1]!);
		expect(container.textContent).toContain(t("settings.sessionManager.selectedCount", { count: 2 }));

		await clickButton(buttonByText(container, t("settings.sessionManager.bulkArchive")));
		expect(readArchivedSessions()).toHaveLength(0);
		await confirmDialog();

		expect(
			readArchivedSessions()
				.map(entry => entry.sessionId)
				.sort(),
		).toEqual(["s1", "s2"]);
		const statusCells = rowEls(container).map(row => row.textContent ?? "");
		expect(statusCells.filter(cell => cell.includes(t("settings.archived"))).length).toBe(2);
	});

	it("restores archived sessions and keeps them out of the 进行中 filter", async () => {
		archiveSession("s1", "D:/work/alpha");
		const container = await mount(serve({ sessions: [session("s1"), session("s2", { working: true })] }));
		const archivedRow = rowEls(container).find(row => (row.textContent ?? "").includes(t("settings.archived")));
		expect(archivedRow === undefined).toBe(false);
		const restore = archivedRow?.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.unarchive")}"]`);
		if (!restore) throw new Error("restore button did not render");
		await clickButton(restore);
		expect(readArchivedSessions()).toHaveLength(0);
		const refreshed = rowEls(container).map(row => row.textContent ?? "");
		expect(refreshed.filter(cell => cell.includes(t("settings.archived"))).length).toBe(0);
	});

	it("deletes after confirmation and refuses the open session", async () => {
		const rpc = serve({ sessions: [session("open"), session("other")] });
		const container = await mount(rpc, "open");
		const openRow = container.querySelector<HTMLElement>('[data-session-row="open"]');
		const otherRow = container.querySelector<HTMLElement>('[data-session-row="other"]');
		const openDelete = openRow?.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.delete")}"]`);
		expect(openDelete?.disabled).toBe(true);

		const otherDelete = otherRow?.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.delete")}"]`);
		if (!otherDelete) throw new Error("delete button did not render");
		await clickButton(otherDelete);
		expect(rpc.calls.some(call => call.method === "session.delete")).toBe(false);
		await confirmDialog();

		expect(rpc.calls.filter(call => call.method === "session.delete")).toEqual([
			{ method: "session.delete", params: { sessionId: "other" } },
		]);
		expect(container.textContent).not.toContain("Session other");
		expect(container.textContent).toContain("Session open");
	});

	it("surfaces a failed session.list and retries in place", async () => {
		const rpc = serve({ sessions: [session("s1")], failList: true });
		const container = await mount(rpc);
		expect(container.querySelector("[role=alert]")?.textContent).toContain("daemon unavailable");
		await clickButton(buttonByText(container, t("settings.sessionManager.retry")));
		await act(async () => Bun.sleep(20));
		expect(container.querySelector("[role=alert]") === null).toBe(true);
		expect(container.textContent).toContain("Session s1");
	});

	it("shows storage usage breakdown and triggers storage.gc on optimize", async () => {
		const rpc = serve({ sessions: [session("s1")] });
		const container = await mount(rpc);
		expect(container.textContent).toContain(t("general.storageSection"));
		expect(container.textContent).toContain("3.0 MiB");
		expect(container.textContent).toContain(t("general.storageCompressedHint", { count: "2" }));

		await clickButton(buttonByText(container, t("general.storageOptimize")));
		await act(async () => Bun.sleep(40));
		expect(rpc.calls.some(call => call.method === "storage.gc")).toBe(true);
		expect(container.textContent).toContain("2.0 MiB");
	});

	it("excludes bots, groups, and auxiliary sessions from cleanupCandidates and respects updatedAt", async () => {
		const old = "2020-01-01T00:00:00.000Z";
		const recent = new Date(Date.now() - 86_400_000).toISOString();
		const fakeRpc = {
			request: async () => [
				{ id: "k1", timestamp: recent },
				{ id: "k2", timestamp: recent },
				{ id: "k3", timestamp: recent },
				{ id: "k4", timestamp: recent },
				{ id: "k5", timestamp: recent },
				{ id: "stale-proj", timestamp: old, updatedAt: old },
				{ id: "active-old-created", timestamp: old, updatedAt: recent },
				{ id: "bot-old", timestamp: old, updatedAt: old, kind: "bot" },
				{ id: "group-old", timestamp: old, updatedAt: old, owner: { kind: "group" } },
				{ id: "sub-old", timestamp: old, updatedAt: old, subagent: true },
				{ id: "adv-old", timestamp: old, updatedAt: old, advisor: true },
			],
		};
		const candidates = await cleanupCandidates(fakeRpc as never, 30, null);
		expect(candidates.map(c => c.id)).toEqual(["stale-proj"]);
	});
});
