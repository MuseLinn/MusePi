import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	closeUsageLedger,
	groupRows,
	heatmapRows,
	presetRange,
	slotKeyOf,
	spanRange,
	summarizeRows,
	UsageLedger,
	usageLedgerFor,
	usageRowForEntry,
} from "./usage-ledger";
import { UsageService } from "./usage-service";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0); // Thu 2026-01-15 12:00 UTC

const dir = mkdtempSync(join(tmpdir(), "usage-ledger-"));
const dbPath = join(dir, "usage.db");
const ledger = usageLedgerFor(dbPath);

function record(
	timeMs: number,
	owner: string,
	ownerKind: "bot" | "workbench" | "room",
	model: string,
	kind: string,
	usage: { input: number; cacheRead: number; cacheWrite: number; output: number },
) {
	ledger.record({ timeMs, owner, ownerKind, model, kind, ...usage });
}

// Fixture (all UTC): two calls in the same hour/owner/model/kind must merge.
record(Date.UTC(2026, 0, 15, 10, 15), "marvin", "bot", "agnes/agnes-3.0-flash", "turn", {
	input: 100,
	cacheRead: 10,
	cacheWrite: 5,
	output: 20,
});
record(Date.UTC(2026, 0, 15, 10, 45), "marvin", "bot", "agnes/agnes-3.0-flash", "turn", {
	input: 50,
	cacheRead: 0,
	cacheWrite: 0,
	output: 10,
});
record(Date.UTC(2026, 0, 14, 9, 0), "room-1", "room", "zai/glm-5.3", "compaction", {
	input: 200,
	cacheRead: 0,
	cacheWrite: 0,
	output: 40,
});
record(Date.UTC(2026, 0, 8, 9, 0), "workbench", "workbench", "openai/gpt-5.5", "turn", {
	input: 1000,
	cacheRead: 0,
	cacheWrite: 0,
	output: 100,
});
record(Date.UTC(2025, 11, 29, 8, 0), "bot-x", "bot", "agnes/agnes-2.0-flash", "turn", {
	input: 70,
	cacheRead: 0,
	cacheWrite: 0,
	output: 7,
});

afterAll(() => {
	closeUsageLedger(dbPath);
	rmSync(dir, { recursive: true, force: true });
});

describe("UsageLedger storage", () => {
	it("accumulates same hour/owner/model/kind into one row", () => {
		const rows = ledger.rows("2026-01-15 10", "2026-01-15 10");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ input: 150, cacheRead: 10, cacheWrite: 5, output: 30, calls: 2 });
	});
});

describe("usageRowForEntry (#W204 classification)", () => {
	const usage = {
		input: 10,
		cacheRead: 2,
		cacheWrite: 1,
		output: 3,
		totalTokens: 16,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};

	it("settles assistant entries as turn calls for the bot owner", () => {
		const row = usageRowForEntry(
			{
				type: "message",
				timestamp: "2026-01-15T10:15:00.000Z",
				message: { role: "assistant", provider: "agnes", model: "agnes-3.0-flash", usage },
			},
			{ kind: "bot", id: "marvin" },
		);
		expect(row).toMatchObject({
			owner: "marvin",
			ownerKind: "bot",
			model: "agnes/agnes-3.0-flash",
			kind: "turn",
			input: 10,
			output: 3,
		});
		expect(row?.timeMs).toBe(Date.UTC(2026, 0, 15, 10, 15));
	});

	it("settles model_usage entries under their purpose base with the room owner", () => {
		const row = usageRowForEntry(
			{
				type: "model_usage",
				timestamp: "2026-01-14T09:00:00.000Z",
				purpose: "compaction:remote",
				provider: "zai",
				model: "glm-5.3",
				usage,
			},
			{ kind: "group", id: "room-1" },
		);
		expect(row).toMatchObject({ owner: "room-1", ownerKind: "room", model: "zai/glm-5.3", kind: "compaction" });
	});

	it("buckets ownerless sessions as workbench and skips non-settlements", () => {
		const row = usageRowForEntry(
			{
				type: "message",
				timestamp: "2026-01-15T10:15:00.000Z",
				message: { role: "assistant", provider: "openai", model: "gpt-5.5", usage },
			},
			null,
		);
		expect(row?.ownerKind).toBe("workbench");
		expect(row?.owner).toBe("workbench");
		// A task tool-result carries retrospective subagent totals: counting it
		// here would double-count the subagent session's own settlements.
		expect(
			usageRowForEntry(
				{
					type: "message",
					timestamp: "2026-01-15T10:15:00.000Z",
					message: { role: "toolResult", toolName: "task", usage },
				},
				null,
			),
		).toBeNull();
		expect(
			usageRowForEntry({ type: "message", timestamp: "2026-01-15T10:15:00.000Z", message: { role: "user" } }, null),
		).toBeNull();
		expect(usageRowForEntry(null, null)).toBeNull();
	});
});

describe("usage aggregation (#W204)", () => {
	it("overview sums buckets, total, and the previous span exactly", () => {
		const rows = ledger.rows("2026-01-02 00", "2026-01-15 12");
		const result = summarizeRows(rows, { id: "7d", unit: "day", count: 7, stride: 1 }, NOW);
		expect(result.buckets).toHaveLength(7);
		const last = result.buckets[6]!;
		expect(last.key).toBe("2026-01-15");
		expect(last).toMatchObject({ input: 150, cacheRead: 10, cacheWrite: 5, output: 30, calls: 2, total: 195 });
		expect(result.total.total).toBe(435); // 195 (Jan 15) + 240 (Jan 14)
		expect(result.previous).toBe(1100); // Jan 8 workbench row, same-length span before
	});

	it("spanRange picks hour/day/week/month at the ds-bot boundaries", () => {
		expect(spanRange("2026-01-01", "2026-01-02")).toMatchObject({ days: 2, unit: "hour" });
		expect(spanRange("2026-01-01", "2026-01-03")).toMatchObject({ days: 3, unit: "day" });
		expect(spanRange("2026-01-01", "2026-03-03")).toMatchObject({ days: 62, unit: "day" });
		expect(spanRange("2026-01-01", "2026-03-04")).toMatchObject({ days: 63, unit: "week" });
		expect(spanRange("2026-01-01", "2026-07-01")).toMatchObject({ days: 182, unit: "week" });
		expect(spanRange("2026-01-01", "2026-07-02")).toMatchObject({ days: 183, unit: "month" });
		// Reversed ends swap instead of erroring.
		expect(spanRange("2026-01-03", "2026-01-01")).toMatchObject({ from: "2026-01-01", to: "2026-01-03" });
	});

	it("heatmap spans 53 Monday weeks with per-day totals", () => {
		const rows = ledger.rows("2025-01-01 00", "2026-01-15 12");
		const weeks = heatmapRows(rows, NOW);
		expect(weeks).toHaveLength(53);
		const last = weeks[52]!;
		expect(last.start).toBe("2026-01-12"); // Monday of Jan 15 2026 (Thu)
		expect(last.days[3]).toMatchObject({ date: "2026-01-15", total: 195, calls: 2 });
		const dec29 = weeks.find(week => week.start === "2025-12-29");
		expect(dec29?.days[0]).toMatchObject({ date: "2025-12-29", total: 77 });
	});
});

describe("UsageService ledger endpoints (#W204)", () => {
	const service = new UsageService(
		{
			get: () => undefined,
			ensureRegistry: async () => null,
		} as never,
		{ ledgerPath: dbPath, now: () => NOW },
	);

	it("overview/byOwner/byModel aggregate the fixture span", async () => {
		const overview = await service.overview({ range: "7d" });
		expect(overview.buckets).toHaveLength(7);
		expect(overview.total.total).toBe(435);
		expect(overview.previous).toBe(1100);

		const owners = await service.byOwner({ range: "7d" });
		expect(owners.owners[0]).toMatchObject({ key: "room-1", ownerKind: "room", total: 240 });
		expect(owners.owners[1]).toMatchObject({ key: "marvin", ownerKind: "bot", total: 195 });
		// Per-owner buckets ride the same assignment as the overview: 7 day
		// buckets (Jan 9–15), zero-filled outside each owner's own days.
		const roomBuckets = owners.owners[0]?.buckets ?? [];
		expect(roomBuckets).toHaveLength(7);
		expect(roomBuckets[5]).toMatchObject({ key: "2026-01-14", input: 200, output: 40, calls: 1, total: 240 });
		expect(roomBuckets[6]).toMatchObject({ key: "2026-01-15", total: 0, calls: 0 });
		const marvinBuckets = owners.owners[1]?.buckets ?? [];
		expect(marvinBuckets[6]).toMatchObject({
			key: "2026-01-15",
			input: 150,
			cacheRead: 10,
			cacheWrite: 5,
			output: 30,
			calls: 2,
			total: 195,
		});
		expect(marvinBuckets[0]).toMatchObject({ key: "2026-01-09", total: 0, calls: 0 });
		// Bucket starts line up with the overview's bucket starts.
		expect(marvinBuckets.map(bucket => bucket.start)).toEqual(overview.buckets.map(bucket => bucket.start));

		const models = await service.byModel({ range: "30d" });
		expect(models.models[0]).toMatchObject({ key: "openai/gpt-5.5", total: 1100 });
	});

	it("modelDetail filters one model across total, buckets and owners (#W296)", async () => {
		const detail = await service.modelDetail({ range: "7d", model: "agnes/agnes-3.0-flash" });
		expect(detail.model).toBe("agnes/agnes-3.0-flash");
		expect(detail.total).toMatchObject({
			input: 150,
			cacheRead: 10,
			cacheWrite: 5,
			output: 30,
			calls: 2,
			total: 195,
		});
		expect(detail.buckets).toHaveLength(7);
		expect(detail.buckets[6]).toMatchObject({ key: "2026-01-15", input: 150, output: 30, calls: 2, total: 195 });
		expect(detail.owners).toHaveLength(1);
		expect(detail.owners[0]).toMatchObject({ key: "marvin", ownerKind: "bot", total: 195, calls: 2 });
		// Bare-id suffix tolerance: a display-shaped provider still resolves.
		const bare = await service.modelDetail({ range: "7d", model: "SomeSesame/agnes-3.0-flash" });
		expect(bare.total.total).toBe(195);
		await expect(service.modelDetail({ range: "7d" })).rejects.toThrow(/model .* required/);
	});

	it("heatmap returns 53 weeks through the service", async () => {
		const result = await service.heatmap({});
		expect(result.weeks).toHaveLength(53);
		expect(result.weeks[52]?.days[3]).toMatchObject({ date: "2026-01-15", total: 195 });
	});

	it("rejects unknown ranges and malformed custom spans", async () => {
		await expect(service.overview({ range: "5y" })).rejects.toThrow(/unknown range/);
		await expect(service.overview({ from: "2026-01-01" })).rejects.toThrow(/YYYY-MM-DD/);
		await expect(service.byOwner({ from: "01/01/2026", to: "2026-01-02" })).rejects.toThrow(/YYYY-MM-DD/);
	});
});

describe("quarter-hour slots + provider dimension (#W360 item 3)", () => {
	it("floors slot keys to the quarter hour", () => {
		expect(slotKeyOf(Date.UTC(2026, 0, 15, 10, 7))).toBe("2026-01-15 10:00");
		expect(slotKeyOf(Date.UTC(2026, 0, 15, 10, 15))).toBe("2026-01-15 10:15");
		expect(slotKeyOf(Date.UTC(2026, 0, 15, 10, 44))).toBe("2026-01-15 10:30");
		expect(slotKeyOf(Date.UTC(2026, 0, 15, 10, 59))).toBe("2026-01-15 10:45");
	});

	it("writes distinct quarter slots with their own provider column", () => {
		const raw = new Database(dbPath, { readonly: true });
		const rows = raw
			.query(
				`SELECT slot, provider, input, calls FROM usage_slots
				 WHERE owner = 'marvin' ORDER BY slot`,
			)
			.all() as Array<{ slot: string; provider: string; input: number; calls: number }>;
		raw.close();
		expect(rows).toEqual([
			{ slot: "2026-01-15 10:15", provider: "agnes", input: 100, calls: 1 },
			{ slot: "2026-01-15 10:45", provider: "agnes", input: 50, calls: 1 },
		]);
	});

	it("byProvider groups the span by provider", async () => {
		const service = new UsageService(
			{ get: () => undefined, ensureRegistry: async () => null },
			{ ledgerPath: dbPath, now: () => NOW },
		);
		const result = await service.byProvider({ range: "30d" });
		expect(result.providers[0]).toMatchObject({ key: "openai", total: 1100 });
		expect(result.providers.find(p => p.key === "agnes")?.total).toBe(272);
		expect(result.providers.find(p => p.key === "zai")?.total).toBe(240);
	});

	it("swallows write failures but counts them (#W364-4 observability)", () => {
		const failing = new UsageLedger(join(dir, "failing.db"));
		failing.close();
		// Must not throw (the host's append path depends on the swallow), and
		// the failure must be countable instead of disappearing.
		failing.record({
			timeMs: NOW,
			owner: "marvin",
			ownerKind: "bot",
			provider: "agnes",
			model: "agnes/agnes-3.0-flash",
			kind: "turn",
			input: 1,
			cacheRead: 0,
			cacheWrite: 0,
			output: 1,
		});
		expect(failing.failedWrites).toBe(1);
	});

	it("legacy hourly-only databases read back with derived providers and equal totals", () => {
		const legacyPath = join(dir, "legacy.db");
		const raw = new Database(legacyPath);
		raw.run(`
			CREATE TABLE usage_hourly (
				hour TEXT NOT NULL, owner TEXT NOT NULL, owner_kind TEXT NOT NULL,
				model TEXT NOT NULL, kind TEXT NOT NULL,
				input INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
				cache_write INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
				calls INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (hour, owner, model, kind)
			)`);
		raw.run(
			`INSERT INTO usage_hourly VALUES ('2026-01-15 10', 'marvin', 'bot', 'agnes/agnes-3.0-flash', 'turn', 150, 10, 5, 30, 2)`,
		);
		raw.close();
		const legacy = new UsageLedger(legacyPath);
		const legacyRows = legacy.rows("2026-01-15 10", "2026-01-15 10");
		legacy.close();
		expect(legacyRows).toHaveLength(1);
		expect(legacyRows[0]).toMatchObject({ provider: "agnes", input: 150, output: 30, calls: 2 });
		const range = presetRange("30d")!;
		const legacyGroups = groupRows(legacyRows, range, NOW, "provider");
		const slotRows = ledger.rows("2026-01-15 10", "2026-01-15 10");
		const slotGroups = groupRows(slotRows, range, NOW, "provider");
		expect(slotGroups).toEqual(legacyGroups);
		expect(summarizeRows(legacyRows, range, NOW).total).toEqual(summarizeRows(slotRows, range, NOW).total);
	});

	it("backfillOwnedUsage re-attributes misattributed workbench slots once without double counting", () => {
		const bfPath = join(dir, "backfill.db");
		const bf = new UsageLedger(bfPath);
		const t = Date.parse("2026-01-15T10:15:00.000Z");
		bf.record({
			timeMs: t,
			owner: "workbench",
			ownerKind: "workbench",
			provider: "agnes",
			model: "agnes/agnes-3.0-flash",
			kind: "turn",
			input: 100,
			cacheRead: 20,
			cacheWrite: 0,
			output: 30,
		});
		bf.record({
			timeMs: t,
			owner: "workbench",
			ownerKind: "workbench",
			provider: "agnes",
			model: "agnes/agnes-3.0-flash",
			kind: "turn",
			input: 50,
			cacheRead: 10,
			cacheWrite: 5,
			output: 20,
		});
		const botRecord = {
			timeMs: t,
			owner: "bot-2",
			ownerKind: "bot" as const,
			provider: "agnes",
			model: "agnes/agnes-3.0-flash",
			kind: "turn",
			input: 50,
			cacheRead: 10,
			cacheWrite: 5,
			output: 20,
		};
		expect(bf.backfillOwnedUsage("bot_owner_backfill_v1", [botRecord])).toBe(1);
		expect(bf.backfillOwnedUsage("bot_owner_backfill_v1", [botRecord])).toBe(0);
		const rows = bf.rows("2026-01-15 10", "2026-01-15 10");
		bf.close();
		const botRow = rows.find(r => r.owner === "bot-2" && r.ownerKind === "bot");
		const wbRow = rows.find(r => r.owner === "workbench" && r.ownerKind === "workbench");
		expect(botRow).toMatchObject({ input: 50, cacheRead: 10, cacheWrite: 5, output: 20, calls: 1 });
		expect(wbRow).toMatchObject({ input: 100, cacheRead: 20, cacheWrite: 0, output: 30, calls: 1 });
	});
});
