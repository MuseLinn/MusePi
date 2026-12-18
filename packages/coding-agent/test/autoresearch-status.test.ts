import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { TempDir } from "@musepi/pi-utils";
import { readAutoresearchStatus } from "../src/autoresearch/status";
import { closeAllAutoresearchStorages, openAutoresearchStorage } from "../src/autoresearch/storage";

describe("autoresearch.status RPC reader", () => {
	let dbDir: TempDir;
	let cwdDir: TempDir;

	beforeEach(() => {
		dbDir = TempDir.createSync("@pi-autoresearch-status-db-");
		cwdDir = TempDir.createSync("@pi-autoresearch-status-cwd-");
		process.env.MUSEPI_AUTORESEARCH_DB_DIR = dbDir.path();
	});

	afterEach(() => {
		delete process.env.MUSEPI_AUTORESEARCH_DB_DIR;
		closeAllAutoresearchStorages();
		cwdDir.removeSync();
		dbDir.removeSync();
	});

	it("returns the active session recorded on an autoresearch/* branch", async () => {
		const storage = await openAutoresearchStorage(cwdDir.path());
		const session = storage.openSession({
			name: "cache probe",
			goal: "cut latency",
			primaryMetric: "ms",
			metricUnit: "ms",
			direction: "lower",
			preferredCommand: "bash autoresearch.sh",
			branch: "autoresearch/cache-probe-20261219",
			baselineCommit: "abc123",
			maxIterations: 20,
			scopePaths: ["src/cache.ts"],
			offLimits: ["vendor"],
			constraints: ["no api break"],
			secondaryMetrics: ["rss"],
		});
		storage.closeSession(session.id);
		const reopened = storage.openSession({
			name: "second probe",
			goal: "cut more",
			primaryMetric: "ms",
			metricUnit: "ms",
			direction: "lower",
			preferredCommand: "bash autoresearch.sh",
			branch: "autoresearch/second-probe-20261219",
			baselineCommit: "def456",
			maxIterations: null,
			scopePaths: [],
			offLimits: [],
			constraints: [],
			secondaryMetrics: [],
		});

		const status = await readAutoresearchStatus(cwdDir.path());
		expect(status.active).toMatchObject({
			branch: "autoresearch/second-probe-20261219",
			goal: "cut more",
			primaryMetric: "ms",
			metricUnit: "ms",
			direction: "lower",
			currentSegment: 0,
		});
		expect(status.runs).toEqual([]);
		expect(reopened.id).toBeGreaterThan(session.id);
	});

	it("returns the empty payload when no storage or active session exists", async () => {
		expect(await readAutoresearchStatus(cwdDir.path())).toEqual({ active: null, runs: [] });
		const storage = await openAutoresearchStorage(cwdDir.path());
		expect(await readAutoresearchStatus(cwdDir.path())).toEqual({ active: null, runs: [] });
		storage.close();
	});
});
