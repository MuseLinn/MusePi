import { describe, expect, test } from "bun:test";
import { projectTrayBots, type TrayBotFacts } from "./tray-bots";

function facts(over: Partial<TrayBotFacts>): TrayBotFacts {
	return {
		identities: [],
		sessions: [],
		waitingSessionIds: new Set(),
		workingSessionIds: new Set(),
		unreadSessionIds: new Set(),
		...over,
	};
}

describe("projectTrayBots", () => {
	test("waiting outranks working outranks unread outranks idle, then recency", () => {
		const rows = projectTrayBots(
			facts({
				identities: [
					{ id: "idle-new", name: "IdleNew" },
					{ id: "unread", name: "Unread" },
					{ id: "working", name: "Working" },
					{ id: "waiting", name: "Waiting" },
				],
				sessions: [
					{ sessionId: "s-idle", ownerId: "idle-new", updatedAt: 900 },
					{ sessionId: "s-unread", ownerId: "unread", updatedAt: 800 },
					{ sessionId: "s-working", ownerId: "working", updatedAt: 700 },
					{ sessionId: "s-waiting", ownerId: "waiting", updatedAt: 600 },
				],
				waitingSessionIds: new Set(["s-waiting"]),
				workingSessionIds: new Set(["s-working"]),
				unreadSessionIds: new Set(["s-unread"]),
			}),
		);
		expect(rows.map(r => `${r.id}:${r.state}`)).toEqual([
			"waiting:waiting",
			"working:working",
			"unread:unread",
			"idle-new:idle",
		]);
	});

	test("activity phase drives state when no live set covers the bot", () => {
		const rows = projectTrayBots(
			facts({
				identities: [
					{ id: "a", name: "A", activity: { working: false, phase: "awaiting-approval", updatedAt: 10 } },
					{ id: "b", name: "B", activity: { working: true, phase: "tool", updatedAt: 20 } },
				],
			}),
		);
		expect(rows.map(r => r.state)).toEqual(["waiting", "working"]);
	});

	test("hidden bots are out, the hidden main bot stays (#W364-1: no archive state)", () => {
		const rows = projectTrayBots(
			facts({
				identities: [
					{ id: "hidden", name: "Hidden", hidden: true },
					{ id: "main", name: "Main", hidden: true, main: true },
					{ id: "seen", name: "Seen" },
				],
			}),
		);
		expect(rows.map(r => r.id)).toEqual(["main", "seen"]);
	});

	test("click target is the current part, else the latest owned session", () => {
		const rows = projectTrayBots(
			facts({
				identities: [
					{ id: "a", name: "A", currentSessionId: "old-part" },
					{ id: "b", name: "B" },
					{ id: "c", name: "C" },
				],
				sessions: [
					{ sessionId: "old-part", ownerId: "a", updatedAt: 100 },
					{ sessionId: "new-part", ownerId: "a", updatedAt: 200 },
					{ sessionId: "b1", ownerId: "b", updatedAt: 50 },
					{ sessionId: "b2", ownerId: "b", updatedAt: 60 },
				],
			}),
		);
		const byId = new Map(rows.map(r => [r.id, r.sessionId]));
		expect(byId.get("a")).toBe("old-part");
		expect(byId.get("b")).toBe("b2");
		expect(byId.get("c")).toBeUndefined();
	});

	test("unread only counts on the click-target session", () => {
		const rows = projectTrayBots(
			facts({
				identities: [{ id: "a", name: "A", currentSessionId: "cur" }],
				sessions: [
					{ sessionId: "cur", ownerId: "a", updatedAt: 100 },
					{ sessionId: "archived-part", ownerId: "a", updatedAt: 999 },
				],
				unreadSessionIds: new Set(["archived-part"]),
			}),
		);
		expect(rows[0]!.state).toBe("idle");
	});

	test("caps at six idle rows but keeps every active bot up to eight", () => {
		const many = (n: number, active: number) =>
			facts({
				identities: Array.from({ length: n }, (_, i) => ({
					id: `b${i}`,
					name: `B${i}`,
					activity: i < active ? { working: true, phase: "streaming", updatedAt: 100 + i } : null,
				})),
			});
		expect(projectTrayBots(many(10, 0))).toHaveLength(6);
		// Seven active: the cap is max(6, activeCount) — the rows are exactly
		// the active bots, no idle filler pads the list out to eight.
		const seven = projectTrayBots(many(12, 7));
		expect(seven).toHaveLength(7);
		expect(seven.every(r => r.state === "working")).toBe(true);
		const rows = projectTrayBots(many(12, 10));
		expect(rows).toHaveLength(8);
		expect(rows.every(r => r.state === "working")).toBe(true);
	});

	test("carries title/avatar/color, look overrides, photoSrc, and recency from sessions and activity", () => {
		const rows = projectTrayBots(
			facts({
				identities: [
					{
						id: "a",
						name: "A",
						title: "插件架构",
						avatar: "pet/star",
						color: "#7c3aed",
						mascotFaceColor: "white",
						material: "matte",
						defaultMood: "waiting",
						photoSrc: "data:image/png;base64,AAAA",
						activity: { working: false, phase: "idle", updatedAt: 500 },
					},
				],
				sessions: [{ sessionId: "s1", ownerId: "a", updatedAt: 300 }],
			}),
		);
		expect(rows[0]).toMatchObject({
			title: "插件架构",
			avatar: "pet/star",
			color: "#7c3aed",
			mascotFaceColor: "white",
			material: "matte",
			defaultMood: "waiting",
			photoSrc: "data:image/png;base64,AAAA",
			updatedAt: new Date(500).toISOString(),
		});
	});
});
