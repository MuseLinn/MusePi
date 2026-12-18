import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import {
	BUILTIN_MODE_TEMPLATES,
	BUILTIN_TEMPLATE_REVISION,
	ensureModeTemplates,
	LEGACY_TEMPLATES,
	modeFilePath,
} from "../../src/presets/resolve";

const CHAT_KEEP: readonly string[] = ["bash", "ask", "web_search"];

/**
 * Chat is defined by what it keeps from the workspace slate (DSH chat-preset
 * parity: the keep-set is the shell, ask and web_search; compaction stays on
 * for long conversations). Revision 24 turns that keep-set into a true
 * `tools.allow` allowlist, so anything else — including built-ins added later
 * — stays absent without naming it in a denylist.
 */
describe("chat preset tool narrowing (allowlist)", () => {
	it("declares the keep-set as tools.allow, not a denylist", () => {
		const allow = BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.allow"];
		expect(Array.isArray(allow)).toBe(true);
		expect(allow).toEqual(CHAT_KEEP);
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).toBeUndefined();
		// Compaction stays enabled: a long chat compacts instead of overflowing.
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["compaction.enabled"]).not.toBe(false);
	});

	it("tracks the legacy chat snapshots and current revision", () => {
		const rev5 = LEGACY_TEMPLATES[5]?.chat;
		expect(rev5).toBeDefined();
		expect(rev5?.settings?.["tools.disabled"]).toBeUndefined();
		const rev6 = LEGACY_TEMPLATES[6]?.chat;
		expect(rev6).toBeDefined();
		expect(rev6?.settings?.["tools.disabled"]).not.toContain("knowledge");
		const rev11 = LEGACY_TEMPLATES[11]?.chat;
		expect(rev11).toBeDefined();
		expect(rev11?.settings?.["tools.disabled"]).toContain("connector_catalog");
		expect(rev11?.settings?.["tools.disabled"]).not.toContain("request_secret");
		expect(rev11?.settings?.["tools.disabled"]).not.toContain("list_secrets");
		const rev12 = LEGACY_TEMPLATES[12]?.chat;
		expect(rev12).toBeDefined();
		expect(rev12?.settings?.["tools.disabled"]).toContain("request_secret");
		expect(rev12?.settings?.["tools.disabled"]).not.toContain("present");
		expect(rev12?.settings?.["tools.disabled"]).not.toContain("request_login");
		const rev13 = LEGACY_TEMPLATES[13]?.chat;
		expect(rev13).toBeDefined();
		expect(rev13?.settings?.["compaction.enabled"]).toBe(false);
		expect(rev13?.settings?.["tools.disabled"]).toContain("web_search");
		expect(rev13?.settings?.["tools.disabled"]).toContain("request_login");
		const rev14 = LEGACY_TEMPLATES[14]?.chat;
		expect(rev14).toBeDefined();
		expect(rev14?.settings?.["tools.disabled"]).not.toContain("web_search");
		expect(rev14?.settings?.["tools.disabled"]).not.toContain("terminal_open");
		const rev15 = LEGACY_TEMPLATES[15]?.chat;
		expect(rev15).toBeDefined();
		expect(rev15?.settings?.["tools.disabled"]).toContain("terminal_open");
		expect(rev15?.settings?.["tools.disabled"]).not.toContain("computer_handoff");
		const rev16 = LEGACY_TEMPLATES[16]?.chat;
		expect(rev16).toBeDefined();
		expect(rev16?.settings?.["tools.disabled"]).toContain("computer_handoff");
		expect(rev16?.settings?.["tools.disabled"]).not.toContain("run_code");
		const rev17 = LEGACY_TEMPLATES[17]?.chat;
		expect(rev17).toBeDefined();
		expect(rev17?.settings?.["tools.disabled"]).toContain("run_code");
		const rev18 = LEGACY_TEMPLATES[18]?.chat;
		expect(rev18).toBeDefined();
		expect(rev18?.settings?.["tools.disabled"]).toContain("run_code");
		expect(LEGACY_TEMPLATES[18]?.minimal?.id).toBe("minimal");
		const rev20 = LEGACY_TEMPLATES[20]?.chat;
		expect(rev20).toBeDefined();
		expect(rev20?.settings?.["tools.disabled"]).toContain("library");
		expect(rev20?.settings?.["tools.disabled"]).not.toContain("browser_handoff");
		expect(rev20?.settings?.["tools.disabled"]).not.toContain("request_card");
		// Revision 22 still names workflow; revision 23 drops workflow but keeps
		// the denylist; revision 24 turns the keep-set into a true allowlist.
		const rev22 = LEGACY_TEMPLATES[22]?.chat;
		expect(rev22).toBeDefined();
		expect(rev22?.settings?.["tools.disabled"]).toContain("browser_handoff");
		expect(rev22?.settings?.["tools.disabled"]).toContain("request_card");
		expect(rev22?.settings?.["tools.disabled"]).toContain("request_contact");
		expect(rev22?.settings?.["tools.disabled"]).toContain("request_one_time_code");
		expect(rev22?.settings?.["tools.disabled"]).toContain("workflow");
		expect(rev22?.settings?.["tools.allow"]).toBeUndefined();
		expect(LEGACY_TEMPLATES[22]?.minimal?.settings?.["tools.disabled"]).toContain("workflow");
		const rev23 = LEGACY_TEMPLATES[23]?.chat;
		expect(rev23).toBeDefined();
		expect(rev23?.settings?.["tools.disabled"]).toContain("browser_handoff");
		expect(rev23?.settings?.["tools.disabled"]).not.toContain("workflow");
		expect(rev23?.settings?.["tools.allow"]).toBeUndefined();
		expect(LEGACY_TEMPLATES[23]?.minimal?.settings?.["tools.disabled"]).not.toContain("workflow");
		expect(BUILTIN_TEMPLATE_REVISION).toBe(24);
	});

	it("upgrades an unedited revision-20 chat file to the allowlist", () => {
		const rev20 = LEGACY_TEMPLATES[20]?.chat;
		if (!rev20) throw new Error("revision 20 chat snapshot is missing");
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-chat-preset-"));
		try {
			const file = modeFilePath(dir, "chat");
			writeFileSync(file, `${JSON.stringify({ ...rev20, builtinRevision: 20 }, null, 2)}\n`, "utf8");

			ensureModeTemplates(dir);

			const upgraded = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(CHAT_KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-22 chat file to the allowlist and keeps a user-edited one", () => {
		const rev22 = LEGACY_TEMPLATES[22]?.chat;
		if (!rev22) throw new Error("revision 22 chat snapshot is missing");
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-chat-preset-22-"));
		try {
			const file = modeFilePath(dir, "chat");
			writeFileSync(file, `${JSON.stringify({ ...rev22, builtinRevision: 22 }, null, 2)}\n`, "utf8");
			ensureModeTemplates(dir);
			const upgraded = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(CHAT_KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();

			const edited = {
				...rev22,
				builtinRevision: 22,
				settings: {
					...rev22.settings,
					"tools.disabled": [...((rev22.settings?.["tools.disabled"] as string[]) ?? []), "custom"],
				},
			};
			writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`, "utf8");
			ensureModeTemplates(dir);
			const kept = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(kept.builtinRevision).toBe(22);
			expect(kept.settings["tools.allow"]).toBeUndefined();
			expect(kept.settings["tools.disabled"]).toContain("custom");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-23 chat file (workflow-removed denylist) to the allowlist", () => {
		const rev23 = LEGACY_TEMPLATES[23]?.chat;
		if (!rev23) throw new Error("revision 23 chat snapshot is missing");
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-chat-preset-23-"));
		try {
			const file = modeFilePath(dir, "chat");
			writeFileSync(file, `${JSON.stringify({ ...rev23, builtinRevision: 23 }, null, 2)}\n`, "utf8");
			ensureModeTemplates(dir);
			const upgraded = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(CHAT_KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("does not overwrite a user-edited chat preset when the template revision advances", () => {
		const rev20 = LEGACY_TEMPLATES[20]?.chat;
		if (!rev20) throw new Error("revision 20 chat snapshot is missing");
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-chat-preset-edited-"));
		try {
			const file = modeFilePath(dir, "chat");
			const edited = {
				...rev20,
				builtinRevision: 20,
				settings: {
					...rev20.settings,
					"tools.disabled": [...((rev20.settings?.["tools.disabled"] as string[]) ?? []), "custom"],
				},
			};
			writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`, "utf8");
			ensureModeTemplates(dir);
			const kept = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(kept.builtinRevision).toBe(20);
			expect(kept.settings["tools.disabled"]).toContain("custom");
			expect(kept.settings["tools.allow"]).toBeUndefined();
			expect(kept.settings["tools.disabled"]).not.toContain("request_card");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-14 chat file to the allowlist", () => {
		const rev14 = LEGACY_TEMPLATES[14]?.chat;
		if (!rev14) throw new Error("revision 14 chat snapshot is missing");
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-chat-preset-"));
		try {
			const file = modeFilePath(dir, "chat");
			writeFileSync(file, `${JSON.stringify({ ...rev14, builtinRevision: 14 }, null, 2)}\n`, "utf8");

			ensureModeTemplates(dir);

			const upgraded = JSON.parse(readFileSync(file, "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(CHAT_KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();
			expect(upgraded.settings["compaction.enabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("createTools honours the tools.allow allowlist the template writes", async () => {
		const allowlist = BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.allow"] as string[];
		const settings = Settings.isolated({
			"compaction.enabled": false,
			"tools.allow": allowlist,
		} as never);
		const session = {
			cwd: os.tmpdir(),
			settings,
			enableLsp: false,
		} as unknown as ToolSession;

		const tools = (await createTools(session)).map(tool => tool.name);

		expect(tools).toContain("bash");
		expect(tools).toContain("web_search");
		// Every produced tool is a keep-set member; everything else is absent
		// because it is not allowlisted (no denylist entry needed).
		for (const name of tools) expect(CHAT_KEEP).toContain(name);
		for (const name of [
			"read",
			"write",
			"edit",
			"glob",
			"grep",
			"browser",
			"browser_handoff",
			"task",
			"todo",
			"library",
			"request_card",
			"request_contact",
			"request_one_time_code",
		]) {
			expect(tools).not.toContain(name);
		}
	});

	it("a work session keeps the full slate", async () => {
		// The default mode must not inherit chat's narrowing: a preset allowlist
		// is a mode override, and work defines none. Isolated settings —
		// deliberately not `Settings.init`, which would leave the global
		// singleton initialized for every later test file in the run.
		const settings = Settings.isolated({} as never);
		const session = { cwd: os.tmpdir(), settings, enableLsp: false } as unknown as ToolSession;
		const tools = (await createTools(session)).map(tool => tool.name);
		expect(tools).toContain("read");
		expect(tools).toContain("bash");
		expect(tools).toContain("task");
	});
});
