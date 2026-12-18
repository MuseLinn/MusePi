/**
 * W526 — Bot management avatars with real companion faces next to other
 * pet-family faces on the same page (the gradient-ID collision case).
 */
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import BotSettingsPage from "../../src/plugins/bot-lane/bot-settings-page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const PHOTO =
	"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'><rect width='64' height='64' fill='%23f43f5e'/><circle cx='32' cy='32' r='18' fill='%23fff'/></svg>";

const bots = [
	{
		id: "copy",
		name: "小研 copy",
		title: "调研员",
		description: "负责查资料、核实说法、汇总要点，也帮忙梳理问题和查漏补缺。",
		avatar: "pet/clover",
		color: "#0ea5e9",
		model: "agnes/agnes-3.0-flash:auto",
		pinned: true,
		main: true,
		activity: null,
	},
	{
		id: "bot",
		name: "Bot",
		avatar: "aora/pig",
		color: "#22c55e",
		hidden: true,
		activity: null,
	},
	{
		id: "photo",
		name: "摄影师",
		avatar: "photo",
		color: "#f43f5e",
		activity: null,
	},
	{
		id: "nophoto",
		name: "待选照片",
		avatar: "photo",
		color: "#a16207",
		activity: null,
	},
];
const sections = [{ id: "ungrouped-x", name: "未分组", botIds: [] }];

function stubRpc() {
	return {
		request: async (method: string, params?: { id?: string }) => {
			if (method === "bot.list") return bots;
			if (method === "bot.sections") return sections;
			if (method === "bot.get") return bots[0];
			if (method === "bot.persona") return { identity: "", soul: "", user: "" };
			if (method === "bot.avatarRead") return { dataUrl: params?.id === "photo" ? PHOTO : null };
			if (method === "bot.avatarLibraryList") return { entries: [], total: 0 };
			if (method === "cron.list") return [];
			return {};
		},
		addEventListener: () => () => undefined,
	} as never;
}

function faceInfo(root: ParentNode, selector: string): Record<string, unknown> {
	const host = root.querySelector<HTMLElement>(selector);
	const avatar = host?.querySelector<HTMLElement>(".gui-agent-avatar") ?? null;
	if (!avatar) return { missing: true };
	const shell = avatar.querySelector<SVGPathElement | SVGCircleElement>(".gui-pet-svg__shell");
	const fill = shell ? getComputedStyle(shell).fill : "";
	const match = /url\(["']?#([^"')]+)["']?\)/.exec(fill);
	const gradientId = match?.[1] ?? null;
	const owns = gradientId !== null && avatar.querySelector(`[id="${CSS.escape(gradientId)}"]`) !== null;
	return {
		hasAvatar: true,
		kind: avatar.querySelector(".gui-avatar-pet") ? "pet" : avatar.querySelector("img") ? "photo" : "other",
		shellFill: fill,
		gradientId,
		ownsGradient: owns,
		isPhotoImg: avatar.querySelector(".gui-agent-avatar-photo") !== null,
		isFallbackLetter: avatar.querySelector(".gui-agent-avatar-photo-fallback")?.textContent?.trim() ?? null,
	};
}

function measureAvatars(body: ParentNode) {
	const ids = [...body.querySelectorAll<HTMLElement>("[id]")].map(node => node.id);
	const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
	const rowCopy = faceInfo(body, "[data-bot-team-row='copy'] .gui-bot-team-face");
	const chipCopy = faceInfo(body, "[data-bot-team-chip='copy'] .gui-bot-team-chip-face");
	const rowBot = faceInfo(body, "[data-bot-team-row='bot'] .gui-bot-team-face");
	const rowPhoto = faceInfo(body, "[data-bot-team-row='photo'] .gui-bot-team-face");
	const rowNoPhoto = faceInfo(body, "[data-bot-team-row='nophoto'] .gui-bot-team-face");
	return {
		duplicateIdCount: duplicates.length,
		duplicateIds: [...new Set(duplicates)].slice(0, 8),
		staticShellIds: body.querySelectorAll('[id="gui-pet-grad-shell"]').length,
		rowCopy,
		chipCopy,
		rowBot,
		rowPhoto,
		rowNoPhoto,
		rowCount: body.querySelectorAll("[data-bot-team-row]").length,
		rowCopyHasAvatar: rowCopy.hasAvatar === true,
		rowCopyKind: rowCopy.kind ?? null,
		rowCopyOwnsGradient: rowCopy.ownsGradient === true,
		chipCopyOwnsGradient: chipCopy.ownsGradient === true,
		rowBotHasAvatar: rowBot.hasAvatar === true,
		rowBotKind: rowBot.kind ?? null,
		rowBotOwnsGradient: rowBot.ownsGradient === true,
		rowPhotoIsPhotoImg: rowPhoto.isPhotoImg === true,
		rowNoPhotoFallback: rowNoPhoto.isFallbackLetter ?? null,
	};
}

export default {
	"w526-bot-avatar": {
		capture: ".gui-settings-view",
		async render(root) {
			await mount(
				<div className="gui-settings-view">
					{/* Another pet-family face earlier in the document: before the
					 * unique-ID fix its gradient stole every later pet avatar's shell. */}
					<div className="w526-leading-faces" style={{ display: "flex", gap: 12, padding: 12 }}>
						<AgentAvatar preset="pet" size={32} state="listening" seed="lead-red" tint="#ef4444" />
						<AgentAvatar preset="pet" size={32} state="listening" seed="lead-green" tint="#22c55e" />
					</div>
					<div className="gui-settings-main">
						<div className="gui-settings-surface">
							<div className="gui-settings-content">
								<BotSettingsPage rpc={stubRpc()} onOpenSession={() => undefined} />
							</div>
						</div>
					</div>
				</div>,
				root,
			);
			await sleep(700);
		},
		measure(body) {
			return measureAvatars(body);
		},
		expect: {
			duplicateIdCount: 0,
			staticShellIds: 0,
			rowCount: 4,
			rowCopyHasAvatar: true,
			rowCopyKind: "pet",
			rowCopyOwnsGradient: true,
			chipCopyOwnsGradient: true,
			rowBotHasAvatar: true,
			rowPhotoIsPhotoImg: true,
			rowNoPhotoFallback: "N",
		},
	},
} satisfies Record<string, GuiScenario>;
