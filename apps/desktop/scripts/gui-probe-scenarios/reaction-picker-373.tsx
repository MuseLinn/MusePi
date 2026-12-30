import type { RpcClient } from "@musepi/client-core";
import { ReactionEmojiPanel } from "@musepi/client-core/src/components/transcript/ReactionEmojiPanel";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
/**
 * Full emoji reaction panel (#W373): the lazily-loaded emoji-mart picker
 * inside the transcript floating shell — search filters the grid, category
 * nav scrolls, and picking hands the native string back. Plus the
 * transcript quick row: six quick picks inline + the + opener.
 */
import type { CSSProperties } from "react";
import { countAll, type GuiScenario, mount, sleep } from "../gui-probe-helpers";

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
		if (method === "session.list")
			return [{ id: "session-1", agentRole: { id: "bot", name: "Kimi", ownerId: "kimi" } }];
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
			const panel = body.querySelector(".tr-bot-emoji-panel");
			const panelStyle = panel ? getComputedStyle(panel) : null;
			const pickerStyle = picker ? getComputedStyle(picker) : null;
			return {
				picker: picker ? 1 : 0,
				pickerThemeAttr: picker?.shadowRoot?.querySelector("[data-theme]")?.getAttribute("data-theme") ?? "",
				searchInShadow: search ? 1 : 0,
				searchValue: search?.value ?? "",
				pickedCount: picked.length,
				pickedFirst: picked[0] ?? "",
				rgbBackground: panelStyle?.getPropertyValue("--rgb-background").trim() ?? "",
				rgbBackgroundAlpha: panelStyle?.getPropertyValue("--rgb-background-alpha").trim() ?? "",
				rgbBackgroundTranslucent:
					Number(panelStyle?.getPropertyValue("--rgb-background-alpha")) > 0 &&
					Number(panelStyle?.getPropertyValue("--rgb-background-alpha")) < 1,
				rgbInputAlpha: panelStyle?.getPropertyValue("--rgb-input-alpha").trim() ?? "",
				rgbColor: panelStyle?.getPropertyValue("--rgb-color").trim() ?? "",
				pickerRadius: pickerStyle?.getPropertyValue("--border-radius").trim() ?? "",
				pickerShadow: pickerStyle?.getPropertyValue("--shadow").trim() ?? "",
				pickerBackground: pickerStyle?.backgroundColor ?? "",
				tabDuration: pickerStyle?.getPropertyValue("--duration").trim() ?? "",
				tabEasingIsSpringLiquid: (pickerStyle?.getPropertyValue("--easing") ?? "").includes("1.56"),
			};
		},
		expect: {
			picker: 1,
			searchInShadow: 1,
			searchValue: "cat",
			pickedCount: 1,
			// The picker must not paint its own opaque card inside the glass
			// shell: host variables carry the pane tint (regular rung), and
			// the element's own radius/shadow are off.
			rgbBackgroundTranslucent: true,
			pickerRadius: "0px",
			pickerShadow: "none",
			tabDuration: "340ms",
			tabEasingIsSpringLiquid: true,
		},
	},
	"reaction-quick-row": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div
					style={
						{ width: 900, height: 640, display: "flex", background: "var(--color-background)" } as CSSProperties
					}
				>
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
			const popup = body.querySelector(".gui-menu-popup");
			const popupStyle = popup ? getComputedStyle(popup) : null;
			const quoteButtons = [...body.querySelectorAll<HTMLButtonElement>("button")].filter(
				button =>
					(button.getAttribute("title") ?? "").includes("引用") ||
					(button.getAttribute("title") ?? "").toLowerCase().includes("quote"),
			);
			const quotePaths = quoteButtons
				.map(button => button.querySelector("svg path")?.getAttribute("d") ?? "")
				.filter(Boolean);
			return {
				quickSix: countAll(body, "[data-bot-reaction-emoji]"),
				moreBtn: countAll(body, "[data-bot-reaction-more]"),
				panel: countAll(body, "[data-bot-emoji-panel]"),
				popupClasses: popup?.className ?? "",
				popupHasGlass: popup?.classList.contains("gui-liquid-glass") ?? false,
				popupBackground: popupStyle?.backgroundColor ?? "",
				quoteBtnCount: quoteButtons.length,
				quotePathHasSquareQuote: quotePaths.some(d => d.startsWith("M14 14a2 2 0 0 0 2-2V8h-2")),
				quotePathSample: quotePaths[0]?.slice(0, 60) ?? "",
			};
		},
		expect: {
			// Both bot-chat rows (user + assistant) carry the bar.
			quickSix: { min: 6 },
			moreBtn: { min: 1 },
			panel: 1,
			// The full panel rides the shared liquid-glass shell (regular rung).
			popupHasGlass: true,
			// Quote action carries the speech-bubble-with-quote glyph, not the
			// plain square-bubble outline.
			quoteBtnCount: { min: 1 },
			quotePathHasSquareQuote: true,
		},
	},
} satisfies Record<string, GuiScenario>;
