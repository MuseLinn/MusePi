import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ModelPickerRow } from "../src/plugins/ui-settings-subagent/ModelPickerRow";

/**
 * 共用模型选择行的三条纪律。
 *
 * 这些不是样式断言，是行为断言——每一条都对应一个会让用户「以为已经保存了」
 * 的失败模式，而那种失败在界面上看起来完全正常。
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

type Call = { method: string; params?: unknown };

function fakeRpc(options: {
	stored: Record<string, string>;
	available?: Array<{ id: string; provider?: string }>;
	roles?: string[];
	failSet?: boolean;
}): { rpc: unknown; calls: Call[] } {
	const calls: Call[] = [];
	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "settings.get") {
				return { ...options.stored, knownRoleIds: options.roles ?? ["smol", "tiny"] };
			}
			if (method === "models.listAvailable") return options.available ?? [];
			if (method === "settings.schema") {
				return {
					tasks: [
						{
							key: "session.summary.model",
							type: "string",
							ui: { label: "settings.summaryModel", description: "settings.summaryModelDescription" },
						},
					],
				};
			}
			if (method === "settings.set" && options.failSet) throw new Error("write refused");
			return {};
		},
	};
	return { rpc, calls };
}

/** GuiSelect 是自绘按钮 + 浮层列表，不是原生 select：读当前值要点开触发器。 */
/**
 * GuiSelect 有**两种形态**：两个选项时是分段开关（`role="radiogroup"` 的一排
 * 按钮），两个以上才是下拉触发器 + 浮层列表。测试必须按形态分派，否则一条
 * 断言只在某个选项数量下成立。
 */
function isSegmented(container: HTMLElement): boolean {
	return container.querySelector('[role="radiogroup"]') !== null;
}

function trigger(container: HTMLElement): HTMLButtonElement {
	const button =
		container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]') ??
		container.querySelector<HTMLButtonElement>(".gui-select-trigger");
	if (!button) throw new Error("no select trigger");
	return button;
}

/** 当前值：分段形态看选中的那一段，下拉形态看触发器文字。 */
function currentLabel(container: HTMLElement): string {
	if (isSegmented(container)) {
		const on = container.querySelector<HTMLElement>('[role="radiogroup"] [aria-checked="true"]');
		return (on?.textContent ?? "").trim();
	}
	return (trigger(container).textContent ?? "").trim();
}

/** 选出标签为 label 的选项，两种形态都走。 */
async function choose(container: HTMLElement, label: string): Promise<void> {
	if (isSegmented(container)) {
		const seg = [...container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')].find(
			node => (node.textContent ?? "").trim() === label,
		);
		if (!seg) throw new Error(`no segment "${label}"`);
		await act(async () => {
			seg.click();
			await Bun.sleep(40);
		});
		return;
	}
	await act(async () => {
		trigger(container).click();
		await Bun.sleep(30);
	});
	const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
		node => (node.textContent ?? "").trim() === label,
	);
	if (!option) throw new Error(`no option "${label}"`);
	await act(async () => {
		option.click();
		await Bun.sleep(40);
	});
}

function optionLabels(container: HTMLElement): string[] {
	// 分段形态没有浮层选项；它的"选项"就是那几段。
	if (isSegmented(container)) {
		return [...container.querySelectorAll<HTMLElement>('[role="radiogroup"] button')].map(n =>
			(n.textContent ?? "").trim(),
		);
	}
	return [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(node => (node.textContent ?? "").trim());
}

async function mountRow(rpc: unknown): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () =>
		root.render(
			<ModelPickerRow
				rpc={rpc as never}
				settingKey="session.summary.model"
				schemaTab="tasks"
				followLabel="跟随摘要默认链"
			/>,
		),
	);
	await flush();
	return container;
}

describe("ModelPickerRow", () => {
	it("names what the empty value follows", async () => {
		const { rpc } = fakeRpc({ stored: {} });
		const container = await mountRow(rpc);
		// "跟随默认" 在三个设置里表示三种不同的回退，所以文案由调用方给。
		expect(container.textContent).toContain("跟随摘要默认链");
	});

	it("becomes a segmented switch when there are only two choices", async () => {
		// GuiSelect 对两个选项渲染成分段开关；这一行不能因此变得不可用。
		const { rpc } = fakeRpc({ stored: { "session.summary.model": "@smol" }, roles: ["smol"] });
		const container = await mountRow(rpc);
		expect(isSegmented(container)).toBe(true);
		expect(currentLabel(container)).toBe("@smol");
	});

	it("offers the roles and the catalog, and keeps a stored value the lists dropped", async () => {
		const { rpc } = fakeRpc({
			stored: { "session.summary.model": "retired/model-x" },
			available: [{ id: "gpt-5", provider: "openai" }],
			roles: ["smol", "tiny"],
		});
		const container = await mountRow(rpc);
		expect(isSegmented(container)).toBe(false);
		await act(async () => {
			trigger(container).click();
			await Bun.sleep(30);
		});
		const labels = optionLabels(container);
		expect(labels).toContain("@smol");
		expect(labels).toContain("openai/gpt-5");
		// 已存的值即使两张表都不再提供也要可选，否则这一行会谎报"没选过"。
		expect(labels).toContain("retired/model-x");
	});

	it("shows the stored value rather than the empty option", async () => {
		const { rpc } = fakeRpc({ stored: { "session.summary.model": "@smol" }, roles: ["smol", "tiny"] });
		const container = await mountRow(rpc);
		expect(currentLabel(container)).toBe("@smol");
	});

	it("writes through settings.set and reports the key it changed", async () => {
		const { rpc, calls } = fakeRpc({ stored: {}, roles: ["smol", "tiny"] });
		const container = await mountRow(rpc);
		await choose(container, "@smol");
		expect(calls.find(c => c.method === "settings.set")?.params).toEqual({
			key: "session.summary.model",
			value: "@smol",
		});
	});

	it("rolls the value back and says why when the write fails", async () => {
		// 一个看起来已保存其实没保存的设置，比一个报错的设置更糟。
		const { rpc } = fakeRpc({ stored: { "session.summary.model": "@tiny" }, roles: ["smol", "tiny"], failSet: true });
		const container = await mountRow(rpc);
		expect(currentLabel(container)).toBe("@tiny");
		await choose(container, "@smol");
		await flush();
		expect(currentLabel(container)).toBe("@tiny");
		expect(container.textContent).toContain("write refused");
	});

	it("renders nothing when the schema has no row for the key", async () => {
		// 没有 label 就说明这条设置在 daemon 那边不存在；画一个裸控件等于
		// 让一个拼错的 key 看起来像正常设置。
		const rpc = {
			request: async (method: string) => {
				if (method === "settings.get") return { knownRoleIds: [] };
				if (method === "models.listAvailable") return [];
				if (method === "settings.schema") return { tasks: [] };
				return {};
			},
		};
		const container = await mountRow(rpc);
		expect(container.querySelector(".gui-settings-row") === null).toBe(true);
	});
});
