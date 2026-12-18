import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { createAutoresearchExtension } from "@musepi/pi-coding-agent/autoresearch";
import { closeAllAutoresearchStorages, openAutoresearchStorage } from "@musepi/pi-coding-agent/autoresearch/storage";
import type {
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	ExtensionContext,
	ExtensionHandler,
	PluginAPI,
	SessionStartEvent,
} from "@musepi/pi-coding-agent/extensibility/extensions";
import * as git from "@musepi/pi-coding-agent/utils/git";
import { TempDir } from "@musepi/pi-utils";

// Reproduces issue #3665: when the upstream system prompt resolution leaves
// `event.systemPrompt` unset, the autoresearch handler must still render its
// own block instead of crashing with `event.systemPrompt.join is not a function`.

interface CapturedHandlers {
	session_start?: ExtensionHandler<SessionStartEvent>;
	before_agent_start?: ExtensionHandler<BeforeAgentStartEvent, BeforeAgentStartEventResult>;
}

function buildHarness(): { handlers: CapturedHandlers; activeTools: string[] } {
	const handlers: CapturedHandlers = {};
	const activeTools: string[] = [];
	const api = {
		appendEntry(): void {},
		exec: async () => ({ code: 0, stderr: "", stdout: "" }),
		on(event: string, handler: ExtensionHandler<unknown, unknown>): void {
			(handlers as Record<string, ExtensionHandler<unknown, unknown>>)[event] = handler;
		},
		commands: { register(): void {}, registerShortcut(): void {} },
		tools: { register(): void {} },
		getActiveTools: (): string[] => [...activeTools],
		setActiveTools: async (names: string[]): Promise<void> => {
			activeTools.splice(0, activeTools.length, ...names);
		},
		sendUserMessage(): void {},
		toolManagement: {
			getActiveTools: (): string[] => [...activeTools],
			setActiveTools: async (names: string[]): Promise<void> => {
				activeTools.splice(0, activeTools.length, ...names);
			},
			getAllTools: () => [],
			getCommands: () => [],
		},
		sessionActions: {
			appendEntry(): void {},
			sendMessage(): void {},
			sendUserMessage(): void {},
		},
		sendMessage(): void {},
	} as unknown as PluginAPI;
	createAutoresearchExtension(api);
	return { handlers, activeTools };
}

function makeCtx(cwd: string): ExtensionContext {
	return {
		cwd,
		hasUI: false,
		hasPendingMessages: () => false,
		sessionManager: {
			getSessionId: () => "session-bas-test",
			getBranch: () => [
				{
					type: "custom",
					customType: "autoresearch-control",
					id: "ctrl-1",
					parentId: null,
					timestamp: new Date(0).toISOString(),
					data: { mode: "on", goal: "speed up the thing" },
				},
			],
		},
	} as unknown as ExtensionContext;
}

describe("autoresearch before_agent_start handler", () => {
	let dbDir: TempDir;
	let cwdDir: TempDir;

	beforeEach(() => {
		dbDir = TempDir.createSync("@pi-autoresearch-bas-test-");
		process.env.MUSEPI_AUTORESEARCH_DB_DIR = dbDir.path();
		cwdDir = TempDir.createSync("@pi-autoresearch-bas-cwd-");
		vi.spyOn(git.branch, "current").mockResolvedValue("autoresearch/test");
		vi.spyOn(git.repo, "root").mockResolvedValue(cwdDir.path());
	});

	afterEach(() => {
		delete process.env.MUSEPI_AUTORESEARCH_DB_DIR;
		closeAllAutoresearchStorages();
		cwdDir.removeSync();
		dbDir.removeSync();
		vi.restoreAllMocks();
	});

	it("renders an autoresearch block when event.systemPrompt is undefined (issue #3665)", async () => {
		const { handlers } = buildHarness();
		if (!handlers.session_start || !handlers.before_agent_start) {
			throw new Error("Autoresearch extension should register both session_start and before_agent_start");
		}

		const ctx = makeCtx(cwdDir.path());
		await handlers.session_start({ type: "session_start" } as SessionStartEvent, ctx);

		// Crash repro: upstream leaves event.systemPrompt unset; handler must
		// not throw, and the rendered block must still contain the autoresearch
		// header so the model gets its mode-specific instructions.
		const event = {
			type: "before_agent_start",
			prompt: "kick off",
			images: undefined,
			systemPrompt: undefined,
		} as unknown as BeforeAgentStartEvent;

		const result = (await handlers.before_agent_start(event, ctx)) as BeforeAgentStartEventResult;
		expect(result).toBeDefined();
		expect(Array.isArray(result.systemPrompt)).toBe(true);
		const blocks = result.systemPrompt as string[];
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toContain("Autoresearch Mode");
	});

	it("joins event.systemPrompt blocks into the rendered base prompt", async () => {
		const { handlers } = buildHarness();
		if (!handlers.session_start || !handlers.before_agent_start) {
			throw new Error("Autoresearch extension should register both session_start and before_agent_start");
		}

		const ctx = makeCtx(cwdDir.path());
		await handlers.session_start({ type: "session_start" } as SessionStartEvent, ctx);

		const event: BeforeAgentStartEvent = {
			type: "before_agent_start",
			prompt: "kick off",
			systemPrompt: ["alpha block", "beta block"],
		};

		const result = (await handlers.before_agent_start(event, ctx)) as BeforeAgentStartEventResult;
		expect(result).toBeDefined();
		const rendered = (result.systemPrompt as string[])[0];
		expect(rendered.startsWith("alpha block\n\nbeta block")).toBe(true);
	});

	it("renders recorded session constraints into the injected prompt", async () => {
		const storage = await openAutoresearchStorage(cwdDir.path());
		storage.openSession({
			name: "constrained probe",
			goal: "speed up",
			primaryMetric: "ms",
			metricUnit: "ms",
			direction: "lower",
			preferredCommand: "bash autoresearch.sh",
			branch: "autoresearch/test",
			baselineCommit: "abc123",
			maxIterations: null,
			scopePaths: [],
			offLimits: [],
			constraints: ["no public api change", "keep dependencies pinned"],
			secondaryMetrics: [],
		});
		const { handlers } = buildHarness();
		if (!handlers.session_start || !handlers.before_agent_start) {
			throw new Error("Autoresearch extension should register both session_start and before_agent_start");
		}
		const ctx = makeCtx(cwdDir.path());
		await handlers.session_start({ type: "session_start" } as SessionStartEvent, ctx);
		const event: BeforeAgentStartEvent = {
			type: "before_agent_start",
			prompt: "kick off",
			systemPrompt: ["base"],
		};
		const result = (await handlers.before_agent_start(event, ctx)) as BeforeAgentStartEventResult;
		const rendered = (result.systemPrompt as string[])[0];
		expect(rendered).toContain("Recorded constraints");
		expect(rendered).toContain("- no public api change");
		expect(rendered).toContain("- keep dependencies pinned");
	});
});
