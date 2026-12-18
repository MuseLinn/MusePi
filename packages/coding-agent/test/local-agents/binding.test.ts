import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { readBot } from "../../src/bots/store";
import { BotService } from "../../src/daemon/services/bot-service";
import { type BindableEngine, parseEngineBinding, validateEngineBinding } from "../../src/local-agents/binding";
import { localEngineModelOf } from "../../src/local-agents/provider";

/**
 * Binding rules: only detected drivable-kind engines bind; unknown and
 * undetected engines are refused at the write — never silently dropped,
 * never fallen back to a built-in model.
 */

const engines: BindableEngine[] = [
	{ id: "opencode", name: "OpenCode", kind: "acp", detected: true },
	{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false },
	{ id: "codex", name: "Codex", kind: "codex", detected: true },
	{ id: "claude", name: "Claude Code", kind: "claude", detected: true },
	{ id: "custom-mine", name: "Mine", kind: "acp", detected: true },
];

describe("validateEngineBinding", () => {
	it("accepts a detected acp engine", () => {
		expect(validateEngineBinding("local:opencode", engines)).toEqual({ engineId: "opencode", kind: "acp" });
		expect(validateEngineBinding("local:custom-mine", engines).engineId).toBe("custom-mine");
	});

	it("refuses malformed bindings", () => {
		expect(() => validateEngineBinding("opencode", engines)).toThrow(/local:<engineId>/);
		expect(() => validateEngineBinding("local:", engines)).toThrow(/local:<engineId>/);
		expect(() => validateEngineBinding("", engines)).toThrow(/local:<engineId>/);
	});

	it("refuses unknown engines", () => {
		expect(() => validateEngineBinding("local:ghost", engines)).toThrow(/unknown local agent "ghost"/);
	});

	it("refuses undetected engines", () => {
		expect(() => validateEngineBinding("local:kimi", engines)).toThrow(/not detected/);
	});

	it("accepts detected codex and claude engines (drivers landed)", () => {
		expect(validateEngineBinding("local:codex", engines)).toEqual({ engineId: "codex", kind: "codex" });
		expect(validateEngineBinding("local:claude", engines)).toEqual({ engineId: "claude", kind: "claude" });
	});

	it("binds named-account profiles by their full engine@profile id (W338)", () => {
		const withProfile: BindableEngine[] = [
			...engines,
			{ id: "claude@work", name: "Claude Code (Work)", kind: "claude", detected: true },
		];
		expect(validateEngineBinding("local:claude@work", withProfile)).toEqual({
			engineId: "claude@work",
			kind: "claude",
		});
		// Model segment still parses off the profiled id.
		expect(validateEngineBinding("local:claude@work/sonnet", withProfile).engineId).toBe("claude@work");
		expect(() => validateEngineBinding("local:claude@ghost", withProfile)).toThrow(
			/unknown local agent "claude@ghost"/,
		);
	});
});

describe("parseEngineBinding", () => {
	it("extracts the engine id from a local: route", () => {
		expect(parseEngineBinding("local:opencode")).toBe("opencode");
		expect(parseEngineBinding("local:custom-mine")).toBe("custom-mine");
		expect(parseEngineBinding("openai/gpt-5")).toBeUndefined();
		expect(parseEngineBinding(undefined)).toBeUndefined();
		expect(parseEngineBinding("")).toBeUndefined();
	});

	it("keeps slashy catalog model ids whole in the model segment (W339)", () => {
		expect(parseEngineBinding("local:codex/group/deepseek-v4.1-flash")).toBe("codex");
		expect(localEngineModelOf("local:codex/group/deepseek-v4.1-flash")).toBe("group/deepseek-v4.1-flash");
		expect(localEngineModelOf("local:codex")).toBeUndefined();
	});
});

describe("bot.upsert engine binding", () => {
	function withService(run: (svc: BotService, dir: string, agentDir: string) => void): void {
		const dir = mkdtempSync(path.join(tmpdir(), "musepi-bot-engine-"));
		const agentDir = path.join(dir, "agent");
		try {
			run(new BotService(agentDir), dir, agentDir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	it("stores a valid binding and round-trips it", () => {
		withService((svc, _dir, agentDir) => {
			// A detected acp engine on this machine: kimi exists here only
			// sometimes — use a custom entry whose command we control.
			const fake = path.join(_dir, "fake-acp.ts");
			writeFileSync(fake, "// fake\n");
			mkdirSync(agentDir, { recursive: true });
			writeFileSync(
				path.join(agentDir, "settings.json"),
				JSON.stringify({
					"localAgents.custom": [{ id: "custom-mine", name: "Mine", command: fake, args: [], kind: "acp" }],
				}),
			);
			svc.upsert({ id: "bound", name: "Bound", engine: "local:custom-mine" });
			expect(readBot("bound", agentDir)?.engine).toBe("local:custom-mine");
		});
	});

	it("stores and clears a local effort field, refusing garbled values (W522)", () => {
		withService((svc, _dir, agentDir) => {
			const fake = path.join(_dir, "fake-acp.ts");
			writeFileSync(fake, "// fake\n");
			mkdirSync(agentDir, { recursive: true });
			writeFileSync(
				path.join(agentDir, "settings.json"),
				JSON.stringify({
					"localAgents.custom": [{ id: "custom-mine", name: "Mine", command: fake, args: [], kind: "acp" }],
				}),
			);
			svc.upsert({
				id: "effort-bot",
				name: "Effort Bot",
				engine: "local:custom-mine/m-fast",
				effort: " high ",
			});
			expect(readBot("effort-bot", agentDir)).toMatchObject({
				engine: "local:custom-mine/m-fast",
				effort: "high",
			});
			// Upsert replaces the identity: omitting effort clears it.
			svc.upsert({ id: "effort-bot", name: "Effort Bot", engine: "local:custom-mine/m-fast" });
			expect(readBot("effort-bot", agentDir)?.effort).toBeUndefined();
			// Garbled values are refused instead of silently dropped.
			expect(() =>
				svc.upsert({
					id: "bad-effort",
					name: "Bad",
					engine: "local:custom-mine",
					effort: "very high!!",
				}),
			).toThrow(/effort must be a short level name/);
			expect(readBot("bad-effort", agentDir)).toBeNull();
		});
	});

	it("refuses an unknown engine and mints nothing", () => {
		withService((svc, _dir, agentDir) => {
			expect(() => svc.upsert({ id: "ghosted", name: "Ghost", engine: "local:ghost" })).toThrow(
				/bot\.upsert: unknown local agent "ghost"/,
			);
			expect(readBot("ghosted", agentDir)).toBeNull();
		});
	});

	it("refuses a codex binding when the CLI is not detected (never silent fallback)", () => {
		withService(svc => {
			// This machine has no `codex` on PATH (only ~/.codex app data), so
			// the binding refuses at the detection gate — the driver itself is
			// no longer the blocker.
			expect(() => svc.upsert({ id: "trycodex", name: "Try", engine: "local:codex" })).toThrow(/not detected/);
		});
	});

	it("an unbound bot still upserts exactly as before (zero migration)", () => {
		withService((svc, _dir, agentDir) => {
			svc.upsert({ id: "plain", name: "Plain", model: "openai/gpt-5" });
			const read = readBot("plain", agentDir);
			expect(read?.model).toBe("openai/gpt-5");
			expect(read?.engine).toBeUndefined();
		});
	});
});
