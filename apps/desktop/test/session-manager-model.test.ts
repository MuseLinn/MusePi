import { describe, expect, it } from "bun:test";
import {
	BOT_ALL,
	botOptions,
	buildSessionViews,
	clampPage,
	filterViews,
	laneCounts,
	laneOfRow,
	matchesSessionText,
	pageSlice,
	pageTotal,
	PROJECT_ALL,
	PROJECT_NONE,
	projectOptions,
	type SessionFilters,
	shortModelLabel,
	sortViews,
	toggleAll,
} from "../src/plugins/session-manager/model";
import type { SessionListRow } from "../src/plugins/session-manager/types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-05T12:00:00.000Z");

function row(id: string, overrides: Partial<SessionListRow> = {}): SessionListRow {
	return {
		id,
		title: `Session ${id}`,
		cwd: "D:/work/alpha",
		timestamp: "2026-10-01T08:00:00.000Z",
		updatedAt: "2026-11-04T08:00:00.000Z",
		messageCount: 3,
		...overrides,
	};
}

function defaults(overrides: Partial<SessionFilters> = {}): SessionFilters {
	return { lane: "all", project: PROJECT_ALL, bot: BOT_ALL, status: "all", days: 0, query: "", ...overrides };
}

describe("session-manager view model", () => {
	it("classifies workbench, bot, and group lanes with legacy folder fallback", () => {
		expect(laneOfRow(row("p1"))).toBe("project");
		expect(laneOfRow(row("b1", { kind: "bot" }))).toBe("bot");
		expect(laneOfRow(row("b2", { owner: { kind: "bot", id: "bot-a" } }))).toBe("bot");
		expect(laneOfRow(row("b3", { agentRole: { id: "bot", name: "Musepi小紫" } }))).toBe("bot");
		expect(laneOfRow(row("g1", { kind: "group" }))).toBe("group");
		expect(laneOfRow(row("g2", { owner: { kind: "group", id: "room-1" } }))).toBe("group");
		expect(laneOfRow(row("g3", { agentRole: { id: "group", name: "Design Room", dm: true } }))).toBe("group");
		// Legacy rows without explicit lane metadata fall back to synthetic folder basenames.
		expect(laneOfRow(row("legacy-bot", { cwd: "D:\\musepi\\bot-01a2be0e-aaaa" }))).toBe("bot");
		expect(laneOfRow(row("legacy-group", { cwd: "/tmp/group-abcdef123456" }))).toBe("group");
		// Explicit workbench markers beat synthetic folder names.
		expect(laneOfRow(row("explicit-proj", { kind: "coding", cwd: "/tmp/bot-01a2be0e-aaaa" }))).toBe("project");
	});

	it("keeps the archive status above live activity and drops auxiliary rows", () => {
		const archivedAt = new Map([["archived", NOW - DAY]]);
		const views = buildSessionViews(
			[
				row("archived", { working: true }),
				row("running", { working: true }),
				row("done", { status: "interrupted" }),
				row("sub", { subagent: true }),
				row("adv", { advisor: true }),
			],
			archivedAt,
			new Map([
				["D:/work/alpha", "alpha"],
				["D:/work/beta", "beta"],
			]),
		);
		expect(views.map(view => view.id)).toEqual(["archived", "running", "done"]);
		const byId = new Map(views.map(view => [view.id, view]));
		expect(byId.get("archived")?.status).toBe("archived");
		expect(byId.get("archived")?.completedAt).toBe(new Date(NOW - DAY).toISOString());
		expect(byId.get("running")?.status).toBe("running");
		expect(byId.get("running")?.completedAt === null).toBe(true);
		expect(byId.get("running")?.outcome === null).toBe(true);
		expect(byId.get("done")?.outcome).toBe("interrupted");
		expect(byId.get("archived")?.outcome === null).toBe(true);
		expect(byId.get("done")?.completedAt).toBe("2026-11-04T08:00:00.000Z");
		expect(byId.get("done")?.project).toBe("alpha");
		expect(byId.get("done")?.cwd).toBe("D:/work/alpha");
	});

	it("keeps bot and group folders out of project options and aggregates lane/bot counts", () => {
		const views = buildSessionViews(
			[
				row("a", { cwd: "D:/one/demo" }),
				row("b", { cwd: "D:/two/demo" }),
				row("c", { cwd: undefined }),
				row("bot1", {
					title: "Musepi小紫",
					cwd: "D:/data/bot-01a2be0e-9999",
					kind: "bot",
					owner: { kind: "bot", id: "bot-01a2be0e" },
					agentRole: { id: "bot", name: "Musepi小紫", ownerId: "bot-01a2be0e" },
				}),
				row("bot2", {
					title: "Coder Bot",
					cwd: "D:/data/bot-02b3cf1f-8888",
					kind: "bot",
					owner: { kind: "bot", id: "bot-02b3cf1f" },
					agentRole: { id: "bot", name: "Coder Bot", ownerId: "bot-02b3cf1f" },
				}),
				row("room1", {
					title: "Design Room",
					cwd: "D:/data/group-aabbccdd-7777",
					kind: "group",
					agentRole: { id: "group", name: "Design Room", dm: true },
				}),
			],
			new Map(),
			new Map([
				["D:/one/demo", "one/demo"],
				["D:/two/demo", "two/demo"],
			]),
		);
		expect(views.find(view => view.id === "bot1")?.project).toBe("");
		expect(views.find(view => view.id === "bot1")?.ownerName).toBe("Musepi小紫");
		expect(views.find(view => view.id === "room1")?.project).toBe("");
		expect(views.find(view => view.id === "room1")?.isDm).toBe(true);
		expect(projectOptions(views).map(option => option.value)).toEqual(["D:/one/demo", "D:/two/demo", PROJECT_NONE]);
		expect(botOptions(views).map(option => option.label)).toEqual(["Coder Bot", "Musepi小紫"]);
		expect(laneCounts(views)).toEqual({ all: 6, project: 3, bot: 2, group: 1 });
	});

	it("filters by lane, project, bot, status, activity window and query", () => {
		const views = buildSessionViews(
			[
				row("a", { cwd: "D:/work/alpha", updatedAt: new Date(NOW - DAY).toISOString(), working: true }),
				row("b", { cwd: "D:/work/beta", updatedAt: new Date(NOW - 100 * DAY).toISOString() }),
				row("c", { cwd: "D:/work/beta", updatedAt: new Date(NOW - 2 * DAY).toISOString() }),
				row("bot1", {
					kind: "bot",
					owner: { kind: "bot", id: "bot-a" },
					agentRole: { id: "bot", name: "Alpha Bot", ownerId: "bot-a" },
					updatedAt: new Date(NOW - DAY).toISOString(),
				}),
				row("bot2", {
					kind: "bot",
					owner: { kind: "bot", id: "bot-b" },
					agentRole: { id: "bot", name: "Beta Bot", ownerId: "bot-b" },
					updatedAt: new Date(NOW - DAY).toISOString(),
				}),
			],
			new Map(),
			new Map([
				["D:/work/alpha", "alpha"],
				["D:/work/beta", "beta"],
			]),
		);
		expect(filterViews(views, defaults({ lane: "project" }), NOW).map(view => view.id)).toEqual(["a", "b", "c"]);
		expect(filterViews(views, defaults({ lane: "bot" }), NOW).map(view => view.id)).toEqual(["bot1", "bot2"]);
		expect(filterViews(views, defaults({ lane: "bot", bot: "bot-b" }), NOW).map(view => view.id)).toEqual(["bot2"]);
		expect(filterViews(views, defaults({ project: "D:/work/beta" }), NOW).map(view => view.id)).toEqual(["b", "c"]);
		expect(filterViews(views, defaults({ status: "running" }), NOW).map(view => view.id)).toEqual(["a"]);
		expect(filterViews(views, defaults({ days: 7 }), NOW).map(view => view.id)).toEqual(["a", "c", "bot1", "bot2"]);
		expect(filterViews(views, defaults({ query: "BETA" }), NOW).map(view => view.id)).toEqual(["b", "c", "bot2"]);
	});

	it("sorts with null times last, supports messageCount, and keeps stable id tiebreak", () => {
		const views = buildSessionViews(
			[
				row("b", { updatedAt: "2026-11-01T00:00:00.000Z", messageCount: 10 }),
				row("a", { updatedAt: "2026-11-03T00:00:00.000Z", messageCount: 2 }),
				row("z", { updatedAt: undefined, timestamp: undefined, messageCount: 25 }),
			],
			new Map(),
			new Map(),
		);
		expect(sortViews(views, { key: "updatedAt", dir: "desc" }).map(view => view.id)).toEqual(["a", "b", "z"]);
		expect(sortViews(views, { key: "updatedAt", dir: "asc" }).map(view => view.id)).toEqual(["b", "a", "z"]);
		expect(sortViews(views, { key: "title", dir: "asc" }).map(view => view.id)).toEqual(["a", "b", "z"]);
		expect(sortViews(views, { key: "messageCount", dir: "desc" }).map(view => view.id)).toEqual(["z", "b", "a"]);
	});

	it("clamps pages, slices rows, shortens model labels, and toggles a page selection", () => {
		expect(pageTotal(0)).toBe(1);
		expect(pageTotal(41)).toBe(3);
		expect(clampPage(9, 41)).toBe(3);
		expect(clampPage(0, 41)).toBe(1);
		expect(
			pageSlice(
				Array.from({ length: 25 }, (_, index) => index),
				2,
			),
		).toEqual([20, 21, 22, 23, 24]);
		expect(shortModelLabel("opencode-go/muse-ember-1.1")).toBe("muse-ember-1.1");
		expect(shortModelLabel("claude-sonnet-4")).toBe("claude-sonnet-4");
		expect(shortModelLabel(null)).toBeNull();
		const all = toggleAll(new Set(["a"]), ["a", "b"]);
		expect([...all].sort()).toEqual(["a", "b"]);
		expect([...toggleAll(all, ["a", "b"])]).toEqual([]);
	});

	it("matches a session's own text (including owner/model) and leaves message hits to the caller", () => {
		const views = buildSessionViews(
			[row("s1", { title: "Fix parser", cwd: "D:/work/alpha", model: "openai/gpt-5" })],
			new Map(),
			new Map([["D:/work/alpha", "alpha"]]),
		);
		const view = views[0]!;
		expect(matchesSessionText(view, "parser")).toBe(true);
		expect(matchesSessionText(view, "ALPHA")).toBe(true);
		expect(matchesSessionText(view, "gpt-5")).toBe(true);
		expect(matchesSessionText(view, "s1")).toBe(true);
		expect(matchesSessionText(view, "   ")).toBe(true);
		expect(matchesSessionText(view, "login flow")).toBe(false);
	});
});
