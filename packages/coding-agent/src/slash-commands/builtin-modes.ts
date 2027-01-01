import * as path from "node:path";
import { formatModelString, resolvePrewalkTarget } from "../config/model-resolver";
import type { SettingPath, Settings } from "../config/settings";
import { t } from "../i18n/index.js";
import { describeLoopLimitRuntime } from "../modes/loop-limit";
import type { InteractiveModeContext } from "../modes/types";
import { presetsDir } from "../presets/locations";
import { loadModeFile, MODE_ID_PATTERN, resolveMode, validateMode } from "../presets/resolve";
import type { AgentSession } from "../session/agent-session";
import { sessionHeaderPreset } from "../session/session-entries";
import type { ComputerTool } from "../tools/computer";
import { computerExposureMode } from "../tools/computer/exposure";
import type { InspectImageMode } from "../utils/inspect-image-mode";
import { discoverWorkflows, WORKFLOWS_RELATIVE_DIR } from "../workflow";
import {
	BOOST_USAGE,
	buildBoostPrompt,
	buildSwarmPrompt,
	buildTeamworkPrompt,
	parseBoostArgs,
	parseSwarmArgs,
	parseTeamworkArgs,
	SWARM_USAGE,
	TEAMWORK_USAGE,
} from "./helpers/orchestration-modes";
import { commandConsumed, errorMessage, usage } from "./helpers/parse";
import { handleSecurityCommand } from "./helpers/security";
import type { ParsedSlashCommand, SlashCommandSpec, TuiSlashCommandRuntime } from "./types";

export function refreshStatusLine(ctx: InteractiveModeContext): void {
	ctx.statusLine.invalidate();
	ctx.ui.requestRender();
}

async function runWithDetachedModeDraft(
	command: ParsedSlashCommand,
	runtime: TuiSlashCommandRuntime,
	run: () => Promise<boolean>,
): Promise<void> {
	const { editor } = runtime.ctx;
	if (!runtime.draftDetached) editor.clearDraft();
	try {
		const submitted = await run();
		if (!submitted && ((runtime.input?.images?.length ?? 0) > 0 || (runtime.input?.imageLinks?.length ?? 0) > 0)) {
			editor.pendingImages = [...(runtime.input?.images ?? []), ...editor.pendingImages];
			editor.pendingImageLinks = [
				...(runtime.input?.imageLinks ?? runtime.input?.images?.map(() => undefined) ?? []),
				...editor.pendingImageLinks,
			];
			editor.imageLinks = editor.pendingImageLinks.length > 0 ? editor.pendingImageLinks : undefined;
		}
	} catch (error) {
		if (!editor.getText() && editor.pendingImages.length === 0) {
			editor.setText(command.text);
			editor.pendingImages = runtime.input?.images ? [...runtime.input.images] : [];
			editor.pendingImageLinks = runtime.input?.imageLinks ? [...runtime.input.imageLinks] : [];
			editor.imageLinks = editor.pendingImageLinks.length > 0 ? editor.pendingImageLinks : undefined;
		}
		runtime.ctx.showError(error instanceof Error ? error.message : String(error));
	}
}

/** `/fast status` label for the active model: "on" when its family is priority, else "off". */
function formatFastModeStatus(session: AgentSession): string {
	return session.isFastModeEnabled() ? "on" : "off";
}

/** `/extended-context status` label for the premium long-context window setting. */
function formatExtendedContextStatus(settings: Settings): string {
	return settings.get("extendedContext") ? "on" : "off";
}

/** Applies an `/extended-context` argument and returns its operator feedback. */
function applyExtendedContextCommand(settings: Settings, args: string): string | undefined {
	const arg = args.trim().toLowerCase();
	const current = settings.get("extendedContext");
	if (!arg || arg === "toggle") {
		const enabled = !current;
		settings.set("extendedContext", enabled);
		return `Extended context ${enabled ? "enabled" : "disabled"}.`;
	}
	if (arg === "on") {
		settings.set("extendedContext", true);
		return "Extended context enabled.";
	}
	if (arg === "off") {
		settings.set("extendedContext", false);
		return "Extended context disabled.";
	}
	if (arg === "status") return `Extended context is ${formatExtendedContextStatus(settings)}.`;
	return undefined;
}

/** Detailed, session-effective `/computer status` diagnostics. */
async function formatComputerUseStatus(session: AgentSession): Promise<string> {
	const enabled = session.settings.get("computer.enabled");
	const active = session.getEnabledToolNames().includes("computer");
	const model = session.model;
	const modelName = model ? formatModelString(model) : "none";
	const exposure = !enabled
		? "not exposed (disabled)"
		: !active
			? "not exposed (tool inactive)"
			: computerExposureMode(model);
	const configured = {
		display: session.settings.get("computer.display"),
		maxWidth: session.settings.get("computer.maxWidth"),
		maxHeight: session.settings.get("computer.maxHeight"),
	};
	const computerTool = active
		? (session.getToolByName("computer") as Pick<ComputerTool, "capabilities"> | undefined)
		: undefined;
	const capabilities = await computerTool?.capabilities();
	const capabilityStatus = capabilities
		? [
				`backend=${capabilities.backend}${capabilities.displayServer ? `/${capabilities.displayServer}` : ""}`,
				`capture=${capabilities.capture} (${capabilities.capturePermission})`,
				`input=${capabilities.input} (${capabilities.inputPermission})`,
				`ax=${capabilities.ax} (${capabilities.axPermission})`,
				`backgroundWindowInput=${capabilities.backgroundWindowInput}`,
				`deliveryModes=${capabilities.deliveryModes.join(",") || "none"}`,
			].join(", ")
		: "session not started";
	return [
		`Computer use: ${enabled ? "enabled" : "disabled"}`,
		`tool: ${active ? "active" : "inactive"}`,
		`exposure: ${exposure}`,
		`model: ${modelName}`,
		`configured: display=${configured.display}, maxWidth=${configured.maxWidth}, maxHeight=${configured.maxHeight}`,
		`capabilities: ${capabilityStatus}`,
	].join(" · ");
}

/**
 * Apply a session-scoped computer-use toggle: flip the active tool slate first
 * (so a failed enable never leaves a stale settings override), then record the
 * runtime override — never `settings.set`, which would persist to settings.json.
 * Returns the operator feedback line.
 */
async function applyComputerUseToggle(session: AgentSession, enable: boolean): Promise<string> {
	const applied = await session.setComputerToolEnabled(enable);
	if (enable && !applied) {
		return "Computer use is unavailable in this session.";
	}
	session.settings.override("computer.enabled", enable);
	return enable
		? `Computer use enabled for this session. ${await formatComputerUseStatus(session)}`
		: "Computer use disabled for this session.";
}

/** Session-effective `/vision status` line. */
function formatVisionStatus(session: AgentSession): string {
	const { mode, active, model } = session.inspectImageState();
	const override = session.getInspectImageModeOverride();
	const modelObj = session.model;
	const capability = modelObj
		? modelObj.input.includes("image")
			? "native image input"
			: "no native image input"
		: "no active model";
	return [
		`inspect_image: ${active ? "active" : "inactive"}`,
		`mode: ${mode}${override ? " (session override)" : ""}`,
		...(override ? [`configured: ${session.settings.get("inspect_image.mode")}`] : []),
		`model: ${model ?? "none"} (${capability})`,
	].join(" · ");
}

/** Applies a `/vision` mode for this session and returns the operator feedback line. */
async function applyVisionMode(session: AgentSession, mode: InspectImageMode): Promise<string> {
	const applied = await session.setInspectImageMode(mode);
	if (!applied) {
		return "inspect_image is unavailable in this session.";
	}
	return `Vision mode: ${mode}. ${formatVisionStatus(session)}`;
}

const AUTOCOMPLETE_DETAIL_LIMIT = 48;

function shortDetail(value: string, limit = AUTOCOMPLETE_DETAIL_LIMIT): string {
	const singleLine = value.replace(/\s+/g, " ").trim();
	return singleLine.length <= limit ? singleLine : `${singleLine.slice(0, limit - 1)}…`;
}

export function formatTokenCount(value: number): string {
	return value.toLocaleString();
}

/**
 * Render a "<Prefix>: <state>" autocomplete status line, translating both
 * parts at render time (the locale is applied after this module loads and can
 * change at runtime). Pass already-translated or dynamic text as `state`.
 */
const statusLine = (prefix: string, state: string): string => `${t(prefix)}: ${state}`;

export const BUILTIN_MODE_SLASH_COMMANDS: ReadonlyArray<SlashCommandSpec> = [
	{
		name: "security",
		icon: "shield",
		description: "Plan, run, inspect, import, and compare MusePi-native security scans",
		allowArgs: true,
		acpInputHint: "<plan|scan|status|cancel|scans|show|import|export|validate|compare|disposition>",
		subcommands: [
			{ name: "plan", description: "Create an immutable security scan plan" },
			{ name: "scan", description: "Start a planned or newly planned native scan" },
			{ name: "status", description: "Show native scan operation status" },
			{ name: "cancel", description: "Cancel a running native scan" },
			{ name: "scans", description: "List stored project security scans" },
			{ name: "show", description: "Render a scan or security:// resource" },
			{ name: "import", description: "Import SARIF or a Codex Security bundle" },
			{ name: "export", description: "Export a canonical bundle, SARIF, or report" },
			{ name: "validate", description: "Validate one finding with MusePi-native tools" },
			{ name: "compare", description: "Compare finding lineage across two scans" },
			{ name: "disposition", description: "Set a finding disposition with rationale" },
		],
		handle: handleSecurityCommand,
	},
	{
		name: "settings",
		icon: "settings",
		description: "Open settings menu",
		handleTui: (_command, runtime) => {
			runtime.ctx.showSettingsSelector();
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "setup",
		aliases: ["providers"],
		icon: "gear",
		description: "Open provider setup",
		allowArgs: true,
		subcommands: [{ name: "providers", description: "Configure sign-in and web search providers" }],
		handleTui: async (command, runtime) => {
			const args = command.args.trim().toLowerCase();
			const opensProviders = args === "" || args === "providers";
			if (opensProviders) {
				await runtime.ctx.showProviderSetup();
			} else {
				runtime.ctx.showWarning(`Usage: /${command.name} [providers]`);
			}
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "plan",
		icon: "plan",
		description: "Toggle plan mode (agent plans before executing)",
		inlineHint: "[prompt]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!runtime.ctx.settings.get("plan.enabled" as SettingPath))
				return statusLine("Plan", t("commands.disabledSettings"));
			if (runtime.ctx.planModeEnabled) {
				const planFile = runtime.ctx.planModePlanFilePath;
				return statusLine("Plan", `${t("settings.on")}${planFile ? ` (${path.basename(planFile)})` : ""}`);
			}
			if (runtime.ctx.goalModeEnabled) return statusLine("Plan", t("commands.blockedGoalMode"));
			return statusLine("Plan", t("settings.off"));
		},

		handleTui: async (command, runtime) => {
			await runWithDetachedModeDraft(command, runtime, () =>
				runtime.ctx.handlePlanModeCommand(command.args || undefined, runtime.input),
			);
		},
	},
	{
		name: "plan-review",
		icon: "plan",
		description: "Re-open the plan review for the latest plan (plan mode only)",
		getTuiAutocompleteDescription: runtime =>
			runtime.ctx.planModeEnabled
				? statusLine("Plan review", t("commands.available"))
				: statusLine("Plan review", t("commands.planModeInactive")),

		handleTui: async (_command, runtime) => {
			await runtime.ctx.openPlanReview();
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "vibe",
		icon: "wave",
		description: "Toggle vibe mode (direct persistent fast/good worker sessions; read-only toolset)",
		inlineHint: "[prompt]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.vibeModeEnabled) return statusLine("Vibe", t("settings.on"));
			if (runtime.ctx.planModeEnabled) return statusLine("Vibe", t("commands.blockedPlanMode"));
			if (runtime.ctx.goalModeEnabled) return statusLine("Vibe", t("commands.blockedGoalMode"));
			return statusLine("Vibe", t("settings.off"));
		},

		handleTui: async (command, runtime) => {
			await runWithDetachedModeDraft(command, runtime, () =>
				runtime.ctx.handleVibeModeCommand(command.args || undefined, runtime.input),
			);
		},
	},
	{
		name: "goal",
		icon: "goal",
		description: "Toggle goal mode (persistent autonomous objective for this session)",
		subcommands: [
			{ name: "set", description: "Set or replace the goal", usage: "<objective>" },
			{ name: "show", description: "Show current goal details" },
			{ name: "pause", description: "Pause the current goal" },
			{ name: "resume", description: "Resume a paused goal" },
			{ name: "drop", description: "Drop the current goal" },
			{ name: "budget", description: "Adjust the token budget", usage: "<N|off>" },
		],
		inlineHint: "[objective]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!runtime.ctx.settings.get("goal.enabled" as SettingPath))
				return statusLine("Goal", t("commands.disabledSettings"));
			if (runtime.ctx.planModeEnabled) return statusLine("Goal", t("commands.blockedPlanMode"));
			const state = runtime.ctx.session.getGoalModeState();
			return state
				? statusLine("Goal", `${t(state.goal.status)} (${shortDetail(state.goal.objective)})`)
				: statusLine("Goal", t("settings.off"));
		},

		handleTui: async (command, runtime) => {
			await runWithDetachedModeDraft(command, runtime, () =>
				runtime.ctx.handleGoalModeCommand(command.args || undefined, runtime.input),
			);
		},
	},
	{
		name: "guided-goal",
		icon: "compass",
		description: "Have the agent interview you in chat, then set up goal mode",
		inlineHint: "[rough objective]",
		allowArgs: true,
		// TUI runs the interactive interview; the GUI starts it through its
		// guided-goal RPC, so both surfaces advertise the command.
		surfaces: ["tui", "gui"],
		handleTui: async (command, runtime) => {
			await runWithDetachedModeDraft(command, runtime, () =>
				runtime.ctx.handleGuidedGoalCommand(command.args || undefined, runtime.input),
			);
		},
	},
	{
		name: "loop",
		icon: "loop",
		description:
			"Toggle loop mode. While enabled, the next prompt you send re-submits after every yield. Esc cancels the current iteration; /loop again to disable.",
		inlineHint: "[count|duration] [prompt]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!runtime.ctx.loopModeEnabled) return statusLine("Loop", t("settings.off"));
			if (runtime.ctx.loopModePaused) return statusLine("Loop", t("commands.paused"));
			if (runtime.ctx.loopLimit)
				return statusLine("Loop", `${t("settings.on")} (${describeLoopLimitRuntime(runtime.ctx.loopLimit)})`);
			if (runtime.ctx.loopPrompt)
				return statusLine("Loop", `${t("settings.on")} (${t("commands.repeatingPrompt")})`);
			return statusLine("Loop", `${t("settings.on")} (${t("commands.waitingNextPrompt")})`);
		},

		handleTui: async (command, runtime) => {
			const prompt = await runtime.ctx.handleLoopCommand(command.args);
			runtime.ctx.editor.setText("");
			// Surface any inline prompt so the dispatcher returns it and the normal
			// submit flow runs the first loop iteration (recording it as the loop prompt).
			if (prompt) return { prompt };
		},
	},
	{
		name: "run-workflow",
		aliases: ["wf", "workflowz"],
		icon: "loop",
		description: "Run a project dynamic workflow (.musepi/workflows/*.ts) or an ad-hoc multi-subagent workflow",
		inlineHint: "[name [args] | list | <task>]",
		subcommands: [{ name: "list", description: "List discovered project workflows in .musepi/workflows/" }],
		allowArgs: true,
		handle: async (command, runtime) => {
			const rawArgs = command.args.trim();
			const discovery = await discoverWorkflows(runtime.cwd);
			if (!rawArgs || rawArgs.toLowerCase() === "list") {
				const lines: string[] = [];
				if (discovery.workflows.length === 0) {
					lines.push(`No project workflows found in ${WORKFLOWS_RELATIVE_DIR}.`);
				} else {
					lines.push(`Project workflows in ${WORKFLOWS_RELATIVE_DIR}:`);
					for (const wf of discovery.workflows) {
						const desc = wf.description ? ` — ${wf.description}` : "";
						const schemaTag = wf.argsSchema !== undefined ? " [argsSchema]" : "";
						lines.push(`  - ${wf.name}${desc}${schemaTag}`);
					}
				}
				if (discovery.warnings.length > 0) {
					lines.push(`Warnings (${discovery.warnings.length}):`);
					for (const w of discovery.warnings) {
						lines.push(`  - ${path.basename(w.filePath)}: ${w.message}`);
					}
				}
				lines.push("Usage: /run-workflow <name> [args] or /run-workflow <ad-hoc task description>");
				await runtime.output(lines.join("\n"));
				return commandConsumed();
			}

			const spaceIdx = rawArgs.search(/\s/);
			const firstToken = spaceIdx === -1 ? rawArgs : rawArgs.slice(0, spaceIdx);
			const rest = spaceIdx === -1 ? "" : rawArgs.slice(spaceIdx + 1).trim();
			const matched = discovery.workflows.find(w => w.name === firstToken || w.stem === firstToken);
			if (matched) {
				const prompt = rest
					? `Run project workflow \`${matched.name}\` using run_workflow with: ${rest}`
					: `Run project workflow \`${matched.name}\` using run_workflow.`;
				return { prompt };
			}
			return { prompt: `workflowz ${rawArgs}` };
		},
	},
	{
		name: "boost",
		icon: "rocket",
		description: "High-rigor execution with mandatory independent verification and repair loop",
		inlineHint: "[--verify <1-5>] <task>",
		allowArgs: true,
		handle: async (command, runtime) => {
			const parsed = parseBoostArgs(command.args);
			if (parsed.error) return usage(parsed.error, runtime);
			if (!parsed.task) return usage(BOOST_USAGE, runtime);
			return { prompt: buildBoostPrompt(parsed) };
		},
	},
	{
		name: "swarm",
		icon: "broadcast",
		description: "Coordinate bounded parallel workers over IRC SharedBoard with isolated edits",
		inlineHint: "[--workers <2-8>] [--board <id>] <task>",
		allowArgs: true,
		handle: async (command, runtime) => {
			const parsed = parseSwarmArgs(command.args);
			if (parsed.error) return usage(parsed.error, runtime);
			if (!parsed.task) return usage(SWARM_USAGE, runtime);
			return { prompt: buildSwarmPrompt(parsed) };
		},
	},
	{
		name: "teamwork",
		icon: "handoff",
		description: "Multi-role Planner -> Implementer -> Reviewer pipeline with optional approval gate",
		inlineHint: "[--gate] <task>",
		allowArgs: true,
		handle: async (command, runtime) => {
			const parsed = parseTeamworkArgs(command.args);
			if (parsed.error) return usage(parsed.error, runtime);
			if (!parsed.task) return usage(TEAMWORK_USAGE, runtime);
			return { prompt: buildTeamworkPrompt(parsed) };
		},
	},
	{
		name: "queue",
		icon: "inbox",
		description: "Queue a message for after the agent yields",
		inlineHint: "<message>",
		allowArgs: true,
		handleTui: async (command, runtime) => {
			await runtime.ctx.handleQueueCommand(command.args);
		},
	},
	{
		name: "model",
		aliases: ["models"],
		icon: "model",
		description: "Switch model for this session",
		acpDescription: "Show current model selection",
		getTuiAutocompleteDescription: runtime => {
			const model = runtime.ctx.session.model;
			return model
				? statusLine("Model", `${model.provider}/${model.id}`)
				: statusLine("Model", t("commands.noneSelected"));
		},

		handle: async (command, runtime) => {
			if (command.args) {
				const modelId = command.args.trim();
				const availableModels = runtime.session.getAvailableModels?.() ?? [];
				const match = availableModels.find(
					model => model.id === modelId || `${model.provider}/${model.id}` === modelId,
				);
				if (!match) {
					return usage(
						`Unknown model: ${modelId}. Use ACP \`session/setModel\` for picker-driven selection or list available models with /model.`,
						runtime,
					);
				}
				try {
					await runtime.session.setModel(match);
					await runtime.output(`Model set to ${match.provider}/${match.id}.`);
					await runtime.notifyTitleChanged?.();
					await runtime.notifyConfigChanged?.();
					return commandConsumed();
				} catch (err) {
					return usage(`Failed to set model: ${errorMessage(err)}`, runtime);
				}
			}

			const model = runtime.session.model;
			await runtime.output(
				model ? `Current model: ${model.provider}/${model.id}` : "No model is currently selected.",
			);
			return commandConsumed();
		},
		handleTui: (_command, runtime) => {
			runtime.ctx.showModelSelector();
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "switch",
		icon: "swap",
		description: "Switch model for this session (same as alt+p)",
		getTuiAutocompleteDescription: runtime => {
			const model = runtime.ctx.session.model;
			return model
				? statusLine("Model", `${model.provider}/${model.id}`)
				: statusLine("Model", t("commands.noneSelected"));
		},

		handleTui: (_command, runtime) => {
			runtime.ctx.showModelSelector({ temporaryOnly: true });
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "fast",
		icon: "fast",
		description: "Toggle priority service tier (OpenAI service_tier=priority, Anthropic speed=fast)",
		acpDescription: "Toggle fast mode",
		acpInputHint: "[on|off|status]",
		subcommands: [
			{ name: "on", description: "Enable fast mode" },
			{ name: "off", description: "Disable fast mode" },
			{ name: "status", description: "Show fast mode status" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => statusLine("Fast", t(formatFastModeStatus(runtime.ctx.session))),

		handle: async (command, runtime) => {
			const arg = command.args.toLowerCase();
			if (!arg || arg === "toggle") {
				const enabled = runtime.session.toggleFastMode();
				await runtime.output(`Fast mode ${enabled ? "enabled" : "disabled"}.`);
				return commandConsumed();
			}
			if (arg === "on") {
				const supported = runtime.session.setFastMode(true);
				await runtime.output(supported ? "Fast mode enabled." : "Fast mode is unavailable for the current model.");
				return commandConsumed();
			}
			if (arg === "off") {
				runtime.session.setFastMode(false);
				await runtime.output("Fast mode disabled.");
				return commandConsumed();
			}
			if (arg === "status") {
				await runtime.output(`Fast mode is ${formatFastModeStatus(runtime.session)}.`);
				return commandConsumed();
			}
			return usage("Usage: /fast [on|off|status]", runtime);
		},
		handleTui: (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (!arg || arg === "toggle") {
				const enabled = runtime.ctx.session.toggleFastMode();
				refreshStatusLine(runtime.ctx);
				runtime.ctx.showStatus(`Fast mode ${enabled ? "enabled" : "disabled"}.`);
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "on") {
				const supported = runtime.ctx.session.setFastMode(true);
				refreshStatusLine(runtime.ctx);
				runtime.ctx.showStatus(
					supported ? "Fast mode enabled." : "Fast mode is unavailable for the current model.",
				);
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "off") {
				runtime.ctx.session.setFastMode(false);
				refreshStatusLine(runtime.ctx);
				runtime.ctx.showStatus("Fast mode disabled.");
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "status") {
				runtime.ctx.showStatus(`Fast mode is ${formatFastModeStatus(runtime.ctx.session)}.`);
				runtime.ctx.editor.setText("");
				return;
			}
			runtime.ctx.showStatus("Usage: /fast [on|off|status]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "extended-context",
		description: "Toggle premium long-context windows",
		acpDescription: "Toggle extended context",
		acpInputHint: "[on|off|status]",
		subcommands: [
			{ name: "on", description: "Enable premium long-context windows" },
			{ name: "off", description: "Use standard-pricing context windows" },
			{ name: "status", description: "Show extended context status" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime =>
			`Extended context: ${formatExtendedContextStatus(runtime.ctx.settings)}`,
		handle: async (command, runtime) => {
			const output = applyExtendedContextCommand(runtime.settings, command.args);
			if (!output) return usage("Usage: /extended-context [on|off|status]", runtime);
			await runtime.output(output);
			return commandConsumed();
		},
		handleTui: (command, runtime) => {
			const output = applyExtendedContextCommand(runtime.ctx.settings, command.args);
			refreshStatusLine(runtime.ctx);
			runtime.ctx.showStatus(output ?? "Usage: /extended-context [on|off|status]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "computer",
		icon: "computer",
		description: "Toggle the native computer-use tool for this session",
		acpDescription: "Toggle computer use",
		acpInputHint: "[on|off|status]",
		subcommands: [
			{ name: "on", description: "Enable computer use for this session" },
			{ name: "off", description: "Disable computer use for this session" },
			{ name: "status", description: "Show computer use status" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime =>
			statusLine(
				"Computer",
				t(runtime.ctx.session.settings.get("computer.enabled") ? "settings.on" : "settings.off"),
			),

		handle: async (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (arg === "status") {
				await runtime.output(await formatComputerUseStatus(runtime.session));
				return commandConsumed();
			}
			if (!arg || arg === "toggle" || arg === "on" || arg === "off") {
				const enable = arg === "off" ? false : arg === "on" || !runtime.session.settings.get("computer.enabled");
				await runtime.output(await applyComputerUseToggle(runtime.session, enable));
				return commandConsumed();
			}
			return usage("Usage: /computer [on|off|status]", runtime);
		},
		handleTui: async (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (arg === "status") {
				runtime.ctx.showStatus(await formatComputerUseStatus(runtime.ctx.session));
				runtime.ctx.editor.setText("");
				return;
			}
			if (!arg || arg === "toggle" || arg === "on" || arg === "off") {
				const enable =
					arg === "off" ? false : arg === "on" || !runtime.ctx.session.settings.get("computer.enabled");
				runtime.ctx.showStatus(await applyComputerUseToggle(runtime.ctx.session, enable));
				runtime.ctx.editor.setText("");
				return;
			}
			runtime.ctx.showStatus("Usage: /computer [on|off|status]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "vision",
		icon: "eye",
		description: "Control the inspect_image vision-delegation tool for this session",
		acpDescription: "Toggle vision delegation",
		acpInputHint: "[on|off|auto|status]",
		subcommands: [
			{ name: "on", description: "Always expose inspect_image this session" },
			{ name: "off", description: "Never expose inspect_image this session" },
			{ name: "auto", description: "Follow inspect_image.mode (auto hides it for vision-capable models)" },
			{ name: "status", description: "Show inspect_image status" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => statusLine("Vision", t(runtime.ctx.session.inspectImageState().mode)),

		handle: async (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (arg === "status") {
				await runtime.output(formatVisionStatus(runtime.session));
				return commandConsumed();
			}
			if (arg === "on" || arg === "off" || arg === "auto") {
				await runtime.output(await applyVisionMode(runtime.session, arg));
				return commandConsumed();
			}
			return usage("Usage: /vision [on|off|auto|status]", runtime);
		},
		handleTui: async (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (arg === "status") {
				runtime.ctx.showStatus(formatVisionStatus(runtime.ctx.session));
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "on" || arg === "off" || arg === "auto") {
				runtime.ctx.showStatus(await applyVisionMode(runtime.ctx.session, arg));
				runtime.ctx.editor.setText("");
				return;
			}
			runtime.ctx.showStatus("Usage: /vision [on|off|auto|status]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "prewalk",
		aliases: ["orchestrator"],
		icon: "prewalk",
		description: "Toggle dual-model Orchestrator/Prewalk mode (pass 'off' to disarm or a model selector)",
		acpDescription: "Toggle Orchestrator/Prewalk",
		allowArgs: true,
		inlineHint: "[off | <model>]",
		handle: async (command, runtime) => {
			const arg = command.args.trim();
			if (arg.toLowerCase() === "off") {
				const disarmed = await runtime.session.disarmPrewalk();
				await runtime.output(disarmed ? "Orchestrator/Prewalk disarmed." : "Orchestrator/Prewalk is not active.");
				return commandConsumed();
			}
			const resolved = resolvePrewalkTarget({
				settings: runtime.settings,
				modelRegistry: runtime.session.modelRegistry,
				explicitTarget: arg || undefined,
			});
			if (!resolved.model) {
				return usage(resolved.error ?? "Execution model unavailable", runtime);
			}
			const mode = runtime.settings.get("prewalk.mode");
			const armed = runtime.session.armPrewalk(resolved.model, resolved.thinkingLevel, mode);
			if (armed) {
				await runtime.output(
					mode === "orchestrator"
						? `Orchestrator on: Planner runs read-only and calls orchestrator_handoff to dispatch ${resolved.model.provider}/${resolved.model.id}.`
						: `Prewalk on: switching to ${resolved.model.provider}/${resolved.model.id} at the next edit/write (todo-gated).`,
				);
			}
			return commandConsumed();
		},
	},
	{
		name: "preset",
		description: "Show or switch the session preset (mode); applied at startup via --preset <id>",
		allowArgs: true,
		inlineHint: "[use <id> | list]",
		subcommands: [
			{ name: "use", description: "Hot-switch the session preset (mode)", usage: "<id>" },
			{ name: "list", description: "List all presets (modes)" },
		],
		handle: async (command, runtime) => {
			const args = command.args.trim().split(/\s+/).filter(Boolean);
			// `/preset use <id>` — hot-switch via the modes v2 switcher.
			if (args[0] === "use") {
				const modeId = args[1];
				if (!modeId || !MODE_ID_PATTERN.test(modeId)) {
					return usage(t("commands.presetUseUsage"), runtime);
				}
				const result = await runtime.session.setMode(modeId, { hot: true });
				if (result.ok) {
					await runtime.output(t("commands.presetUseOk", modeId));
				} else {
					await runtime.output(t("commands.presetUseFail", modeId, result.error ?? "unknown error"));
				}
				return commandConsumed();
			}
			// `/preset list` — enumerate the modes dir (daemon modes.list parity,
			// in-process so it works without a daemon).
			if (args[0] === "list") {
				const { listModeIds } = await import("../presets/resolve");
				const dir = presetsDir();
				const ids = listModeIds(dir);
				const current = sessionHeaderPreset(runtime.sessionManager.getHeader());
				if (ids.length === 0) {
					await runtime.output(t("commands.presetListEmpty"));
				} else {
					await runtime.output(ids.map(id => (id === current ? `* ${id}` : `  ${id}`)).join("\n"));
				}
				return commandConsumed();
			}
			// Bare `/preset` — show the current session preset (mode).
			const modeId = sessionHeaderPreset(runtime.sessionManager.getHeader());
			if (!modeId) {
				await runtime.output(t("commands.presetSlashNone"));
			} else {
				await runtime.output(t("commands.presetSlashCurrent", modeId));
			}
			return commandConsumed();
		},
	},
	{
		name: "design",
		aliases: ["ds"],
		description: "Hot-switch this session to the design preset (alias of /preset use design)",
		allowArgs: false,
		handle: async (_command, runtime) => {
			// The onboarding "Design mode (new)" branch advertises `/design` as
			// one of the three entries into design mode — this is that entry.
			// Reuses the preset-use keys; no new i18n surface.
			const result = await runtime.session.setMode("design", { hot: true });
			if (result.ok) {
				await runtime.output(t("commands.presetUseOk", "design"));
			} else {
				await runtime.output(t("commands.presetUseFail", "design", result.error ?? "unknown error"));
			}
			return commandConsumed();
		},
	},
	{
		name: "modes",
		aliases: ["mode"],
		description: "Validate a preset (mode) file without saving",
		allowArgs: true,
		inlineHint: "validate <id>",
		subcommands: [{ name: "validate", description: "Validate one preset; no file writes" }],
		handle: async (command, runtime) => {
			const args = command.args.trim().split(/\s+/).filter(Boolean);
			if (args[0] !== "validate" || !args[1]) {
				return usage(t("commands.modesValidateUsage"), runtime);
			}
			const modeId = args[1]!;
			// Modes v2(§7):agent/用户自检形态 —— 纯校验不落盘。CLI 上下文没有
			// daemon 全量扩展列表,knownExtensions 传 undefined(跳过扩展存在性
			// 检查);结构/环/悬空引用始终校验,扩展存在性以 daemon modes.validate
			// RPC 为准。
			if (!MODE_ID_PATTERN.test(modeId)) {
				await runtime.output(t("commands.modesValidateFail", modeId, `invalid mode id: ${modeId}`));
				return commandConsumed();
			}
			const dir = presetsDir();
			const errors: string[] = [];
			try {
				const def = loadModeFile(dir, modeId);
				if (!def) errors.push(`mode "${modeId}" not found`);
				else {
					errors.push(...validateMode(def, { knownExtensions: undefined }));
					resolveMode(modeId, mid => loadModeFile(dir, mid), { knownExtensions: undefined });
				}
			} catch (error) {
				errors.push(String((error as Error).message));
			}
			await runtime.output(
				errors.length > 0
					? t("commands.modesValidateFail", modeId, errors.join("; "))
					: t("commands.modesValidateOk", modeId),
			);
			return commandConsumed();
		},
	},
];
