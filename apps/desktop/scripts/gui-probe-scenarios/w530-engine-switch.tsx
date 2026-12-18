/**
 * W530 — engine-switch confirmation dialog (real DialogFrame + real styles).
 *
 * Scenarios cover: local model with effort and signed-in (2 warnings), local
 * CLI default on a signed-out CLI (3 warnings), built-in model, built-in
 * default, and a long bot name + slashy model id (wrapping at narrow width).
 */
import { EngineSwitchDialog } from "@musepi/client-ui-agents/src/client/EngineSwitchDialog";
import {
	engineSwitchLocaleLabels,
	engineSwitchSummary,
	type LocalEngineRowView,
} from "@musepi/client-ui-agents/src/client/model-picker";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, readElement, sleep } from "../gui-probe-helpers";

const opencodeRow: LocalEngineRowView = {
	id: "opencode",
	name: "OpenCode",
	kind: "acp",
	detected: true,
	loginState: true,
	drivable: true,
	models: [{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "magpie / DeepSeek V4.1 Flash" }],
};
const codexSignedOut: LocalEngineRowView = {
	id: "codex",
	name: "Codex",
	kind: "codex",
	detected: true,
	loginState: false,
	drivable: true,
	models: ["gpt-5-codex"],
};

function summaryFor(
	kind: "local-model" | "local-default" | "builtin-model" | "builtin-default" | "long",
) {
	const labels = engineSwitchLocaleLabels();
	switch (kind) {
		case "local-model":
			return engineSwitchSummary(
				labels,
				[opencodeRow, codexSignedOut],
				"local:opencode/magpie/group/deepseek-v4.1-flash-1214",
				undefined,
				"high",
			);
		case "local-default":
			return engineSwitchSummary(labels, [opencodeRow, codexSignedOut], "local:codex");
		case "builtin-model":
			return engineSwitchSummary(labels, [opencodeRow], "", "mock/alpha:high");
		case "builtin-default":
			return engineSwitchSummary(labels, [opencodeRow], "");
		case "long":
			return engineSwitchSummary(
				labels,
				[{ ...opencodeRow, name: "OpenCode Enterprise Routing" }],
				"local:opencode/magpie/group/deepseek-v4.1-flash-1214-super-long-routing-group-model-name",
				undefined,
				"xhigh",
			);
	}
}

function scenario(kind: Parameters<typeof summaryFor>[0], botName = "Hagen") {
	const summary = summaryFor(kind);
	return {
		async render(root: HTMLElement) {
			await mount(
				<EngineSwitchDialog
					open
					botName={botName}
					summary={summary}
					onCancel={() => {}}
					onConfirm={() => {}}
				/>,
				root,
			);
			await sleep(360);
		},
		measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-dialog--engine-switch");
			const content = body.querySelector<HTMLElement>(".gui-engine-switch");
			const target = body.querySelector<HTMLElement>("[data-engine-switch-target]");
			const warnings = [...body.querySelectorAll<HTMLElement>("[data-engine-switch-warning]")];
			const titleId = dialog?.getAttribute("aria-labelledby") ?? "";
			const descId = dialog?.getAttribute("aria-describedby") ?? "";
			const overflowPx = dialog
				? Math.max(
						dialog.scrollWidth - dialog.clientWidth,
						dialog.scrollHeight - dialog.clientHeight,
						content ? content.scrollWidth - content.clientWidth : 0,
						target ? target.scrollWidth - target.clientWidth : 0,
						...warnings.map(node => node.scrollWidth - node.clientWidth),
					)
				: 0;
			return {
				elements: measure(body, {
					dialog: ".gui-dialog--engine-switch",
					target: "[data-engine-switch-target]",
					engine: "[data-engine-switch-engine]",
					model: "[data-engine-switch-model]",
					warnings: "[data-engine-switch-warnings]",
					actions: ".gui-engine-switch-actions",
					primary: ".gui-btn-primary",
				}),
				role: dialog?.getAttribute("role") ?? null,
				ariaModal: dialog?.getAttribute("aria-modal") ?? null,
				titleText: document.getElementById(titleId)?.textContent ?? null,
				titleLinked: titleId !== "" && document.getElementById(titleId) !== null,
				descText: document.getElementById(descId)?.textContent ?? null,
				descLinked: descId !== "" && document.getElementById(descId) !== null,
				engineText: body.querySelector("[data-engine-switch-engine]")?.textContent?.trim() ?? null,
				modelText: body.querySelector("[data-engine-switch-model]")?.textContent?.trim() ?? null,
				modelDefault: body.querySelector("[data-engine-switch-model]")?.getAttribute("data-default") ?? null,
				effortText: body.querySelector("[data-engine-switch-effort]")?.textContent?.trim() ?? null,
				keptCount: countAll(body, "[data-engine-switch-kept] li"),
				changesCount: countAll(body, "[data-engine-switch-changes] li"),
				warningKinds: warnings.map(node => node.getAttribute("data-engine-switch-warning") ?? ""),
				warningSectionPresent: body.querySelector("[data-engine-switch-warnings]") !== null,
				primaryButtons: countAll(body, ".gui-btn-primary"),
				cancelButtons: countAll(body, ".gui-engine-switch-actions .gui-btn:not(.gui-btn-primary)"),
				dialogBox: readElement(dialog),
				overflowPx,
				text: content?.textContent?.replace(/\s+/g, " ").trim().slice(0, 260) ?? "",
			};
		},
		expect: {
			role: "dialog",
			ariaModal: "true",
			titleLinked: true,
			descLinked: true,
			primaryButtons: 1,
			cancelButtons: 1,
			overflowPx: 0,
		},
	};
}

export default {
	"w530-engine-switch-local-model": {
		capture: ".gui-dialog--engine-switch",
		...scenario("local-model"),
		expect: {
			...scenario("local-model").expect,
			titleText: "切换 Hagen 的引擎？",
			engineText: "OpenCode",
			modelText: "magpie/group/deepseek-v4.1-flash-1214",
			modelDefault: null,
			effortText: "高",
			keptCount: 2,
			changesCount: 1,
			warningKinds: ["localMcp", "privateSide"],
			warningSectionPresent: true,
		},
	},
	"w530-engine-switch-local-signed-out-default": {
		capture: ".gui-dialog--engine-switch",
		...scenario("local-default"),
		expect: {
			...scenario("local-default").expect,
			engineText: "Codex",
			modelText: "该引擎的默认模型（CLI 默认）",
			modelDefault: "true",
			effortText: null,
			keptCount: 2,
			changesCount: 1,
			warningKinds: ["localMcp", "signIn", "privateSide"],
			warningSectionPresent: true,
		},
	},
	"w530-engine-switch-builtin-model": {
		capture: ".gui-dialog--engine-switch",
		...scenario("builtin-model"),
		expect: {
			...scenario("builtin-model").expect,
			engineText: "内置引擎",
			modelText: "mock/alpha:high",
			modelDefault: null,
			effortText: null,
			keptCount: 2,
			changesCount: 1,
			warningKinds: [],
			warningSectionPresent: false,
		},
	},
	"w530-engine-switch-builtin-default": {
		capture: ".gui-dialog--engine-switch",
		...scenario("builtin-default"),
		expect: {
			...scenario("builtin-default").expect,
			engineText: "内置引擎",
			modelText: "引擎默认",
			modelDefault: "true",
			effortText: null,
			warningKinds: [],
			warningSectionPresent: false,
		},
	},
	"w530-engine-switch-long": {
		capture: ".gui-dialog--engine-switch",
		...scenario("long", "Hagen·统筹·一个很长很长的 Bot 名字用来检查标题折行"),
		expect: {
			...scenario("long", "Hagen·统筹·一个很长很长的 Bot 名字用来检查标题折行").expect,
			engineText: "OpenCode Enterprise Routing",
			modelText: "magpie/group/deepseek-v4.1-flash-1214-super-long-routing-group-model-name",
			modelDefault: null,
			warningKinds: ["localMcp", "privateSide"],
			warningSectionPresent: true,
		},
	},
} satisfies Record<string, GuiScenario>;
