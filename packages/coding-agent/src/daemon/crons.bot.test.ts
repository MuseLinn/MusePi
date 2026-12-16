import { afterEach, describe, expect, it } from "bun:test";
import { isolateConfigRootForTest, restoreConfigRootForTest } from "../../test/helpers/isolate-agent-dir";
import { type CronTask, loadCronTasks, saveCronTasks } from "./crons";
import { ScheduleService } from "./services/schedule-service";

/**
 * A scheduled task can belong to a bot.
 *
 * The distinction is not cosmetic: a task without an owner fires in a fresh
 * anonymous session, while an owned one runs a turn in that bot's ONE
 * continuous conversation — its persona, model and working folder included.
 * Two things have to hold for that to be true after a restart, and they are
 * easy to break independently:
 *
 *  1. the write path must carry `botId` (`mergeCronTask`), and
 *  2. the READ whitelist (`sanitizeCronTask`) must accept it back, or the
 *     owner vanishes on the next launch and the routine silently becomes
 *     anonymous.
 *
 * The store is a file under the config root, so every case isolates that root:
 * a suite writing the real `~/.musepi/crons.json` is how "deleted tasks come
 * back" happens.
 */

const isolated: string[] = [];
afterEach(async () => {
	while (isolated.length > 0) await restoreConfigRootForTest(isolated.pop()!);
});

async function freshConfigRoot(): Promise<void> {
	isolated.push(await isolateConfigRootForTest("crons-bot-"));
}

const task = (overrides: Partial<CronTask> = {}): CronTask => ({
	id: "cron-1",
	name: "Morning sweep",
	enabled: true,
	triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
	prompt: "check the queue",
	cwd: "/tmp/elsewhere",
	state: { createdAt: 1 },
	...overrides,
});

describe("a scheduled task's bot owner", () => {
	it("survives a save and a reload", async () => {
		await freshConfigRoot();
		saveCronTasks([task({ botId: "hagen" })]);
		// The reload goes through `sanitizeCronTask`, which is a whitelist: a
		// field missing from it is lost on the next launch even though the file
		// on disk still contains it.
		expect(loadCronTasks()).toEqual([expect.objectContaining({ id: "cron-1", botId: "hagen" })]);
	});

	it("stays absent for a task that never had one", async () => {
		await freshConfigRoot();
		saveCronTasks([task()]);
		const [loaded] = loadCronTasks();
		// Absent rather than an empty string: "" would be a bot id the daemon
		// would then try to resolve, and fail on, at run time.
		expect(loaded && "botId" in loaded ? loaded.botId : undefined).toBeUndefined();
	});

	it("disableForBot stops the deleted bot's routines and leaves others enabled", async () => {
		await freshConfigRoot();
		saveCronTasks([
			task({ id: "cron-bot", botId: "hagen" }),
			task({ id: "cron-other", botId: "leo" }),
			task({ id: "cron-anon" }),
		]);
		const service = new ScheduleService({
			createSession: async () => ({ sessionId: "s" }),
			get: () => undefined,
			deleteSession: async () => {},
			onCronsChanged: () => {},
		});
		service.start();
		try {
			expect(service.disableForBot("hagen")).toBe(1);
			const byId = new Map(loadCronTasks().map(loaded => [loaded.id, loaded.enabled]));
			expect(byId.get("cron-bot")).toBe(false);
			expect(byId.get("cron-other")).toBe(true);
			expect(byId.get("cron-anon")).toBe(true);
			// Idempotent: a second scrub disables nothing new.
			expect(service.disableForBot("hagen")).toBe(0);
		} finally {
			service.stop();
		}
	});

	it("never deletes a bot routine's sessions on cron.delete, even when cleanup=delete is sent; plain tasks still do", async () => {
		await freshConfigRoot();
		saveCronTasks([
			task({
				id: "cron-bot",
				create: { botId: "hagen" },
				target: { kind: "new_once" },
				state: { createdAt: 1, lastSessionId: "bot-chat-session" },
			}),
			task({ id: "cron-plain", state: { createdAt: 2, lastSessionId: "plain-session" } }),
		]);
		const deleted: string[] = [];
		const service = new ScheduleService({
			createSession: async () => ({ sessionId: "s" }),
			get: () => undefined,
			deleteSession: async sessionId => {
				deleted.push(sessionId);
			},
			onCronsChanged: () => {},
		});
		service.start();
		try {
			await service.deleteTask({ id: "cron-bot", cleanup: "delete" });
			// The bot routine is removed; its bot conversation is untouched.
			expect(deleted).toEqual([]);
			expect(loadCronTasks().map(loaded => loaded.id)).toEqual(["cron-plain"]);
			// The normal task cleanup is unchanged.
			await service.deleteTask({ id: "cron-plain", cleanup: "delete" });
			expect(deleted).toEqual(["plain-session"]);
			expect(loadCronTasks()).toEqual([]);
		} finally {
			service.stop();
		}
	});

	it("disableForSessions stops routines delivering into a deleted group's sessions (#W270)", async () => {
		await freshConfigRoot();
		saveCronTasks([
			task({ id: "cron-group", target: { kind: "session", sessionId: "room-s1" } }),
			task({ id: "cron-once", target: { kind: "new_once", createdSessionId: "room-s2" } }),
			task({ id: "cron-other", target: { kind: "session", sessionId: "elsewhere" } }),
			task({ id: "cron-anon" }),
		]);
		const service = new ScheduleService({
			createSession: async () => ({ sessionId: "s" }),
			get: () => undefined,
			deleteSession: async () => {},
			onCronsChanged: () => {},
		});
		service.start();
		try {
			expect(service.disableForSessions(["room-s1", "room-s2"])).toBe(2);
			const byId = new Map(loadCronTasks().map(loaded => [loaded.id, loaded.enabled]));
			expect(byId.get("cron-group")).toBe(false);
			expect(byId.get("cron-once")).toBe(false);
			expect(byId.get("cron-other")).toBe(true);
			expect(byId.get("cron-anon")).toBe(true);
			expect(service.disableForSessions(["room-s1"])).toBe(0);
		} finally {
			service.stop();
		}
	});

	it("keeps a bot-owned task's own cwd in the file, even though the run ignores it", async () => {
		// The editor still stores what it shows. The run path sends `botId`
		// alone because the host refuses a caller-supplied cwd beside it — the
		// identity owns the workspace — so this field is display, not routing.
		await freshConfigRoot();
		saveCronTasks([task({ botId: "hagen", cwd: "/tmp/project" })]);
		expect(loadCronTasks()[0]?.cwd).toBe("/tmp/project");
	});

	it("a routine firing refused by the update admission lock keeps the task and its next run (#W324)", async () => {
		await freshConfigRoot();
		saveCronTasks([task()]);
		const service = new ScheduleService({
			createSession: async () => {
				throw new Error("UPDATE_RESTART_PENDING: MusePi is restarting to install an update; retry in a moment");
			},
			get: () => undefined,
			deleteSession: async () => {},
			onCronsChanged: () => {},
		});
		service.start();
		try {
			service.runNow({ id: "cron-1" });
			// #cronRun is fire-and-forget; let the refusal land.
			for (let i = 0; i < 10; i++) await Promise.resolve();
			const [reloaded] = loadCronTasks();
			expect(reloaded?.id).toBe("cron-1");
			expect(reloaded?.enabled).toBe(true);
			// The occurrence was refused, not consumed silently: the run is
			// recorded as an error and the next run is already scheduled.
			expect(reloaded?.state.lastStatus).toBe("error");
			expect(reloaded?.state.lastError).toContain("UPDATE_RESTART_PENDING");
			expect(reloaded?.state.nextRunAt).toBeGreaterThan(0);
		} finally {
			service.stop();
		}
	});
});
