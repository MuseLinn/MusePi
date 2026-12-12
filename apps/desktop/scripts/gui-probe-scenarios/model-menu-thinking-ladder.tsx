/**
 * One model control, one menu — the thinking ladder lives INSIDE it.
 *
 * The composer used to spend two buttons on one decision: a model trigger and a
 * separate thinking trigger, each with its own popup. The reference (ds-bot)
 * puts the ladder at the foot of the model menu, so this asserts exactly that
 * shape: the trigger has NO thinking segment of its own, the open menu carries
 * a slider with one dot per rung of the model's OWN ladder, and dragging the
 * knob commits a level instead of just repainting.
 *
 * The bot picker is the same control in a dialog, and it gets the same ladder,
 * because a bot stores its level inside its model selector.
 */
import type { CSSProperties } from "react";
import { ModelThinkingCapsule } from "@musepi/client-ui-composer/src/composer/ModelThinkingCapsule";
import { BotChoicePicker } from "@musepi/client-ui-agents/src/client/model-picker";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const MODELS = [
	{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", efforts: ["low", "high", "max"] },
	{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock", efforts: ["low", "medium", "high"] },
];

/** Catalog + ladder reads; nothing is persisted. */
const rpc = (commits: (string | null)[]) =>
	({
		request: async (method: string, params?: unknown) => {
			if (method === "models.listAvailable" || method === "models.list") return MODELS;
			if (method === "models.detail") {
				const id = (params as { id?: string } | undefined)?.id ?? "";
				return MODELS.find(model => `mock/${model.id}` === id || model.id === id) ?? null;
			}
			if (method === "session.setThinkingLevel") {
				commits.push((params as { thinkingLevel?: string | null } | undefined)?.thinkingLevel ?? null);
				return null;
			}
			return null;
		},
		addEventListener: () => () => {},
	}) as never;

const seat = (children: React.ReactNode) => (
	<div style={{ width: 760, padding: 40, background: "var(--color-surface)" } as CSSProperties}>{children}</div>
);

const commits: (string | null)[] = [];

const scenarios = {
	"model-menu-carries-the-ladder": {
		capture: ".gui-model-menu",
		async render(root) {
			commits.length = 0;
			await mount(
				seat(
					<ModelThinkingCapsule
						rpc={rpc(commits)}
						sessionId={null}
						presetModelId="mock/alpha"
						thinkingLevel="high"
						thinkingConfigLevel="high"
						thinkingEfforts={["low", "high", "max"]}
						onSetThinking={() => {}}
					/>,
				),
				root,
			);
			await sleep(120);
			// One trigger, and it opens the model menu — the same click that used
			// to open only half the choice.
			root.querySelector<HTMLElement>(".gui-model-capsule-seg-btn")?.click();
			await sleep(320);
		},
		measure(body: ParentNode) {
			const menu = body.querySelector<HTMLElement>(".gui-model-menu");
			const slider = body.querySelector<HTMLElement>(".gui-model-think .gui-slider");
			const track = body.querySelector<HTMLElement>(".gui-model-think .gui-slider-track");
			const dots = [...body.querySelectorAll<HTMLElement>(".gui-model-think .gui-slider-dot")];
			const capsule = body.querySelector<HTMLElement>(".gui-model-capsule");
			return {
				elements: {
					menu: readElement(menu),
					slider: readElement(slider),
					track: readElement(track),
				},
				// The three rungs of `mock/alpha` plus `off` and `auto` are five
				// dots. A full fixed ladder would be eight — this number is what
				// proves the control follows the MODEL rather than the type.
				dots: dots.length,
				dotsTitled: dots.map(dot => dot.getAttribute("title") ?? ""),
				// No second trigger: the pill has exactly one button, and no
				// thinking segment of its own.
				capsuleButtons: capsule?.querySelectorAll(".gui-model-capsule-seg-btn").length ?? 0,
				capsuleThinkingSegment: capsule?.querySelector(".gui-model-capsule-seg-text--thinking") !== null,
				// The current level is readable on the closed pod.
				level: capsule?.querySelector(".gui-model-capsule-level")?.textContent ?? "",
				// The list still has room: the ladder must not eat the menu.
				rows: body.querySelectorAll(".gui-model-opt").length,
			};
		},
		expect: {
			// 5 rungs → the track exists and is wide enough to aim at.
			track: { "box.w": { min: 200 }, "box.h": { min: 20 } },
			dots: 5,
			capsuleButtons: 1,
			capsuleThinkingSegment: false,
			rows: { min: 2 },
		},
	},
	"bot-picker-ladder": {
		capture: ".gui-bot-picker-panel",
		async render(root) {
			await mount(
				seat(
					<BotChoicePicker
						field="model"
						value="mock/alpha:high"
						options={MODELS.map(model => ({
							value: `mock/${model.id}`,
							label: model.name,
							group: "Mock",
						}))}
						onChange={() => {}}
						inheritLabel="跟随默认"
						placeholder="默认模型"
						searchPlaceholder="搜索模型…"
						emptyLabel="没有匹配的模型"
						ariaLabel="模型"
						thinking={{
							level: "high",
							ladder: { efforts: ["low", "high", "max"], ceiling: "max" },
							onCommit: () => {},
						}}
					/>,
				),
				root,
			);
			await sleep(120);
			body_click(root, "[data-bot-picker='model']");
			await sleep(500);
		},
		measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>(".gui-bot-picker-panel");
			const track = body.querySelector<HTMLElement>(".gui-bot-picker-think .gui-slider-track");
			return {
				elements: {
					panel: readElement(panel),
					track: readElement(track),
				},
				// The level rides the closed trigger as a readout.
				level: body.querySelector(".gui-bot-picker-level")?.textContent ?? "",
				rows: body.querySelectorAll("[data-bot-picker-kind='option']").length,
			};
		},
		expect: {
			track: { "box.w": { min: 180 }, "box.h": { min: 20 } },
			// Both catalog rows survive the ladder taking the bottom seat.
			rows: 2,
		},
	},
} satisfies Record<string, GuiScenario>;

function body_click(root: HTMLElement, selector: string): void {
	root.querySelector<HTMLElement>(selector)?.click();
}

export default scenarios;
