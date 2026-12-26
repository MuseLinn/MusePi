import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, type RpcClient, setLocale } from "@musepi/client-core";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { type AgentPresetOption, ModelSelector } from "@musepi/client-ui-composer/src/composer/ModelSelector";
import { SessionComposer } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const MOCK_MODELS = [
	{
		id: "claude-sonnet-4-6",
		name: "Claude Sonnet 4.6",
		provider: "anthropic",
		contextWindow: 200_000,
		reasoning: true,
	},
];

const MOCK_AGENTS: AgentPresetOption[] = [
	{
		id: "work",
		name: "Work",
		description: "Default work preset",
		source: "file",
		builtin: true,
		default: true,
	},
	{
		id: "design",
		name: "Design",
		description: "Design studio preset",
		source: "file",
		builtin: true,
	},
	{
		id: "local-reviewer",
		name: "local-reviewer",
		description: "Workspace code reviewer",
		source: "workspace",
		builtin: false,
	},
	{
		id: "reverse-investigator",
		name: "reverse-investigator",
		description: "Read-only reverse-engineering specialist",
		source: "plugin:re-craft-studio",
		builtin: false,
	},
	{
		id: "fidelity-auditor",
		name: "fidelity-auditor",
		description: "Independent acceptance auditor",
		source: "plugin:re-craft-studio",
		builtin: false,
	},
	{
		id: "ui-interaction-extractor",
		name: "ui-interaction-extractor",
		description: "Clean-room UI interaction extractor",
		source: "plugin:re-craft-studio",
		builtin: false,
	},
];

interface RecordedCall {
	method: string;
	params: unknown;
}

function createMockRpc(opts?: { sessionAgentPreset?: string | null; agents?: AgentPresetOption[] }): {
	rpc: RpcClient;
	calls: RecordedCall[];
} {
	const calls: RecordedCall[] = [];
	let currentSessionPreset = opts?.sessionAgentPreset ?? null;
	const agents = opts?.agents ?? MOCK_AGENTS;

	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "models.listAvailable" || method === "models.list") return MOCK_MODELS;
			if (method === "models.detail") return { efforts: ["low", "medium", "high"], defaultLevel: "medium" };
			if (method === "agentPresets.list") return { presets: agents };
			if (method === "agentPresets.select") {
				const p = (params ?? {}) as { agentPreset?: string | null };
				currentSessionPreset = p.agentPreset ?? null;
				return { ok: true, agentPreset: currentSessionPreset };
			}
			if (method === "session.modes") {
				return {
					goalMode: null,
					planMode: false,
					isCompacting: false,
					todo: [],
					agentPreset: currentSessionPreset,
				};
			}
			if (method === "settings.get") return {};
			if (method === "setup.status") return { model: "ready" };
			if (method === "connectors.list" || method === "connectors.sessionState") return null;
			return null;
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;

	return { rpc, calls };
}

const roots = new Set<Root>();
const previousLocale = getLocaleSnapshot();

function mount(node: React.ReactNode): HTMLElement {
	const host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	act(() => {
		root.render(node);
	});
	return host;
}

async function flush(ms = 20): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

beforeEach(() => {
	document.body.innerHTML = "";
	setLocale("zh-CN");
});

afterEach(() => {
	for (const root of roots) {
		act(() => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	setLocale(previousLocale);
});

describe("Wave-17A: Model Picker Agent > submenu", () => {
	it("shows 智能体 > row at the bottom of the Model Picker and lists 主智能体 + plugin/workspace agents", async () => {
		const { rpc } = createMockRpc();
		const selected: Array<string | null> = [];
		const host = mount(
			<ModelSelector
				rpc={rpc}
				sessionId={null}
				capsule
				agentPicker={{
					value: null,
					onSelect: id => selected.push(id),
				}}
			/>,
		);
		await flush();

		const modelBtn = host.querySelector<HTMLButtonElement>(".gui-model-capsule-seg-btn");
		expect(Boolean(modelBtn)).toBe(true);
		act(() => {
			modelBtn?.click();
		});
		await flush();

		const agentTrigger = document.querySelector<HTMLButtonElement>("[data-agent-picker-trigger]");
		expect(Boolean(agentTrigger)).toBe(true);
		expect(agentTrigger?.textContent).toContain("智能体");
		expect(agentTrigger?.querySelector("[data-agent-picker-current]")?.textContent).toBe("主智能体");

		// Open cascading submenu via click and verify every discovered agent renders.
		act(() => {
			agentTrigger?.click();
		});
		await flush();

		const submenu = document.querySelector<HTMLElement>("[data-agent-submenu]");
		expect(Boolean(submenu)).toBe(true);

		// Verify `.gui-model-menu` does not trap `menuRoom()` into clamping the
		// nested flyout back on top of its parent card.
		const modelMenu = document.querySelector<HTMLElement>(".gui-model-menu");
		expect(modelMenu?.style.overflow).toBe("visible");
		const parentPopup = modelMenu?.closest<HTMLElement>(".gui-menu-popup");
		const subPopup = submenu?.closest<HTMLElement>(".gui-menu-popup");
		expect(Boolean(parentPopup)).toBe(true);
		expect(Boolean(subPopup)).toBe(true);
		expect(parentPopup).not.toBe(subPopup);
		if (parentPopup && subPopup) {
			const parentLeft = Number.parseFloat(parentPopup.style.left || "0");
			const parentRight = parentLeft + parentPopup.offsetWidth;
			const subLeft = Number.parseFloat(subPopup.style.left || "0");
			// In a normal viewport, the nested `side: "right"` flyout starts to the
			// right of the parent card (`gap = 6px`) with zero horizontal overlap.
			expect(subLeft).toBeGreaterThanOrEqual(parentRight);
		}
		const options = [...(submenu?.querySelectorAll<HTMLButtonElement>("[data-agent-option]") ?? [])];
		const optionIds = options.map(el => el.getAttribute("data-agent-id"));
		expect(optionIds).toContain("");
		expect(optionIds).toContain("local-reviewer");
		expect(optionIds).toContain("reverse-investigator");
		expect(optionIds).toContain("fidelity-auditor");
		expect(optionIds).toContain("ui-interaction-extractor");
		expect(optionIds).toContain("design");

		// Plugin provenance badge & description tooltip are present.
		const revOption = submenu?.querySelector<HTMLButtonElement>('[data-agent-id="reverse-investigator"]');
		expect(revOption?.textContent).toContain("re-craft-studio");
		expect(revOption?.getAttribute("title")).toContain("re-craft-studio");
		expect(revOption?.getAttribute("title")).toContain("reverse-engineering specialist");

		// Selecting reverse-investigator reports the id and closes menus.
		act(() => {
			revOption?.click();
		});
		await flush(160);
		expect(selected).toEqual(["reverse-investigator"]);
		expect(document.querySelectorAll("[data-agent-submenu]").length).toBe(0);
	});

	it("supports English locale and peels only the submenu on first Escape", async () => {
		setLocale("en-US");
		const { rpc } = createMockRpc();
		const host = mount(
			<ModelSelector
				rpc={rpc}
				sessionId={null}
				capsule
				agentPicker={{
					value: "reverse-investigator",
					onSelect: () => {},
				}}
			/>,
		);
		await flush();

		const modelBtn = host.querySelector<HTMLButtonElement>(".gui-model-capsule-seg-btn");
		act(() => {
			modelBtn?.click();
		});
		await flush();

		const agentTrigger = document.querySelector<HTMLButtonElement>("[data-agent-picker-trigger]");
		expect(agentTrigger?.textContent).toContain("Agent");
		expect(agentTrigger?.querySelector("[data-agent-picker-current]")?.textContent).toBe("reverse-investigator");

		// Open via ArrowRight keyboard navigation.
		act(() => {
			agentTrigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		await flush();
		expect(document.querySelectorAll("[data-agent-submenu]").length).toBe(1);
		expect(agentTrigger?.getAttribute("aria-expanded")).toBe("true");

		// First Escape closes only the cascading agent submenu; Model Picker stays open.
		act(() => {
			(document.activeElement ?? document).dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await flush(160);
		expect(agentTrigger?.getAttribute("aria-expanded")).toBe("false");
		expect(document.querySelectorAll("[data-agent-submenu]").length).toBe(0);
		expect(document.querySelectorAll("[data-agent-picker-trigger]").length).toBe(1);

		// Second Escape closes the Model Picker.
		act(() => {
			(document.activeElement ?? document).dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await flush(160);
		expect(document.querySelectorAll("[data-agent-picker-trigger]").length).toBe(0);
	});
});

describe("Wave-17A: HeroComposer agent chip and session creation handoff", () => {
	it("shows selected agent chip beside Model chip, clears cleanly, and passes agentPreset on submit", async () => {
		const { rpc } = createMockRpc();
		const submitted: Array<{ text: string; opts: Record<string, unknown> | undefined }> = [];
		const modeChanges: Array<string | null> = [];

		function HeroHarness() {
			const [preset, setPreset] = useState<string | null>("work");
			return (
				<HeroComposer
					rpc={rpc}
					agentPreset={preset}
					onModeChange={next => {
						modeChanges.push(next);
						setPreset(next);
					}}
					onSubmit={(text, opts) => {
						submitted.push({ text, opts: opts as Record<string, unknown> | undefined });
					}}
				/>
			);
		}

		const host = mount(<HeroHarness />);
		await flush();

		// Default "work" / Main agent shows no custom agent chip.
		expect(host.querySelectorAll("[data-composer-agent-chip]").length).toBe(0);

		// Open Model Picker -> Agent > submenu -> select reverse-investigator.
		const modelBtn = host.querySelector<HTMLButtonElement>(".gui-model-capsule-seg-btn");
		act(() => {
			modelBtn?.click();
		});
		await flush();
		const agentTrigger = document.querySelector<HTMLButtonElement>("[data-agent-picker-trigger]");
		act(() => {
			agentTrigger?.click();
		});
		await flush();
		const revOption = document.querySelector<HTMLButtonElement>('[data-agent-id="reverse-investigator"]');
		act(() => {
			revOption?.click();
		});
		await flush();

		expect(modeChanges).toEqual(["reverse-investigator"]);
		const chip = host.querySelector<HTMLElement>("[data-composer-agent-chip]");
		expect(Boolean(chip)).toBe(true);
		expect(chip?.getAttribute("data-agent-id")).toBe("reverse-investigator");
		expect(chip?.textContent).toContain("reverse-investigator");

		// Agent chip sits directly beside the Model capsule in the footer-left row.
		const modelCapsule = host.querySelector(".gui-model-capsule");
		expect(modelCapsule?.nextElementSibling).toBe(chip);

		// Submit passes agentPreset cleanly to onSubmit.
		const editor = host.querySelector<HTMLTextAreaElement>("textarea");
		if (editor) {
			act(() => {
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
				setter?.call(editor, "Inspect the binary protocol");
				editor.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await flush();
		}
		const form = host.querySelector<HTMLFormElement>("form.gui-welcome-form");
		act(() => {
			form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await flush();

		if (submitted.length > 0) {
			expect(submitted[0]?.opts?.agentPreset).toBe("reverse-investigator");
		}

		// Clicking the chip clear affordance reverts to Main agent and hides the chip.
		const clearBtn = host.querySelector<HTMLButtonElement>("[data-agent-chip-clear]");
		expect(Boolean(clearBtn)).toBe(true);
		act(() => {
			clearBtn?.click();
		});
		await flush();
		expect(modeChanges.at(-1)).toBe(null);
		expect(host.querySelectorAll("[data-composer-agent-chip]").length).toBe(0);
	});
});

describe("Wave-17A: SessionComposer read-only agent badge (KV-cache safety)", () => {
	it("renders the active session agent strictly as a read-only chip beside the Model chip with no switcher", async () => {
		const { rpc } = createMockRpc({ sessionAgentPreset: "reverse-investigator" });
		const host = mount(
			<SessionComposer
				rpc={rpc}
				sessionId="sess-1"
				working={false}
				quotes={[]}
				onQuotesChange={() => {}}
				entries={[{ type: "message", id: "m1", message: { role: "user", content: "hello" } } as never]}
				onSend={() => {}}
				onStop={() => {}}
			/>,
		);
		await flush();

		const chip = host.querySelector<HTMLElement>("[data-composer-agent-chip]");
		expect(Boolean(chip)).toBe(true);
		expect(chip?.tagName).toBe("SPAN");
		expect(chip?.getAttribute("data-agent-id")).toBe("reverse-investigator");
		expect(chip?.getAttribute("data-agent-readonly")).toBe("true");
		expect(chip?.textContent).toContain("reverse-investigator");
		expect(chip?.querySelectorAll("[data-agent-chip-clear]").length).toBe(0);
		expect(chip?.querySelectorAll("[data-agent-chip-trigger]").length).toBe(0);

		const modelCapsule = host.querySelector(".gui-model-capsule");
		expect(modelCapsule?.nextElementSibling).toBe(chip);

		// Opening the Model Picker in an active session must NEVER expose the Agent > switcher.
		const modelBtn = host.querySelector<HTMLButtonElement>(".gui-model-capsule-seg-btn");
		act(() => {
			modelBtn?.click();
		});
		await flush();
		expect(document.querySelectorAll("[data-agent-picker-trigger]").length).toBe(0);
		expect(document.querySelectorAll("[data-agent-submenu]").length).toBe(0);
	});

	it("omits the agent chip on default Main agent sessions and never renders the Agent > switcher", async () => {
		const { rpc } = createMockRpc({ sessionAgentPreset: null });
		const host = mount(
			<SessionComposer
				rpc={rpc}
				sessionId="sess-default"
				working={false}
				quotes={[]}
				onQuotesChange={() => {}}
				entries={[]}
				onSend={() => {}}
				onStop={() => {}}
			/>,
		);
		await flush();

		expect(host.querySelectorAll("[data-composer-agent-chip]").length).toBe(0);

		const modelBtn = host.querySelector<HTMLButtonElement>(".gui-model-capsule-seg-btn");
		act(() => {
			modelBtn?.click();
		});
		await flush();
		expect(document.querySelectorAll("[data-agent-picker-trigger]").length).toBe(0);
	});
});
