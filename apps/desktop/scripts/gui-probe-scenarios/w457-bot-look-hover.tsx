/**
 * W457 hover evidence for the bot hero face editor: hover the avatar and the
 * dedicated pencil button must become visible (opacity 1, pointer-events auto).
 * Run with `--gif` so the runner executes `steps` (real mouse hover) before the
 * final static PNG; the resting measurement asserts the button exists.
 */
import type { CSSProperties } from "react";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const bot = {
	id: "hagen",
	name: "Hagen",
	title: "主理人",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "bot.get") return { ...bot };
		if (method === "bot.upsert") return { ...bot, ...(params as object) };
		if (method === "models.listAvailable")
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "bot.persona") return { identity: "", soul: "", user: "" };
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "memory.workspace") return { supported: true, files: [] };
		if (method === "notes.list") return { notes: [] };
		return { ok: true };
	},
} as never;

export default {
	"w457-bot-look-hover": {
		capture: "[data-w457-panel]",
		steps: [{ hover: ".gui-bot-manage-head > .gui-agent-avatar", waitMs: 260 }],
		async render(root: HTMLElement) {
			await mount(
				<div
					style={
						{
							width: 380,
							height: 520,
							padding: 12,
							boxSizing: "border-box",
							background: "var(--color-background)",
						} as CSSProperties
					}
				>
					<div
						data-w457-panel
						style={
							{
								width: "100%",
								height: "100%",
								overflow: "auto",
								boxSizing: "border-box",
								borderRadius: 16,
								background: "var(--color-surface)",
							} as CSSProperties
						}
					>
						<PromptProvider>
							<BotManagePane rpc={rpc} bot={bot} />
						</PromptProvider>
					</div>
				</div>,
				root,
			);
			await sleep(420);
		},
		measure(body: ParentNode) {
			const edit = body.querySelector<HTMLElement>("[data-bot-look-edit]");
			const style = edit ? getComputedStyle(edit) : null;
			return {
				lookEditCount: body.querySelectorAll("[data-bot-look-edit]").length,
				restingOpacity: style?.opacity ?? null,
				restingPointerEvents: style?.pointerEvents ?? null,
				hoverRule: (() => {
					const sheets = [...document.styleSheets];
					let found = false;
					for (const sheet of sheets) {
						let rules: CSSRuleList;
						try {
							rules = sheet.cssRules;
						} catch {
							continue;
						}
						for (const rule of [...rules]) {
							const text = rule.cssText;
							if (
								text.includes(".gui-bot-manage-head:has(> .gui-agent-avatar:hover)") &&
								text.includes("opacity: 1")
							)
								found = true;
						}
					}
					return found;
				})(),
			};
		},
		expect: {
			lookEditCount: 1,
			restingOpacity: "0",
			restingPointerEvents: "none",
			hoverRule: true,
		},
	},
} satisfies Record<string, GuiScenario>;
