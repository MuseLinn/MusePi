import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type TranslationKey, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import ModelSettingsPage from "../src/plugins/ui-settings-models/page";

const mounted = new Set<Root>();

async function flush(frames = 5): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

beforeEach(() => {
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
});

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

describe("role model thinking and fallback editors", () => {
	it("preserves auto and edits each fallback model's thinking independently", async () => {
		const writes: Array<{ key: string; value: unknown }> = [];
		const roleModels: Record<string, string> = { default: "provider/a:auto" };
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				if (method === "settings.get") {
					return {
						modelRoles: roleModels,
						cycleOrder: ["default"],
						knownRoleIds: ["default"],
						resolvedRoleModels: { default: { id: "a", name: "Model A", efforts: ["low", "high"] } },
						"retry.fallbackChains": { default: ["provider/b:high", "provider/c:auto"] },
					};
				}
				if (method === "settings.set") {
					writes.push({ key: String(params.key), value: params.value });
					return { resolvedRoleModels: { default: { id: "a", name: "Model A", efforts: ["low", "high"] } } };
				}
				if (method === "models.detail") {
					return { id: params.id, name: "Fallback model", efforts: ["minimal", "low", "high"] };
				}
				if (method === "models.list" || method === "models.catalog") return [];
				if (method === "settings.projectOverrides") return { overrides: [] };
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () => root.render(<ModelSettingsPage rpc={rpc} sessionId={null} />));
		await flush(10);
		const mainThinking = container.querySelector<HTMLButtonElement>(".gui-role-thinking");
		expect(mainThinking?.textContent).toContain(t("general.auto"));
		const rows = [...container.querySelectorAll<HTMLElement>(".gui-role-fallback-row")];
		expect(rows).toHaveLength(2);
		expect(rows[0]?.querySelector(".gui-role-fallback-thinking")?.textContent).toContain("high");
		expect(rows[1]?.querySelector(".gui-role-fallback-thinking")?.textContent).toContain(t("general.auto"));

		const firstTrigger = rows[0]?.querySelector<HTMLButtonElement>(".gui-role-fallback-thinking");
		await act(async () => firstTrigger?.click());
		const autoOption = [...document.body.querySelectorAll<HTMLButtonElement>("[role=option]")].find(
			option => option.textContent === t("general.auto"),
		);
		expect(autoOption === undefined).toBe(false);
		await act(async () => autoOption?.click());
		const fallbackWrite = writes.findLast(write => write.key === "retry.fallbackChains");
		expect(fallbackWrite?.value).toEqual({ default: ["provider/b:auto", "provider/c:auto"] });

		const secondTrigger = rows[1]?.querySelector<HTMLButtonElement>(".gui-role-fallback-thinking");
		await act(async () => secondTrigger?.click());
		const lowOption = [...document.body.querySelectorAll<HTMLButtonElement>("[role=option]")].find(
			option => option.textContent === t("thinking low" as TranslationKey),
		);
		expect(lowOption === undefined).toBe(false);
		await act(async () => lowOption?.click());
		expect(writes.findLast(write => write.key === "retry.fallbackChains")?.value).toEqual({
			default: ["provider/b:auto", "provider/c:low"],
		});
		expect(roleModels.default).toBe("provider/a:auto");
	});

	it("shows auto-selection placeholder for unset @executor instead of the first catalog model", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "settings.get") {
					return {
						modelRoles: { default: "agnes/agnes-2.0-flash" },
						cycleOrder: ["default"],
						knownRoleIds: ["default", "executor", "smol"],
						resolvedRoleModels: {
							default: { id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", provider: "agnes", efforts: ["low"] },
							executor: {
								id: "deepseek-v4.1-flash",
								name: "DeepSeek V4.1 Flash",
								provider: "magpie",
								efforts: ["low"],
							},
							smol: {
								id: "deepseek-v4.1-flash",
								name: "DeepSeek V4.1 Flash",
								provider: "magpie",
								efforts: ["low"],
							},
						},
						"retry.fallbackChains": {},
					};
				}
				if (method === "models.listAvailable" || method === "models.list") {
					return [
						{ id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", provider: "agnes" },
						{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "magpie" },
					];
				}
				if (method === "models.catalog") return [];
				if (method === "settings.projectOverrides") return { overrides: [] };
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		await act(async () =>
			root.render(
				<PromptProvider>
					<ModelSettingsPage rpc={rpc} sessionId={null} />
				</PromptProvider>,
			),
		);
		await flush(10);

		const orchestratorRows = [...container.querySelectorAll<HTMLElement>(".gui-orchestrator-row")];
		const execRow = orchestratorRows.find(row => row.textContent?.includes("@executor"));
		const execBtn = execRow?.querySelector<HTMLButtonElement>(".gui-model-btn");
		expect(execBtn?.textContent).toContain("DeepSeek V4.1 Flash");
		expect(execBtn?.textContent).not.toContain("Agnes 2.0 Flash");
		expect(execRow?.querySelector(".gui-orchestrator-row-thinking") === null).toBe(true);

		const execCard = [...container.querySelectorAll<HTMLElement>(".gui-role-card")].find(
			card => card.querySelector(".gui-role-tag")?.textContent === "EXEC",
		);
		const execCardBtn = execCard?.querySelector<HTMLButtonElement>(".gui-model-btn");
		expect(execCardBtn?.textContent).toContain("DeepSeek V4.1 Flash");
		expect(execCardBtn?.textContent).not.toContain("Agnes 2.0 Flash");
		expect(execCard?.querySelector(".gui-role-thinking") === null).toBe(true);
	});

	it("adds and removes custom roles immediately and syncs @executor changes", async () => {
		const writes: Array<{ key: string; value: unknown }> = [];
		let modelRoles: Record<string, string> = { default: "agnes/agnes-2.0-flash" };
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				if (method === "settings.get") {
					const knownRoleIds = [
						"default",
						"executor",
						...Object.keys(modelRoles).filter(k => k !== "default" && k !== "executor"),
					];
					return {
						modelRoles,
						cycleOrder: ["default"],
						knownRoleIds,
						resolvedRoleModels: {
							default: { id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", provider: "agnes", efforts: ["low"] },
							executor: modelRoles.executor
								? {
										id: "deepseek-v4.1-flash",
										name: "DeepSeek V4.1 Flash",
										provider: "magpie",
										efforts: ["low"],
									}
								: {
										id: "deepseek-v4.1-flash",
										name: "DeepSeek V4.1 Flash",
										provider: "magpie",
										efforts: ["low"],
									},
							...("reviewer" in modelRoles ? { reviewer: null } : {}),
						},
						"retry.fallbackChains": {},
					};
				}
				if (method === "settings.set") {
					writes.push({ key: String(params.key), value: params.value });
					if (params.key === "modelRoles") {
						modelRoles = { ...(params.value as Record<string, string>) };
					}
					return { ok: true };
				}
				if (method === "models.listAvailable" || method === "models.list") {
					return [
						{ id: "agnes-2.0-flash", name: "Agnes 2.0 Flash", provider: "agnes" },
						{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", provider: "magpie" },
					];
				}
				if (method === "models.catalog") return [];
				if (method === "settings.projectOverrides") return { overrides: [] };
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		let roleChangedEvents = 0;
		const onRoleChanged = (): void => {
			roleChangedEvents += 1;
		};
		window.addEventListener("musepi-gui-model-roles-changed", onRoleChanged);
		try {
			await act(async () =>
				root.render(
					<PromptProvider>
						<ModelSettingsPage rpc={rpc} sessionId={null} />
					</PromptProvider>,
				),
			);
			await flush(10);

			// Add custom role "reviewer" through the real dialog.
			const addBtn = [...container.querySelectorAll<HTMLButtonElement>(".gui-connect-add")].find(btn =>
				btn.textContent?.includes(t("general.addRole")),
			);
			expect(addBtn === undefined).toBe(false);
			await act(async () => addBtn?.click());
			const input = document.body.querySelector<HTMLInputElement>(".gui-dialog--prompt input");
			expect(input === null).toBe(false);
			await act(async () => {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(input, "reviewer");
				input?.dispatchEvent(new Event("input", { bubbles: true }));
			});
			const submitBtn = document.body.querySelector<HTMLButtonElement>(".gui-dialog--prompt .gui-btn-primary");
			await act(async () => submitBtn?.click());
			// Wait past PromptProvider's 180ms exit timer so pending.settle resolves.
			await act(async () => {
				await Bun.sleep(240);
			});
			await flush(10);

			const reviewerCard = [...container.querySelectorAll<HTMLElement>(".gui-role-card")].find(
				card => card.querySelector(".gui-role-tag")?.textContent === "reviewer",
			);
			expect(reviewerCard === undefined).toBe(false);
			expect(reviewerCard?.querySelector(".gui-model-btn")?.textContent).toContain(t("settings.notSelected"));
			expect(reviewerCard?.querySelector(".gui-model-btn")?.textContent).not.toContain("Agnes 2.0 Flash");
			expect(writes.findLast(w => w.key === "modelRoles")?.value).toEqual({
				default: "agnes/agnes-2.0-flash",
				reviewer: "",
			});

			// Assign a model on the Orchestrator @executor picker and confirm event + EXEC card sync + clear.
			const execRow = [...container.querySelectorAll<HTMLElement>(".gui-orchestrator-row")].find(row =>
				row.textContent?.includes("@executor"),
			);
			await act(async () => execRow?.querySelector<HTMLButtonElement>(".gui-model-btn")?.click());
			await flush(5);
			const modelOption = [...document.body.querySelectorAll<HTMLElement>(".gui-model-opt")].find(opt =>
				opt.textContent?.includes("DeepSeek V4.1 Flash"),
			);
			expect(modelOption === undefined).toBe(false);
			await act(async () => modelOption?.click());
			await flush(10);
			expect(roleChangedEvents).toBeGreaterThanOrEqual(2);
			expect(modelRoles.executor).toBe("magpie/deepseek-v4.1-flash");

			const execCardAfter = [...container.querySelectorAll<HTMLElement>(".gui-role-card")].find(
				card => card.querySelector(".gui-role-tag")?.textContent === "EXEC",
			);
			expect(execCardAfter?.querySelector(".gui-role-thinking") === null).toBe(false);

			// Clear @executor back to auto-selection placeholder.
			await act(async () => execRow?.querySelector<HTMLButtonElement>(".gui-model-btn")?.click());
			await flush(5);
			const clearOption = document.body.querySelector<HTMLButtonElement>(".gui-model-none");
			expect(clearOption === undefined).toBe(false);
			await act(async () => clearOption?.click());
			await flush(10);
			expect("executor" in modelRoles).toBe(false);
			expect(execRow?.querySelector<HTMLButtonElement>(".gui-model-btn")?.textContent).toContain(
				"DeepSeek V4.1 Flash",
			);

			// Remove custom role "reviewer".
			const removeBtn = reviewerCard?.querySelector<HTMLButtonElement>(".gui-role-remove");
			await act(async () => removeBtn?.click());
			await flush(10);
			const reviewerAfter = [...container.querySelectorAll<HTMLElement>(".gui-role-card")].find(
				card => card.querySelector(".gui-role-tag")?.textContent === "reviewer",
			);
			expect(reviewerAfter === undefined).toBe(true);
			expect("reviewer" in modelRoles).toBe(false);
		} finally {
			window.removeEventListener("musepi-gui-model-roles-changed", onRoleChanged);
		}
	});
});
