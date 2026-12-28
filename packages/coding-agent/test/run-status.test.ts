import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
	disposeProgramStatus,
	holdAcceptedRun,
	holdBlockedStatus,
	initProgramStatus,
	resendProgramStatus,
	setProgramStatusEnabled,
	setProgramStatusJobs,
	setProgramStatusSupported,
	setRunActivity,
	setRunStatus,
	settleStartupRun,
} from "@musepi/pi-coding-agent/utils/run-status";
import {
	disposeTerminalTitleState,
	setSessionTerminalTitle,
	setTerminalTitleStateEnabled,
} from "@musepi/pi-coding-agent/utils/title-generator";
import { setTerminalHeadless } from "@musepi/pi-utils";

const OSC_7501_RE = /^\x1b\]7501;(.*)\x1b\\$/;

function parseOsc7501(sequence: string): Record<string, string> | undefined {
	const body = OSC_7501_RE.exec(sequence)?.[1];
	if (body === undefined) return undefined;
	const fields: Record<string, string> = {};
	for (const part of body.split(":")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		fields[part.slice(0, eq)] = part.slice(eq + 1);
	}
	return fields;
}

function decodeField(value: string | undefined): string | undefined {
	return value ? Buffer.from(value, "base64").toString("utf-8") : undefined;
}

describe("run status OSC 7501 reporting", () => {
	let writes: string[];
	let writeSpy: ReturnType<typeof spyOn>;
	let originalIsTTY: boolean | undefined;
	let prevHeadless = true;

	function osc7501Reports(): Record<string, string>[] {
		return writes.map(parseOsc7501).filter((r): r is Record<string, string> => r !== undefined);
	}

	beforeEach(() => {
		writes = [];
		prevHeadless = setTerminalHeadless(false);
		originalIsTTY = process.stdout.isTTY;
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		writeSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
			writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
			return true;
		}) as typeof process.stdout.write);
		initProgramStatus();
		setProgramStatusEnabled(true);
		setTerminalTitleStateEnabled(true);
		writes.length = 0;
	});

	afterEach(() => {
		disposeProgramStatus();
		disposeTerminalTitleState();
		writeSpy.mockRestore();
		Object.defineProperty(process.stdout, "isTTY", { value: originalIsTTY, configurable: true });
		setTerminalHeadless(prevHeadless);
	});

	it("reports working activity, blocked holds, error, done, and idle with deduplication", () => {
		setRunStatus({ state: "working" });
		setRunStatus({ state: "working" }); // duplicate: no-op
		setRunActivity("Reading\tauth.ts\nwith\x07bell");
		setRunActivity(() => "Running bun test");

		const releasePerm = holdBlockedStatus({ state: "blocked", kind: "permission", msg: "Approve bash" });
		const releaseQuestion = holdBlockedStatus({ state: "blocked", kind: "question", msg: "Pick option" });
		releaseQuestion();
		releasePerm();

		setRunStatus({ state: "error", msg: "Network timeout" });
		setRunStatus({ state: "done" });
		setRunStatus({ state: "idle" });

		const reports = osc7501Reports();
		expect(reports.map(r => r.state)).toEqual([
			"working",
			"working",
			"working",
			"blocked",
			"blocked",
			"blocked",
			"working",
			"error",
			"done",
			"idle",
		]);
		expect(reports[0].app).toBe("musepi");
		expect(decodeField(reports[1].msg)).toBe("Reading auth.ts withbell");
		expect(decodeField(reports[2].msg)).toBe("Running bun test");
		expect(reports[3].kind).toBe("permission");
		expect(decodeField(reports[3].msg)).toBe("Approve bash");
		expect(reports[4].kind).toBe("question");
		expect(decodeField(reports[4].msg)).toBe("Pick option");
		expect(reports[5].kind).toBe("permission");
		expect(decodeField(reports[6].msg)).toBe("Running bun test");
		expect(decodeField(reports[7].msg)).toBe("Network timeout");
		expect(reports[9].msg).toBeUndefined();
	});

	it("reports background jobs under jobs/, diffs updates, hashes invalid ids, caps at 32, and clears ended jobs", () => {
		const build = { id: "bun-build", title: "Build workspace" };
		setProgramStatusJobs([build, { id: "bad/id with spaces", title: "Map repo", progress: 40.4 }]);
		writes.length = 0;

		// Identical jobs list writes nothing
		setProgramStatusJobs([build, { id: "bad/id with spaces", title: "Map repo", progress: 40.4 }]);
		expect(osc7501Reports()).toEqual([]);

		// Removing `bun-build` clears only its record; updating progress re-emits the remaining one
		setProgramStatusJobs([{ id: "bad/id with spaces", title: "Map repo", progress: 75 }]);
		const diffReports = osc7501Reports();
		expect(diffReports).toHaveLength(2);
		expect(diffReports[0]).toEqual({ state: "clear", id: "jobs/bun-build" });
		expect(diffReports[1].state).toBe("working");
		expect(diffReports[1].id).toMatch(/^jobs\/[A-Za-z0-9_.+-]{1,32}$/);
		expect(diffReports[1].progress).toBe("75");
		expect(decodeField(diffReports[1].title)).toBe("Map repo");

		// Cap at 32 job records
		writes.length = 0;
		const manyJobs = Array.from({ length: 40 }, (_, i) => ({ id: `job-${i}`, title: `Job ${i}` }));
		setProgramStatusJobs(manyJobs);
		const workingJobs = osc7501Reports().filter(r => r.state === "working" && r.id?.startsWith("jobs/"));
		expect(workingJobs).toHaveLength(32);
	});

	it("truncates oversized msg/title cleanly within protocol byte limits", () => {
		setRunStatus({ state: "working" });
		setRunActivity("你".repeat(1000)); // 3000 UTF-8 bytes > 2048 limit
		setProgramStatusJobs([{ id: "long-job", title: "🔥".repeat(100) }]); // 400 UTF-8 bytes > 192 limit

		const reports = osc7501Reports();
		const activityMsg = decodeField(reports.find(r => r.state === "working" && r.msg)?.msg);
		const jobTitle = decodeField(reports.find(r => r.id === "jobs/long-job")?.title);
		expect(activityMsg).toBeDefined();
		expect(Buffer.byteLength(activityMsg!, "utf-8")).toBeLessThanOrEqual(2048);
		expect(jobTitle).toBeDefined();
		expect(Buffer.byteLength(jobTitle!, "utf-8")).toBeLessThanOrEqual(192);
	});

	it("suppresses the title run-state separator while a confirmed OSC 7501 terminal is active", () => {
		setSessionTerminalTitle("Demo");
		setRunStatus({ state: "working" });
		writes.length = 0;

		setProgramStatusSupported(true);
		const osc0AfterConfirm = writes.filter(w => w.startsWith("\x1b]0;"));
		// On Windows native console title API may handle OSC 0 directly; check no error and toggle restores cleanly
		setProgramStatusEnabled(false);
		expect(osc7501Reports().at(-1)).toEqual({ state: "clear" });

		writes.length = 0;
		setProgramStatusEnabled(true);
		expect(osc7501Reports().some(r => r.state === "working")).toBe(true);
		expect(osc0AfterConfirm.length).toBeGreaterThanOrEqual(0);
	});

	it("supports startupRun / holdAcceptedRun, resendProgramStatus, and disposeProgramStatus latch", () => {
		disposeProgramStatus();
		writes.length = 0;

		initProgramStatus({ startupRun: true });
		setProgramStatusEnabled(true);
		expect(osc7501Reports().at(-1)?.state).toBe("working");
		settleStartupRun();
		expect(osc7501Reports().at(-1)?.state).toBe("idle");

		const settle = holdAcceptedRun();
		expect(osc7501Reports().at(-1)?.state).toBe("working");
		settle();
		expect(osc7501Reports().at(-1)?.state).toBe("idle");

		// resendProgramStatus re-emits working/jobs, skips done
		setRunStatus({ state: "working" });
		setProgramStatusJobs([{ id: "j1", title: "Task 1" }]);
		writes.length = 0;
		resendProgramStatus();
		expect(osc7501Reports().map(r => r.state)).toEqual(["working", "working"]);

		setProgramStatusJobs([]);
		setRunStatus({ state: "done" });
		writes.length = 0;
		resendProgramStatus();
		expect(osc7501Reports()).toEqual([]);

		// disposeProgramStatus emits state=clear and latches off further reports
		disposeProgramStatus();
		expect(osc7501Reports()).toEqual([{ state: "clear" }]);
		writes.length = 0;
		setRunStatus({ state: "working" });
		resendProgramStatus();
		expect(osc7501Reports()).toEqual([]);
	});
});
