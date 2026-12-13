// Append the 29 missing schema-label translations to both zh-CN dictionaries.
import { readFileSync, writeFileSync } from "node:fs";

const entries = [
	["Bot code mode (default)", "机器人代码模式（默认）"],
	[
		"Default for bots that do not pin their own code mode: bots run with the full coding toolset (subagents, workflows, advisor) instead of the bot-lane denylist.",
		"未固定自身代码模式的机器人的默认值：机器人运行完整的编码工具集（子代理、工作流、顾问），不受机器人车道禁止名单限制。",
	],
	[
		"How the global shortcut triggers dictation: tap to toggle, hold to talk, double-tap for hands-free, or hold with double-tap lock (hold modes need Windows, macOS, or Linux/X11)",
		"全局快捷键如何触发听写：点按切换、长按说话、双击免提，或长按并双击锁定（长按模式需 Windows、macOS 或 Linux/X11）",
	],
	["Word replacements", "词语替换"],
	[
		"One replacement per line, heard text => replacement text (e.g. 扣子聘 => Cordis). Applied to finished dictation after cleanup, before it lands in the editor.",
		"每行一条替换，原文 => 替换文（如 扣子聘 => Cordis）。定稿清理后、进编辑器前应用。",
	],
	["Clean up fillers", "清理口头禅"],
	[
		"Remove spoken fillers, immediate repeats, and simple self-corrections from finished dictation.",
		"从定稿中移除口头禅、紧邻重复与简单的自我纠正。",
	],
	["Auto-enhance dictation", "听写自动增强"],
	[
		"Rewrite finished dictation with the session model automatically (numbers, code, and very short text skip; failures keep the original). The manual Enhance button still works.",
		"自动用会话模型重写定稿（纯数字、代码与极短文本跳过；失败保留原文）。手动增强按钮仍可用。",
	],
	["Dictation history", "听写历史"],
	[
		"Keep finished dictations (raw and final text) so they can be searched and reused. Audio is never stored.",
		"保留定稿（原文与成品），便于搜索与复用。绝不存储音频。",
	],
	["History retention (days)", "历史保留天数"],
	["Days to keep dictation history entries. 0 keeps them until cleared manually.", "听写历史条目的保留天数。0 表示保留到手动清除。"],
	[
		"Off, MuseMem summaries, Mnemopi SQLite, Hindsight remote memory, or Sharpshooter. Bot and room sessions always use MuseMem — their identity memory is the file store regardless of this setting.",
		"关闭、MuseMem 摘要、Mnemopi SQLite、Hindsight 远程记忆或 Sharpshooter。机器人与房间会话始终使用 MuseMem——其身份记忆是文件存储，与此设置无关。",
	],
	["Sandbox Mode", "沙箱模式"],
	[
		"Process confinement independent of approval level. 'Auto' derives it from the approval level (review confines to workspace-write; other levels run unconfined). 'Read-only' confines processes read-only and refuses file-tool writes everywhere. 'Workspace-write' confines writes to the workspace. 'Danger-full-access' disables confinement.",
		"独立于审批等级的进程隔离。'自动' 由审批等级推导（审查级限制为工作区写入，其余等级不隔离）。'只读' 进程只读隔离，文件工具拒绝一切写入。'工作区写入' 写入限于工作区。'完全访问' 关闭隔离。",
	],
	["Auto (from approval)", "自动（跟随审批）"],
	["Derive confinement from the approval level.", "隔离方式由审批等级推导。"],
	["Read only", "只读"],
	["Processes cannot write anywhere; file tools refuse all writes.", "进程不能写入任何位置；文件工具拒绝所有写入。"],
];

const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

for (const path of [
	"packages/client/locale/src/client/zh-CN/settings.ts",
	"packages/coding-agent/src/i18n/zh-CN/settings.ts",
]) {
	let text = readFileSync(path, "utf8");
	const missing = entries.filter(([key]) => !text.includes(`"${esc(key)}"`));
	if (missing.length === 0) {
		console.log(path, "already complete");
		continue;
	}
	const block =
		"\t// ── 补齐条目（schema 标签，PR #58 CI fix）──\n" +
		missing.map(([k, v]) => `\t"${esc(k)}": "${esc(v)}",`).join("\n") +
		"\n";
	// Insert right after the export opener line.
	const opener = text.indexOf("\n", text.indexOf("export const settings")) + 1;
	text = text.slice(0, opener) + block + text.slice(opener);
	writeFileSync(path, text, "utf8");
	console.log(path, "added", missing.length);
}
