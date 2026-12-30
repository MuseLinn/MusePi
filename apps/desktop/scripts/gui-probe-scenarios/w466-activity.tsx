/**
 * W466: bot-lane transcript with live activity enabled (`hideBotToolActivity:
 * false`) and a multi-round tool-using turn. Several model rounds each carry
 * their own reasoning block; before the fix they stack as a column of
 * `思考过程 · 5.5s / 8.7s / 13.2s …` rows. After: one compact expandable
 * `思考过程 ×N · 总耗时` group per activity span while the 活动 summary row and
 * each round's command/tool steps stay clear.
 *
 * Run at `--width 1000` (desktop) and `--width 390` (phone) with separate out
 * dirs. Capture selector `.gui-transcript` so both states are framed.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0.02 } };
}
const BASE = 1_700_000_000_000;
let seq = 0;
const ts = () => BASE + ++seq * 1000;
const iso = () => new Date(ts()).toISOString();

function userEntry(text: string): SessionEntry {
	return {
		type: "message",
		id: "w466-u1",
		parentId: null,
		timestamp: iso(),
		message: { role: "user", content: text, timestamp: ts() },
	} as unknown as SessionEntry;
}

function round(
	n: number,
	thinking: string,
	duration: number,
	tools: Array<{ id: string; name: string; args: Record<string, unknown> }>,
): SessionEntry {
	return {
		type: "message",
		id: `w466-a${n}`,
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking },
				...tools.map(tool => ({ type: "toolCall", id: tool.id, name: tool.name, arguments: tool.args })),
			],
			model: "deepseek/deepseek-v4.1-flash",
			usage: usage(),
			stopReason: "toolUse",
			timestamp: ts(),
			duration,
		},
	} as unknown as SessionEntry;
}

function result(id: string, name: string, text: string, isError = false): SessionEntry {
	return {
		type: "message",
		id: `w466-r-${id}`,
		parentId: null,
		timestamp: iso(),
		message: {
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text }],
			isError,
			timestamp: ts(),
		},
	} as unknown as SessionEntry;
}

function finalReply(n: number, thinking: string, reply: string): SessionEntry {
	return {
		type: "message",
		id: `w466-final${n}`,
		parentId: null,
		timestamp: iso(),
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking },
				{ type: "text", text: reply },
			],
			model: "deepseek/deepseek-v4.1-flash",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts(),
			duration: 4100,
		},
	} as unknown as SessionEntry;
}

const PROCESS: SessionEntry[] = [
	userEntry("帮我把本周的发布说明整理一下，并检查测试结果。"),
	round(1, "先看一下仓库结构和发布脚本，确认本周实际改动了哪些文件，再决定从哪条命令开始验证。", 5500, [
		{ id: "c1", name: "read", args: { path: "package.json" } },
	]),
	result("c1", "read", '{"name":"musepi"}'),
	round(2, "发布脚本在 scripts/release 里。再查一下最近提交和 CHANGELOG，把变更分类对上版本。", 8700, [
		{ id: "c2", name: "bash", args: { command: "git log --oneline -8" } },
	]),
	result("c2", "bash", "feat: activity polish\nfix: settings"),
	round(3, "测试需要先安装依赖；运行 bun test，并把失败的用例和报错原因摘出来。", 13200, [
		{ id: "c3", name: "bash", args: { command: "bun test" } },
	]),
	result("c3", "bash", "1 test failed: transcript snapshot", true),
	round(4, "确认失败只来自旧的快照断言，更新说明里提到这个修复，然后生成最终答复。", 4000, [
		{ id: "c4", name: "edit", args: { path: "notes/release.md" } },
	]),
	result("c4", "edit", "updated"),
];

function transcript(entries: SessionEntry[], working: boolean, opts: { defaultExpanded?: boolean } = {}) {
	return (
		<div
			className="gui-transcript"
			style={{ width: "100%", height: "100%", boxSizing: "border-box", overflow: "auto", padding: "12px 20px" }}
		>
			<div className="tr-root" data-message-layout="flat">
				<Transcript
					entries={entries}
					stream={null}
					streamDone={!working}
					activeTools={new Map()}
					working={working}
					sessionKey="w466-activity-probe"
					lane="bot"
					botChat
					hideBotToolActivity={false}
					onOpenTrace={() => {}}
					defaultRoundFoldExpanded={opts.defaultExpanded ?? true}
				/>
			</div>
		</div>
	);
}

// Imported lazily at module scope is fine: the probe runner bundles this file
// only after the DOM is available.
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";

function stats(body: ParentNode) {
	const thinkGroups = [...body.querySelectorAll<HTMLElement>("[data-thinking-group]")];
	const thinkBlocks = [...body.querySelectorAll<HTMLElement>(".tr-think")];
	const fold = body.querySelector<HTMLElement>(".tr-round-fold");
	const foldWrap = body.querySelector<HTMLElement>(".tr-round-fold-wrap");
	const traceBtn = body.querySelector<HTMLElement>(".tr-round-fold-trace");
	const failed = body.querySelector<HTMLElement>(".tr-round-fold-failed");
	const runLines = [...body.querySelectorAll<HTMLElement>(".tr-run-summary")];
	const commandRows = [...body.querySelectorAll<HTMLElement>("[data-tool-name='bash'], .tr-tool--bash")];
	const tr = body.querySelector<HTMLElement>(".gui-transcript");
	return {
		thinkGroups: thinkGroups.length,
		thinkGroupLabels: thinkGroups.map(
			group => group.querySelector<HTMLElement>(".tr-think-group-label")?.textContent?.trim() ?? "",
		),
		thinkBlocks: thinkBlocks.length,
		groupExpanded: thinkGroups.map(group => group.getAttribute("data-open") === "true"),
		foldLabel: fold?.querySelector<HTMLElement>(".tr-round-fold-label")?.textContent?.trim() ?? null,
		foldSummary: fold?.textContent?.trim() ?? null,
		foldFailedText: failed?.textContent?.trim() ?? null,
		foldHasTrace: traceBtn !== null,
		foldWrapsTrace: foldWrap !== null,
		failedColor: failed ? getComputedStyle(failed).color : null,
		traceButtonLabel: traceBtn?.textContent?.trim() ?? null,
		runLines: runLines.length,
		commandRows: commandRows.length,
		height: tr ? Math.round(tr.getBoundingClientRect().height) : -1,
		scrollHeight: tr?.scrollHeight ?? -1,
	};
}

export default {
	"w466-activity-completed": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{transcript(
						[
							...PROCESS,
							finalReply(
								1,
								"把改动和测试结果写进发布说明，最终答复保持简洁。",
								"发布说明已整理：补充了测试修复，并把活动过程收敛成可展开的思考组。",
							),
						],
						false,
					)}
				</div>,
				root,
			);
			await sleep(450);
		},
		measure(body: ParentNode) {
			return stats(body);
		},
		expect: {
			thinkGroups: { min: 1 },
		},
	},
	"w466-activity-group-expanded": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{transcript(
						[
							...PROCESS,
							finalReply(
								1,
								"把改动和测试结果写进发布说明，最终答复保持简洁。",
								"发布说明已整理：补充了测试修复，并把活动过程收敛成可展开的思考组。",
							),
						],
						false,
					)}
				</div>,
				root,
			);
			await sleep(300);
			root.querySelector<HTMLElement>("[data-thinking-group] .tr-think-head")?.click();
			await sleep(300);
		},
		measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".tr-think-scroll");
			return {
				...stats(body),
				scrollHeight: scroller?.scrollHeight ?? -1,
				clientHeight: scroller?.clientHeight ?? -1,
			};
		},
		expect: {
			thinkGroups: { min: 1 },
		},
	},
	"w466-activity-running": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: "100%", height: 760, background: "var(--color-background)" }}>
					{transcript(PROCESS.slice(0, 7), true, { defaultExpanded: false })}
				</div>,
				root,
			);
			await sleep(350);
		},
		measure(body: ParentNode) {
			return stats(body);
		},
		expect: {
			thinkGroups: { min: 1 },
		},
	},
} satisfies Record<string, GuiScenario>;
