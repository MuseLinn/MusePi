/**
 * Full emoji reaction panel (#W373): the lazily-loaded emoji-mart picker
 * inside the transcript floating shell — search filters the grid, category
 * nav scrolls, and picking hands the native string back. Plus the
 * transcript quick row: six quick picks inline + the + opener.
 */
import type { CSSProperties } from "react";
import { ReactionEmojiPanel } from "@musepi/client-core/src/components/transcript/ReactionEmojiPanel";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { SessionEntry } from "@musepi/pi-wire";
import { countAll, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

const entries = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "整理这周的发布说明" },
	},
	{
		type: "message",
		id: "assistant-1",
		parentId: "user-1",
		timestamp: "2026-01-01T00:00:01.000Z",
		message: {
			role: "assistant",
			timestamp: 2,
			content: [{ type: "text", text: "已经按模块分组，缺的两条我补上了。" }],
		},
	},
] as unknown as SessionEntry[];

const rpc = {
	request: async (method: string) => {
		if (method.startsWith("models.list")) return [];
		if (method === "session.list") return [{ id: "session-1", agentRole: { id: "bot", name: "Kimi", ownerId: "kimi" } }];
		if (method === "bot.get") return { id: "kimi", name: "Kimi" };
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/bots/kimi");

export default {
	"reaction-panel-full": {
		capture: "viewport",
		async render(root) {
			const picked: string[] = [];
			(window as unknown as { __picked373?: string[] }).__picked373 = picked;
			await mount(
				<div style={{ width: 420, padding: 16, background: "var(--color-background)" } as CSSProperties}>
					<ReactionEmojiPanel
						onPick={native => {
							picked.push(native);
						}}
					/>
				</div>,
				root,
			);
			// The picker element mounts after the lazy imports land.
			for (let attempt = 0; attempt < 60; attempt++) {
				await sleep(100);
				if (root.querySelector("em-emoji-picker")) break;
			}
			await sleep(400);
			// Search inside the shadow DOM (real keystrokes via execCommand —
			// a bare value set is overwritten by the picker's own state), then
			// pick the first result: the host must hand the native string back.
			const picker = root.querySelector("em-emoji-picker");
			const search = picker?.shadowRoot?.querySelector<HTMLInputElement>("input");
			if (search) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(search, "cat");
				search.dispatchEvent(
					new InputEvent("input", { bubbles: true, composed: true, data: "cat", inputType: "insertText" }),
				);
				await sleep(600);
				const buttons = [...(picker?.shadowRoot?.querySelectorAll<HTMLElement>("button") ?? [])];
				const first = buttons.find(button => (button.textContent ?? "").trim() !== "");
				first?.click();
				await sleep(300);
			}
			return undefined;
		},
		async measure(body) {
			const picker = body.querySelector("em-emoji-picker");
			const search = picker?.shadowRoot?.querySelector<HTMLInputElement>("input");
			const picked = (window as unknown as { __picked373?: string[] }).__picked373 ?? [];
			return {
				picker: picker ? 1 : 0,
				pickerThemeAttr: picker?.shadowRoot?.querySelector("[data-theme]")?.getAttribute("data-theme") ?? "",
				searchInShadow: search ? 1 : 0,
				searchValue: search?.value ?? "",
				pickedCount: picked.length,
				pickedFirst: picked[0] ?? "",
			};
		},
		expect: {
			picker: 1,
			searchInShadow: 1,
			searchValue: "cat",
			pickedCount: 1,
		},
	},
	"reaction-quick-row": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties}>
					<ChatView
						store={store}
						rpc={rpc}
						onSend={() => {}}
						onStop={() => {}}
						onDecideApproval={() => {}}
						busy={false}
						project="C:/bots/kimi"
						onProject={() => {}}
						onSubmitNewSession={() => {}}
						rightPanelOpen={false}
						terminalOpen={false}
						focusMode={false}
						onToggleFocus={() => {}}
						sessionInfoOpen={false}
						onToggleSessionInfo={() => {}}
					/>
				</div>,
				root,
			);
			await sleep(500);
			// Hover reveals the row actions in the real shell; dispatch the
			// opener directly (presence is what this scenario pins).
			document.querySelector<HTMLElement>("[data-bot-reaction-more]")?.click();
			await sleep(600);
			return undefined;
		},
		async measure(body) {
			return {
				quickSix: countAll(body, "[data-bot-reaction-emoji]"),
				moreBtn: countAll(body, "[data-bot-reaction-more]"),
				panel: countAll(body, "[data-bot-emoji-panel]"),
			};
		},
		expect: {
			// Both bot-chat rows (user + assistant) carry the bar.
			quickSix: { min: 6 },
			moreBtn: { min: 1 },
			panel: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
