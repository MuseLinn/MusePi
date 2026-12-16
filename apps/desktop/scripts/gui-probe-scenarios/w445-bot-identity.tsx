/**
 * W445: bot identity (face + tinted name) on the two places that used to show
 * only a generic glyph / session title:
 *
 *  - the live notification deck under the bell (ActionToastStack with the
 *    shell's `botSender` resolver), and
 *  - the desktop pet's bubbles window (CompanionBubbles driven through its
 *    electronAPI channel with bot-stamped session cards and an event bubble).
 *
 * Bob-less notes / workbench cards are kept as the controls: they must keep
 * the origin glyph / rely on their title with no sender row added.
 */
import { act } from "react";
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { dismissActionToast, getToasts, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import type { CompanionActivity } from "@musepi/client-core/src/lib/companion";
import { clearNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { CompanionBubbles } from "../../src/companion-bubbles";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const FACE_IDS = AVATAR_PRESETS.map(preset => preset.id);
const BOTS: Record<string, { name: string; avatar: string; color: string }> = {
	kimi: { name: "Kimi", avatar: "punk:notes", color: "#4f7cff" },
	nova: { name: "Nova", avatar: "orbs", color: "#d946ef" },
};

function toastBotSender(botId: string) {
	const ident = BOTS[botId];
	if (!ident) return undefined;
	const face = botFace({ id: botId, avatar: ident.avatar }, FACE_IDS);
	return {
		label: ident.name,
		color: ident.color,
		avatar: (
			<span className="gui-notification-avatar" aria-hidden="true">
				<AgentAvatar
					state="listening"
					size={20}
					preset={face.preset}
					seed={face.seed}
					style={face.style}
					tint={ident.color}
				/>
			</span>
		),
	};
}

function installBubbleBridge(): Array<(payload: CompanionActivity) => void> {
	const activity: Array<(payload: CompanionActivity) => void> = [];
	const noop = () => Promise.resolve();
	(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI = {
		onPetActivity(cb: (payload: CompanionActivity) => void) {
			activity.push(cb);
			return () => {};
		},
		onPetApprovalResolved() {
			return () => {};
		},
		onBubblesAdvance() {
			return () => {};
		},
		petReply: noop,
		petApprove: noop,
		petStopSession: noop,
		focusMainWindow: noop,
		petOpenSession: noop,
		petMarkRead: noop,
		setBubblesContentSize: noop,
		setBubblesVisible: noop,
		bubblesSetMode: noop,
		setBubblesHitbox: noop,
		requestPetState: noop,
	};
	return activity;
}

const scenarios = {
	"w445-notification-deck-bot-sender": {
		capture: ".gui-toast-deck",
		async render(root: HTMLElement) {
			for (const toast of getToasts()) dismissActionToast(toast.id);
			clearNotificationHistory();
			await mount(
				<div className="gui-toast-deck" style={{ position: "relative", width: 640, height: 520 }}>
					<ActionToastStack botSender={toastBotSender} />
				</div>,
				root,
			);
			act(() => {
				pushActionToast({
					kind: "info",
					title: "Compacting context",
					message: "Summarising the earlier turns…",
					ttlMs: 120_000,
				});
				pushActionToast({
					kind: "success",
					title: "整理完成",
					message: "已经按模块分组，缺的两条我补上了。",
					meta: { member: "kimi", memberLabel: "Kimi" },
					ttlMs: 120_000,
				});
				pushActionToast({
					kind: "warning",
					title: "需要确认",
					message: "发布前要确认版本号",
					meta: { member: "nova", memberLabel: "Nova" },
					ttlMs: 120_000,
				});
			});
			await sleep(300);
			// Hover expands the deck so every card (and its face) is on screen.
			const stack = root.querySelector<HTMLElement>(".gui-action-toasts");
			if (stack) {
				act(() => {
					stack.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
				});
			}
			await sleep(420);
		},
		measure(body: ParentNode) {
			const cards = [...body.querySelectorAll<HTMLElement>(".gui-action-toast")].map(card => {
				const label = card.querySelector<HTMLElement>(".gui-notification-sender-label");
				return {
					title: card.querySelector(".gui-notification-title")?.textContent ?? "",
					hasAvatar: card.querySelector(".gui-notification-avatar .gui-agent-avatar") !== null,
					senderName: label?.textContent ?? null,
					senderColor: label?.style.color ?? null,
					kindGlyph: card.querySelector(".gui-notification-kind") !== null,
				};
			});
			const botCards = cards.filter(card => card.senderName !== null);
			return {
				cardCount: cards.length,
				cards,
				botCardsWithAvatar: botCards.filter(card => card.hasAvatar).length,
				botCardsTinted: botCards.filter(card => Boolean(card.senderColor)).length,
				botCardsWithGlyph: botCards.filter(card => card.kindGlyph).length,
				plainCardKeepsGlyph: cards.some(card => card.senderName === null && card.kindGlyph),
			};
		},
		expect: {
			cardCount: 3,
			botCardsWithAvatar: 2,
			botCardsTinted: 2,
			botCardsWithGlyph: 0,
			plainCardKeepsGlyph: true,
		},
	},
	"w445-pet-bubbles-bot-sender": {
		capture: ".pet-bubbles",
		async render(root: HTMLElement) {
			const style = document.createElement("style");
			style.textContent = `
				.pet-bubbles { position: relative !important; bottom: auto !important; left: auto !important; transform: none !important; margin: 0 auto; }
				#root { padding-top: 24px; }
			`;
			document.head.appendChild(style);
			const listeners = installBubbleBridge();
			await mount(
				<div style={{ width: 400, padding: "12px 0" }}>
					<CompanionBubbles />
				</div>,
				root,
			);
			await sleep(80);
			act(() => {
				for (const listener of listeners) {
					listener({
						sessions: [
							{
								sessionId: "kimi-session",
								activityKey: "turn-1",
								title: "整理这周的发布说明",
								phase: "working",
								statusText: "正在使用 读取文件…",
								bot: { id: "kimi", name: "Kimi", avatar: "punk:notes", color: "#4f7cff" },
							},
							{
								sessionId: "workbench-1",
								activityKey: "turn-1",
								title: "主工作台会话",
								phase: "working",
								statusText: "正在工作…",
							},
						],
						bubble: {
							kind: "question",
							text: "批准运行命令 bash？",
							requestId: "req-1",
							sessionId: "nova-session",
							bot: { id: "nova", name: "Nova", avatar: "orbs", color: "#d946ef" },
						},
					});
				}
			});
			await sleep(160);
			const top = root.querySelector<HTMLElement>(".pet-bubbles--stacked > .pet-bubble");
			if (top) {
				act(() => {
					top.click();
				});
			}
			await sleep(520);
		},
		measure(body: ParentNode) {
			const expanded = body.querySelector(".pet-bubbles--expanded") !== null;
			const cards = [...body.querySelectorAll<HTMLElement>(".pet-bubble")].map(card => {
				const name = card.querySelector<HTMLElement>(".pet-bubble__sender-name");
				return {
					kind: card.classList.contains("pet-bubble--question") ? "question" : "session",
					title:
						card.querySelector(".pet-bubble__title")?.textContent ??
						card.querySelector(".pet-bubble__text")?.textContent?.slice(0, 24) ??
						"",
					hasFace: card.querySelector(".pet-bubble__sender-face .gui-agent-avatar") !== null,
					senderName: name?.textContent ?? null,
					senderColor: name?.style.color ?? null,
				};
			});
			const sent = cards.filter(card => card.senderName !== null);
			return {
				expanded,
				cardCount: cards.length,
				cards,
				cardsWithSender: sent.length,
				sendersWithFace: sent.filter(card => card.hasFace).length,
				sendersTinted: sent.filter(card => Boolean(card.senderColor)).length,
				plainCardHasSender: cards.some(
					card => card.title.includes("主工作台会话") && card.senderName !== null,
				),
			};
		},
		expect: {
			expanded: true,
			cardCount: 3,
			cardsWithSender: 2,
			sendersWithFace: 2,
			sendersTinted: 2,
			plainCardHasSender: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
