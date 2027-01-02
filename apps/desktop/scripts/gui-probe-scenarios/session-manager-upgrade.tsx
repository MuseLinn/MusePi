import { archiveSession, clearArchivedSessions, setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import SessionManagerPage from "../../src/plugins/session-manager/page";
import type { SessionListRow, SessionMessage } from "../../src/plugins/session-manager/types";
import { clickText, type GuiScenario, mount } from "../gui-probe-helpers";

function makeRpc() {
	const now = Date.now();
	const hour = 3_600_000;
	const day = 86_400_000;
	const sessions: SessionListRow[] = [
		{
			id: "01a2d05d-9c21-4b2f-a4e1-7c6500112233",
			title: "执行 gomoku-panel 三项收尾验证",
			cwd: "D:/Projects",
			updatedAt: new Date(now - hour).toISOString(),
			timestamp: new Date(now - 3 * hour).toISOString(),
			status: "interrupted",
			messageCount: 42,
			model: "opencode-go/muse-ember-1.1",
			agentCount: 2,
		},
		{
			id: "01a2d06d-4a12-40f8-8b2c-9d7711223344",
			title: "保存组件至新看板",
			cwd: "D:/Projects",
			updatedAt: new Date(now - 2 * hour).toISOString(),
			timestamp: new Date(now - 5 * hour).toISOString(),
			status: "aborted",
			messageCount: 16,
			model: "anthropic/claude-sonnet-4.5",
		},
		{
			id: "01a2c2a4-8e21-4119-a011-aa0022334455",
			title: "杠杆原理可视化说明",
			cwd: "D:/Projects",
			updatedAt: "2026-12-30T09:15:00.000Z",
			timestamp: "2026-12-30T08:40:00.000Z",
			status: "complete",
			messageCount: 28,
			model: "openai/gpt-5",
		},
		{
			id: "01a2b68e-3341-47cd-9022-bb1122334455",
			title: "是否在使用acp运行时",
			cwd: "D:/Projects/Agents/MusePi",
			updatedAt: "2026-12-27T18:42:00.000Z",
			timestamp: "2026-12-27T17:10:00.000Z",
			working: true,
			messageCount: 19,
			source: "cron",
			model: "opencode-go/muse-ember-1.1",
		},
		{
			id: "01a2a3dc-7788-4e00-9911-cc1122334455",
			title: "新建解压木鱼组件看板",
			cwd: "D:/Projects/Agents/MusePi",
			updatedAt: "2026-12-24T09:05:00.000Z",
			timestamp: "2026-12-24T08:00:00.000Z",
			status: "complete",
			messageCount: 11,
		},
		{
			id: "01a2be0e-4f99-90ab-8122-dd1122334455",
			title: "Musepi小紫",
			cwd: "C:/Users/universe/.musepi/agent/workspaces/bot-01a2be0e-4f99-90ab",
			kind: "bot",
			owner: { kind: "bot", id: "bot-01a2be0e" },
			agentRole: { id: "bot", name: "Musepi小紫", ownerId: "bot-01a2be0e" },
			updatedAt: new Date(now - 90 * 60_000).toISOString(),
			timestamp: new Date(now - 4 * day).toISOString(),
			status: "complete",
			messageCount: 112,
			model: "opencode-go/muse-ember-1.1",
		},
		{
			id: "01a2be11-5566-4abc-8899-ee1122334455",
			title: "Code Reviewer Bot",
			cwd: "C:/Users/universe/.musepi/agent/workspaces/bot-01a2be11-5566",
			kind: "bot",
			owner: { kind: "bot", id: "bot-01a2be11" },
			agentRole: { id: "bot", name: "Code Reviewer Bot", ownerId: "bot-01a2be11" },
			updatedAt: "2026-12-29T14:20:00.000Z",
			timestamp: "2026-12-25T10:00:00.000Z",
			status: "complete",
			messageCount: 37,
			model: "anthropic/claude-sonnet-4.5",
		},
		{
			id: "01a2cf00-aaaa-4bbb-8ccc-ff1122334455",
			title: "前端评审群",
			cwd: "C:/Users/universe/.musepi/agent/workspaces/group-01a2cf00-aaaa",
			kind: "group",
			owner: { kind: "group", id: "group-01a2cf00" },
			agentRole: { id: "group", name: "前端评审群", ownerId: "group-01a2cf00" },
			updatedAt: "2026-12-28T21:11:00.000Z",
			timestamp: "2026-12-20T09:00:00.000Z",
			status: "complete",
			messageCount: 64,
		},
	];
	const prompts: Record<string, string> = {
		"01a2d05d-9c21-4b2f-a4e1-7c6500112233": "帮我跑完 gomoku-panel 的三项视觉验证并确认亮暗主题都没有截断",
		"01a2c2a4-8e21-4119-a011-aa0022334455": "用交互式卡片解释省力杠杆、费力杠杆和等臂杠杆的力臂关系",
		"01a2be0e-4f99-90ab-8122-dd1122334455": "怎么样了现在？是可以玩了吗？",
	};
	const transcripts: Record<string, SessionMessage[]> = {
		"01a2d05d-9c21-4b2f-a4e1-7c6500112233": [
			{
				sessionId: "01a2d05d-9c21-4b2f-a4e1-7c6500112233",
				seq: 1,
				role: "user",
				model: null,
				content: "帮我跑完 gomoku-panel 的三项视觉验证并确认亮暗主题都没有截断",
				timestamp: now - 7200_000,
			},
			{
				sessionId: "01a2d05d-9c21-4b2f-a4e1-7c6500112233",
				seq: 2,
				role: "assistant",
				model: "opencode-go/muse-ember-1.1",
				content: "已验证亮暗两套主题的面板边框与对齐，剩余按钮焦态正在收尾。",
				timestamp: now - 7100_000,
			},
		],
	};

	return {
		request: async (method: string, params?: unknown) => {
			if (method === "session.list") return sessions;
			if (method === "session.lastPrompts") return prompts;
			if (method === "history.messages") {
				const sid = (params as { sessionId?: string })?.sessionId ?? "";
				return transcripts[sid] ?? [];
			}
			if (method === "storage.usage") {
				return {
					agentDir: "C:/Users/universe/.musepi/agent",
					scannedAt: now,
					totalBytes: 184 * 1024 * 1024,
					sessions: { bytes: 72 * 1024 * 1024, files: 128, compressedFiles: 64, plainFiles: 64 },
					artifacts: { bytes: 46 * 1024 * 1024, files: 92, spillFiles: 3, compressedFiles: 28 },
					blobs: { bytes: 38 * 1024 * 1024, files: 54 },
					databases: { bytes: 19 * 1024 * 1024, files: 4, walBytes: 2 * 1024 * 1024 },
					archives: { bytes: 5 * 1024 * 1024, files: 6 },
					logsAndReports: { bytes: 4 * 1024 * 1024, files: 12 },
					lastAutoGcAt: now - 45 * 60_000,
				};
			}
			if (method === "session.search") return { matches: [], sessions: [] };
			return {};
		},
	};
}

function layoutCheck(body: HTMLElement) {
	const rootEl = body.querySelector<HTMLElement>(".gui-sm-root");
	const rootRect = rootEl?.getBoundingClientRect();
	const overflowX = rootEl ? rootEl.scrollWidth > rootEl.clientWidth + 1 : true;
	const clippedControls: string[] = [];
	if (rootEl && rootRect) {
		for (const el of rootEl.querySelectorAll<HTMLElement>(
			".gui-sm-item-actions button, .gui-sm-time, .gui-sm-status, .gui-sm-search, .gui-sm-select",
		)) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			if (r.right > rootRect.right + 1) {
				clippedControls.push(`${el.className}@+${(r.right - rootRect.right).toFixed(1)}`);
			}
		}
	}
	const segClipped = Array.from(body.querySelectorAll<HTMLElement>(".gui-sm-lanes .gui-seg-item")).some(
		el => el.scrollWidth > el.clientWidth + 1,
	);
	const rawBotIdLeak = (body.textContent ?? "").includes("bot-01a2be0e-4f99");
	return {
		overflowX,
		clippedCount: clippedControls.length,
		clippedControls,
		segClipped,
		rawBotIdLeak,
		rowCount: body.querySelectorAll("[data-session-row]").length,
	};
}

export default {
	"session-manager-workbench": {
		capture: ".gui-settings-content",
		width: 780,
		height: 1120,
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			clearArchivedSessions();
			archiveSession("01a2a3dc-7788-4e00-9911-cc1122334455", "D:/Projects/Agents/MusePi");
			const rpc = makeRpc();
			await mount(
				<PromptProvider>
					<div className="gui-settings-view" style={{ background: "var(--color-bg)" }}>
						<div className="gui-settings-content" style={{ padding: 20 }}>
							<h1 className="gui-settings-page-title">{t("settings.sessionManager.title")}</h1>
							<SessionManagerPage
								rpc={rpc as never}
								sessionId="01a2d06d-4a12-40f8-8b2c-9d7711223344"
								onOpenSession={() => {}}
							/>
						</div>
					</div>
				</PromptProvider>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: HTMLElement) {
			const check = layoutCheck(body);
			return {
				elements: {
					check: {
						overflowX: check.overflowX,
						clippedCount: check.clippedCount,
						segClipped: check.segClipped,
						rawBotIdLeak: check.rawBotIdLeak,
						rowCount: check.rowCount,
						selectCount: body.querySelectorAll("select").length,
					},
				},
				clippedControls: check.clippedControls,
			};
		},
		expect: {
			check: {
				overflowX: false,
				clippedCount: 0,
				segClipped: false,
				rawBotIdLeak: false,
				rowCount: 5,
				selectCount: 0,
			},
		},
	},
	"session-manager-bot-and-bulk": {
		capture: ".gui-settings-content",
		width: 780,
		height: 980,
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			clearArchivedSessions();
			const rpc = makeRpc();
			await mount(
				<PromptProvider>
					<div className="gui-settings-view" style={{ background: "var(--color-bg)" }}>
						<div className="gui-settings-content" style={{ padding: 20 }}>
							<h1 className="gui-settings-page-title">{t("settings.sessionManager.title")}</h1>
							<SessionManagerPage rpc={rpc as never} sessionId={null} onOpenSession={() => {}} />
						</div>
					</div>
				</PromptProvider>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 120));
			// Switch to All lane, expand first row, select two rows to show bulk bar + bot lane pill together.
			await clickText(root, ".gui-sm-lanes button", t("settings.sessionManager.laneAll"));
			await new Promise(resolve => setTimeout(resolve, 80));
			const expandBtn = root.querySelector<HTMLButtonElement>(".gui-sm-title-btn");
			expandBtn?.click();
			await new Promise(resolve => setTimeout(resolve, 260));
			const checks = root.querySelectorAll<HTMLButtonElement>('[data-session-row] button[role="checkbox"]');
			checks[0]?.click();
			checks[1]?.click();
			await new Promise(resolve => setTimeout(resolve, 280));
		},
		async measure(body: HTMLElement) {
			const check = layoutCheck(body);
			return {
				elements: {
					check: {
						overflowX: check.overflowX,
						clippedCount: check.clippedCount,
						segClipped: check.segClipped,
						rawBotIdLeak: check.rawBotIdLeak,
						hasBulkText: (body.textContent ?? "").includes(
							t("settings.sessionManager.selectedCount", { count: 2 }),
						),
						hasBotRow: body.querySelector('[data-lane="bot"]') !== null,
						hasExpandedDetail: body.querySelector(".gui-sm-detail") !== null,
					},
				},
				clippedControls: check.clippedControls,
			};
		},
		expect: {
			check: {
				overflowX: false,
				clippedCount: 0,
				segClipped: false,
				rawBotIdLeak: false,
				hasBulkText: true,
				hasBotRow: true,
				hasExpandedDetail: true,
			},
		},
	},
	"session-manager-storage": {
		capture: ".gui-storage-card",
		width: 780,
		height: 1500,
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			clearArchivedSessions();
			const rpc = makeRpc();
			await mount(
				<PromptProvider>
					<div className="gui-settings-view" style={{ background: "var(--color-bg)" }}>
						<div className="gui-settings-content" style={{ padding: 20 }}>
							<SessionManagerPage rpc={rpc as never} sessionId={null} onOpenSession={() => {}} />
						</div>
					</div>
				</PromptProvider>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 140));
			root.querySelector(".gui-storage-card")?.scrollIntoView({ block: "center" });
		},
		async measure(body: HTMLElement) {
			const card = body.querySelector<HTMLElement>(".gui-storage-card");
			return {
				elements: {
					check: {
						hasCard: card !== null,
						hasMeter: card?.querySelector(".gui-stacked-meter") !== null,
						tileCount: card?.querySelectorAll(".gui-stat-tile").length ?? 0,
						overflowX: card ? card.scrollWidth > card.clientWidth + 1 : true,
					},
				},
			};
		},
		expect: {
			check: {
				hasCard: true,
				hasMeter: true,
				tileCount: 5,
				overflowX: false,
			},
		},
	},
} satisfies Record<string, GuiScenario>;
