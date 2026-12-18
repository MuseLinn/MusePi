import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { EngineSwitchDialog, useEngineSwitchDialog } from "@musepi/client-ui-agents/src/client/EngineSwitchDialog";
import type { EngineSwitchSummary } from "@musepi/client-ui-agents/src/client/model-picker";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const mounted = new Set<Root>();

async function flush(frames = 4): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(node: ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(node));
	await flush();
	return host;
}

function localSummary(overrides: Partial<EngineSwitchSummary> = {}): EngineSwitchSummary {
	return {
		target: {
			engine: "OpenCode",
			model: "magpie/group/deepseek-v4.1-flash-1214",
			defaultModel: false,
			local: true,
			effort: "turbo",
		},
		kept: ["已有会话继续使用旧引擎。", "记忆与人格笔记不变。"],
		changes: ["房间在下一段切到新引擎。"],
		warnings: [
			{ kind: "localMcp", text: "本地引擎够不到共享 MCP 与技能。" },
			{ kind: "signIn", text: "该 CLI 报告未登录。" },
			{ kind: "privateSide", text: "private 隐私不覆盖本地 CLI 自有工具。" },
		],
		...overrides,
	};
}

describe("EngineSwitchDialog (W530)", () => {
	test("renders a structured dialog: labelled title/description, target block, kept/changes groups and warning rows", async () => {
		let cancelled = 0;
		let confirmed = 0;
		await mount(
			<EngineSwitchDialog
				open
				botName="Hagen"
				summary={localSummary()}
				onCancel={() => {
					cancelled += 1;
				}}
				onConfirm={() => {
					confirmed += 1;
				}}
			/>,
		);
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		expect(dialog !== null).toBe(true);
		expect(dialog?.getAttribute("aria-modal")).toBe("true");
		expect(dialog?.classList.contains("gui-dialog--engine-switch")).toBe(true);
		const titleId = dialog?.getAttribute("aria-labelledby") ?? "";
		const describedBy = dialog?.getAttribute("aria-describedby") ?? "";
		const title = document.getElementById(titleId);
		expect(title?.textContent).toBe(t("agents.botEngineConfirmTitle", { name: "Hagen" }));
		expect(document.getElementById(describedBy)?.textContent).toBe(t("agents.botEngineConfirmLede"));
		expect(dialog?.getAttribute("aria-label")).toBeNull();

		const root = document.querySelector<HTMLElement>("[data-engine-switch]")!;
		expect(root.querySelector("[data-engine-switch-engine]")?.textContent).toBe("OpenCode");
		expect(root.querySelector("[data-engine-switch-model]")?.textContent).toBe(
			"magpie/group/deepseek-v4.1-flash-1214",
		);
		expect(root.querySelector("[data-engine-switch-model]")?.getAttribute("data-default") === null).toBe(true);
		expect(root.querySelector("[data-engine-switch-effort]")?.textContent).toBe("turbo");
		expect(root.querySelectorAll("[data-engine-switch-kept] li").length).toBe(2);
		expect(root.querySelector("[data-engine-switch-changes]")?.textContent).toContain("房间在下一段切到新引擎。");
		const warnings = [...root.querySelectorAll<HTMLElement>("[data-engine-switch-warning]")];
		expect(warnings.map(item => item.getAttribute("data-engine-switch-warning"))).toEqual([
			"localMcp",
			"signIn",
			"privateSide",
		]);
		expect(root.querySelector(".gui-engine-switch-warnings")?.getAttribute("aria-label")).toBe(
			t("agents.botEngineConfirmCare"),
		);
		expect(root.querySelectorAll(".gui-btn-primary").length).toBe(1);

		const cancel = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		)!;
		const confirm = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === t("agents.botEngineConfirmOk"),
		)!;
		await act(async () => cancel.click());
		expect(cancelled).toBe(1);
		expect(confirmed).toBe(0);
		await act(async () => confirm.click());
		expect(confirmed).toBe(1);
	});

	test("built-in target without warnings omits the warning callout and marks the engine default model", async () => {
		await mount(
			<EngineSwitchDialog
				open
				botName="Hagen"
				summary={{
					target: { engine: "内置引擎", model: "引擎默认", defaultModel: true, local: false },
					kept: ["已有会话继续使用旧引擎。"],
					changes: ["房间在下一段切到新引擎。"],
					warnings: [],
				}}
				onCancel={() => {}}
				onConfirm={() => {}}
			/>,
		);
		const root = document.querySelector<HTMLElement>("[data-engine-switch]")!;
		expect(root.querySelector("[data-engine-switch-engine]")?.textContent).toBe("内置引擎");
		const model = root.querySelector("[data-engine-switch-model]");
		expect(model?.textContent).toBe("引擎默认");
		expect(model?.getAttribute("data-default")).toBe("true");
		expect(root.querySelector("[data-engine-switch-effort]") === null).toBe(true);
		expect(root.querySelector("[data-engine-switch-warnings]") === null).toBe(true);
		expect(root.querySelectorAll("[data-engine-switch-kept] li").length).toBe(1);
	});

	test("Escape cancels the top dialog while open", async () => {
		let cancelled = 0;
		await mount(
			<EngineSwitchDialog
				open
				botName="Hagen"
				summary={localSummary()}
				onCancel={() => {
					cancelled += 1;
				}}
				onConfirm={() => {}}
			/>,
		);
		const confirm = document.querySelector<HTMLButtonElement>("[data-engine-switch-confirm]")!;
		confirm.focus();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(cancelled).toBe(1);
	});

	test("closed dialog renders nothing", async () => {
		await mount(
			<EngineSwitchDialog
				open={false}
				botName="Hagen"
				summary={localSummary()}
				onCancel={() => {}}
				onConfirm={() => {}}
			/>,
		);
		expect(document.querySelector('[role="dialog"]') === null).toBe(true);
	});
});

function HookHarness({ log }: { log: Array<{ ok: boolean; duplicate: boolean }> }): ReactNode {
	const engineSwitch = useEngineSwitchDialog();
	return (
		<div>
			<button
				type="button"
				data-open-switch=""
				onClick={() => {
					void engineSwitch
						.requestEngineSwitch("Hagen", localSummary())
						.then(ok => log.push({ ok, duplicate: false }));
				}}
			>
				open
			</button>
			<button
				type="button"
				data-open-duplicate=""
				onClick={() => {
					void engineSwitch
						.requestEngineSwitch("Hagen", localSummary())
						.then(ok => log.push({ ok, duplicate: true }));
				}}
			>
				dup
			</button>
			{engineSwitch.dialog}
		</div>
	);
}

describe("useEngineSwitchDialog (W530)", () => {
	test("resolves true on confirm, false on cancel, and ignores a duplicate request while open", async () => {
		const log: Array<{ ok: boolean; duplicate: boolean }> = [];
		await mount(<HookHarness log={log} />);
		await act(async () => document.querySelector<HTMLButtonElement>("[data-open-switch]")!.click());
		await flush();
		expect(document.querySelector("[data-engine-switch]") !== null).toBe(true);
		// Second request while the dialog is open: resolved false, one dialog only.
		await act(async () => document.querySelector<HTMLButtonElement>("[data-open-duplicate]")!.click());
		await flush();
		expect(document.querySelectorAll("[data-engine-switch]").length).toBe(1);
		expect(log).toEqual([{ ok: false, duplicate: true }]);

		const cancel = [...document.querySelectorAll<HTMLButtonElement>("[data-engine-switch] button")].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		)!;
		await act(async () => cancel.click());
		await act(async () => {
			await Bun.sleep(260);
		});
		await flush();
		expect(log).toEqual([
			{ ok: false, duplicate: true },
			{ ok: false, duplicate: false },
		]);
		expect(document.querySelector("[data-engine-switch]") === null).toBe(true);

		await act(async () => document.querySelector<HTMLButtonElement>("[data-open-switch]")!.click());
		await flush();
		await act(async () => document.querySelector<HTMLButtonElement>("[data-engine-switch-confirm]")!.click());
		await act(async () => {
			await Bun.sleep(260);
		});
		await flush();
		expect(log.at(-1)).toEqual({ ok: true, duplicate: false });
	});
});
