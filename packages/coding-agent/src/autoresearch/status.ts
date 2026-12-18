import { openAutoresearchStorageIfExists } from "./storage";

/** Desktop `/autoresearch` panel payload: any active session plus its run history. */
export async function readAutoresearchStatus(cwd: string): Promise<{
	active: {
		branch: string | null;
		goal: string | null;
		primaryMetric: string;
		metricUnit: string;
		direction: "lower" | "higher";
		preferredCommand: string | null;
		currentSegment: number;
		maxIterations: number | null;
		notes: string;
		createdAt: number;
	} | null;
	runs: Array<{
		segment: number;
		command: string;
		status: "keep" | "discard" | "crash" | "checks_failed" | null;
		startedAt: number;
		durationMs: number | null;
		exitCode: number | null;
		timedOut: boolean;
		metric: number | null;
		metrics: Record<string, number> | null;
	}>;
}> {
	const storage = await openAutoresearchStorageIfExists(cwd);
	if (!storage) return { active: null, runs: [] };
	// The most recently active session may live on an `autoresearch/*` branch;
	// the desktop panel is global to this project, so it reads the latest open
	// session regardless of branch rather than filtering by a null branch.
	const session = storage.getActiveSession();
	if (!session) return { active: null, runs: [] };
	const runs = storage.listRuns(session.id);
	return {
		active: {
			branch: session.branch,
			goal: session.goal,
			primaryMetric: session.primaryMetric,
			metricUnit: session.metricUnit,
			direction: session.direction,
			preferredCommand: session.preferredCommand,
			currentSegment: session.currentSegment,
			maxIterations: session.maxIterations,
			notes: session.notes,
			createdAt: session.createdAt,
		},
		runs: runs.map(run => ({
			segment: run.segment,
			command: run.command,
			status: run.status ?? null,
			startedAt: run.startedAt,
			durationMs: run.durationMs,
			exitCode: run.exitCode,
			timedOut: run.timedOut,
			metric: run.parsedPrimary,
			metrics: run.parsedMetrics,
		})),
	};
}
