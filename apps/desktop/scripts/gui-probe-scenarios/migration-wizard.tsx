/**
 * Import/export page collapsed-first form (migration settings).
 *
 * Unstarted: one Grok row card (icon + line + 开始), aggregated local
 * discovery rows, backup rows — no stepper, no long copy. Clicking 开始
 * HeightMorphs the row into the four-step wizard (stepper appears only
 * after expand); 收起/完成 morphs back. Measures collapsed page height,
 * the mid-morph frame, and the step-3 preview count grid.
 */
import type { CSSProperties, ReactNode } from "react";
import MigrationSettingsPage from "../../../../packages/client/ui-settings-migration/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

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
						id: "claude",
						name: "Claude Code",
						root: "/home/u/.claude",
						available: true,
						contextFiles: ["CLAUDE.md", "AGENTS.md"],
						skills: ["日报", "周报"],
					},
					{
						id: "codex",
						name: "Codex",
						root: "/home/u/.codex",
						available: true,
						contextFiles: ["AGENTS.md"],
						skills: ["评审"],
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
					{
						name: "grok-bot-export-whale.json",
						path: "/home/u/Downloads/grok-bot-export-whale.json",
						isDir: false,
					},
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
			data-migration-root=""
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

function measureWizard() {
	const root = document.querySelector<HTMLElement>("[data-migration-root]") ?? document.body;
	const promptBlock = document.querySelector<HTMLElement>("[data-grok-prompt-full]");
	const chips = document.querySelectorAll("[data-grok-downloads] button");
	const gridCells = document.querySelectorAll(".gui-migration-count-cell");
	const morph = document.querySelector<HTMLElement>(".gui-migration-grok-morph");
	return {
		pageH: Math.round(root.getBoundingClientRect().height),
		promptShown: promptBlock !== null,
		chipCount: chips.length,
		countCells: gridCells.length,
		stepSummaries: document.querySelectorAll("[data-migration-summary]").length,
		collapsedPresent: document.querySelector("[data-grok-collapsed]") !== null,
		stepperPresent: document.querySelector(".gui-migration-steps") !== null,
		morphH: morph ? Math.round(morph.getBoundingClientRect().height) : -1,
		aggRows: document.querySelectorAll(".gui-migration-agg-row").length,
	};
}

async function mountPage(root: HTMLElement): Promise<void> {
	await mount(
		<Frame>
			<MigrationSettingsPage rpc={rpc} />
		</Frame>,
		root,
	);
	await sleep(300);
}

export default {
	"migration wizard collapsed": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
			return undefined;
		},
		measure: measureWizard,
		expect: {
			promptShown: false,
			stepSummaries: 0,
			collapsedPresent: true,
			stepperPresent: false,
			aggRows: 2,
			// Collapsed-first page: well under the W259 wizard-open 1044px.
			pageH: { max: 920 },
		},
	},
	"migration wizard morph mid frame": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
			document.querySelector<HTMLElement>("[data-grok-start]")?.click();
			await sleep(35);
			return undefined;
		},
		measure: measureWizard,
		expect: {
			// Mid-morph: strictly between the 80px collapsed row and the
			// 429px settled wizard — the spring front-loads, so even at
			// 35ms it is most of the way yet still in flight.
			morphH: { min: 110, max: 415 },
		},
	},
	"migration wizard step 3 preview": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mountPage(root);
			// Expand first: 开始 morphs the row into the wizard.
			document.querySelector<HTMLElement>("[data-grok-start]")?.click();
			await sleep(500);
			// Step 2: scan Downloads, pick the file chip.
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
			stepperPresent: true,
			collapsedPresent: false,
		},
	},
} satisfies Record<string, GuiScenario>;
