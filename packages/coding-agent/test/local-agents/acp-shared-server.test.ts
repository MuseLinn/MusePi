import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AcpDriver } from "../../src/local-agents/acp-driver";
import { AcpSharedServerPool, buildSharedAcpServerKey } from "../../src/local-agents/acp-shared-server";

const MOCK_SHARED_ACP = `
const readline = require("node:readline");
let seq = 0;
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: { protocolVersion: 1, agentInfo: { name: "mock-shared", version: "1.0" }, agentCapabilities: {} }
    });
    return;
  }
  if (req.method === "session/new") {
    seq += 1;
    const sessionId = "ses-" + seq;
    // Emit an early notification BEFORE replying to session/new to verify early-frame buffering.
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "early-" + sessionId } } }
    });
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: { sessionId }
    });
    return;
  }
  if (req.method === "session/prompt") {
    const sid = req.params.sessionId;
    const text = req.params.prompt[0]?.text || "";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: sid + ":" + text + ":pid=" + process.pid } } }
    });
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: { stopReason: "end_turn" }
    });
    return;
  }
  if (req.id !== undefined) {
    send({ jsonrpc: "2.0", id: req.id, result: {} });
  }
});
`;

const tempDirs: string[] = [];
const pools: AcpSharedServerPool[] = [];

function writeMockAgent(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-shared-test-"));
	tempDirs.push(dir);
	const file = path.join(dir, "mock-agent.cjs");
	fs.writeFileSync(file, MOCK_SHARED_ACP, "utf8");
	return file;
}

afterEach(async () => {
	for (const pool of pools.splice(0)) await pool.closeAll();
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("AcpSharedServerPool (Orca-style process pooling & lease routing)", () => {
	it("excludes per-session MCP env and worktree cwd from the pool key while separating shared env/args", () => {
		const a = buildSharedAcpServerKey({
			id: "opencode",
			command: process.execPath,
			args: ["agent.js"],
			cwd: "/tmp/worktree-1",
			env: { MUSEPI_MCP_URL: "http://127.0.0.1:1001", MUSEPI_MCP_TOKEN: "tok1", API_PROFILE: "work" },
		});
		const b = buildSharedAcpServerKey({
			id: "opencode",
			command: process.execPath,
			args: ["agent.js"],
			cwd: "/tmp/worktree-2",
			env: { MUSEPI_MCP_URL: "http://127.0.0.1:2002", MUSEPI_MCP_TOKEN: "tok2", API_PROFILE: "work" },
		});
		const c = buildSharedAcpServerKey({
			id: "opencode",
			command: process.execPath,
			args: ["agent.js"],
			cwd: "/tmp/worktree-1",
			env: { API_PROFILE: "personal" },
		});
		const d = buildSharedAcpServerKey({
			id: "opencode",
			command: process.execPath,
			args: ["agent.js", "--alt"],
			cwd: "/tmp/worktree-1",
			env: { API_PROFILE: "work" },
		});
		expect(a.key).toBe(b.key);
		expect(a.key).not.toBe(c.key);
		expect(a.key).not.toBe(d.key);
	});

	it("multiplexes concurrent sessions on one child process, buffers early updates, and retires cleanly", async () => {
		const script = writeMockAgent();
		const spawns: number[] = [];
		const pool = new AcpSharedServerPool({
			idleStopMs: 60_000,
			onSpawn: (_spec, _key, spawnId) => spawns.push(spawnId),
		});
		pools.push(pool);

		const updatesA: string[] = [];
		const updatesB: string[] = [];
		const collect = (target: string[]) => (u: { update?: unknown }) => {
			const payload = u.update as { content?: { text?: string } } | undefined;
			if (payload?.content?.text) target.push(payload.content.text);
		};

		const driverA = new AcpDriver(
			{ id: "mock", command: process.execPath, args: [script], cwd: os.tmpdir(), env: { MUSEPI_MCP_TOKEN: "tA" } },
			{ onUpdate: collect(updatesA), sharedPool: pool },
		);
		const driverB = new AcpDriver(
			{
				id: "mock",
				command: process.execPath,
				args: [script],
				cwd: path.dirname(script),
				env: { MUSEPI_MCP_TOKEN: "tB" },
			},
			{ onUpdate: collect(updatesB), sharedPool: pool },
		);

		const [startA, startB] = await Promise.all([driverA.start(), driverB.start()]);
		expect(spawns).toHaveLength(1);
		expect(pool.activeServerCount()).toBe(1);
		expect(startA.sessionId).not.toBe(startB.sessionId);

		await Promise.all([driverA.prompt("hello"), driverB.prompt("world")]);
		// Early updates buffered before session/new resolved are delivered strictly to the owning session.
		expect(updatesA[0]).toBe(`early-${startA.sessionId}`);
		expect(updatesB[0]).toBe(`early-${startB.sessionId}`);
		expect(updatesA.some(t => t.startsWith(`${startA.sessionId}:hello:pid=`))).toBe(true);
		expect(updatesB.some(t => t.startsWith(`${startB.sessionId}:world:pid=`))).toBe(true);
		expect(updatesA.some(t => t.includes("world"))).toBe(false);
		expect(updatesB.some(t => t.includes("hello"))).toBe(false);

		const pidA = updatesA.find(t => t.includes("pid="))?.split("pid=")[1];
		const pidB = updatesB.find(t => t.includes("pid="))?.split("pid=")[1];
		expect(pidA).toBe(pidB);

		// Retiring drains existing leases without breaking active sessions; new opens spawn a fresh server.
		pool.retire({ engineId: "mock" });
		expect(pool.activeServerCount()).toBe(0);
		await driverA.prompt("still-alive");
		expect(updatesA.some(t => t.startsWith(`${startA.sessionId}:still-alive:pid=${pidA}`))).toBe(true);

		const updatesC: string[] = [];
		const driverC = new AcpDriver(
			{ id: "mock", command: process.execPath, args: [script], cwd: os.tmpdir() },
			{ onUpdate: collect(updatesC), sharedPool: pool },
		);
		await driverC.start();
		expect(spawns).toHaveLength(2);

		await driverA.dispose();
		await driverB.dispose();
		await driverC.dispose();
	});
});
