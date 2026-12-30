/**
 * The import & export settings page (ui-settings-migration), rendered with
 * the real stylesheets: the Grok move guide card, the paste surface with
 * its preview, and the local-discovery block.
 */
import type { CSSProperties } from "react";
import MigrationSettingsPage from "../../../../packages/client/ui-settings-migration/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const GROC_DOC = JSON.stringify({
	format: "grok-bot-export",
	version: 1,
	bots: [
		{
			name: "Desk",
			title: "Helper",
			instructions: "Helps with desks",
			handover: "Deck drafted, waiting on legal.",
			memories: ["likes tea"],
			skills: [{ name: "review", instructions: "Read the diff" }],
			routines: [{ name: "nightly", instruction: "check", schedule_cron: "0 9 * * *" }],
			apps: [{ name: "notes", mcp_url: "https://example.com/mcp" }],
		},
	],
});

function grokProbeRpc() {
	return {
		request: async (method: string) =>
			method === "bot.localDiscovery"
				? {
						sources: [
							{
								id: "claude",
								name: "Claude Code",
								root: "/home/u/.claude",
								available: true,
								contextFiles: ["CLAUDE.md"],
								skills: ["reviewer"],
							},
							{
								id: "codex",
								name: "Codex",
								root: "/home/u/.codex",
								available: false,
								unavailableReason: "source directory does not exist",
								contextFiles: [],
								skills: [],
							},
						],
					}
				: method === "migrate.dirs"
					? { agentDir: "/home/u/.musepi/agent", daemonDir: "/tmp/musepi-daemon" }
					: method === "bot.list"
						? [{ id: "desk", name: "Desk" }]
						: method === "fs.list"
							? {
									path: "/home/u",
									entries: [
										{
											name: "grok-bot-export-desk.json",
											path: "/home/u/Downloads/grok-bot-export-desk.json",
											isDir: false,
										},
									],
								}
							: method === "fs.read"
								? { content: GROC_DOC }
								: { ok: true },
	} as never;
}

export default {
	"import-export-grok-guide": {
		capture: ".gui-settings-page, body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 1200, background: "var(--color-background)" } as CSSProperties}>
					<MigrationSettingsPage rpc={grokProbeRpc()} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const guide = [...body.querySelectorAll<HTMLElement>("*")].find(
				node => node.textContent?.includes("从 Grok Bot 搬家") && node.children.length < 60,
			);
			const paste = body.querySelector<HTMLElement>("[data-grok-paste]");
			return {
				elements: {
					guideCard: readElement(guide ?? null),
					pasteBox: readElement(paste),
				},
				hasGuideCard: body.textContent?.includes("从 Grok Bot 搬家") ?? false,
				hasPrompt: body.textContent?.includes("grok-bot-export") ?? false,
			};
		},
		expect: {
			hasGuideCard: true,
			hasPrompt: true,
		},
	},
	"import-export-grok-preview": {
		capture: ".gui-settings-page, body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 1200, background: "var(--color-background)" } as CSSProperties}>
					<MigrationSettingsPage rpc={grokProbeRpc()} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
			const host = document.body;
			const box = host.querySelector<HTMLTextAreaElement>("[data-grok-paste]");
			if (box) {
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
				setter?.call(box, `Here you go:\n${GROC_DOC}\nThanks!`);
				box.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await new Promise(resolve => setTimeout(resolve, 200));
			const previewBtn = [...host.querySelectorAll<HTMLElement>("button")].find(b =>
				b.textContent?.includes("预览将要导入"),
			)!;
			previewBtn?.click();
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const preview = body.querySelector<HTMLElement>("[data-grok-preview]");
			return {
				elements: {
					previewCard: readElement(preview),
				},
				previewText: preview?.textContent ?? "",
				hasHandoverLine: preview?.textContent?.includes("交接笔记") ?? false,
				hasCollisionLine: preview?.textContent?.includes("同名") ?? false,
			};
		},
		expect: {
			hasHandoverLine: true,
			hasCollisionLine: true,
		},
	},
	// #W371: the full-backup export password block (inline expand, not a modal):
	// clicking 导出… opens the password+confirm pair inside the backup row.
	"import-export-full-backup-export": {
		capture: ".gui-settings-page, body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 1200, background: "var(--color-background)" } as CSSProperties}>
					<MigrationSettingsPage rpc={grokProbeRpc()} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
			document.querySelector<HTMLElement>("[data-full-backup-export-open]")?.click();
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>("[data-full-backup-export-dialog]");
			return {
				elements: {
					exportDialog: readElement(dialog),
				},
				hasPasswordField: body.querySelector("[data-full-export-password]") !== null,
				hasConfirmField: body.querySelector("[data-full-export-confirm]") !== null,
				hasExportButton: body.querySelector("[data-full-backup-export]") !== null,
				hasPasswordHint: dialog?.textContent?.includes("12") ?? false,
			};
		},
		expect: {
			hasPasswordField: true,
			hasConfirmField: true,
			hasExportButton: true,
			hasPasswordHint: true,
		},
	},
} satisfies Record<string, GuiScenario>;
