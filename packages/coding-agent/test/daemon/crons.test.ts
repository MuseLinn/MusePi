import { describe, expect, test } from "bun:test";
import {
	channelTriggerMatches,
	type ChatTrigger,
	chatTriggerMatches,
	checkWatchTrigger,
	computeNextRun,
	createSpecOf,
	type CronSchedule,
	type CronTask,
	mailTriggerMatches,
	mergeCronTask,
	nextCronScheduleRuns,
	parseCronTriggers,
	targetOf,
	validateCronSchedule,
	validateCronTask,
	type WatchCheckDeps,
	type WatchSpec,
	webhookTriggerMatches,
} from "../../src/daemon/crons";

function task(partial: Partial<CronSchedule> & { kind: CronSchedule["kind"] }): CronTask {
	return {
		id: "t1",
		name: "t",
		enabled: true,
		triggers: [{ kind: "schedule", schedule: partial }],
		prompt: "do the thing",
		cwd: "/tmp",
		state: { createdAt: 0 },
	};
}

// Fixed reference time: 2026-08-08 10:00 local.
const FROM = new Date(2026, 7, 8, 10, 0, 0).getTime();

describe("computeNextRun", () => {
	test("daily fires at the next HH:mm", () => {
		const next = computeNextRun(task({ kind: "daily", time: "18:30" }), FROM);
		expect(next).toBe(new Date(2026, 7, 8, 18, 30, 0).getTime());
	});

	test("daily time already passed fires tomorrow", () => {
		const next = computeNextRun(task({ kind: "daily", time: "09:00" }), FROM);
		expect(next).toBe(new Date(2026, 7, 9, 9, 0, 0).getTime());
	});
	test("daily with multiple times fires at the next configured time", () => {
		// 09:00 passed → next fire is 18:30 (FROM = 2026-08-08 10:00).
		const next = computeNextRun(task({ kind: "daily", time: "18:30", times: ["09:00", "18:30"] }), FROM);
		expect(next).toBe(FROM + 8 * 60 * 60 * 1000 + 30 * 60 * 1000);
	});

	test("daily multiple times wraps to tomorrow after the last", () => {
		// All times passed → first time tomorrow.
		const next = computeNextRun(task({ kind: "daily", time: "09:00", times: ["09:00", "10:00"] }), FROM);
		expect(next).toBe(FROM + 23 * 60 * 60 * 1000);
	});

	test("once fires at date+time when in the future", () => {
		const next = computeNextRun(task({ kind: "once", date: "2026-08-09", time: "08:00" }), FROM);
		expect(next).toBe(new Date(2026, 7, 9, 8, 0, 0).getTime());
	});

	test("once in the past never fires again", () => {
		expect(computeNextRun(task({ kind: "once", date: "2026-08-01", time: "08:00" }), FROM)).toBeNull();
	});

	test("weekly picks the next matching weekday (0=Sun .. 6=Sat)", () => {
		// 2026-08-08 is a Saturday (6). Next Sunday (0) at 09:00.
		const next = computeNextRun(task({ kind: "weekly", time: "09:00", weekdays: [0] }), FROM);
		expect(next).toBe(new Date(2026, 7, 9, 9, 0, 0).getTime());
	});

	test("weekly same-day later time fires today", () => {
		const next = computeNextRun(task({ kind: "weekly", time: "23:00", weekdays: [6] }), FROM);
		expect(next).toBe(new Date(2026, 7, 8, 23, 0, 0).getTime());
	});

	test("monthly fires on the day-of-month", () => {
		const next = computeNextRun(task({ kind: "monthly", time: "06:00", dayOfMonth: 15 }), FROM);
		expect(next).toBe(new Date(2026, 7, 15, 6, 0, 0).getTime());
	});

	test("cron every-5-minutes", () => {
		// 10:00:00 is a boundary — next is 10:05.
		const next = computeNextRun(task({ kind: "cron", cron: "*/5 * * * *" }), FROM);
		expect(next).toBe(new Date(2026, 7, 8, 10, 5, 0).getTime());
	});

	test("cron hourly at minute 0", () => {
		const next = computeNextRun(task({ kind: "cron", cron: "0 * * * *" }), FROM);
		expect(next).toBe(new Date(2026, 7, 8, 11, 0, 0).getTime());
	});

	test("cron dom=* is OR-wildcard (Vixie semantics: 0 9 * * 1 runs daily)", () => {
		// dom `*` matches every day, so the dow is OR'd away — next is
		// tomorrow 09:00, not Monday. A true weekday-only schedule needs
		// both dom and dow constrained.
		const next = computeNextRun(task({ kind: "cron", cron: "0 9 * * 1" }), FROM);
		expect(next).toBe(new Date(2026, 7, 9, 9, 0, 0).getTime());
	});

	test("cron with constrained dom+dow (0 9 8-14 * 1) fires on the matching day", () => {
		// dom 8-14 (Aug 8-14) AND dow 1 (Mon) — the AND applies when both
		// are constrained; 2026-08-10 is the first Monday in range.
		const next = computeNextRun(task({ kind: "cron", cron: "0 9 8-14 * 1" }), FROM);
		expect(next).toBe(new Date(2026, 7, 10, 9, 0, 0).getTime());
	});
});

describe("computeNextRun timezone", () => {
	test("daily fires at wall time in the task timezone", () => {
		// 2026-08-08 10:00 Asia/Shanghai = 02:00 UTC → 10:30 Shanghai.
		const from = Date.UTC(2026, 7, 8, 2, 0);
		const next = computeNextRun(task({ kind: "daily", time: "10:30", timezone: "Asia/Shanghai" }), from);
		expect(next).toBe(Date.UTC(2026, 7, 8, 2, 30));
	});

	test("once fires at wall time in the timezone", () => {
		const from = Date.UTC(2026, 7, 8, 0, 0);
		const next = computeNextRun(task({ kind: "once", date: "2026-08-09", time: "08:00", timezone: "UTC" }), from);
		expect(next).toBe(Date.UTC(2026, 7, 9, 8, 0));
	});

	test("weekly resolves weekdays by calendar date in the timezone", () => {
		// Friday 2026-08-07 18:00 Shanghai → next Monday 09:00 Shanghai.
		const from = Date.UTC(2026, 7, 7, 10, 0);
		const next = computeNextRun(
			task({ kind: "weekly", time: "09:00", weekdays: [1], timezone: "Asia/Shanghai" }),
			from,
		);
		expect(next).toBe(Date.UTC(2026, 7, 10, 1, 0));
	});

	test("cron schedules survive a DST transition (America/New_York)", () => {
		// US DST 2026 starts Mar 8: from Mar 7 12:00 UTC (07:00 EST) the
		// next 06:00 local is already EDT (−4) → 10:00 UTC, not 11:00 as a
		// fixed −5 offset would compute.
		const from = Date.UTC(2026, 2, 7, 12, 0);
		const next = computeNextRun(task({ kind: "cron", cron: "0 6 * * *", timezone: "America/New_York" }), from);
		expect(next).toBe(Date.UTC(2026, 2, 8, 10, 0));
	});

	test("unknown timezone falls back to host-local semantics", () => {
		const from = Date.UTC(2026, 7, 8, 2, 0);
		const withTz = computeNextRun(task({ kind: "daily", time: "23:30", timezone: "Not/AZone" }), from);
		const noTz = computeNextRun(task({ kind: "daily", time: "23:30" }), from);
		expect(withTz).toBe(noTz);
	});

	test("idle window defers a due run into the window (crosses midnight)", () => {
		// Raw next = Aug 9 09:00; 09:00 sits in the daytime gap of the
		// 22:00–08:00 window → nearest opening is Aug 8 22:00.
		const next = computeNextRun(
			task({ kind: "daily", time: "09:00", idleWindow: { start: "22:00", end: "08:00" } }),
			FROM,
		);
		expect(next).toBe(new Date(2026, 7, 8, 22, 0, 0).getTime());
	});
});

describe("nextCronScheduleRuns", () => {
	test("expands ascending future runs via the daemon parser", () => {
		const runs = nextCronScheduleRuns({ kind: "cron", cron: "0 */2 * * *" }, Date.UTC(2026, 7, 8, 10, 0), 3);
		expect(runs).toEqual([Date.UTC(2026, 7, 8, 12, 0), Date.UTC(2026, 7, 8, 14, 0), Date.UTC(2026, 7, 8, 16, 0)]);
	});

	test("once never repeats", () => {
		const runs = nextCronScheduleRuns(
			{ kind: "once", date: "2026-08-09", time: "08:00", timezone: "UTC" },
			Date.UTC(2026, 7, 8, 0, 0),
			4,
		);
		expect(runs).toEqual([Date.UTC(2026, 7, 9, 8, 0)]);
	});
});

describe("mergeCronTask", () => {
	const NOW = new Date(2026, 7, 8, 10, 0, 0).getTime();

	test("create keeps the editor's model + thinkingLevel (regression: silently dropped)", () => {
		const t: CronTask = {
			id: "",
			name: "n",
			enabled: true,
			triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
			prompt: "p",
			cwd: "",
			model: "deepseek-v4",
			thinkingLevel: "high",
			state: { createdAt: 0 },
		};
		const merged = mergeCronTask(undefined, t, NOW, "/def");
		expect(merged.model).toBe("deepseek-v4");
		expect(merged.thinkingLevel).toBe("high");
		expect(merged.cwd).toBe("/def");
		expect(merged.id).not.toBe("");
		// enabled ⇒ nextRunAt is recomputed from `now`.
		expect(merged.state.nextRunAt).toBeGreaterThan(NOW);
	});

	test("create carries the silent flag, and its absence stays absent", () => {
		const base: CronTask = {
			id: "",
			name: "n",
			enabled: true,
			triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
			prompt: "p",
			cwd: "",
			state: { createdAt: 0 },
		};
		expect(mergeCronTask(undefined, { ...base, silent: true }, NOW, "/def").silent).toBe(true);
		// Absent rather than false: a record that never had the field must not
		// gain one on every save.
		expect(mergeCronTask(undefined, base, NOW, "/def").silent).toBeUndefined();
	});

	test("edit spread-merges and clears nextRunAt when disabled", () => {
		const existing: CronTask = {
			id: "t1",
			name: "old",
			enabled: true,
			triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
			prompt: "p",
			cwd: "/x",
			state: { createdAt: 1, lastStatus: "success" },
		};
		const merged = mergeCronTask(existing, { ...existing, name: "new", enabled: false }, NOW, "/def");
		expect(merged.name).toBe("new");
		expect(merged.state.createdAt).toBe(1);
		expect(merged.state.lastStatus).toBe("success");
		expect(merged.state.nextRunAt).toBeUndefined();
	});

	// Issue #31: externally-authored crons.json uses ids like
	// `cron_za3ejcxj`; the underscore-only charset silently rewrote them to
	// `cron-<ts>`, breaking the file↔UI correspondence (and idempotency of a
	// subsequent upsert).
	test("underscored id survives merge instead of being rewritten", () => {
		const t: CronTask = {
			id: "cron_za3ejcxj",
			name: "n",
			enabled: true,
			triggers: [{ kind: "schedule", schedule: { kind: "cron", cron: "0 * * * *" } }],
			prompt: "p",
			cwd: "",
			state: { createdAt: 0 },
		};
		expect(mergeCronTask(undefined, t, NOW, "/def").id).toBe("cron_za3ejcxj");
	});

	test("id with unsafe characters is still replaced", () => {
		const t: CronTask = {
			id: "bad id/../x",
			name: "n",
			enabled: true,
			triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
			prompt: "p",
			cwd: "",
			state: { createdAt: 0 },
		};
		const merged = mergeCronTask(undefined, t, NOW, "/def");
		expect(merged.id).not.toBe("bad id/../x");
		expect(merged.id.startsWith("cron-")).toBe(true);
	});
});

describe("validateCronSchedule", () => {
	test("unknown timezone is rejected (the daemon schedules in it)", () => {
		expect(validateCronSchedule({ kind: "daily", time: "09:00", timezone: "Not/AZone" }).ok).toBe(false);
	});

	test("valid IANA timezone passes", () => {
		expect(validateCronSchedule({ kind: "daily", time: "09:00", timezone: "Asia/Shanghai" }).ok).toBe(true);
	});

	// Issue #31: `kind: "cron"` fell into the time-bearing branch and was
	// rejected with "schedule needs time (HH:mm)" even with a valid 5-field
	// expression — so the task center could not create cron tasks over RPC
	// at all (only `daily` + 24 hourly `times` worked around it).
	test("cron expression passes without a clock time", () => {
		expect(validateCronSchedule({ kind: "cron", cron: "0 * * * *" }).ok).toBe(true);
		expect(validateCronSchedule({ kind: "cron", cron: "0 9 * * MON-FRI" }).ok).toBe(true);
	});

	test("unknown cron tokens are rejected instead of treated as wildcards", () => {
		expect(validateCronSchedule({ kind: "cron", cron: "0 9 * * FOO" }).ok).toBe(false);
		expect(validateCronSchedule({ kind: "cron", cron: "0 9 * * 1/2" }).ok).toBe(false);
	});

	test("cron kind with a blank expression is rejected", () => {
		expect(validateCronSchedule({ kind: "cron", cron: "  " }).ok).toBe(false);
		expect(validateCronSchedule({ kind: "cron" }).ok).toBe(false);
	});

	test("weekly/monthly still require a clock time", () => {
		expect(validateCronSchedule({ kind: "weekly", weekdays: [1] }).ok).toBe(false);
		expect(validateCronSchedule({ kind: "monthly", dayOfMonth: 1 }).ok).toBe(false);
	});
});

describe("validateCronTask", () => {
	test("valid daily task passes", () => {
		const r = validateCronTask({ name: "x", prompt: "p", schedule: { kind: "daily", time: "09:00" } });
		expect(r.ok).toBe(true);
	});

	test("missing time for daily is rejected", () => {
		const r = validateCronTask({ name: "x", prompt: "p", schedule: { kind: "daily" } });
		expect(r.ok).toBe(false);
	});

	test("missing date for once is rejected", () => {
		const r = validateCronTask({ name: "x", prompt: "p", schedule: { kind: "once", time: "09:00" } });
		expect(r.ok).toBe(false);
	});

	test("missing prompt is rejected", () => {
		const r = validateCronTask({ name: "x", prompt: "", schedule: { kind: "daily", time: "09:00" } });
		expect(r.ok).toBe(false);
	});
});

describe("schedule target", () => {
	test("an explicit target wins", () => {
		expect(targetOf({ target: { kind: "session", sessionId: "s1" } })).toEqual({
			kind: "session",
			sessionId: "s1",
		});
	});

	test("a legacy botId resolves to that bot's continuous conversation", () => {
		// The field predates `target`; reading it as `session` is exactly what it
		// always meant, so an existing crons.json keeps behaving the same.
		expect(targetOf({ botId: "bot-1" })).toEqual({ kind: "session", sessionId: "bot:bot-1" });
	});

	test("no target at all is the original fresh-session behaviour", () => {
		expect(targetOf({})).toEqual({ kind: "new" });
	});

	test("creation values fall back to the task's own fields", () => {
		expect(createSpecOf({ cwd: "/w", model: "m", thinkingLevel: "high" })).toEqual({
			cwd: "/w",
			model: "m",
			thinkingLevel: "high",
		});
	});

	test("an explicit create block overrides the legacy fields", () => {
		expect(createSpecOf({ create: { cwd: "/other" }, cwd: "/w" })).toMatchObject({ cwd: "/other" });
	});

	test("a malformed target is refused at validation", () => {
		const base = { name: "Nightly", prompt: "run", schedule: { kind: "daily" as const, time: "22:00" } };
		expect(validateCronTask({ ...base, target: { kind: "nope" } }).ok).toBe(false);
		expect(validateCronTask({ ...base, target: { kind: "session" } }).ok).toBe(false);
		expect(validateCronTask({ ...base, target: { kind: "session", sessionId: "s1" } }).ok).toBe(true);
		expect(validateCronTask({ ...base, target: { kind: "new" } }).ok).toBe(true);
	});

	test("a create keeps the destination it was given", () => {
		// Dropping it would silently turn "keep adding turns to this chat" into "a
		// new anonymous session every run".
		const merged = mergeCronTask(
			undefined,
			{
				id: "c1",
				name: "Nightly",
				enabled: true,
				schedule: { kind: "daily", time: "22:00" },
				prompt: "run",
				cwd: "/w",
				target: { kind: "session", sessionId: "s1" },
				state: { createdAt: 0 },
			} as unknown as CronTask,
			1_000,
			"/w",
		);
		expect(merged.target).toEqual({ kind: "session", sessionId: "s1" });
		// The legacy bare schedule normalized into one schedule trigger.
		expect(merged.triggers).toEqual([{ kind: "schedule", schedule: { kind: "daily", time: "22:00" } }]);
		expect((merged as unknown as Record<string, unknown>).schedule).toBeUndefined();
	});
});

describe("parseCronTriggers", () => {
	test("legacy bare schedule wraps into one schedule trigger", () => {
		expect(parseCronTriggers(undefined, { kind: "daily", time: "09:00" })).toEqual({
			triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
		});
	});

	test("explicit triggers win over a legacy schedule", () => {
		const parsed = parseCronTriggers([{ kind: "watch", watch: { kind: "command", command: "ls" } }], {
			kind: "daily",
			time: "09:00",
		});
		expect(parsed).toEqual({
			triggers: [{ kind: "watch", watch: { kind: "command", command: "ls" }, everyMinutes: 15 }],
		});
	});

	test("unknown trigger kind is rejected whole (no partial list)", () => {
		const parsed = parseCronTriggers([
			{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } },
			{ kind: "pigeon", url: "https://x.test/hook" },
		]);
		expect(parsed).toEqual({ error: expect.stringContaining("unknown trigger kind") });
	});

	test("once cannot sit beside a second schedule trigger; watch may coexist", () => {
		const mixed = parseCronTriggers([
			{ kind: "schedule", schedule: { kind: "once", date: "2026-09-01", time: "09:00" } },
			{ kind: "schedule", schedule: { kind: "daily", time: "10:00" } },
		]);
		expect(mixed).toEqual({ error: expect.stringContaining("once") });
		const withWatch = parseCronTriggers([
			{ kind: "schedule", schedule: { kind: "once", date: "2026-09-01", time: "09:00" } },
			{ kind: "watch", watch: { kind: "http", url: "https://example.com/health" } },
		]);
		expect("triggers" in withWatch).toBe(true);
	});

	test("watch validation: paths capped, command/http rules, everyMinutes clamped", () => {
		const manyPaths = Array.from({ length: 25 }, (_, i) => `/f${i}`);
		const files = parseCronTriggers([{ kind: "watch", watch: { kind: "files", paths: manyPaths } }]);
		expect("triggers" in files && files.triggers[0]?.kind === "watch" ? files.triggers[0].watch : null).toMatchObject(
			{
				kind: "files",
			},
		);
		if ("triggers" in files && files.triggers[0]?.kind === "watch") {
			expect(files.triggers[0].watch.kind === "files" ? files.triggers[0].watch.paths.length : -1).toBe(20);
		}
		expect(parseCronTriggers([{ kind: "watch", watch: { kind: "files", paths: [] } }])).toHaveProperty("error");
		expect(parseCronTriggers([{ kind: "watch", watch: { kind: "command", command: "  " } }])).toHaveProperty("error");
		expect(parseCronTriggers([{ kind: "watch", watch: { kind: "http", url: "http://x.test/a" } }])).toHaveProperty(
			"error",
		);
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "http", url: "https://user:pass@x.test/a" } }]),
		).toHaveProperty("error");
		const clamped = parseCronTriggers([
			{ kind: "watch", watch: { kind: "command", command: "ls" }, everyMinutes: 99999 },
		]);
		expect(
			"triggers" in clamped && clamped.triggers[0]?.kind === "watch" ? clamped.triggers[0].everyMinutes : null,
		).toBe(1440);
	});

	test("watch tool validation: name/args/track rules, args canonicalized", () => {
		const ok = parseCronTriggers([
			{ kind: "watch", watch: { kind: "tool", toolName: "list_issues", args: { b: 1, a: [true, null] } } },
		]);
		const watch = "triggers" in ok && ok.triggers[0]?.kind === "watch" ? ok.triggers[0].watch : null;
		expect(watch).toMatchObject({ kind: "tool", toolName: "list_issues" });
		// Args are rebuilt in sorted-key order so watchKey is order-stable.
		expect(watch?.kind === "tool" ? Object.keys(watch.args) : null).toEqual(["a", "b"]);

		const noArgs = parseCronTriggers([{ kind: "watch", watch: { kind: "tool", toolName: "ping" } }]);
		expect(
			"triggers" in noArgs && noArgs.triggers[0]?.kind === "watch" && noArgs.triggers[0].watch.kind === "tool"
				? noArgs.triggers[0].watch.args
				: null,
		).toEqual({});

		expect(parseCronTriggers([{ kind: "watch", watch: { kind: "tool", toolName: "  " } }])).toHaveProperty("error");
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "tool", toolName: "x", args: [1, 2] } }]),
		).toHaveProperty("error");
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "tool", toolName: "x", args: { fn: () => 1 } } }]),
		).toHaveProperty("error");
		expect(
			parseCronTriggers([
				{ kind: "watch", watch: { kind: "tool", toolName: "x", args: { big: "y".repeat(20_000) } } },
			]),
		).toHaveProperty("error");
	});

	test("watch track validation: command/tool/http only, 1..5 fields", () => {
		const tracked = parseCronTriggers([
			{ kind: "watch", watch: { kind: "tool", toolName: "list", track: [" id ", "status"] } },
		]);
		expect(
			"triggers" in tracked && tracked.triggers[0]?.kind === "watch" && tracked.triggers[0].watch.kind === "tool"
				? tracked.triggers[0].watch.track
				: null,
		).toEqual(["id", "status"]);
		const cmd = parseCronTriggers([{ kind: "watch", watch: { kind: "command", command: "ls", track: ["id"] } }]);
		expect("triggers" in cmd && cmd.triggers[0]?.kind === "watch" ? cmd.triggers[0].watch : null).toMatchObject({
			track: ["id"],
		});
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "files", paths: ["/a"], track: ["id"] } }]),
		).toHaveProperty("error");
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "http", url: "https://x.test/a", track: [] } }]),
		).toHaveProperty("error");
		expect(
			parseCronTriggers([
				{ kind: "watch", watch: { kind: "http", url: "https://x.test/a", track: ["a", "b", "c", "d", "e", "f"] } },
			]),
		).toHaveProperty("error");
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "tool", toolName: "x", track: ["ok", " "] } }]),
		).toHaveProperty("error");
	});

	test("validateCronTask accepts legacy schedule and triggers, rejects empty", () => {
		expect(validateCronTask({ name: "x", prompt: "p", schedule: { kind: "daily", time: "09:00" } }).ok).toBe(true);
		expect(
			validateCronTask({
				name: "x",
				prompt: "p",
				triggers: [{ kind: "watch", watch: { kind: "files", paths: ["/a"] } }],
			}).ok,
		).toBe(true);
		expect(validateCronTask({ name: "x", prompt: "p" }).ok).toBe(false);
		expect(validateCronTask({ name: "x", prompt: "p", triggers: [] }).ok).toBe(false);
	});

	test("watch loud compat: loud:false maps to suppressNote:true, loud:true/absent drops the flag", () => {
		const quiet = parseCronTriggers([{ kind: "watch", watch: { kind: "command", command: "ls" }, loud: false }]);
		expect("triggers" in quiet && quiet.triggers[0]?.kind === "watch" ? quiet.triggers[0].suppressNote : null).toBe(
			true,
		);
		const loud = parseCronTriggers([{ kind: "watch", watch: { kind: "command", command: "ls" }, loud: true }]);
		expect(
			"triggers" in loud && loud.triggers[0]?.kind === "watch" ? loud.triggers[0].suppressNote : "x",
		).toBeUndefined();
		const explicit = parseCronTriggers([
			{ kind: "watch", watch: { kind: "command", command: "ls" }, suppressNote: true },
		]);
		expect(
			"triggers" in explicit && explicit.triggers[0]?.kind === "watch" ? explicit.triggers[0].suppressNote : null,
		).toBe(true);
	});

	test("endsAt: invalid values rejected, valid carried through merge", () => {
		expect(
			validateCronTask({
				name: "x",
				prompt: "p",
				triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
				endsAt: -5,
			}).ok,
		).toBe(false);
		const merged = mergeCronTask(
			undefined,
			{
				...task({ kind: "daily", time: "09:00" }),
				endsAt: FROM + 86_400_000,
			} as CronTask,
			FROM,
			"/def",
		);
		expect(merged.endsAt).toBe(FROM + 86_400_000);
	});

	test("computeNextRun is null once the next fire would land past endsAt", () => {
		const bounded: CronTask = {
			...task({ kind: "daily", time: "18:00" }),
			endsAt: new Date(2026, 7, 8, 12, 0, 0).getTime(),
		};
		// 18:00 today is past the 12:00 end bound; tomorrow's is too.
		expect(computeNextRun(bounded, FROM)).toBeNull();
		const within: CronTask = {
			...bounded,
			endsAt: new Date(2026, 7, 8, 19, 0, 0).getTime(),
		};
		expect(computeNextRun(within, FROM)).toBe(new Date(2026, 7, 8, 18, 0, 0).getTime());
	});
});

describe("computeNextRun across triggers", () => {
	test("takes the nearest of multiple schedule triggers", () => {
		const multi: CronTask = {
			...task({ kind: "daily", time: "18:00" }),
			triggers: [
				{ kind: "schedule", schedule: { kind: "daily", time: "18:00" } },
				{ kind: "schedule", schedule: { kind: "daily", time: "12:00" } },
				{ kind: "watch", watch: { kind: "command", command: "ls" }, everyMinutes: 15 },
			],
		};
		expect(computeNextRun(multi, FROM)).toBe(new Date(2026, 7, 8, 12, 0, 0).getTime());
	});

	test("watch-only task never computes a next run", () => {
		const watchOnly: CronTask = {
			...task({ kind: "daily", time: "18:00" }),
			triggers: [{ kind: "watch", watch: { kind: "command", command: "ls" }, everyMinutes: 15 }],
		};
		expect(computeNextRun(watchOnly, FROM)).toBeNull();
	});
});

describe("checkWatchTrigger", () => {
	function deps(over: Partial<WatchCheckDeps> = {}): WatchCheckDeps {
		return {
			statFile: () => null,
			runCommand: async () => ({ exitCode: 0, stdout: "same", stderr: "" }),
			fetchHttp: async () => ({ status: 200, body: "ok" }),
			...over,
		};
	}

	test("files: first look seeds, change fires, steady state does not", async () => {
		const spec: WatchSpec = { kind: "files", paths: ["/repo/a.txt"] };
		let stat: { size: number; mtimeMs: number } | null = { size: 3, mtimeMs: 100 };
		const d = deps({ statFile: () => stat });
		const seed = await checkWatchTrigger(spec, undefined, d, "/repo");
		expect(seed).toMatchObject({ changed: false, seeded: true });
		const steady = await checkWatchTrigger(spec, seed.state, d, "/repo");
		expect(steady).toMatchObject({ changed: false, seeded: false });
		stat = { size: 4, mtimeMs: 200 };
		const fired = await checkWatchTrigger(spec, steady.state, d, "/repo");
		expect(fired.changed).toBe(true);
		expect(fired.note).toContain("/repo/a.txt");
	});

	test("command: nonzero exit is a check failure, never a fire", async () => {
		const spec: WatchSpec = { kind: "command", command: "make check" };
		const seeded = await checkWatchTrigger(
			spec,
			undefined,
			deps({ runCommand: async () => ({ exitCode: 0, stdout: "v1", stderr: "" }) }),
			"/repo",
		);
		const failed = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({ runCommand: async () => ({ exitCode: 2, stdout: "v2", stderr: "boom" }) }),
			"/repo",
		);
		expect(failed.changed).toBe(false);
		expect(failed.error).toContain("boom");
		expect(failed.state.fingerprint).toBe(seeded.state.fingerprint);
		const changed = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({ runCommand: async () => ({ exitCode: 0, stdout: "v2", stderr: "" }) }),
			"/repo",
		);
		expect(changed.changed).toBe(true);
	});

	test("http: status or body change fires; fetch failure and non-2xx do not", async () => {
		const spec: WatchSpec = { kind: "http", url: "https://example.com/health" };
		const seeded = await checkWatchTrigger(spec, undefined, deps(), "/repo");
		const steady = await checkWatchTrigger(spec, seeded.state, deps(), "/repo");
		expect(steady.changed).toBe(false);
		const moved = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({ fetchHttp: async () => ({ status: 204, body: "ok" }) }),
			"/repo",
		);
		expect(moved.changed).toBe(true);
		const httpError = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({ fetchHttp: async () => ({ status: 500, body: "ok" }) }),
			"/repo",
		);
		expect(httpError.changed).toBe(false);
		expect(httpError.error).toContain("500");
		expect(httpError.state.fingerprint).toBe(seeded.state.fingerprint);
		const failed = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({
				fetchHttp: async () => {
					throw new Error("ECONNREFUSED");
				},
			}),
			"/repo",
		);
		expect(failed.changed).toBe(false);
		expect(failed.error).toContain("ECONNREFUSED");
	});

	test("tool: seed, steady, change fires; literal args passed verbatim", async () => {
		const spec: WatchSpec = { kind: "tool", toolName: "get_status", args: { repo: "musepi", deep: { n: 1 } } };
		let result: unknown = { content: [{ type: "text", text: "v1" }] };
		const calls: Array<{ server: string; name: string; args: Record<string, unknown> }> = [];
		const d = deps({
			watchToolPort: () => ({
				listTools: async () => [{ server: "github", name: "get_status", readOnly: true }],
				callTool: async (server: string, name: string, args: Record<string, unknown>) => {
					calls.push({ server, name, args });
					return result;
				},
			}),
		});
		const seeded = await checkWatchTrigger(spec, undefined, d, "/repo");
		expect(seeded).toMatchObject({ changed: false, seeded: true });
		const steady = await checkWatchTrigger(spec, seeded.state, d, "/repo");
		expect(steady.changed).toBe(false);
		result = { content: [{ type: "text", text: "v2" }] };
		const fired = await checkWatchTrigger(spec, steady.state, d, "/repo");
		expect(fired.changed).toBe(true);
		expect(fired.note).toContain("tool output changed");
		expect(calls).toHaveLength(3);
		expect(calls[0]).toEqual({
			server: "github",
			name: "get_status",
			args: { repo: "musepi", deep: { n: 1 } },
		});
	});

	test("tool: not found / not read-only / no port fail the check and never call", async () => {
		const spec: WatchSpec = { kind: "tool", toolName: "danger", args: {} };
		let calls = 0;
		const okPort = {
			listTools: async () => [{ server: "s", name: "danger", readOnly: true }],
			callTool: async () => {
				calls += 1;
				return { content: [] };
			},
		};
		const seeded = await checkWatchTrigger(spec, undefined, deps({ watchToolPort: () => okPort }), "/repo");
		expect(seeded.state.fingerprint).toBeTruthy();

		const missing = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({ watchToolPort: () => ({ listTools: async () => [], callTool: async () => ({}) }) }),
			"/repo",
		);
		expect(missing.changed).toBe(false);
		expect(missing.error).toContain("danger");
		expect(missing.state.fingerprint).toBe(seeded.state.fingerprint);

		const writable = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({
				watchToolPort: () => ({
					listTools: async () => [{ server: "s", name: "danger", readOnly: false }],
					callTool: async () => {
						calls += 1;
						return {};
					},
				}),
			}),
			"/repo",
		);
		expect(writable.changed).toBe(false);
		expect(writable.error).toContain("read-only");
		expect(calls).toBe(1); // only the seed call ran

		const noPort = await checkWatchTrigger(spec, seeded.state, deps(), "/repo");
		expect(noPort.changed).toBe(false);
		expect(noPort.error).toContain("no connected MCP");
	});

	test("tool: call throw and isError envelope keep the fingerprint", async () => {
		const spec: WatchSpec = { kind: "tool", toolName: "flaky", args: {} };
		const seeded = await checkWatchTrigger(
			spec,
			undefined,
			deps({
				watchToolPort: () => ({
					listTools: async () => [{ server: "s", name: "flaky", readOnly: true }],
					callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
				}),
			}),
			"/repo",
		);
		const threw = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({
				watchToolPort: () => ({
					listTools: async () => [{ server: "s", name: "flaky", readOnly: true }],
					callTool: async () => {
						throw new Error("socket hang up");
					},
				}),
			}),
			"/repo",
		);
		expect(threw.changed).toBe(false);
		expect(threw.error).toContain("socket hang up");
		expect(threw.state.fingerprint).toBe(seeded.state.fingerprint);

		const isErr = await checkWatchTrigger(
			spec,
			seeded.state,
			deps({
				watchToolPort: () => ({
					listTools: async () => [{ server: "s", name: "flaky", readOnly: true }],
					callTool: async () => ({ content: [{ type: "text", text: "upstream boom" }], isError: true }),
				}),
			}),
			"/repo",
		);
		expect(isErr.changed).toBe(false);
		expect(isErr.error).toContain("upstream boom");
	});

	test("tool track: untracked-field noise ignored, item changes fire with names", async () => {
		const spec: WatchSpec = { kind: "tool", toolName: "list_issues", args: {}, track: ["id", "status"] };
		let items: unknown = [
			{ id: "a", name: "Alpha", status: "open", snippet: "one" },
			{ id: "b", name: "Beta", status: "open", snippet: "two" },
		];
		const d = deps({
			watchToolPort: () => ({
				listTools: async () => [{ server: "s", name: "list_issues", readOnly: true }],
				callTool: async () => ({ content: [{ type: "text", text: JSON.stringify({ items }) }] }),
			}),
		});
		const seeded = await checkWatchTrigger(spec, undefined, d, "/repo");
		expect(seeded).toMatchObject({ changed: false, seeded: true });
		expect(seeded.state.entries).toMatchObject({ a: expect.stringContaining("item:"), b: expect.any(String) });

		// Snippet-only change: tracked fields identical → no fire.
		items = [
			{ id: "a", name: "Alpha", status: "open", snippet: "CHANGED" },
			{ id: "b", name: "Beta", status: "open", snippet: "two" },
		];
		const noise = await checkWatchTrigger(spec, seeded.state, d, "/repo");
		expect(noise.changed).toBe(false);

		// Status change on a, b removed, c added → fires and names all three.
		items = [
			{ id: "a", name: "Alpha", status: "closed", snippet: "CHANGED" },
			{ id: "c", name: "Gamma", status: "open", snippet: "three" },
		];
		const fired = await checkWatchTrigger(spec, noise.state, d, "/repo");
		expect(fired.changed).toBe(true);
		expect(fired.note).toContain("Updated: Alpha");
		expect(fired.note).toContain("New: Gamma");
		expect(fired.note).toContain("Gone: Beta");
	});

	test("tool track: non-JSON text result is a check failure, fingerprint kept", async () => {
		const spec: WatchSpec = { kind: "tool", toolName: "list_issues", args: {}, track: ["id", "status"] };
		const d = deps({
			watchToolPort: () => ({
				listTools: async () => [{ server: "s", name: "list_issues", readOnly: true }],
				callTool: async () => ({ content: [{ type: "text", text: "plain prose, not json" }] }),
			}),
		});
		const outcome = await checkWatchTrigger(spec, { fingerprint: "prev123" }, d, "/repo");
		expect(outcome.changed).toBe(false);
		expect(outcome.error).toContain("not JSON");
		expect(outcome.state.fingerprint).toBe("prev123");
	});

	test("command/http track: JSON items compared by tracked fields only", async () => {
		const cmdSpec: WatchSpec = { kind: "command", command: "list", track: ["id", "status"] };
		let stdout = JSON.stringify([{ id: 1, status: "open", at: "t1" }]);
		const cmdSeeded = await checkWatchTrigger(
			cmdSpec,
			undefined,
			deps({ runCommand: async () => ({ exitCode: 0, stdout, stderr: "" }) }),
			"/repo",
		);
		stdout = JSON.stringify([{ id: 1, status: "open", at: "t2" }]);
		const cmdNoise = await checkWatchTrigger(
			cmdSpec,
			cmdSeeded.state,
			deps({ runCommand: async () => ({ exitCode: 0, stdout, stderr: "" }) }),
			"/repo",
		);
		expect(cmdNoise.changed).toBe(false);
		stdout = JSON.stringify([{ id: 1, status: "done", at: "t2" }]);
		const cmdFired = await checkWatchTrigger(
			cmdSpec,
			cmdNoise.state,
			deps({ runCommand: async () => ({ exitCode: 0, stdout, stderr: "" }) }),
			"/repo",
		);
		expect(cmdFired.changed).toBe(true);
		expect(cmdFired.note).toContain("Updated: 1");

		const httpSpec: WatchSpec = { kind: "http", url: "https://example.com/feed", track: ["id", "status"] };
		const httpSeeded = await checkWatchTrigger(
			httpSpec,
			undefined,
			deps({ fetchHttp: async () => ({ status: 200, body: '{"items":[{"id":"x","status":"open","ts":1}]}' }) }),
			"/repo",
		);
		const httpBad = await checkWatchTrigger(
			httpSpec,
			httpSeeded.state,
			deps({ fetchHttp: async () => ({ status: 200, body: "not json" }) }),
			"/repo",
		);
		expect(httpBad.changed).toBe(false);
		expect(httpBad.error).toContain("not JSON");
		expect(httpBad.state.fingerprint).toBe(httpSeeded.state.fingerprint);
	});
});

describe("chat trigger parse + match (#W249)", () => {
	const event = {
		fromBotId: "hagen",
		channelId: "dm-hagen-leo",
		channelName: "Hagen ↔ Leo",
		text: "Ship the invoice draft please",
	};

	test("parses a chat trigger with bot, channel, phrases and where; legacy shapes untouched", () => {
		const parsed = parseCronTriggers([
			{
				kind: "chat",
				fromBotId: "hagen",
				channel: "dm-hagen-leo",
				contains: [" invoice "],
				where: { from: ["hagen"], channel: ["DM-HAGEN-LEO"] },
			},
		]);
		expect(parsed).toEqual({
			triggers: [
				{
					kind: "chat",
					fromBotId: "hagen",
					channel: "dm-hagen-leo",
					contains: ["invoice"],
					where: { from: ["hagen"], channel: ["DM-HAGEN-LEO"] },
				},
			],
		});
		// 存量: bare legacy schedule still wraps exactly as before.
		expect(parseCronTriggers(undefined, { kind: "daily", time: "09:00" })).toEqual({
			triggers: [{ kind: "schedule", schedule: expect.objectContaining({ kind: "daily", time: "09:00" }) }],
		});
	});

	test("rejects an empty chat trigger, bad caps, and where fields outside the chat set", () => {
		expect(parseCronTriggers([{ kind: "chat" }])).toMatchObject({
			error: expect.stringContaining("chat trigger needs"),
		});
		expect(
			parseCronTriggers([{ kind: "chat", contains: Array.from({ length: 11 }, (_, i) => `p${i}`) }]),
		).toMatchObject({ error: expect.stringContaining("at most 10") });
		expect(parseCronTriggers([{ kind: "chat", where: { subject: ["x"] } }])).toMatchObject({
			error: expect.stringContaining("fields are from, channel"),
		});
	});

	test("matches by bot, channel, phrase and whole-value where; every given condition must pass", () => {
		const trigger: ChatTrigger = {
			kind: "chat",
			fromBotId: "hagen",
			contains: ["draft"],
			where: { channel: ["dm-hagen-leo"] },
		};
		expect(chatTriggerMatches(trigger, event)).toBe(true);
		expect(chatTriggerMatches(trigger, { ...event, fromBotId: "leo" })).toBe(false);
		expect(chatTriggerMatches(trigger, { ...event, text: "Ship the invoice please" })).toBe(false);
		expect(chatTriggerMatches(trigger, { ...event, channelId: "room-9", channelName: "Other" })).toBe(false);
		// Whole-value: `hagen` must not match `hagen2`; channel matches the name too.
		expect(chatTriggerMatches({ kind: "chat", where: { from: ["hage"] } }, event)).toBe(false);
		expect(chatTriggerMatches({ kind: "chat", channel: "hagen ↔ leo" }, event)).toBe(true);
		// Phrase matching is case-folded substring.
		expect(chatTriggerMatches({ kind: "chat", contains: ["INVOICE DRAFT"] }, event)).toBe(true);
	});

	test("filters without their trigger are refused (schedule/watch carrying contains)", () => {
		expect(
			parseCronTriggers([{ kind: "schedule", schedule: { kind: "daily", time: "09:00" }, contains: ["x"] }]),
		).toMatchObject({ error: expect.stringContaining("need a chat, channel, mail, git or webhook trigger") });
		expect(
			parseCronTriggers([{ kind: "watch", watch: { kind: "files", paths: ["/a"] }, where: { from: ["x"] } }]),
		).toMatchObject({ error: expect.stringContaining("need a chat, channel, mail, git or webhook trigger") });
	});

	test("git/webhook parse as event filters and never compute a next run", () => {
		const parsed = parseCronTriggers([
			{ kind: "git", contains: ["release"], where: { action: ["published"], branch: ["main"] } },
			{ kind: "webhook", where: { invoice: ["paid"] } },
		]);
		expect(parsed).toEqual({
			triggers: [
				{ kind: "git", contains: ["release"], where: { action: ["published"], branch: ["main"] } },
				{ kind: "webhook", where: { invoice: ["paid"] } },
			],
		});
		expect(parseCronTriggers([{ kind: "git", where: { subject: ["x"] } }])).toMatchObject({
			error: expect.stringContaining("a git event's fields are"),
		});
		if (!("error" in parsed)) {
			const eventTask: CronTask = { ...task({ kind: "daily", time: "09:00" }), triggers: parsed.triggers };
			expect(computeNextRun(eventTask, FROM)).toBeNull();
		}
	});
});

describe("channel trigger parse + match", () => {
	test("parses whole-value fields trimmed, plus contains/regex/where", () => {
		expect(
			parseCronTriggers([
				{
					kind: "channel",
					channel: " Telegram ",
					chat: "-1001",
					sender: "u42",
					contains: ["Invoice"],
					regex: "inv[- ]?\\d+",
					where: { channel: ["telegram", "discord"] },
				},
			]),
		).toEqual({
			triggers: [
				{
					kind: "channel",
					channel: "Telegram",
					chat: "-1001",
					sender: "u42",
					contains: ["Invoice"],
					regex: "inv[- ]?\\d+",
					where: { channel: ["telegram", "discord"] },
				},
			],
		});
	});

	test("an unconditional channel trigger and a broken regex are refused whole", () => {
		expect(parseCronTriggers([{ kind: "channel" }])).toMatchObject({
			error: expect.stringContaining("channel trigger needs"),
		});
		expect(parseCronTriggers([{ kind: "channel", regex: "([invalid" }])).toMatchObject({
			error: expect.stringContaining("not a valid regular expression"),
		});
		expect(parseCronTriggers([{ kind: "channel", where: { subject: ["x"] } }])).toMatchObject({
			error: expect.stringContaining("fields are"),
		});
	});

	test("every given condition must pass; contains is any-of, where lists OR, fields AND", () => {
		const trigger = {
			kind: "channel" as const,
			channel: "telegram",
			chat: "-1001",
			sender: "U42",
			contains: ["missing", "invoice"],
			regex: "INV[- ]?\\d+",
			where: { channel: ["discord", "Telegram"] },
		};
		const event = { channel: "Telegram", chatId: "-1001", sender: "u42", text: "new invoice INV-81 ready" };
		expect(channelTriggerMatches(trigger, event)).toBe(true);
		// Wrong chat, wrong sender, absent sender, and a regex miss each veto.
		expect(channelTriggerMatches(trigger, { ...event, chatId: "-2002" })).toBe(false);
		expect(channelTriggerMatches(trigger, { ...event, sender: "u99" })).toBe(false);
		expect(channelTriggerMatches(trigger, { ...event, sender: undefined })).toBe(false);
		expect(channelTriggerMatches(trigger, { ...event, text: "invoice ready" })).toBe(false);
		expect(channelTriggerMatches(trigger, { ...event, channel: "feishu" })).toBe(false);
	});
});

describe("mail trigger parse + match", () => {
	test("parses account/mailbox/from/subject and clamps the cadence", () => {
		expect(
			parseCronTriggers([
				{
					kind: "mail",
					account: "user",
					mailbox: "INBOX",
					from: "billing",
					subject: "Invoice",
					everyMinutes: 99999,
				},
			]),
		).toEqual({
			triggers: [
				{
					kind: "mail",
					account: "user",
					mailbox: "INBOX",
					from: "billing",
					subject: "Invoice",
					everyMinutes: 1440,
				},
			],
		});
		const defaulted = parseCronTriggers([{ kind: "mail" }]);
		expect(
			"triggers" in defaulted && defaulted.triggers[0]?.kind === "mail" ? defaulted.triggers[0].everyMinutes : null,
		).toBe(15);
	});

	test("from/subject are substrings, mailbox whole-value, where narrows per field", () => {
		const trigger = {
			kind: "mail" as const,
			from: "BILLING",
			subject: "invoice",
			mailbox: "inbox",
			contains: ["overdue"],
			everyMinutes: 15,
		};
		const mail = {
			account: "acct-1",
			mailbox: "INBOX",
			from: "Billing <billing@x.test>",
			subject: "Invoice #9 overdue",
			text: "Invoice #9 overdue\nBilling <billing@x.test>",
		};
		expect(mailTriggerMatches(trigger, mail)).toBe(true);
		expect(mailTriggerMatches(trigger, { ...mail, mailbox: "Archive" })).toBe(false);
		expect(mailTriggerMatches(trigger, { ...mail, from: "someone@x.test" })).toBe(false);
		expect(mailTriggerMatches({ ...trigger, where: { account: ["acct-2", "acct-1"] } }, mail)).toBe(true);
		expect(mailTriggerMatches({ ...trigger, where: { account: ["acct-2"] } }, mail)).toBe(false);
		// Without an explicit text, subject+from is the haystack for contains/regex.
		expect(mailTriggerMatches(trigger, { ...mail, text: undefined })).toBe(true);
	});

	test("a bad regex is refused at parse time, never at fire time", () => {
		expect(parseCronTriggers([{ kind: "mail", from: "x", regex: "(*" }])).toMatchObject({
			error: expect.stringContaining("not a valid regular expression"),
		});
	});
});

describe("git/webhook regex filter", () => {
	test("regex parses beside contains and vetoes non-matching deliveries", () => {
		const parsed = parseCronTriggers([{ kind: "webhook", regex: "hook-\\d+", contains: ["deploy"] }]);
		expect(parsed).toEqual({ triggers: [{ kind: "webhook", contains: ["deploy"], regex: "hook-\\d+" }] });
		if ("triggers" in parsed && parsed.triggers[0]?.kind === "webhook") {
			const trigger = parsed.triggers[0];
			const event = (text: string) => ({ text, field: () => undefined });
			expect(webhookTriggerMatches(trigger, event("deploy hook-12 done"))).toBe(true);
			expect(webhookTriggerMatches(trigger, event("deploy blocked"))).toBe(false);
		}
	});
});
