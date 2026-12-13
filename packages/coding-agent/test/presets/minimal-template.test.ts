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

/**
 * The `minimal` builtin (dsh `minimal` preset parity) and the template
 * inventory around it. The keep-set is the persistent terminal family,
 * bash, and the image reader — everything else in the builtin slate is
 * denied through the settings override, the same denylist mechanics chat
 * uses. Also pinned here: the ptc mechanism gap (a preset cannot switch
 * code mode on — `bots.codeMode` is read from identity/global settings at
 * session creation, never from a template's settings override).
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
	it("carries work/chat/minimal/design/creator in seat order", () => {
		expect(Object.keys(BUILTIN_MODE_TEMPLATES)).toEqual(["work", "chat", "minimal", "design", "creator"]);
		expect(BUILTIN_TEMPLATE_REVISION).toBe(18);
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

describe("ptc mechanism gap (pinned, not silently papered over)", () => {
	it("a template settings override cannot switch code mode on", () => {
		// resolveBotCodeMode reads identity pin > global bots.codeMode only.
		// A preset's settings fragment (however it spells bots.codeMode)
		// never reaches that resolution at session creation, so a ptc
		// template cannot express code-only through settings alone — the
		// mechanism hand-off (preset -> session codeMode) does not exist.
		const inherited = {
			get: ((key: string) => (key === "bots.codeMode" ? undefined : undefined)) as never,
		};
		expect(resolveBotCodeMode({}, inherited as never)).toBe("off");
		expect(resolveBotCodeMode({ codeMode: "code-only" }, inherited as never)).toBe("code-only");
	});
});
