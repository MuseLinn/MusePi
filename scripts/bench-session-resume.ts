/**
 * End-to-end daemon session-open bench (#W417 tail): times the real GUI
 * open face — WS `session.resume` -> host.snapshot(tailEntries=200) ->
 * ViewStore.loadTail + MaterializedView fold + wire serialize — against
 * a real daemon whose ViewStore is pre-seeded with a synthetic persisted
 * snapshot. Agent dir and config root are redirected to temp dirs BEFORE
 * importing daemon modules (the dir resolvers freeze at import), so
 * nothing touches the developer's real session/config stores; the
 * journal/ViewStore itself lives under the shared temp daemon dir,
 * exactly as in the daemon test suites. Standalone script (not
 * run in CI): `bun scripts/bench-session-resume.ts`. Warmup discarded;
 * medians of 7 reported per size.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "bench-resume-agent-"));
const configDir = mkdtempSync(join(tmpdir(), "bench-resume-config-"));
const workCwd = mkdtempSync(join(tmpdir(), "bench-resume-cwd-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_CONFIG_DIR = configDir;

const { __resetDirsFromEnvForTests } = await import("../packages/utils/src/dirs");
__resetDirsFromEnvForTests();
const { JOURNAL_DIR } = await import("../packages/coding-agent/src/daemon/session-host");
const { ViewStore, viewStorePath } = await import("../packages/coding-agent/src/daemon/view-store");
const { startDaemon } = await import("../packages/coding-agent/src/daemon/server");

function entry(i: number): unknown {
	const role = i % 2 === 0 ? "user" : "assistant";
	return {
		type: "message",
		id: `e${i}`,
		parentId: i === 0 ? null : `e${i - 1}`,
		timestamp: `2026-12-11T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
		message: {
			role,
			content: role === "user" ? `question ${i} with some prose` : `answer ${i} ${"prose ".repeat(30)}`,
			...(role === "assistant" ? { timestamp: i } : {}),
		},
	};
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

const SESSION = "bench-resume-s1";

// Seed the persisted snapshot the history open path will tail-read.
const seedStore = new ViewStore(viewStorePath(JOURNAL_DIR));
for (const count of [8001, 42000]) {
	const entries = Array.from({ length: count }, (_, i) => entry(i));
	seedStore.upsert(
		SESSION,
		{
			header: { type: "session", id: SESSION, timestamp: "2026-12-11T00:00:00.000Z", cwd: workCwd },
			entries,
			state: { cwd: workCwd, isStreaming: false },
			agents: [],
			cursor: entries.length,
		} as never,
		null,
		{ force: true },
	);
}

const daemon = await startDaemon({
	socketPath: join(workCwd, "d.sock"),
	wsPort: 0,
	cwd: workCwd,
});
try {
	const token = daemon.wsToken ? `?token=${encodeURIComponent(daemon.wsToken)}` : "";
	const ws = new WebSocket(`ws://127.0.0.1:${daemon.wsPort}${token}`);
	await new Promise(r => ws.addEventListener("open", r, { once: true }));
	let nextId = 1;
	const rpc = (method: string, params: unknown): Promise<any> =>
		new Promise((resolve, reject) => {
			const id = nextId++;
			const onMsg = (ev: MessageEvent): void => {
				const msg = JSON.parse(ev.data as string);
				if (msg.id !== id) return;
				ws.removeEventListener("message", onMsg);
				if (msg.error) reject(new Error(msg.error.message));
				else resolve(msg.result);
			};
			ws.addEventListener("message", onMsg);
			ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});

	for (const count of [8001, 42000]) {
		// Re-seed at this size (the row currently holds the last seeded size).
		const entries = Array.from({ length: count }, (_, i) => entry(i));
		seedStore.upsert(
			SESSION,
			{
				header: { type: "session", id: SESSION, timestamp: "2026-12-11T00:00:00.000Z", cwd: workCwd },
				entries,
				state: { cwd: workCwd, isStreaming: false },
				agents: [],
				cursor: entries.length,
			} as never,
			null,
			{ force: true },
		);
		await rpc("session.resume", { sessionId: SESSION }); // warmup (projection seed etc.)
		const runs: number[] = [];
		for (let i = 0; i < 7; i++) {
			const t0 = performance.now();
			const res = await rpc("session.resume", { sessionId: SESSION });
			runs.push(performance.now() - t0);
			if (i === 0 && res?.snapshot?.entries?.length !== 200) {
				console.log(`  (tail entries returned: ${res?.snapshot?.entries?.length})`);
			}
		}
		console.log(
			`entries=${count} session.resume median=${median(runs).toFixed(2)}ms runs=[${runs.map(r => r.toFixed(1)).join(",")}]`,
		);
	}
	ws.close();
} finally {
	await daemon.close();
}
// The seeded ViewStore connection stays open (test helpers leave theirs
// too); exit explicitly so the bench does not hang on the handle.
process.exit(0);
