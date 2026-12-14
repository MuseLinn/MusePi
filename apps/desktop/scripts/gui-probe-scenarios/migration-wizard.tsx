/**
 * Import/export wizard (migration settings page).
 *
 * Real MigrationSettingsPage with a stub rpc: step 1 shows copy + folded
 * prompt (full text only behind 查看全文), step 2 shows Downloads chips +
 * dropzone, step 3 shows the preview count grid. Measures page height
 * and the folded prompt block's rendered height.
 */
import type { CSSProperties, ReactNode } from "react";
import MigrationSettingsPage from "../../../../packages/client/ui-settings-migration/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";
import { useState } from "react";

const LONG_REPLY = JSON.stringify({
	format: "grok-bot-export",
	version: 1,
	bots: [
		{
			name: "Whale",
			title: "主理人",
			instructions: "统筹全局",
			memories: ["喜欢简洁汇报"],
			skills: [{ name: "日报", description: "每日摘要", instructions: "按模板写日报" }],
			routines: [
				{ name: "晨报", instruction: "生成晨报", trigger: "schedule", schedule_cron: "0 8 * * *", paused: false },
			],
			apps: [{ name: "Slack", mcp_url: "" }],
			handover: "项目进行中",
		},
	],
});

const rpc = {
	request: async (method: string) => {
		if (method === "bot.localDiscovery") {
			return {
				sources: [
					{
						id: "claude-code",
						name: "Claude Code",
						root: "/home/u/.claude",
						available: true,
						contextFiles: ["CLAUDE.md"],
						skills: ["日报"],
					},
					{
						id: "codex",
						name: "Codex",
						root: "/home/u/.codex",
						available: false,
						unavailableReason: "未检测到",
						contextFiles: [],
						skills: [],
					},
				],
			};
		}
		if (method === "migrate.dirs") return { agentDir: "/home/u/.musepi/agent", daemonDir: "/tmp/musepi-daemon" };
		if (method === "bot.list") return [{ id: "existing", name: "Whale" }];
		if (method === "fs.list") {
			return {
				path: "/home/u/Downloads",
				entries: [
					{ name: "grok-bot-export-whale.json", path: "/home/u/Downloads/grok-bot-export-whale.json", isDir: false },
					{ name: "notes.txt", path: "/home/u/Downloads/notes.txt", isDir: false },
				],
			};
		}
		if (method === "fs.read") return { content: LONG_REPLY };
		return { ok: true };
	},
	addEventListener: () => () => {},
} as never;

function Frame({ children }: { children: ReactNode }): ReactNode {
	return (
		<div
			style={
				{
					width: 760,
					padding: 20,
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			{children}
		</div>
	);
}

function box(el: Element | null | undefined) {
	return el instanceof HTMLElement ? el.getBoundingClientRect() : null;
}

function measureWizard() {
	const root = document.querySelector<HTMLElement>("[data-migration-root]") ?? document.body;
	const promptBlock = document.querySelector<HTMLElement>("[data-grok-prompt-full]");
	const chips = document.querySelectorAll("[data-grok-downloads] button");
	const gridCells = document.querySelectorAll(".gui-migration-count-cell");
	const ta = document.querySelector<HTMLTextAreaElement>("[data-grok-paste]");
	const previewBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b =>
		b.textContent?.includes("预览清单"),
	);
	return {
		pageH: Math.round(root.getBoundingClientRect().height),
		promptShown: promptBlock !== null,
		promptH: promptBlock ? Math.round(promptBlock.getBoundingClientRect().height) : 0,
		chipCount: chips.length,
		countCells: gridCells.length,
		stepSummaries: document.querySelectorAll("[data-migration-summary]").length,
		diagTaLen: ta?.value.length ?? -1,
		diagTaHead: ta ? ta.value.slice(0, 30) : "",
		diagPreviewDisabled: previewBtn ? previewBtn.disabled : null,
		diagError: document.querySelector("[data-grok-error]")?.textContent ?? "",
	};
}

export default {
	"migration wizard step 1": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<div data-migration-root="">
						<MigrationSettingsPage rpc={rpc} />
					</div>
				</Frame>,
				root,
			);
			await sleep(300);
			return undefined;
		},
		measure: measureWizard,
		expect: {
			promptShown: false,
			promptH: 0,
			stepSummaries: 3,
		},
	},
	"migration wizard step 3 preview": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<Frame>
					<div data-migration-root="">
						<MigrationSettingsPage rpc={rpc} />
					</div>
				</Frame>,
				root,
			);
			await sleep(250);
			// Step 2 first (textarea lives in the step-2 panel), then the
			// Downloads scan for the chip frame, then preview.
			document.querySelector<HTMLElement>("[data-migration-summary='1']")?.click();
			await sleep(150);
			const scanBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b =>
				b.textContent?.includes("扫描 Downloads"),
			);
			scanBtn?.click();
			await sleep(250);
			document.querySelector<HTMLButtonElement>("[data-grok-downloads] button")?.click();
			for (let i = 0; i < 25; i++) {
				await sleep(100);
				const btn = document.querySelector<HTMLButtonElement>("[data-grok-preview-btn]");
				if (btn && !btn.disabled) {
					btn.click();
					break;
				}
			}
			await sleep(600);
			return undefined;
		},
		measure: measureWizard,
		expect: {
			chipCount: 1,
			countCells: 4,
		},
	},
} satisfies Record<string, GuiScenario>;
