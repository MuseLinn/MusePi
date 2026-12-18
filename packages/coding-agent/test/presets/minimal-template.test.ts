import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { BUILTIN_TOOLS, createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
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
 * bash, and the image reader — everything else in the builtin slate is
 * denied through the settings override, the same denylist mechanics chat
 * uses. Also pinned here: the `ptc` template switches code mode on through
 * its `bots.codeMode` settings fragment (identity pin > template > global).
 */

const KEEP = [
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
] as const;

describe("builtin template inventory", () => {
	it("carries work/chat/ptc/minimal/design/creator in seat order", () => {
		expect(Object.keys(BUILTIN_MODE_TEMPLATES)).toEqual(["work", "chat", "ptc", "minimal", "design", "creator"]);
		expect(BUILTIN_TEMPLATE_REVISION).toBe(23);
	});

	it("minimal is a complete-persona, no-runtime-context preset", () => {
		const minimal = BUILTIN_MODE_TEMPLATES.minimal;
		expect(minimal?.promptComplete).toBe(true);
		expect(minimal?.runtimeContext).toBe(false);
		expect(minimal?.plugins?.map(row => row.name)).toEqual(["musepi-preset-minimal"]);
		expect(minimal?.settings?.["compaction.enabled"]).toBe(true);
	});
});

describe("minimal preset tool narrowing", () => {
	it("denies every builtin outside the keep-set, explicitly", () => {
		const denylist = BUILTIN_MODE_TEMPLATES.minimal?.settings?.["tools.disabled"] as string[];
		for (const name of Object.keys(BUILTIN_TOOLS)) {
			if (!(KEEP as readonly string[]).includes(name)) expect(denylist).toContain(name);
		}
		for (const name of KEEP) expect(denylist).not.toContain(name);
		// The same four tools that had leaked past the chat denylist stay out here.
		for (const name of ["browser_handoff", "request_card", "request_contact", "request_one_time_code"]) {
			expect(denylist).toContain(name);
		}
		// The file trio dsh minimal turns off, and the search pair it omits.
		for (const name of ["read", "write", "edit", "glob", "grep"]) expect(denylist).toContain(name);
	});

	it("createTools honours the minimal denylist (only the keep-set survives)", async () => {
		const denylist = BUILTIN_MODE_TEMPLATES.minimal?.settings?.["tools.disabled"] as string[];
		const settings = Settings.isolated({
			"compaction.enabled": true,
			"tools.disabled": denylist,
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
			};
			expect(seeded.id).toBe("minimal");
			expect(seeded.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("seeds ptc at revision 19 and upgrades a stock rev18 minimal file", () => {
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

			const minimal = JSON.parse(readFileSync(modeFilePath(dir, "minimal"), "utf8")) as { builtinRevision: number };
			expect(minimal.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			const ptc = JSON.parse(readFileSync(modeFilePath(dir, "ptc"), "utf8")) as {
				builtinRevision: number;
				settings: Record<string, unknown>;
			};
			expect(ptc.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
			expect(ptc.settings["bots.codeMode"]).toBe("code-only");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited revision-21 minimal file and denies the four leaked tools", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-upgrade-"));
		try {
			const rev21Minimal = LEGACY_TEMPLATES[21]?.minimal;
			if (!rev21Minimal) throw new Error("revision 21 minimal snapshot is missing");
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
			const denied = upgraded.settings["tools.disabled"] as string[];
			expect(denied).toContain("browser_handoff");
			expect(denied).toContain("request_card");
			expect(denied).toContain("request_contact");
			expect(denied).toContain("request_one_time_code");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("upgrades an unedited rev17 chat file but never overwrites a user-edited one", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "musepi-minimal-upgrade-"));
		try {
			// Unedited rev17 chat: upgraded to 18 on seed.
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

			const chat = JSON.parse(readFileSync(modeFilePath(dir, "chat"), "utf8")) as { builtinRevision: number };
			expect(chat.builtinRevision).toBe(BUILTIN_TEMPLATE_REVISION);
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
		// Full slate: ptc carries no denylist of its own.
		expect(BUILTIN_MODE_TEMPLATES.ptc?.settings?.["tools.disabled"]).toBeUndefined();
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

	it("ptc session assembles run_code as the only direct tool", async () => {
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
		expect(directToolNamesForMode(tools, "code-only")).toEqual(["run_code"]);
	});
});
