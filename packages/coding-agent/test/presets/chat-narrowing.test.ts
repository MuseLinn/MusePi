import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { BUILTIN_TOOLS, createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import {
	BUILTIN_MODE_TEMPLATES,
	BUILTIN_TEMPLATE_REVISION,
	ensureModeTemplates,
	LEGACY_TEMPLATES,
	modeFilePath,
} from "../../src/presets/resolve";

/**
 * Chat is defined by what it removes from the workspace slate (DSH chat-preset
 * parity: the keep-set is the shell, ask and web_search, and compaction stays
 * on for long conversations). The removal rides the per-tool denylist through
 * the mode-settings override, so the contract spans two subsystems: the
 * template must name the denylist, and createTools must honour it after the
 * override lands in the session's settings. A template change alone would be
 * decoration; these cases prove the tools actually leave the slate.
 */
describe("chat preset tool narrowing", () => {
	it("names the denylist in its settings override", () => {
		const denylist = BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"];
		expect(Array.isArray(denylist)).toBe(true);
		// The keep-set: shell, the one tool a conversation can need, and the web.
		expect(denylist as string[]).not.toContain("bash");
		expect(denylist as string[]).not.toContain("ask");
		expect(denylist as string[]).not.toContain("web_search");
		// Compaction stays enabled: a long chat compacts instead of overflowing.
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["compaction.enabled"]).not.toBe(false);
		// Everything else in the builtin slate goes.
		expect(denylist as string[]).toContain("read");
		expect(denylist as string[]).toContain("write");
		expect(denylist as string[]).toContain("browser");
		expect(denylist as string[]).toContain("task");
	});

	it("makes an explicit choice for every current built-in tool", () => {
		const denylist = BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"] as string[];
		// A builtin that is neither in the keep-set nor in the denylist fails here:
		// the chat slate grows silently otherwise, which is how the secret tools
		// slipped in before revision 12.
		const keep = new Set(["bash", "ask", "web_search"]);
		for (const name of Object.keys(BUILTIN_TOOLS)) {
			if (!keep.has(name)) expect(denylist).toContain(name);
		}
		expect(denylist).toContain("request_secret");
		expect(denylist).toContain("list_secrets");
	});

	it("tracks the legacy chat snapshots and current revision", () => {
		// The upgrade chain is what puts the narrowing in front of existing users
		// without trampling their edits: a file still matching a snapshot moves up;
		// anything else stays as the person wrote it.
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
		// And the current template stamps the new revision.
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
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).toContain("browser_handoff");
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).toContain("request_card");
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).toContain("request_contact");
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).toContain("request_one_time_code");
		expect(BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"]).not.toContain("workflow");
		const rev22 = LEGACY_TEMPLATES[22]?.chat;
		expect(rev22).toBeDefined();
		expect(rev22?.settings?.["tools.disabled"]).toContain("workflow");
		expect(LEGACY_TEMPLATES[22]?.minimal?.settings?.["tools.disabled"]).toContain("workflow");
		expect(BUILTIN_TEMPLATE_REVISION).toBe(23);
	});

	it("upgrades an unedited revision-20 chat file and denies the leaked card/handoff tools", () => {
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
			const denied = upgraded.settings["tools.disabled"] as string[];
			expect(denied).toContain("browser_handoff");
			expect(denied).toContain("request_card");
			expect(denied).toContain("request_contact");
			expect(denied).toContain("request_one_time_code");
			expect(denied).not.toContain("bash");
			expect(denied).not.toContain("ask");
			expect(denied).not.toContain("web_search");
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
			expect(kept.settings["tools.disabled"]).not.toContain("request_card");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-14 chat file and denies the terminal tools", () => {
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
			expect(upgraded.settings["tools.disabled"]).toContain("present");
			expect(upgraded.settings["tools.disabled"]).toContain("request_login");
			expect(upgraded.settings["tools.disabled"]).toContain("terminal_open");
			expect(upgraded.settings["tools.disabled"]).toContain("user_terminal_read");
			expect(upgraded.settings["tools.disabled"]).not.toContain("web_search");
			expect(upgraded.settings["compaction.enabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("createTools honours the denylist the template writes", async () => {
		const denylist = BUILTIN_MODE_TEMPLATES.chat?.settings?.["tools.disabled"] as string[];
		const settings = Settings.isolated({
			"compaction.enabled": false,
			"tools.disabled": denylist,
		} as never);
		const session = {
			cwd: os.tmpdir(),
			settings,
			enableLsp: false,
		} as unknown as ToolSession;

		const tools = (await createTools(session)).map(tool => tool.name);

		expect(tools).toContain("bash");
		expect(tools).toContain("web_search");
		// `ask` is a conditional factory (createIf) and its condition is false for
		// this bare stub session, so the assertion here is about the denylist —
		// the tools it names are absent — not about the keep-set being complete.
		expect(tools).not.toContain("read");
		expect(tools).not.toContain("write");
		expect(tools).not.toContain("browser");
		expect(tools).not.toContain("task");
	});

	it("a work session keeps the full slate", async () => {
		// The default mode must not inherit chat's narrowing: a denylist is a
		// mode override, and work defines none. Isolated settings — deliberately
		// not `Settings.init`, which would leave the global singleton initialized
		// for every later test file in the run.
		const settings = Settings.isolated({} as never);
		const session = { cwd: os.tmpdir(), settings, enableLsp: false } as unknown as ToolSession;
		const tools = (await createTools(session)).map(tool => tool.name);
		expect(tools).toContain("read");
		expect(tools).toContain("bash");
		expect(tools).toContain("task");
	});
});
