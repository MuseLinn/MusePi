import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBot, writeBotAvatarPhoto } from "../../src/bots/store";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { LocalAgentsService } from "../../src/local-agents/service";

interface TraySession {
	id: string;
}

interface TrayApproval {
	id: string;
	sessionId: string;
}

function liveSession(
	streaming: boolean,
	approvals: Map<string, { tool: string; prompt: string }>,
	extra: { asks?: Map<string, unknown>; tools?: Map<string, { toolName: string }> } = {},
) {
	return {
		agentSession: {
			isStreaming: streaming,
			sessionManager: { getSessionName: () => null },
		},
		approvals: { pending: approvals, pendingAsks: extra.asks ?? new Map() },
		activeToolCalls: extra.tools ?? new Map(),
		view: { snapshot: () => ({ state: { isStreaming: streaming } }) },
		pauseGate: { paused: false },
		autoTitle: false,
	};
}

describe("tray.state ambient session projection", () => {
	test("lists and counts only main sessions but retains auxiliary approvals", async () => {
		const rows = [
			{ sessionId: "main", createdAt: Date.now(), updatedAt: Date.now(), messageCount: 2, cwd: "", title: "Main" },
			{
				sessionId: "child",
				createdAt: Date.now(),
				updatedAt: Date.now(),
				messageCount: 4,
				cwd: "",
				title: "Child",
				subagent: true,
			},
			{
				sessionId: "advisor",
				createdAt: Date.now(),
				updatedAt: Date.now(),
				messageCount: 1,
				cwd: "",
				title: "Advisor",
				advisor: true,
			},
		];
		const lives = new Map([
			["main", liveSession(true, new Map())],
			["child", liveSession(true, new Map([["approval-child", { tool: "bash", prompt: "Run a child command" }]]))],
			["advisor", liveSession(false, new Map())],
		]);
		const host = {
			cwd: () => process.cwd(),
			knownSessions: async () => rows,
			sessions: () => [...lives.keys()],
			get: (id: string) => lives.get(id),
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setBotRoutineDisabler: () => {},
			// No roster on disk: the tray Bots projection reads an empty
			// agent dir and ships an empty list (pure ordering is covered
			// by tray-bots.test.ts).
			agentDir: () => "/nonexistent-tray-test-agent-dir",
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "tray-test", send: () => {} } as DaemonConnection;

		const result = (await server.handle("tray.state", undefined, conn)) as {
			sessions: TraySession[];
			activeCount: number;
			approvals: TrayApproval[];
			bots: unknown[];
		};

		expect(result.sessions.map(session => session.id)).toEqual(["main"]);
		expect(result.activeCount).toBe(1);
		expect(result.approvals).toEqual([expect.objectContaining({ id: "approval-child", sessionId: "child" })]);
		// The snapshot carries the recent-Bots projection (empty here: the
		// mock host has no roster on disk) instead of omitting the field.
		expect(result.bots).toEqual([]);
	});

	test("session.list exposes background attention and the active tool", async () => {
		const rows = [
			{
				sessionId: "blocked",
				createdAt: Date.now(),
				updatedAt: Date.now(),
				messageCount: 2,
				cwd: "",
				title: "Blocked",
			},
			{
				sessionId: "working",
				createdAt: Date.now(),
				updatedAt: Date.now(),
				messageCount: 3,
				cwd: "",
				title: "Working",
			},
		];
		const lives = new Map([
			[
				"blocked",
				liveSession(true, new Map([["approval-1", { tool: "bash", prompt: "Run" }]]), {
					asks: new Map([["ask-1", {}]]),
					tools: new Map([["tool-1", { toolName: "grep" }]]),
				}),
			],
			["working", liveSession(true, new Map(), { tools: new Map([["tool-2", { toolName: "edit" }]]) })],
		]);
		const host = {
			cwd: () => process.cwd(),
			knownSessions: async () => rows,
			sessions: () => [...lives.keys()],
			get: (id: string) => lives.get(id),
			setCollabToolProvider: () => {},
			setScheduledTaskProvider: () => {},
			setOnExtensionNotification: () => {},
			setPluginManagementProvider: () => {},
			setOnBotsChanged: () => {},
			setBotRoutineDisabler: () => {},
			// No roster on disk: the tray Bots projection reads an empty
			// agent dir and ships an empty list (pure ordering is covered
			// by tray-bots.test.ts).
			agentDir: () => "/nonexistent-tray-test-agent-dir",
			setMcpAuthFlow: () => {},
			setConnectorConnectPort: () => {},
		} as unknown as DaemonSessionHost;
		const server = new DaemonServer(host);
		const conn = { id: "session-list-test", send: () => {} } as DaemonConnection;
		const result = (await server.handle("session.list", undefined, conn)) as Array<{
			id: string;
			presence?: {
				phase: string;
				pendingApprovals: number;
				pendingQuestions: number;
				activeTool: string | null;
			};
		}>;

		expect(result.find(row => row.id === "blocked")).toMatchObject({
			presence: {
				phase: "awaiting-approval",
				pendingApprovals: 1,
				pendingQuestions: 1,
				activeTool: "grep",
			},
		});
		expect(result.find(row => row.id === "working")).toMatchObject({
			presence: {
				phase: "tool",
				pendingApprovals: 0,
				pendingQuestions: 0,
				activeTool: "edit",
			},
		});

		expect(await server.handle("session.presence", { sessionId: "blocked" }, conn)).toMatchObject({
			sessionId: "blocked",
			phase: "awaiting-approval",
			pendingApprovals: 1,
			pendingQuestions: 1,
			activeTool: "grep",
		});
	});

	test("tray.state populates photoSrc only for bots wearing avatar=photo with a stored photo", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "musepi-tray-photo-"));
		try {
			const photoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
			writeBot(
				{
					id: "pic-bot",
					name: "PicBot",
					avatar: "photo",
					color: "#7c3aed",
				},
				agentDir,
			);
			writeBotAvatarPhoto("pic-bot", photoBytes, "image/png", agentDir);
			writeBot(
				{
					id: "pet-bot",
					name: "小紫 copy",
					avatar: "pet/star",
					color: "#7c3aed",
					mascotFaceColor: "white",
					material: "matte",
					defaultMood: "listening",
				},
				agentDir,
			);

			const host = {
				cwd: () => process.cwd(),
				knownSessions: async () => [],
				sessions: () => [],
				get: () => undefined,
				botActivity: () => null,
				setCollabToolProvider: () => {},
				setScheduledTaskProvider: () => {},
				setOnExtensionNotification: () => {},
				setPluginManagementProvider: () => {},
				setOnBotsChanged: () => {},
				setBotRoutineDisabler: () => {},
				agentDir: () => agentDir,
				setMcpAuthFlow: () => {},
				setConnectorConnectPort: () => {},
			} as unknown as DaemonSessionHost;
			const server = new DaemonServer(host);
			const conn = { id: "tray-photo-test", send: () => {} } as DaemonConnection;

			const result = (await server.handle("tray.state", undefined, conn)) as {
				bots: Array<{
					id: string;
					avatar?: string;
					photoSrc?: string;
					mascotFaceColor?: string;
					material?: string;
					defaultMood?: string;
				}>;
			};

			const pic = result.bots.find(b => b.id === "pic-bot");
			const pet = result.bots.find(b => b.id === "pet-bot");
			expect(pic?.photoSrc).toBe(`data:image/png;base64,${Buffer.from(photoBytes).toString("base64")}`);
			expect(pet?.photoSrc).toBeUndefined();
			expect(pet).toMatchObject({
				avatar: "pet/star",
				mascotFaceColor: "white",
				material: "matte",
				defaultMood: "listening",
			});
		} finally {
			rmSync(agentDir, { recursive: true, force: true });
		}
	});

	test("tray.state surfaces builtin and local-cli subscription reports without a live session and caches polls", async () => {
		let builtinCalls = 0;
		let localCalls = 0;
		const now = Date.now();
		const localSpy = spyOn(LocalAgentsService.prototype, "quotaReports").mockImplementation(async () => {
			localCalls += 1;
			return [
				{
					provider: "codex",
					fetchedAt: now,
					limits: [
						{
							id: "codex-5h",
							label: "5-hour",
							scope: { provider: "codex", accountId: "work", windowId: "5h" },
							window: { id: "5h", label: "5-hour", resetsAt: now + 7_200_000 },
							amount: { unit: "percent", used: 62, usedFraction: 0.62, remainingFraction: 0.38 },
						},
					],
					metadata: {
						source: "local-cli",
						engineId: "codex",
						engineName: "Codex",
						route: "codex:work",
						profileName: "Work",
						planType: "pro",
					},
				},
			];
		});
		try {
			const host = {
				cwd: () => process.cwd(),
				knownSessions: async () => [],
				sessions: () => [],
				get: () => undefined,
				ensureRegistry: async () => ({
					authStorage: {
						fetchUsageReports: async () => {
							builtinCalls += 1;
							return [
								{
									provider: "anthropic",
									fetchedAt: now,
									limits: [
										{
											id: "anth-5h",
											label: "5-hour",
											scope: { accountId: "org-1", windowId: "5h" },
											window: { id: "5h", label: "5-hour", resetsAt: now + 3_600_000 },
											amount: { unit: "percent", used: 35, usedFraction: 0.35 },
										},
									],
									metadata: { email: "dev@example.com", planType: "max" },
								},
							];
						},
						getAll: () => ({}),
						usageProviderFor: () => undefined,
						revalidateCredentials: async () => {},
						listDisabledCredentials: async () => [],
					},
				}),
				setCollabToolProvider: () => {},
				setScheduledTaskProvider: () => {},
				setOnExtensionNotification: () => {},
				setPluginManagementProvider: () => {},
				setOnBotsChanged: () => {},
				setBotRoutineDisabler: () => {},
				agentDir: () => "/nonexistent-tray-test-agent-dir",
				setMcpAuthFlow: () => {},
				setConnectorConnectPort: () => {},
			} as unknown as DaemonSessionHost;
			const server = new DaemonServer(host);
			const conn = { id: "tray-usage-test", send: () => {} } as DaemonConnection;

			const first = (await server.handle("tray.state", undefined, conn)) as {
				usage?: {
					reports?: Array<{ provider: string; metadata?: Record<string, unknown> }>;
					plans?: Array<{ provider: string; label: string }>;
					accounts?: Array<{ provider: string; plan?: string; windows: Array<{ label: string }> }>;
				} | null;
			};
			const second = (await server.handle("tray.state", undefined, conn)) as typeof first;

			expect(builtinCalls).toBe(1);
			expect(localCalls).toBe(1);
			expect(first.usage?.reports).toHaveLength(2);
			expect(first.usage?.reports?.[0]).toMatchObject({
				provider: "anthropic",
				metadata: { source: "builtin", email: "dev@example.com", planType: "max" },
			});
			expect(first.usage?.reports?.[1]).toMatchObject({
				provider: "codex",
				metadata: { source: "local-cli", engineName: "Codex", profileName: "Work", planType: "pro" },
			});
			expect(first.usage?.plans).toEqual([
				{ provider: "anthropic", label: "max" },
				{ provider: "Codex", label: "pro" },
			]);
			expect(first.usage?.accounts?.map(a => a.provider)).toEqual(["anthropic", "Codex"]);
			expect(second.usage?.reports).toEqual(first.usage?.reports);
		} finally {
			localSpy.mockRestore();
		}
	});
});
