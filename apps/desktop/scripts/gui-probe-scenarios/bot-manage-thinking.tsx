/**
 * The bot manage pane's inline thinking ladder: a real BotManagePane whose
 * model carries a four-rung ladder (models.detail stubbed), showing the
 * two-line layout under the model picker — label left / rung (Max) right
 * on the first line, the slider full-width on the second. Dark and light.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";

const bot = {
	id: "hagen",
	name: "Hagen",
	avatar: "pet/heart",
	color: "#2563eb",
	model: "mock/alpha:max",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true as const,
};

async function request(method: string, params?: unknown): Promise<unknown> {
	if (method === "bot.get") return { ...bot };
	if (method === "bot.upsert") return { ...bot, ...(params as object) };
	if (method === "bot.persona") return { identity: "", soul: "", user: "" };
	if (method === "models.listAvailable")
		return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
	if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
	if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
	if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
	if (method === "memory.workspace") return { supported: true, files: [] };
	if (method === "notes.list") return [];
	if (method === "group.list") return [];
	return { ok: true };
}

const rpc = { request } as never;

function scene(dark: boolean): ReactNode {
	return (
		<div
			data-theme={dark ? "dark" : "light"}
			style={
				{
					width: 360,
					height: 640,
					background: "var(--color-background)",
					color: "var(--color-text)",
					padding: 12,
					overflow: "hidden",
					boxSizing: "border-box",
				} as CSSProperties
			}
		>
			<PromptProvider>
				<BotManagePane rpc={rpc} bot={bot} />
			</PromptProvider>
		</div>
	);
}

async function renderAndSettle(root: HTMLElement, dark: boolean): Promise<void> {
	await mount(scene(dark), root);
	for (let i = 0; i < 40; i++) {
		await sleep(100);
		if (root.querySelector("[data-bot-thinking]")) break;
	}
	document.documentElement.dataset.theme = dark ? "dark" : "light";
	await sleep(300);
}

function measureThinking() {
	const row = document.querySelector("[data-bot-thinking]");
	const label = row?.querySelector(".bm-thinking-label");
	const value = document.querySelector("[data-bot-thinking-value]");
	const sliderBlock = row?.querySelector(".gui-model-think");
	const trigger = document.querySelector(".bm-card .gui-bot-picker-trigger");
	const groove = document.querySelector(".bm-card .bm-thinking-row .gui-slider-groove");
	const card = document.querySelector(".bm-card");
	const rect = (el: Element | null | undefined) => (el instanceof HTMLElement ? el.getBoundingClientRect() : null);
	const rowBox = rect(row);
	const labelBox = rect(label);
	const valueBox = rect(value);
	const sliderBox = rect(sliderBlock);
	const triggerBox = rect(trigger);
	const cardBox = rect(card);
	const radiusOf = (el: Element | null | undefined) =>
		el instanceof HTMLElement ? Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 : -1;
	return {
		elements: {
			thinkingRow: readElement(row instanceof HTMLElement ? row : null),
			thinkingValue: readElement(value instanceof HTMLElement ? value : null),
			slider: readElement(document.querySelector("[data-bot-thinking] [role='slider']")),
			pickerTrigger: readElement(trigger instanceof HTMLElement ? trigger : null),
		},
		// Two-line geometry (the layout this scenario exists to pin): the
		// rung readout shares the label's line and ends flush with the row's
		// right edge, and the slider block sits below it full-width. Any
		// regression to the old single squeezed flex row breaks these.
		labelValueTopGap:
			labelBox && valueBox ? Math.round(Math.abs(labelBox.top - valueBox.top)) : -1,
		sliderBelowValueGap:
			valueBox && sliderBox ? Math.round(sliderBox.top - valueBox.bottom) : -1,
		valueRightGap: rowBox && valueBox ? Math.round(rowBox.right - valueBox.right) : -1,
		sliderWidthShare:
			rowBox && sliderBox && rowBox.width > 0 ? Math.round((sliderBox.width / rowBox.width) * 100) : 0,
		sliderRightGap: rowBox && sliderBox ? Math.round(rowBox.right - sliderBox.right) : -1,
		// Concentric set inside `.bm-card`: the picker card shares
		// outer(--radius-xl) − inset(--space-1) = 8px with the card corner,
		// and the label sits on the trigger's left edge (both inset by the
		// block's padding-inline, the same line `.bm-row` text uses). The
		// groove ends are pill caps (half the track height) — the radius
		// must reach half the drawn track, and the cap must sit clear of
		// the card's corner arc on both axes.
		triggerRadius: radiusOf(trigger),
		grooveRadius: radiusOf(groove),
		grooveH: groove instanceof HTMLElement ? Math.round(groove.getBoundingClientRect().height) : -1,
		grooveLeftGap:
			groove instanceof HTMLElement && cardBox
				? Math.round(groove.getBoundingClientRect().left - cardBox.left)
				: -1,
		grooveBottomGap:
			groove instanceof HTMLElement && cardBox
				? Math.round(cardBox.bottom - groove.getBoundingClientRect().bottom)
				: -1,
		labelTriggerLeftGap:
			labelBox && triggerBox ? Math.round(Math.abs(labelBox.left - triggerBox.left)) : -1,
		triggerCardTopGap:
			triggerBox && cardBox ? Math.round(triggerBox.top - cardBox.top) : -1,
	};
}

const thinkingExpect = {
	thinkingRow: { "box.h": { min: 20 } },
	labelValueTopGap: { max: 2 },
	sliderBelowValueGap: { min: 0 },
	valueRightGap: { min: 0, max: 2 },
	sliderWidthShare: { min: 98 },
	sliderRightGap: { min: 0, max: 2 },
	triggerRadius: { min: 7, max: 9 },
	// Pill cap: radius reaches (at least) half the drawn track height. The
	// groove wears var(--radius-full), whose computed value is the saturated
	// 9999px pill value (W391), so only the lower bound is meaningful.
	grooveRadius: { min: 10 },
	grooveH: { min: 20, max: 24 },
	grooveLeftGap: { min: 11, max: 14 },
	grooveBottomGap: { min: 5, max: 10 },
	labelTriggerLeftGap: { max: 1 },
	triggerCardTopGap: { min: 3, max: 7 },
};

export default {
	"bot manage thinking dark": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await renderAndSettle(root, true);
			return undefined;
		},
		measure: measureThinking,
		expect: thinkingExpect,
	},
	"bot manage thinking light": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await renderAndSettle(root, false);
			return undefined;
		},
		measure: measureThinking,
		expect: thinkingExpect,
	},
} satisfies Record<string, GuiScenario>;
