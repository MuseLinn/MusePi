/**
 * Visual probe for the bare-icon WorkbenchEngineSwitcher trigger (native,
 * local, locked) and WorkbenchLocalModelCapsule folded effort variant pills.
 */
import type { RpcClient } from "@musepi/client-core";
import { WorkbenchEngineSwitcher } from "../../src/components/composer/WorkbenchEngineSwitcher";
import { WorkbenchLocalModelCapsule } from "../../src/components/composer/WorkbenchLocalModelCapsule";
import { measure, mount, readBox } from "../gui-probe-helpers";

function makeProbeRpc() {
	return {
		request: async (method: string) => {
			if (method === "localAgents.list" || method === "localAgents.refresh") {
				return [
					{
						id: "opencode",
						name: "OpenCode",
						kind: "acp",
						detected: true,
						signedIn: true,
						loginState: true,
						drivable: true,
						driver: "acp",
						modelsCapable: true,
						models: [
							{ id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (low)" },
							{ id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (medium)" },
							{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (high)" },
							{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
						],
					},
				];
			}
			if (method === "session.getEngine") {
				return {
					ok: true,
					sessionId: "probe-acp",
					engine: "local:opencode/gemini-4-hydrogen-medium",
					localAgent: {
						route: "local:opencode/gemini-4-hydrogen-medium",
						engineId: "opencode",
						bindingId: "opencode",
						name: "OpenCode",
						kind: "acp",
						driver: "acp",
						modelId: "gemini-4-hydrogen-medium",
						currentModelId: "gemini-4-hydrogen-medium",
						capabilities: { streaming: true, tools: true, mcp: true, models: true, modes: true, effort: true },
						availableModels: [
							{ id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (low)" },
							{ id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (medium)" },
							{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (high)" },
							{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
						],
						connected: true,
					},
				};
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

export default {
	"acp-bare-icon-and-variants": {
		async render(root: HTMLElement) {
			const rpc = makeProbeRpc();
			await mount(
				<div
					className="probe-acp-stage"
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 16,
						padding: 20,
						minHeight: 340,
						background: "var(--color-surface)",
						borderRadius: "var(--radius-lg)",
					}}
				>
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<span style={{ fontSize: 12, color: "var(--color-text-muted)", width: 72 }}>Native</span>
						<WorkbenchEngineSwitcher rpc={rpc} sessionId={null} engine="native" />
						<span style={{ fontSize: 12, color: "var(--color-text-muted)", width: 72, marginLeft: 16 }}>
							Local
						</span>
						<WorkbenchEngineSwitcher rpc={rpc} sessionId={null} engine="local:opencode" />
						<span style={{ fontSize: 12, color: "var(--color-text-muted)", width: 72, marginLeft: 16 }}>
							Locked
						</span>
						<WorkbenchEngineSwitcher rpc={rpc} sessionId="probe-acp" engine="local:opencode" hasMessages />
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<WorkbenchEngineSwitcher rpc={rpc} sessionId="probe-acp" engine="local:opencode" hasMessages />
						<WorkbenchLocalModelCapsule
							rpc={rpc}
							sessionId="probe-acp"
							engine="local:opencode/gemini-4-hydrogen-medium"
							hasMessages
						/>
					</div>
				</div>,
				root,
			);
			await new Promise(r => setTimeout(r, 80));
			const trigger = root.querySelector<HTMLButtonElement>("[data-workbench-local-model-trigger]");
			trigger?.click();
			await new Promise(r => setTimeout(r, 80));
		},
		async measure(body: HTMLElement) {
			const nativeTrigger = body.querySelector<HTMLButtonElement>(
				"[data-workbench-engine-trigger][data-runtime='native']",
			);
			const popover = body.querySelector<HTMLElement>("[data-workbench-local-model-popover]");
			const family = body.querySelector<HTMLElement>("[data-workbench-local-model-family='gemini-4-hydrogen']");
			const pills = family ? [...family.querySelectorAll<HTMLButtonElement>(".gui-acp-effort-pill")] : [];
			return {
				elements: measure(body, {
					stage: ".probe-acp-stage",
					modelTrigger: "[data-workbench-local-model-trigger]",
					popover: "[data-workbench-local-model-popover]",
					family: "[data-workbench-local-model-family='gemini-4-hydrogen']",
				}),
				bareTrigger: readBox(nativeTrigger),
				bareTriggerText: nativeTrigger?.textContent?.trim() ?? "",
				bareTriggerBg: nativeTrigger ? getComputedStyle(nativeTrigger).backgroundColor : "",
				popoverVisible: Boolean(popover),
				effortPills: pills.map(p => ({ text: p.textContent?.trim(), active: p.getAttribute("data-active") })),
			};
		},
		expect: {
			bareTriggerText: (v: unknown) => v === "π",
			bareTriggerBg: (v: unknown) => v === "rgba(0, 0, 0, 0)" || v === "transparent",
			popoverVisible: (v: unknown) => v === true,
			effortPills: (v: unknown) => Array.isArray(v) && v.length === 3,
		},
	},
};
