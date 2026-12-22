import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	ApprovalModelPicker,
	approvalModelOptions,
} from "@musepi/client-ui-settings-form/src/client/approval-model-picker";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The approval-model picker writes the same four-state values the free
 * text box did ("" / "none" / "@role" / "provider/model"); only the
 * choosing surface changed. Catalog failure must degrade to the built-in
 * stances, never to an empty control.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await act(async () => {
		for (let i = 0; i < 3; i++) await Bun.sleep(10);
	});
	return container;
}

const models = [
	{ id: "gpt-5", name: "GPT-5", provider: "openai", providerLabel: "OpenAI" },
	{ id: "claude-sonnet", provider: "anthropic" },
];

function rpcReturning(rows: unknown) {
	return {
		request: async (method: string) => {
			if (method === "models.listAvailable") return rows;
			if (method === "settings.get") return { modelRoles: { review: "openai/gpt-5" } };
			return null;
		},
		addEventListener: () => () => {},
	} as never;
}

describe("approvalModelOptions", () => {
	it("orders follow, none, built-in roles, custom roles, then grouped models", () => {
		const opts = approvalModelOptions("", { review: "openai/gpt-5", smol: "x" }, models);
		expect(opts.map(o => o.value)).toEqual([
			"",
			"none",
			"@smol",
			"@default",
			"@slow",
			"@review",
			"openai/gpt-5",
			"anthropic/claude-sonnet",
		]);
		expect(opts.find(o => o.value === "openai/gpt-5")?.group).toBe("OpenAI");
	});

	it("keeps a stored value outside the lists selectable as itself", () => {
		const opts = approvalModelOptions("retired/model", undefined, []);
		expect(opts.some(o => o.value === "retired/model")).toBe(true);
	});

	it("places dedicated decision models before regular models under a Decision group", () => {
		const opts = approvalModelOptions("", undefined, [
			...models,
			{ id: "fast-decider", name: "Fast Decider", provider: "magpie", providerLabel: "Magpie", kind: "decision" },
		]);
		const decisionIdx = opts.findIndex(o => o.value === "magpie/fast-decider");
		const regularIdx = opts.findIndex(o => o.value === "openai/gpt-5");
		expect(decisionIdx).toBeGreaterThan(-1);
		expect(decisionIdx).toBeLessThan(regularIdx);
		expect(opts[decisionIdx]?.group).toBe("Magpie · Decision");
	});
});

describe("ApprovalModelPicker", () => {
	it("writes the four-state values unchanged", async () => {
		const picked: string[] = [];
		const container = await mount(
			<ApprovalModelPicker
				value=""
				modelRoles={{ review: "openai/gpt-5" }}
				rpc={rpcReturning(models)}
				onPick={v => picked.push(v)}
			/>,
		);
		const trigger = container.querySelector<HTMLButtonElement>(".gui-select-trigger");
		expect(trigger).toBeTruthy();
		await act(async () => trigger?.click());
		await act(async () => {
			for (let i = 0; i < 3; i++) await Bun.sleep(10);
		});
		const byValue = (v: string) =>
			[...document.querySelectorAll<HTMLButtonElement>(".gui-select-opt")].find(b => b.textContent?.includes(v));
		// Group headers render above their runs.
		expect(document.querySelector(".gui-select-group-header")?.textContent).toBeTruthy();
		await act(async () => byValue("Always ask")?.click());
		expect(picked).toEqual(["none"]);
		await act(async () => trigger?.click());
		await act(async () => {
			for (let i = 0; i < 2; i++) await Bun.sleep(10);
		});
		await act(async () => byValue("@review")?.click());
		expect(picked).toEqual(["none", "@review"]);
		await act(async () => trigger?.click());
		await act(async () => {
			for (let i = 0; i < 2; i++) await Bun.sleep(10);
		});
		await act(async () => byValue("GPT-5")?.click());
		expect(picked).toEqual(["none", "@review", "openai/gpt-5"]);
	});

	it("falls back to stances and roles when the catalog read fails", async () => {
		const picked: string[] = [];
		const failing = {
			request: async () => {
				throw new Error("daemon down");
			},
			addEventListener: () => () => {},
		} as never;
		const container = await mount(<ApprovalModelPicker value="@smol" rpc={failing} onPick={v => picked.push(v)} />);
		const trigger = container.querySelector<HTMLButtonElement>(".gui-select-trigger");
		await act(async () => trigger?.click());
		await act(async () => {
			for (let i = 0; i < 3; i++) await Bun.sleep(10);
		});
		const labels = [...document.querySelectorAll<HTMLButtonElement>(".gui-select-opt")].map(b =>
			b.textContent?.trim(),
		);
		expect(labels).toContain("@smol");
		expect(labels.length).toBeGreaterThanOrEqual(5);
		expect(picked).toEqual([]);
	});
});
