import { type Type, type } from "@musepi/musepi-type";
import type {
	AgentTool,
	AgentToolContext,
	AgentToolResult,
	AgentToolUpdateCallback,
	ToolApprovalDecision,
} from "@musepi/pi-agent-core";
import type { Model } from "@musepi/pi-ai";
import { isClaudeModelId } from "@musepi/pi-catalog/identity";
import type { DesktopCapabilities } from "@musepi/pi-natives";
import { once, prompt } from "@musepi/pi-utils";
import { callSessionTool } from "../eval/js/tool-bridge";
import computerDescription from "../prompts/tools/computer.md" with { type: "text" };
import { enforceInlineByteCap } from "../session/streaming-output";
import { truncateForPrompt } from "./approval";
import { managedBrowserEnabled } from "./browser/managed-bridge";
import { applicationProviders } from "./computer/app-provider";
import { taskFromComputerCode } from "./computer/holder";
import type {
	ComputerInputEvent,
	ComputerScreenshot,
	ComputerSessionSnapshot,
	ComputerViewerFrame,
} from "./computer/protocol";
import { type ComputerController, ComputerSupervisor, registerComputerController } from "./computer/supervisor";
import type { ToolSession } from "./index";
import { ToolError, throwIfAborted } from "./tool-errors";
import { clampTimeout } from "./tool-timeouts";

// Image transports that cannot preserve native screenshot detail resize frames
// without returning transformed dimensions. Keep their native coordinate frames
// below the empirically verified threshold so pointer actions match what the
// model sees. Claude paths predate the resolved transport capability and retain
// their established model-family fallback.
const COORDINATE_SAFE_MAX_CAPTURE_WIDTH = 1280;
const COORDINATE_SAFE_MAX_CAPTURE_HEIGHT = 896;

function usesCoordinateSafeImageSizing(model: Model | undefined): boolean {
	if (!model) return false;
	const compat = model.compat;
	return (
		(!!compat && "supportsImageDetailOriginal" in compat && compat.supportsImageDetailOriginal === false) ||
		isClaudeModelId(model.id) ||
		(model.requestModelId !== undefined && isClaudeModelId(model.requestModelId)) ||
		(typeof model.name === "string" && /^claude(?:\s|$)/i.test(model.name))
	);
}

interface ComputerToolInput {
	code: string;
	read_only?: boolean;
	timeout?: number;
}

type ComputerSchema = Type<ComputerToolInput>;

const getComputerSchema: () => ComputerSchema = once(() =>
	type({
		code: type("string").describe(
			"JavaScript executed in the persistent computer session; top-level await allowed; `desktop`, `wait`, `assert` in scope",
		),
		"read_only?": type("boolean").describe(
			"true = inspection only: screenshots and ax reads allowed, all input/mutation blocked",
		),
		"timeout?": type("number").describe("run budget in seconds"),
		"+": "reject",
	}),
);

/** Renderer and artifact metadata produced by a computer tool run. */
export interface ComputerToolDetails {
	code?: string;
	readOnly?: boolean;
	screenshots: ComputerScreenshot[];
	returnValue?: string;
	backend?: string;
	capturePermission?: string;
	inputPermission?: string;
	axPermission?: string;
	/** Desktop input actions streamed during the run (glow overlay). */
	inputEvents?: ComputerInputEvent[];
	/** Latest picture-in-picture preview frame; never model-visible. */
	viewer?: ComputerViewerFrame;
}

/** Creates the session-scoped controller used by the computer tool. */
export type ComputerControllerFactory = (session: ToolSession) => ComputerController;
/** Maps inspection-only runs to read approval and all other runs to execution approval. */
export function computerApproval(args: unknown): ToolApprovalDecision {
	if (args === null || typeof args !== "object" || !("read_only" in args)) return "exec";
	return args.read_only === true ? "read" : "exec";
}

/**
 * Approval decision at a per-bot computer tier (#W364-2): the `full` tier
 * skips the computer-tool approval prompt at both capability tiers
 * (read/exec) — the tier gradient inside the worker is untouched, and an
 * explicit user `deny` still wins downstream in `resolveApproval`.
 * Every other tier (and an unset tier) keeps the plain tier decision.
 */
export function computerApprovalAtLevel(level: unknown, args: unknown): ToolApprovalDecision {
	const tier = computerApproval(args) as "read" | "exec";
	if (level === "full") return { tier, policy: "allow" };
	return tier;
}

/** Executes persistent desktop JavaScript through one lazy worker session. */
export class ComputerTool implements AgentTool<ComputerSchema, ComputerToolDetails> {
	readonly name = "computer";
	readonly label = "Computer";
	readonly loadMode = "essential" as const;
	readonly concurrency = "exclusive" as const;
	readonly summary = "Control the host desktop with persistent JavaScript and OS accessibility APIs";
	readonly strict = false;
	readonly approval = (args: unknown): ToolApprovalDecision =>
		computerApprovalAtLevel(this.session.settings.get("computer.level"), args);
	readonly formatApprovalDetails = (args: unknown): string[] => {
		if (args === null || typeof args !== "object") return [""];
		const code = "code" in args && typeof args.code === "string" ? args.code : "";
		return [
			...("read_only" in args && args.read_only === true ? ["read-only"] : []),
			...truncateForPrompt(code, 2_000).split("\n"),
		];
	};

	readonly #controller: ComputerController;
	readonly #unregisterOwner: () => void;
	#closed = false;
	#description?: string;

	constructor(
		readonly session: ToolSession,
		createController: ComputerControllerFactory = currentSession =>
			new ComputerSupervisor(currentSession, undefined, undefined, callSessionTool),
	) {
		this.#controller = createController(session);
		this.#unregisterOwner = registerComputerController(
			session.getEvalKernelOwnerId?.() ?? undefined,
			this.#controller,
		);
	}

	get parameters(): ComputerSchema {
		return getComputerSchema();
	}

	get description(): string {
		// The embedded-browser caveat only applies where a managed browser
		// channel exists (the desktop app); a CLI run has no such panel.
		this.#description ??= prompt.render(computerDescription, {
			managedBrowser: managedBrowserEnabled(this.session.settings),
		});
		return this.#description;
	}

	async execute(
		_toolCallId: string,
		params: ComputerToolInput,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<ComputerToolDetails>,
		_context?: AgentToolContext,
	): Promise<AgentToolResult<ComputerToolDetails>> {
		throwIfAborted(signal);
		if (this.#closed) throw new ToolError("Computer session is closed");
		// Per-bot tier `off`: refuse before any script runs (the worker's
		// per-action guard covers the other tiers). The global
		// `computer.enabled` switch already short-circuited tool appearance
		// upstream — this pin only ever narrows further.
		const workSurface = this.session.settings.get("session.workSurface");
		if (workSurface === "off" || workSurface === "browser") {
			throw new ToolError(
				workSurface === "off"
					? 'computer is turned off for this bot (workSurface "off"); do not retry desktop or browser actions or claim to have opened any screen'
					: 'computer is unavailable for this bot because workSurface is "browser" (built-in browser only); use the browser tool or ask the user to change Works on in Bot settings',
			);
		}
		if (this.session.settings.get("computer.level") === "off") {
			throw new ToolError(
				'computer is turned off for this bot (computer level "off"); do not retry desktop actions in this session',
			);
		}

		const timeoutSeconds = clampTimeout("computer", params.timeout, this.session.settings.get("tools.maxTimeout"));
		const coordinateSafe = usesCoordinateSafeImageSizing(this.session.getActiveModel?.());
		const configuredMaxWidth = this.session.settings.get("computer.maxWidth");
		const configuredMaxHeight = this.session.settings.get("computer.maxHeight");
		// A GUI update callback is the only viewer subscriber; without one (CLI
		// runs) the worker never issues a preview capture. `computer.glow` and
		// `computer.viewer` are independent: glow paints the host desktop,
		// viewer paints the chat's picture-in-picture. The plugin's
		// `computer.blockPreview` preference vetoes the preview on top of the
		// viewer setting.
		const viewerEnabled =
			this.session.viewerSurface === true &&
			_onUpdate !== undefined &&
			this.session.settings.get("computer.viewer") !== false &&
			this.session.settings.get("computer.blockPreview") !== true;
		const snapshot: ComputerSessionSnapshot = {
			cwd: this.session.cwd,
			sessionId: this.session.getEvalSessionId?.() ?? this.session.getSessionId?.() ?? "computer",
			captureMaxWidth: coordinateSafe
				? Math.min(configuredMaxWidth, COORDINATE_SAFE_MAX_CAPTURE_WIDTH)
				: configuredMaxWidth,
			captureMaxHeight: coordinateSafe
				? Math.min(configuredMaxHeight, COORDINATE_SAFE_MAX_CAPTURE_HEIGHT)
				: configuredMaxHeight,
			display: this.session.settings.get("computer.display") ?? "all",
			readOnly: !!params.read_only,
			backgroundFallback: this.session.settings.get("computer.backgroundFallback") ?? "takeover",
			blockSystemInput: this.session.settings.get("computer.blockSystemInput") === true,
			computerLevel: this.session.settings.get("computer.level"),
			applicationProvider: applicationProviders.providerName,
			viewer: viewerEnabled,
			appConsent: true,
		};
		// One frame and one action are retained for the run so every partial
		// result is self-contained: the GUI replaces partials wholesale, and a
		// frame update must not drop the action it was rendered with.
		let lastFrame: ComputerViewerFrame | undefined;
		let lastInput: ComputerInputEvent | undefined;
		const publish = (): void => {
			_onUpdate?.({
				content: [],
				details: {
					screenshots: [],
					...(lastInput ? { inputEvents: [lastInput] } : {}),
					...(viewerEnabled && lastFrame ? { viewer: lastFrame } : {}),
				},
			});
		};
		const run = await this.#controller.run(
			params.code,
			timeoutSeconds * 1000,
			snapshot,
			signal,
			(event: ComputerInputEvent): void => {
				// Stream each desktop input action as a tool update — the
				// GUI's glow overlay highlights the operation target live.
				// The partialResult carries only details (no content), so
				// nothing model-visible is rendered.
				lastInput = event;
				publish();
			},
			(frame: ComputerViewerFrame): void => {
				// Preview frames ride the same details-only bypass; they never
				// reach `run.displays`, which is the model-visible surface.
				lastFrame = frame;
				publish();
			},
			// Cross-session holder identity (W337): bot sessions name their
			// bot; other sessions fall back to their session id. The task
			// line (#W384) is the code's leading intent comment when the
			// model wrote one; the registry sanitizes it before display.
			{
				botId: this.session.botId ?? snapshot.sessionId,
				level: snapshot.computerLevel,
				task: taskFromComputerCode(params.code),
			},
		);
		throwIfAborted(signal);

		const details: ComputerToolDetails = {
			code: params.code,
			readOnly: snapshot.readOnly,
			screenshots: run.screenshots,
		};
		if (run.returnValue !== undefined) details.returnValue = stringifyReturnValue(run.returnValue);
		populateCapabilityDetails(details, run.capabilities);

		const textBlocks = run.displays
			.filter((content): content is { type: "text"; text: string } => content.type === "text")
			.map(content => content.text);
		if (details.returnValue !== undefined) textBlocks.push(details.returnValue);
		if (!textBlocks.length && !run.displays.some(content => content.type === "image")) {
			textBlocks.push("Ran computer code");
		}
		const textOnly = textBlocks.join("\n");
		const cappedText = await enforceInlineByteCap(textOnly, {
			saveArtifact: full => saveComputerOutputArtifact(this.session, full),
		});
		const images = run.displays
			.filter(content => content.type === "image")
			.map(content => ({ ...content, detail: "original" as const }));
		const content = [...(cappedText ? [{ type: "text" as const, text: cappedText }] : []), ...images];
		return { content, details };
	}

	async capabilities(): Promise<DesktopCapabilities | undefined> {
		if (this.#closed) return undefined;
		return await this.#controller.capabilities();
	}

	async close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#unregisterOwner();
		await this.#controller.close();
	}
}

function stringifyReturnValue(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function populateCapabilityDetails(details: ComputerToolDetails, capabilities: DesktopCapabilities | undefined): void {
	if (!capabilities) return;
	details.backend = capabilities.backend;
	details.capturePermission = capabilities.capturePermission;
	details.inputPermission = capabilities.inputPermission;
	details.axPermission = capabilities.axPermission;
}

/** Persist over-cap computer run output as a session artifact; mirrors the browser run save path. */
async function saveComputerOutputArtifact(session: ToolSession, fullText: string): Promise<string | undefined> {
	try {
		const alloc = await session.allocateOutputArtifact?.("computer-original");
		if (!alloc?.path || !alloc.id) return undefined;
		await Bun.write(alloc.path, fullText);
		return alloc.id;
	} catch {
		return undefined;
	}
}
