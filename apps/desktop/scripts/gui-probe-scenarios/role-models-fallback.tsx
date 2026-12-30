/**
 * Settings → 模型与供应商 → 角色模型: fallback-chain interactions.
 *
 * Three contracts pinned here:
 *  1. Feathering: both scrollers (provider rail + role-cards body) carry
 *     gui-fade-scroll and actually mask their clipped edges once scrolled.
 *  2. One-click model change: every fallback row's model cell IS the model
 *     selector — no first click to enter an edit mode, second to open it.
 *  3. Drag reorder: dragging the grip drags the whole row, an insertion
 *     line marks the gap under the cursor (upper/lower half of the hovered
 *     row), and dropping at the end gap moves the row to the chain's tail.
 */
import ModelSettingsPage from "../../src/plugins/ui-settings-models/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

type SetCall = { key: string; value: unknown };
let setCalls: SetCall[] = [];
let rowCount = 0;
let directSelectors = 0;
let oldModelButtons = 0;
let railFeather = false;
let bodyFeather = false;
let dropIndicatorShown = false;
let flipAnimating = false;
let cycleStripPinned = false;
let allModelsFirstBlocks = "";
let allModelsHasBrandIcon = false;
let reorderedChain = "";

const MODELS = [
	{ id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", provider: "agnes", contextWindow: 200_000, reasoning: true },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "sapiens", contextWindow: 128_000 },
];

// Rotated so the unregistered providers come FIRST in catalog order: if the
// all-models view renders catalog order verbatim, the registered-first
// assertion below cannot pass by accident.
const CATALOG = Array.from({ length: 24 }, (_, i) => ({
	provider: `p${i}`,
	name: `Provider ${i}`,
	available: i < 3,
	modelCount: 3,
	models: [
		{
			id: "m1",
			name: "M1",
			reasoning: true,
			text: true,
			vision: false,
			video: false,
			imageGen: false,
			videoGen: false,
		},
	],
})).sort(() => 0);
CATALOG.push(...CATALOG.splice(0, 3));

const rpc = {
	request: async (method: string, params?: { key?: string; value?: unknown }) => {
		switch (method) {
			case "settings.get":
				return {
					modelRoles: { default: "agnes/agnes-3.0-flash" },
					cycleOrder: ["default", "smol"],
					knownRoleIds: ["default", "smol"],
					resolvedRoleModels: {
						default: { id: "agnes-3.0-flash", name: "Agnes 3.0 Flash", efforts: ["low", "high"] },
						smol: { id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", efforts: ["low"] },
					},
					"retry.fallbackChains": {
						default: ["agnes-global/agnes-3.0-flash", "agnes/agnes-3.0-flash", "sapiens/deepseek-v4.1-flash"],
					},
					modelRoleStorage: "global",
					modelRoleSources: {},
					sideChannelModel: "",
				};
			case "settings.set":
				setCalls.push({ key: params?.key ?? "", value: params?.value });
				return { ok: true };
			case "settings.projectOverrides":
				return { overrides: [] };
			case "settings.schema":
				return { providers: [] };
			case "providers.list":
				return { oauth: [], api: [] };
			case "models.listCustom":
				return { providers: {} };
			case "models.list":
			case "models.listAvailable":
				return MODELS;
			case "models.catalog":
				return CATALOG;
			case "models.detail":
				return { efforts: ["low", "high"] };
			case "providers.credentials":
				return [];
			default:
				return null;
		}
	},
	addEventListener: () => () => {},
} as never;

function dragEvent(type: string, target: Element, init: { clientX: number; clientY: number }, dt: DataTransfer): void {
	const ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: init.clientX, clientY: init.clientY });
	Object.defineProperty(ev, "dataTransfer", { value: dt });
	target.dispatchEvent(ev);
}

export default {
	"role-models-fallback": {
		capture: "viewport",
		async render(root) {
			setCalls = [];
			rowCount = 0;
			directSelectors = 0;
			oldModelButtons = 0;
			railFeather = false;
			bodyFeather = false;
			dropIndicatorShown = false;
			flipAnimating = false;
			cycleStripPinned = false;
			allModelsFirstBlocks = "";
			allModelsHasBrandIcon = false;
			reorderedChain = "";
			await mount(
				<div className="gui-settings-content--fill" style={{ height: 420 }}>
					<ModelSettingsPage rpc={rpc} sessionId={null} />
				</div>,
				root,
			);
			await sleep(600);

			const rail = document.querySelector<HTMLElement>(".gui-model-side-rail");
			const body = document.querySelector<HTMLElement>(".gui-model-rail-body");
			if (rail) {
				rail.scrollTop = 80;
				rail.dispatchEvent(new Event("scroll"));
			}
			if (body) {
				body.scrollTop = 120;
				body.dispatchEvent(new Event("scroll"));
			}
			await sleep(250);
			railFeather =
				rail !== null && rail.dataset.bottomScroll === "true" && getComputedStyle(rail).maskImage !== "none";
			bodyFeather =
				body !== null && body.dataset.bottomScroll === "true" && getComputedStyle(body).maskImage !== "none";

			// Cycle strip pinned OUTSIDE the scroller (TUI parity: always
			// visible), with its bottom flush to the pane's bottom edge.
			const strip = document.querySelector<HTMLElement>(".gui-role-cycle-strip");
			const pane = document.querySelector<HTMLElement>(".gui-model-pane");
			cycleStripPinned =
				strip !== null &&
				pane !== null &&
				strip.closest(".gui-model-rail-body") === null &&
				strip.parentElement === pane &&
				strip.getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom + 1 &&
				strip.getBoundingClientRect().bottom >= pane.getBoundingClientRect().bottom - 24;

			const rows = [...document.querySelectorAll<HTMLElement>(".gui-role-fallback-row")];
			rowCount = rows.filter(r => !r.className.includes("--editing")).length;
			directSelectors = rows.filter(r => r.querySelector(".gui-model-btn") !== null).length;
			oldModelButtons = document.querySelectorAll(".gui-role-fallback-model").length;

			const grip = rows[0]?.querySelector<HTMLElement>(".gui-role-fallback-grip");
			const lastRow = rows[2];
			if (grip && lastRow) {
				const dt = new DataTransfer();
				const gRect = grip.getBoundingClientRect();
				dragEvent("dragstart", grip, { clientX: gRect.left + 4, clientY: gRect.top + 4 }, dt);
				await sleep(120);
				const lRect = lastRow.getBoundingClientRect();
				const dropInit = { clientX: lRect.left + 10, clientY: lRect.bottom - 2 };
				dragEvent("dragover", lastRow, dropInit, dt);
				await sleep(150);
				dropIndicatorShown = lastRow.className.includes("gui-role-fallback-row--drop-after");
				dragEvent("drop", lastRow, dropInit, dt);
				await sleep(60);
				// FLIP settle: moved rows carry a running transform animation.
				flipAnimating = [...document.querySelectorAll<HTMLElement>(".gui-role-fallback-row")].some(row =>
					row.getAnimations().some(a => {
						if (a.playState !== "running") return false;
						const effect = a.effect as KeyframeEffect | null;
						return (effect?.getKeyframes?.() ?? []).some(k => "transform" in k);
					}),
				);
				await sleep(300);
				const chainCall = [...setCalls].reverse().find(c => c.key === "retry.fallbackChains");
				const chain = (chainCall?.value as Record<string, string[]> | undefined)?.default ?? [];
				reorderedChain = chain.join("|");
			}

			// All-models view: registered providers first (TUI order), each
			// block headed by its brand icon.
			const allEntry = [...document.querySelectorAll<HTMLElement>(".gui-model-side-rail button")].find(b =>
				(b.textContent ?? "").includes("所有模型"),
			);
			allEntry?.click();
			await sleep(500);
			const blockNames = [...document.querySelectorAll<HTMLElement>(".gui-model-provider-name")].map(el =>
				(el.textContent ?? "").trim(),
			);
			allModelsFirstBlocks = blockNames.slice(0, 4).join("|");
			allModelsHasBrandIcon = document.querySelector(".gui-model-provider-block-head .gui-model-rail-logo") !== null;
		},
		measure() {
			return {
				rowCount,
				directSelectors,
				oldModelButtons,
				railFeather,
				bodyFeather,
				cycleStripPinned,
				dropIndicatorShown,
				flipAnimating,
				allModelsFirstBlocks,
				allModelsHasBrandIcon,
				reorderedChain,
			};
		},
		expect: {
			rowCount: 3,
			// Every row's model cell is the selector itself; the old
			// click-to-edit button is gone.
			directSelectors: 3,
			oldModelButtons: 0,
			// Both scrollers feather their clipped edges once scrolled.
			railFeather: true,
			bodyFeather: true,
			cycleStripPinned: true,
			// Insertion line marks the end gap under the cursor…
			dropIndicatorShown: true,
			// Rows snap into place (FLIP) instead of teleporting.
			flipAnimating: true,
			// Registered providers lead the all-models list despite catalog order.
			allModelsFirstBlocks: "Provider 0|Provider 1|Provider 2|Provider 10",
			allModelsHasBrandIcon: true,
			// …and dropping there moves row 1 to the tail.
			reorderedChain: "agnes/agnes-3.0-flash|sapiens/deepseek-v4.1-flash|agnes-global/agnes-3.0-flash",
		},
	},
} satisfies Record<string, GuiScenario>;
