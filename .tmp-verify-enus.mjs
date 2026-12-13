// Mirror the 20 schema-label keys into the en-US dictionary (value = the key).
import { readFileSync, writeFileSync } from "node:fs";

const keys = [
	"Bot code mode (default)",
	"Default for bots that do not pin their own code mode: bots run with the full coding toolset (subagents, workflows, advisor) instead of the bot-lane denylist.",
	"How the global shortcut triggers dictation: tap to toggle, hold to talk, double-tap for hands-free, or hold with double-tap lock (hold modes need Windows, macOS, or Linux/X11)",
	"Word replacements",
	"One replacement per line, heard text => replacement text (e.g. 扣子聘 => Cordis). Applied to finished dictation after cleanup, before it lands in the editor.",
	"Clean up fillers",
	"Remove spoken fillers, immediate repeats, and simple self-corrections from finished dictation.",
	"Auto-enhance dictation",
	"Rewrite finished dictation with the session model automatically (numbers, code, and very short text skip; failures keep the original). The manual Enhance button still works.",
	"Dictation history",
	"Keep finished dictations (raw and final text) so they can be searched and reused. Audio is never stored.",
	"History retention (days)",
	"Days to keep dictation history entries. 0 keeps them until cleared manually.",
	"Off, MuseMem summaries, Mnemopi SQLite, Hindsight remote memory, or Sharpshooter. Bot and room sessions always use MuseMem — their identity memory is the file store regardless of this setting.",
	"Sandbox Mode",
	"Process confinement independent of approval level. 'Auto' derives it from the approval level (review confines to workspace-write; other levels run unconfined). 'Read-only' confines processes read-only and refuses file-tool writes everywhere. 'Workspace-write' confines writes to the workspace. 'Danger-full-access' disables confinement.",
	"Auto (from approval)",
	"Derive confinement from the approval level.",
	"Read only",
	"Processes cannot write anywhere; file tools refuse all writes.",
	"Workspace write",
	"Processes may write only inside the workspace (and private temp).",
	"Full access",
	"No process confinement.",
	"Bots",
	"Goal Display",
	"Goal Surface",
	"Where an active workbench goal is managed: the composer goal card, or a pod on the agent island (the composer chip and card then hide)",
	"Composer card",
	"Goal chip and detail card in the composer, as today",
	"Agent island",
	"Goal pod on the island; the composer chip and card hide",
];

const path = "packages/client/locale/src/client/en-US/settings.ts";
let text = readFileSync(path, "utf8");
const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const missing = keys.filter((k) => !text.includes(`"${esc(k)}"`));
console.log("missing:", missing.length);
if (missing.length) {
	const block =
		"\t// ── Schema-label entries (mirrors of the zh-CN additions) ──\n" +
		missing.map((k) => `\t"${esc(k)}": "${esc(k)}",`).join("\n") +
		"\n";
	const opener = text.indexOf("\n", text.indexOf("export const settings")) + 1;
	text = text.slice(0, opener) + block + text.slice(opener);
	writeFileSync(path, text, "utf8");
	console.log("added", missing.length);
}
