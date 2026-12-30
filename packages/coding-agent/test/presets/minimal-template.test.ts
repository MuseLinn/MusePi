import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import { resolveBotCodeMode } from "../../src/bots/lane-policy";
import {
	BUILTIN_MODE_TEMPLATES,
	BUILTIN_TEMPLATE_REVISION,
	ensureModeTemplates,
	LEGACY_TEMPLATES,
	modeFilePath,
} from "../../src/presets/resolve";
import { directToolNamesForMode } from "../../src/tools/run-code";

/**
 * The `minimal` builtin (dsh `minimal` preset parity) and the template
 * inventory around it. The keep-set is the persistent terminal family,
 * bash, and the image reader; revision 24 turns that keep-set into a true
 * `tools.allow` allowlist, so anything else (including built-ins added
 * later) stays out without a denylist. Also pinned here: the `ptc` template
 * switches code mode on through its `bots.codeMode` settings fragment
 * (identity pin > template > global).
 */

const KEEP: readonly string[] = [
	"inspect_image",
	"bash",
	"terminal_open",
	"terminal_send",
	"terminal_read",
	"terminal_list",
	"terminal_close",
	"terminal_signal",
	"user_terminal_list",
	"user_terminal_read",
];

describe("builtin template inventory", () => {
	it("carries work/chat/ptc/minimal/design/creator in seat order", () => {
		expect(Object.keys(BUILTIN_MODE_TEMPLATES)).toEqual(["work", "chat", "ptc", "minimal", "design", "creator"]);
		expect(BUILTIN_TEMPLATE_REVISION).toBe(24);
	});

	it("minimal is a complete-persona, no-runtime-context preset", () => {
		const minimal = BUILTIN_MODE_TEMPLATES.minimal;
		expect(minimal?.promptComplete).toBe(true);
		expect(minimal?.runtimeContext).toBe(false);
		expect(minimal?.plugins?.map(row => row.name)).toEqual(["musepi-preset-minimal"]);
		expect(minimal?.settings?.["compaction.enabled"]).toBe(true);
	});
});

describe("minimal preset tool narrowing (allowlist)", () => {
	it("declares the keep-set as tools.allow, not a denylist", () => {
		const minimal = BUILTIN_MODE_TEMPLATES.minimal;
		expect(minimal?.settings?.["tools.allow"]).toEqual(KEEP);
		expect(minimal?.settings?.["tools.disabled"]).toBeUndefined();
		// The file trio dsh minimal turns off, and the search pair it omits,
		// are not allowlisted.
		for (const name of ["read", "write", "edit", "glob", "grep", "ask", "web_search"]) {
			expect(minimal?.settings?.["tools.allow"]).not.toContain(name);
		}
	});

	it("createTools honours the minimal allowlist (only the keep-set survives)", async () => {
		const allowlist = BUILTIN_MODE_TEMPLATES.minimal?.settings?.["tools.allow"] as string[];
		const settings = Settings.isolated({
			"compaction.enabled": true,
			"tools.allow": allowlist,
		} as never);
		const session = {
			cwd: os.tmpdir(),
			settings,
			enableLsp: false,
		} as unknown as ToolSession;
		const tools = (await createTools(session)).map(tool => tool.name);
		for (const name of ["read", "write", "edit", "glob", "grep", "ask", "web_search"]) {
			expect(tools).not.toContain(name);
		}
		expect(tools).toContain("bash");
		for (const name of tools) expect(KEEP).toContain(name);
	});
});

describe("template seeding upgrades", () => {
	it("seeds minimal into a fresh modes dir at the current revision", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-seed-"));
		try {
			ensureModeTemplates(dir);
			const seeded = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as {
				builtinRevision: number;
				id: string;
				settings: Record<string, unknown>;
			};
			expect(seeded.id).toBe("minimal");
			expect(seeded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(seeded.settings["tools.allow"]).toEqual(KEEP);
			expect(seeded.settings["tools.disabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("seeds ptc and upgrades a stock rev18 minimal file to the allowlist", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-ptc-seed-"));
		try {
			const rev18Minimal = LEGACY_TEMPLATES[18]?.minimal;
			if (!rev18Minimal) throw new Error("revision 18 minimal snapshot is missing");
			writeFileSync(
				modeFilePath(dir, "minimal"),
				`${JSON.stringify({ ...rev18Minimal, builtinRevision: 18 }, null, 2)}\n`,
				"utf8",
			);

			ensureModeTemplates(dir);

			const minimal = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(minimal.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(minimal.settings["tools.allow"]).toEqual(KEEP);
			expect(minimal.settings["tools.disabled"]).toBeUndefined();
			const ptc = JSON.parse(readFileSync(modeFilePath(dir, "ptc"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(ptc.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(ptc.settings["bots.codeMode"]).toBe("code-only");
			expect(ptc.settings["tools.allow"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-21 minimal file to the allowlist", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-upgrade-"));
		try {
			const rev21Minimal = LEGACY_TEMPLATES[21]?.minimal;
			if (!rev21Minimal) throw new Error("revision 21 minimal snapshot is missing");
			expect(rev21Minimal.settings?.["tools.disabled"]).not.toContain("browser_handoff");
			writeFileSync(
				modeFilePath(dir, "minimal"),
				`${JSON.stringify({ ...rev21Minimal, builtinRevision: 21 }, null, 2)}\n`,
				"utf8",
			);
			ensureModeTemplates(dir);
			const upgraded = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited rev22 minimal file to the allowlist and never overwrites edited files", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-upgrade-22-"));
		try {
			const rev22Minimal = LEGACY_TEMPLATES[22]?.minimal;
			if (!rev22Minimal) throw new Error("revision 22 minimal snapshot is missing");
			expect(rev22Minimal.settings?.["tools.disabled"]).toContain("request_card");
			writeFileSync(
				modeFilePath(dir, "minimal"),
				`${JSON.stringify({ ...rev22Minimal, builtinRevision: 22 }, null, 2)}\n`,
				"utf8",
			);
			ensureModeTemplates(dir);
			const upgraded = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(upgraded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(upgraded.settings["tools.allow"]).toEqual(KEEP);
			expect(upgraded.settings["tools.disabled"]).toBeUndefined();

			const edited = {
				...rev22Minimal,
				builtinRevision: 22,
				label: "Mine",
				settings: {
					...rev22Minimal.settings,
					"tools.disabled": [...((rev22Minimal.settings?.["tools.disabled"] as string[]) ?? []), "custom"],
				},
			};
			writeFileSync(modeFilePath(dir, "minimal"), `${JSON.stringify(edited, null, 2)}\n`, "utf8");
			ensureModeTemplates(dir);
			const kept = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as {
				builtinRevision: number;
				label: string;
				settings: Record<string, unknown>;
			};
			expect(kept.builtinRevision).toBe(22);
			expect(kept.label).toBe("Mine");
			expect(kept.settings["tools.allow"]).toBeUndefined();
			expect(kept.settings["tools.disabled"]).toContain("custom");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited rev17 chat file to the allowlist but never overwrites a user-edited one", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-upgrade-"));
		try {
			// Unedited rev17 chat: upgraded to the current allowlist on seed.
			const rev17 = LEGACY_TEMPLATES[17]?.chat;
			if (!rev17) throw new Error("revision 17 chat snapshot is missing");
			writeFileSync(
				modeFilePath(dir, "chat"),
				`${JSON.stringify({ ...rev17, builtinRevision: 17 }, null, 2)}\n`,
				"utf8",
			);
			// User-edited minimal: stamped old revision but content differs —
			// the seeder must leave it alone.
			const edited = { ...(BUILTIN_MODE_TEMPLATES.minimal as object), label: "Mine", builtinRevision: 17 };
			writeFileSync(modeFilePath(dir, "minimal"), `${JSON.stringify(edited, null, 2)}\n`, "utf8");

			ensureModeTemplates(dir);

			const chat = JSON.parse(readFileSync(modeFilePath(dir, "chat"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(chat.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(chat.settings["tools.allow"]).toEqual(["bash", "ask", "web_search"]);
			const minimal = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as { label: string };
			expect(minimal.label).toBe("Mine");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("ptc template + code-mode bridge", () => {
	it("ptc pins bots.codeMode=code-only in its settings fragment", () => {
		expect(BUILTIN_MODE_TEMPLATES.ptc?.settings?.["bots.codeMode"]).toBe("code-only");
		// Full slate: ptc carries no denylist or allowlist of its own.
		expect(BUILTIN_MODE_TEMPLATES.ptc?.settings?.["tools.disabled"]).toBeUndefined();
		expect(BUILTIN_MODE_TEMPLATES.ptc?.settings?.["tools.allow"]).toBeUndefined();
	});

	it("bridge priority: identity pin > template > global, each cell", () => {
		const inherited = (value: unknown) =>
			({
				get: ((key: string) => (key === "bots.codeMode" ? value : undefined)) as never,
			}) as never;
		const ptcSettings = { "bots.codeMode": "code-only" };
		// Template present, nothing else: code-only.
		expect(resolveBotCodeMode({}, inherited(undefined), ptcSettings)).toBe("code-only");
		// Identity pin beats the template.
		expect(resolveBotCodeMode({ codeMode: "off" }, inherited(undefined), ptcSettings)).toBe("off");
		expect(resolveBotCodeMode({ codeMode: "hybrid" }, inherited(undefined), ptcSettings)).toBe("hybrid");
		// Template beats the global default.
		expect(resolveBotCodeMode({}, inherited("script"), ptcSettings)).toBe("code-only");
		// No template: global decides, as before the bridge.
		expect(resolveBotCodeMode({}, inherited("script"), undefined)).toBe("script");
		expect(resolveBotCodeMode({}, inherited(undefined), undefined)).toBe("off");
		// Template off is a real pin against a non-off global.
		expect(resolveBotCodeMode({}, inherited("hybrid"), { "bots.codeMode": "off" })).toBe("off");
		// Legacy booleans migrate through the same rule in the template slot.
		expect(resolveBotCodeMode({}, inherited(undefined), { "bots.codeMode": true })).toBe("hybrid");
	});

	it("ptc session exposes run_code and wait_for_script as direct tools", async () => {
		const settings = Settings.isolated({} as never);
		const session = {
			cwd: os.tmpdir(),
			settings,
			enableLsp: false,
			codeMode: resolveBotCodeMode({}, settings as never, BUILTIN_MODE_TEMPLATES.ptc?.settings),
		} as unknown as ToolSession;
		expect(session.codeMode).toBe("code-only");
		const tools = (await createTools(session)).map(tool => tool.name);
		// run_code is assembled because the tier is non-off; the direct-set
		// narrowing itself lives in session-tools' tier assembly (the
		// single source in tools/run-code.ts), asserted here through it.
		expect(tools).toContain("run_code");
		expect(directToolNamesForMode(tools, "code-only")).toEqual(["run_code", "wait_for_script"]);
	});
});
