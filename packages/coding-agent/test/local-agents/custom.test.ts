import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import {
	customAgentSlug,
	removeCustomLocalAgent,
	sanitizeCustomLocalAgents,
	upsertCustomLocalAgent,
	validateCustomLocalAgent,
} from "../../src/local-agents/custom";
import { LocalAgentsService } from "../../src/local-agents/service";

/**
 * Custom local-agent storage: validation refuses shell-shaped input,
 * entries round-trip through the settings surface, and illegal stored
 * rows degrade to dropped rather than breaking the list.
 */

function fakeSettings(initial: unknown[] = []) {
	const state = { value: initial as unknown[] };
	return {
		state,
		port: {
			get: async () => state.value,
			set: async (_key: string, value: unknown) => {
				state.value = value as unknown[];
			},
		},
	};
}

describe("validateCustomLocalAgent", () => {
	it("accepts a bare name with default kind acp", () => {
		const { entry } = validateCustomLocalAgent({ name: "Mine", command: "mycli" });
		expect(entry).toEqual({ name: "Mine", command: "mycli", args: [], kind: "acp" });
	});

	it("accepts absolute paths, ~/ paths and .cmd shims", () => {
		expect(validateCustomLocalAgent({ name: "A", command: "/opt/bin/agent" }).entry.command).toBe("/opt/bin/agent");
		expect(validateCustomLocalAgent({ name: "B", command: "~/bin/agent" }).entry.command).toBe("~/bin/agent");
		expect(validateCustomLocalAgent({ name: "C", command: "agent.cmd" }).entry.command).toBe("agent.cmd");
		expect(validateCustomLocalAgent({ name: "D", command: "C:\\tools\\agent.exe" }).entry.command).toBe(
			"C:\\tools\\agent.exe",
		);
	});

	it("refuses shell-shaped and cwd-relative commands", () => {
		for (const command of ["./agent", "bin/agent", "agent --flag", "agent; rm -rf /", "agent|cat", 'agen"t']) {
			expect(() => validateCustomLocalAgent({ name: "X", command }), command).toThrow();
		}
	});

	it("refuses args with NUL/newline or non-strings", () => {
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", args: ["a\nb"] })).toThrow(/args/);
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", args: [42] })).toThrow(/args/);
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", args: "nope" })).toThrow(/args/);
	});

	it("refuses bad kinds and overlong names", () => {
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", kind: "shell" })).toThrow(/kind/);
		expect(() => validateCustomLocalAgent({ name: "x".repeat(41), command: "c" })).toThrow(/name/);
		expect(() => validateCustomLocalAgent({ name: " ", command: "c" })).toThrow(/name is required/);
		expect(() => validateCustomLocalAgent({ name: "X", command: " " })).toThrow(/command is required/);
	});

	it("keeps a valid env whitelist and refuses bad keys", () => {
		const { entry } = validateCustomLocalAgent({
			name: "X",
			command: "c",
			env: { MY_FLAG: "1", OTHER: "two" },
		});
		expect(entry.env).toEqual({ MY_FLAG: "1", OTHER: "two" });
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", env: { "BAD-KEY": "1" } })).toThrow(/env/);
		expect(() => validateCustomLocalAgent({ name: "X", command: "c", env: { OK: 42 } })).toThrow(/env/);
	});
});

describe("customAgentSlug / upsert+remove", () => {
	it("slugifies names and disambiguates ids", () => {
		expect(customAgentSlug("My Agent!")).toBe("my-agent");
		expect(customAgentSlug("!!!")).toBe("agent");
		const first = upsertCustomLocalAgent([], { name: "My Agent", command: "a" }).entry;
		const second = upsertCustomLocalAgent([{ ...first }], { name: "My Agent", command: "b" }).entry;
		expect(first.id).toBe("custom-my-agent");
		expect(second.id).toBe("custom-my-agent-2");
	});

	it("updates by id and refuses unknown ids", () => {
		const created = upsertCustomLocalAgent([], { name: "A", command: "a" }).entry;
		const updated = upsertCustomLocalAgent([created], { id: created.id, name: "A2", command: "a2" }).entry;
		expect(updated).toEqual({ id: created.id, name: "A2", command: "a2", args: [], kind: "acp" });
		expect(() => upsertCustomLocalAgent([created], { id: "custom-nope", name: "X", command: "x" })).toThrow(
			/unknown local agent/,
		);
		expect(() => removeCustomLocalAgent([created], "custom-nope")).toThrow(/unknown local agent/);
	});

	it("remove drops exactly the named entry", () => {
		const a = upsertCustomLocalAgent([], { name: "A", command: "a" }).entry;
		const b = upsertCustomLocalAgent([a], { name: "B", command: "b" }).entry;
		expect(removeCustomLocalAgent([a, b], a.id)).toEqual([b]);
	});
});

describe("sanitizeCustomLocalAgents", () => {
	it("keeps valid entries, drops illegal ones, tolerates junk", () => {
		const cleaned = sanitizeCustomLocalAgents([
			{ id: "custom-x", name: "X", command: "xc", args: [], kind: "acp" },
			{ name: "missing command" },
			"not an object",
			{ name: "Y", command: "./relative", args: [], kind: "acp" },
			{ name: "Z", command: "zc", args: ["ok"], kind: "codex" },
		]);
		expect(cleaned.map(e => e.id)).toEqual(["custom-x", "custom-z"]);
		expect(sanitizeCustomLocalAgents("nonsense")).toEqual([]);
		expect(sanitizeCustomLocalAgents(undefined)).toEqual([]);
	});
});

describe("LocalAgentsService custom storage round-trip", () => {
	it("upserts through the settings port and reads back", async () => {
		const { port, state } = fakeSettings();
		const svc = new LocalAgentsService({
			settings: port as never,
			detectDeps: { fileExists: () => false, runVersion: async () => ({ stdout: "", stderr: "", ok: false }) },
		});
		const { entry } = await svc.customUpsert({ name: "Mine", command: "mycli", args: ["--flag"] });
		expect(entry.id).toBe("custom-mine");
		expect(await svc.customList()).toEqual([entry]);
		expect(state.value).toEqual([entry]);

		const removed = await svc.customRemove({ id: entry.id });
		expect(removed.list).toEqual([]);
		expect(await svc.customList()).toEqual([]);
	});

	it("list() merges custom rows (detected, signedIn unknown)", async () => {
		const { port } = fakeSettings();
		const bin = path.join("/bin", "mycli");
		const svc = new LocalAgentsService({
			settings: port as never,
			detectDeps: {
				pathEnv: "/bin",
				homeDir: "/home/tester",
				platform: "linux",
				fileExists: (c: string) => c.split("\\").join("/") === bin.split("\\").join("/"),
				runVersion: async () => ({ stdout: "mycli 3.2.1\n", stderr: "", ok: true }),
			},
			now: () => 1000,
		});
		await svc.customUpsert({ name: "Mine", command: "mycli" });
		const rows = await svc.list();
		const mine = rows.find(row => row.custom === true);
		expect(mine?.id).toBe("custom-mine");
		expect(mine?.command).toBe(bin);
		expect(mine?.version).toBe("3.2.1");
		expect(mine?.signedIn).toBeNull();
		// Built-ins are present too (all not-found against the tiny fake FS).
		expect(rows.filter(row => row.custom !== true).length).toBeGreaterThanOrEqual(7);
	});
});
