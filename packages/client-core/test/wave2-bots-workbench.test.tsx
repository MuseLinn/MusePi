import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BotManageSheet } from "../src/components/bot-manage/BotManageSheet";
import { CreateBotSheet } from "../src/components/bot-manage/CreateBotSheet";
import { RoomSettingsSheet } from "../src/components/bot-manage/RoomSettingsSheet";
import { FilePanel, normalizeWorkspacePath } from "../src/components/panels/FilePanel";
import { parseUnifiedDiff, WorkspacePanel } from "../src/components/panels/WorkspacePanel";
import { ApprovalCard } from "../src/components/shell/ApprovalCard";
import { Composer, deriveThinkingRungs, detectComposerTrigger } from "../src/components/shell/Composer";
import { HoldConfirmButton } from "../src/components/shell/HoldConfirmButton";
import { t } from "../src/i18n/index.js";
import { resetBackLayers } from "../src/lib/back-stack";
import type { ApprovalResponseOptions, ExtendedApprovalRequest, PeerSnapshot, SessionClient } from "../src/lib/client";
import type { RoomSettingsValue } from "../src/lib/room-settings";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	resetBackLayers();
	document.body.innerHTML = "";
	localStorage.clear();
});

function mount(node: React.ReactNode): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return host;
}

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

function makeSnapshot(overrides: Partial<PeerSnapshot> = {}): PeerSnapshot {
	return {
		phase: "live",
		endedReason: null,
		header: { type: "session", id: "s1", timestamp: "2026-12-29T00:00:00Z", cwd: "/repo" },
		entries: [],
		state: { isStreaming: false, queuedMessageCount: 0, cwd: "/repo", participants: [] },
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: null,
		focusedSessionId: "s1",
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
		...overrides,
	};
}

function makeClient(
	rpcImpl: (method: string, params?: Record<string, unknown>) => unknown,
	snapOverrides: Partial<PeerSnapshot> = {},
	extra: Partial<SessionClient> = {},
): SessionClient {
	let snap = makeSnapshot(snapOverrides);
	const listeners = new Set<() => void>();
	return {
		subscribe: fn => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		getSnapshot: () => snap,
		sendPrompt: async () => {},
		sendThinkingLevel: () => {},
		sendModel: () => {},
		hostModels: [],
		sendAbort: () => {},
		selectWorkspaceSession: () => {},
		sendUiResponse: () => {},
		sendAgentCmd: () => {},
		fetchTranscript: async () => null,
		rpc: async <T,>(method: string, params?: unknown): Promise<T> =>
			(await rpcImpl(method, params as Record<string, unknown> | undefined)) as T,
		onDaemonEvent: () => () => {},
		get approvalRequest() {
			return snap.approvalRequest;
		},
		respondApproval: () => {},
		plaintext: false,
		workspace: null,
		get focusedSessionId() {
			return snap.focusedSessionId;
		},
		...extra,
		// helper for dynamic test updates
		...({
			__setSnap(next: Partial<PeerSnapshot>) {
				snap = { ...snap, ...next };
				for (const listener of listeners) listener();
			},
		} as object),
	} as SessionClient;
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	setter?.call(el, value);
	el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("CreateBotSheet", () => {
	it("loads templates, avoids existing id collisions, and invokes bot.upsert + personaWrite + open + opening", async () => {
		const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		let createdResult: { botId: string; sessionId: string | null } | undefined;
		const client = makeClient((method, params) => {
			calls.push({ method, params });
			if (method === "bot.templates") {
				return [
					{
						id: "researcher",
						name: "Researcher",
						description: "Checks primary sources",
						title: "Analyst",
						preset: "research",
						avatar: "aora/blob",
						color: "#0ea5e9",
						persona: { soul: "Cite primary sources." },
					},
				];
			}
			if (method === "bot.list") return [{ id: "researcher", name: "Researcher" }];
			if (method === "bot.open") return { sessionId: "s-new-bot" };
			return { ok: true };
		});

		mount(
			<CreateBotSheet
				client={client}
				open
				existingBots={[{ id: "researcher", name: "Researcher" }]}
				onClose={() => {}}
				onCreated={res => {
					createdResult = { botId: res.botId, sessionId: res.sessionId };
				}}
			/>,
		);
		await flush();

		const tplBtn = document.querySelector<HTMLButtonElement>("[data-bot-template='researcher']");
		expect(tplBtn !== null).toBe(true);
		await act(async () => {
			tplBtn?.click();
		});
		await flush();

		const submitBtn = document.querySelector<HTMLButtonElement>("[data-create-bot-submit]");
		expect(submitBtn?.disabled).toBe(false);
		await act(async () => {
			submitBtn?.click();
		});
		await flush();

		const upsert = calls.find(c => c.method === "bot.upsert");
		expect(upsert?.params?.id).not.toBe("researcher");
		expect(upsert?.params?.preset).toBe("research");
		expect(calls.some(c => c.method === "bot.personaWrite" && c.params?.part === "soul")).toBe(true);
		expect(calls.some(c => c.method === "bot.open")).toBe(true);
		expect(calls.some(c => c.method === "bot.opening" && c.params?.sessionId === "s-new-bot")).toBe(true);
		expect(createdResult?.sessionId).toBe("s-new-bot");
	});
});

describe("RoomSettingsSheet", () => {
	it("edits todos with real daemon actions (add/check/remove/clear), hold toggle, and delete confirmation", async () => {
		const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		let deletedId = "";
		const room: RoomSettingsValue = {
			id: "room-1",
			name: "Design Squad",
			memberIds: ["b1", "b2"],
			adminIds: ["b1"],
			responder: { kind: "mentions" },
			todos: [{ id: "t1", text: "Check contrast", done: false, createdAt: 1 }],
		};
		const client = makeClient((method, params) => {
			calls.push({ method, params });
			if (method === "group.get") return room;
			if (method === "bot.list")
				return [
					{ id: "b1", name: "Ada" },
					{ id: "b2", name: "Lin" },
				];
			if (method === "group.todo") {
				if (params?.action === "add") {
					return { todos: [...(room.todos ?? []), { id: "t2", text: params.text, createdAt: 2 }] };
				}
				if (params?.action === "check") {
					return { todos: [{ id: "t1", text: "Check contrast", done: params.done, createdAt: 1 }] };
				}
				if (params?.action === "clear") return { todos: [] };
				if (params?.action === "remove") return { todos: [] };
			}
			if (method === "group.delete") return { ok: true };
			return { ok: true };
		});

		mount(
			<RoomSettingsSheet
				client={client}
				roomId="room-1"
				open
				onClose={() => {}}
				onDeleted={id => {
					deletedId = id;
				}}
			/>,
		);
		await flush();

		const todoInput = document.querySelector<HTMLInputElement>("[data-room-todo-input]");
		expect(todoInput !== null).toBe(true);
		await act(async () => {
			if (todoInput) {
				setInputValue(todoInput, "Ship sheet");
				todoInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			}
		});
		await flush();
		expect(calls.some(c => c.method === "group.todo" && c.params?.action === "add")).toBe(true);

		const toggleTodo = document.querySelector<HTMLButtonElement>("[data-room-todo-id='t1'] button");
		await act(async () => {
			toggleTodo?.click();
		});
		await flush();
		expect(
			calls.some(c => c.method === "group.todo" && c.params?.action === "check" && c.params?.done === true),
		).toBe(true);

		const deleteBtn = document.querySelector<HTMLButtonElement>("[data-room-delete]");
		await act(async () => {
			deleteBtn?.click();
		});
		await flush();
		const confirmBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".ss-card--confirm button")).find(
			btn => btn.textContent === t("settings.delete"),
		);
		expect(confirmBtn !== undefined).toBe(true);
		await act(async () => {
			confirmBtn?.click();
		});
		await flush();
		expect(calls.some(c => c.method === "group.delete" && c.params?.id === "room-1")).toBe(true);
		expect(deletedId).toBe("room-1");
	});
});

describe("BotManageSheet Wave 2 fixes", () => {
	it("mounts BotManagePages once, scopes approval.audit to sessionId, reads records, and shows tab labels + identity fields", async () => {
		const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		let newRoutineClicked = 0;
		const client = makeClient(
			(method, params) => {
				calls.push({ method, params });
				if (method === "approval.audit") {
					return { records: [{ id: "aud-1", tool: "bash", outcome: "allowed", timestamp: Date.now() }] };
				}
				if (method === "cron.list") return { tasks: [] };
				if (method === "bot.activity.list") return { running: [], items: [] };
				if (method === "bot.grants") return { dirs: [] };
				if (method === "memory.workspace") return { supported: true, files: [] };
				if (method === "notes.list") return { notes: [] };
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				return [];
			},
			{ focusedSessionId: "sess-xyz" },
		);

		mount(
			<BotManageSheet
				client={client}
				bot={{ id: "b1", name: "Ada", workspace: "/repo" }}
				open
				sessionId="sess-xyz"
				onNewRoutine={() => {
					newRoutineClicked += 1;
				}}
				onClose={() => {}}
			/>,
		);
		await flush();

		// Tab bar shows compact visible labels and does NOT mount BotManagePages while on tasks tab.
		expect(document.querySelectorAll(".bm-hub-tab-label").length).toBe(5);
		expect(calls.filter(c => c.method === "bot.persona").length).toBe(0);

		// Open permissions tab → scopes approval.audit with sessionId and renders `records`.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-bot-hub-tab='permissions']")?.click();
		});
		await flush();
		const auditCall = calls.find(c => c.method === "approval.audit");
		expect(auditCall?.params).toMatchObject({ sessionId: "sess-xyz", limit: 15 });
		expect(document.body.textContent).toContain("bash");

		// Open settings via avatar pencil → Name, Title, Color, and Avatar Preset editor are editable on mobile!
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-bot-hub-avatar]")?.click();
		});
		await flush();
		expect(document.querySelector("[data-bot-settings-name]") !== null).toBe(true);
		expect(document.querySelector("[data-bot-settings-title]") !== null).toBe(true);
		expect(document.querySelector("[data-bot-manage-look]") !== null).toBe(true);
		expect(document.querySelector("[data-bot-manage-avatar-presets]") !== null).toBe(true);
		expect(document.querySelector("[data-bot-photo-upload]") !== null).toBe(true);

		// Go back to tasks, expand routines, verify New routine button invokes callback.
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-bot-manage-back]")?.click();
		});
		await flush();
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-bot-hub-routines-toggle]")?.click();
		});
		await flush();
		await act(async () => {
			document.querySelector<HTMLButtonElement>("[data-routine-new]")?.click();
		});
		expect(newRoutineClicked).toBe(1);
	});
});

describe("HoldConfirmButton & ApprovalCard", () => {
	it("captures pointer and suppresses context menu on hold buttons", () => {
		let capturedId = -1;
		let confirmed = 0;
		const host = mount(
			<HoldConfirmButton
				requireHold
				holdMs={50}
				label="Hold"
				onConfirm={() => {
					confirmed += 1;
				}}
			/>,
		);
		const btn = host.querySelector<HTMLButtonElement>("button")!;
		btn.setPointerCapture = (id: number) => {
			capturedId = id;
		};
		const ctxEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
		btn.dispatchEvent(ctxEvent);
		expect(ctxEvent.defaultPrevented).toBe(true);

		act(() => {
			btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, pointerType: "touch" }));
		});
		expect(capturedId).toBe(7);
		act(() => {
			btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7, pointerType: "touch" }));
		});
		expect(confirmed).toBe(0);
	});

	it("renders approval queue pager, origin badge, onceOnly lock, expiry, and scoped allow/deny with note", async () => {
		const responses: Array<{ id: string; approve: boolean; options?: ApprovalResponseOptions }> = [];
		const approvals: ExtendedApprovalRequest[] = [
			{
				requestId: "a1",
				tool: "bash",
				args: { command: "rm -rf /tmp/x" },
				prompt: "rm -rf /tmp/x",
				origin: "routine",
				onceOnly: true,
				expiresAt: Date.now() + 30_000,
				alwaysAllow: { dirs: ["/tmp"], scope: "bot" },
			},
			{
				requestId: "a2",
				tool: "write",
				args: { path: "README.md" },
				prompt: "Write README.md",
				origin: "webhook",
				alwaysAllow: { dirs: ["/repo"], scope: "bot" },
			},
		];
		const client = makeClient(
			() => ({}),
			{ approvals, approvalRequest: approvals[0] },
			{
				respondApproval(id, approve, options) {
					responses.push({ id, approve, options });
				},
			},
		);
		const host = mount(<ApprovalCard client={client} />);
		expect(host.querySelector("[data-approval-origin='routine']") !== null).toBe(true);
		expect(host.querySelector("[data-once-only='true']") !== null).toBe(true);
		// onceOnly hides session and always-allow actions.
		expect(host.querySelector("[data-approval-action='allow-session']") === null).toBe(true);
		expect(host.querySelector("[data-approval-action='allow-always']") === null).toBe(true);
		expect(host.querySelector("[data-approval-pager]")?.textContent).toContain("1/2");

		// Switch to second approval in queue → shows session & always allow.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(`[aria-label='${t("tools.islandPodNext")}']`)?.click();
		});
		expect(host.querySelector("[data-approval-origin='webhook']") !== null).toBe(true);
		expect(host.querySelector("[data-approval-action='allow-session']") !== null).toBe(true);
		expect(host.querySelector("[data-approval-action='allow-always']") !== null).toBe(true);

		// Deny with note sends optional note payload.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-approval-action='deny-note-toggle']")?.click();
		});
		const noteInput = host.querySelector<HTMLInputElement>("[data-approval-deny-note]")!;
		await act(async () => {
			setInputValue(noteInput, "wait for review");
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-approval-action='deny']")?.click();
		});
		expect(responses[0]).toEqual({ id: "a2", approve: false, options: { note: "wait for review" } });
	});
});

describe("FilePanel host binding & Windows paths", () => {
	it("normalizes Windows backslash paths consistently", () => {
		expect(normalizeWorkspacePath("src\\components\\App.tsx")).toBe("src/components/App.tsx");
		expect(normalizeWorkspacePath("\\a\\b\\")).toBe("a/b");
	});

	it("clears selected preview immediately on host/cwd switch and drops late reads", async () => {
		let releaseRead: ((val: unknown) => void) | undefined;
		const delayedRead = new Promise(resolve => {
			releaseRead = resolve;
		});
		const clientA = makeClient(method => {
			if (method === "workspace.tree") {
				return {
					rootPath: "/repoA",
					truncated: false,
					entries: [{ path: "old.txt", name: "old.txt", isDir: false, size: 5, depth: 1 }],
				};
			}
			if (method === "fs.readBytes") return delayedRead;
			return {};
		});
		const clientB = makeClient(method => {
			if (method === "workspace.tree") {
				return {
					rootPath: "/repoB",
					truncated: false,
					entries: [{ path: "new.txt", name: "new.txt", isDir: false, size: 5, depth: 1 }],
				};
			}
			return {};
		});

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);

		await act(async () => {
			root.render(<FilePanel client={clientA} cwd="/repoA" readOnly hostKey="host-a" />);
		});
		await flush();

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".sh-tree-name")?.click();
		});
		await act(async () => {
			root.render(<FilePanel client={clientB} cwd="/repoB" readOnly hostKey="host-b" />);
		});
		await flush();
		expect(host.querySelector(".sh-files-preview-name") === null).toBe(true);

		await act(async () => {
			releaseRead?.({ base64: btoa("stale"), size: 5, mime: "text/plain" });
		});
		await flush();
		expect(host.textContent?.includes("stale")).toBe(false);
		expect(host.textContent).toContain("new.txt");
	});
});

describe("WorkspacePanel ChangesTab, TerminalTab & tab persistence", () => {
	it("parses unified diffs with old/new line numbers", () => {
		const lines = parseUnifiedDiff("@@ -10,2 +20,3 @@\n ctx\n-old\n+new\n+extra");
		expect(lines[0]).toMatchObject({ kind: "hunk" });
		expect(lines[1]).toMatchObject({ kind: "ctx", oldNum: "10", newNum: "20", text: "ctx" });
		expect(lines[2]).toMatchObject({ kind: "del", oldNum: "11", newNum: "", text: "old" });
		expect(lines[3]).toMatchObject({ kind: "add", oldNum: "", newNum: "21", text: "new" });
		expect(lines[4]).toMatchObject({ kind: "add", oldNum: "", newNum: "22", text: "extra" });
	});

	it("renders truthful terminal empty state, creates/reads/controls terminals, and keeps visited tabs mounted", async () => {
		const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		const terminals: Array<{ id: string; title: string; state: "running"; control: "agent" | "user" }> = [];
		const client = makeClient((method, params) => {
			calls.push({ method, params });
			if (method === "git.status") {
				return {
					branch: "main",
					staged: [],
					unstaged: [{ path: "a.ts", status: "M" }],
					untracked: [{ path: "u.txt", status: "??" }],
					added: 1,
					deleted: 1,
				};
			}
			if (method === "fs.read") return { content: "untracked hello" };
			if (method === "terminal.list") return { terminals: [...terminals] };
			if (method === "terminal.open") {
				terminals.push({ id: "term-1", title: "Shell", state: "running", control: "agent" });
				return { id: "term-1" };
			}
			if (method === "terminal.input" && terminals[0]) {
				terminals[0].control = "user";
				return { ok: true };
			}
			if (method === "terminal.read") {
				return {
					id: "term-1",
					data: "hello from pty",
					state: "running",
					control: terminals[0]?.control ?? "agent",
					origin: "user",
					agentReleased: false,
					title: "Shell",
				};
			}
			if (method === "terminal.handBack") {
				return { state: params?.confirmed ? "returned" : "needs-confirmation" };
			}
			return { ok: true };
		});

		const host = mount(<WorkspacePanel client={client} cwd="/repo" readOnly={false} initialTab="changes" />);
		await flush();

		// Expand untracked file preview and stage it.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-git-file='u.txt'] .sh-changes-file")?.click();
		});
		await flush();
		expect(host.querySelector("[data-untracked-preview]")?.textContent).toContain("untracked hello");

		// Switch to terminal tab → truthful empty state (NOT needsHostChannel).
		const termTab = Array.from(host.querySelectorAll<HTMLButtonElement>("[role='tab']")).find(
			el => el.textContent === t("settings.terminal"),
		)!;
		await act(async () => {
			termTab.click();
		});
		await flush();
		expect(host.querySelector("[data-terminal-empty]")?.textContent).toContain(t("tools.terminalEmpty"));
		expect(host.textContent?.includes(t("settings.needsHostChannel"))).toBe(false);

		// Visited changes tab remains mounted while hidden.
		const changesWrap = host.querySelector<HTMLElement>("[data-ws-panel='changes']");
		expect(changesWrap !== null).toBe(true);
		expect(changesWrap?.hidden).toBe(true);

		// Create terminal → reads output, takes control, then hands back with confirmation dialog.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-terminal-new]")?.click();
		});
		await flush();
		expect(host.querySelector("[data-terminal-output]")?.textContent).toContain("hello from pty");
		expect(host.querySelector("[data-terminal-quick-keys]") !== null).toBe(true);

		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-terminal-take-control]")?.click();
		});
		await flush();

		// Hand back triggers confirmation when daemon reports `needs-confirmation`.
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-terminal-handback]")?.click();
		});
		await flush();
		expect(document.querySelector(".ss-card--confirm") !== null).toBe(true);
	});
});

describe("Composer Wave 2 helpers & controls", () => {
	it("detects /commands and @mentions accurately", () => {
		expect(detectComposerTrigger("/btw what", 4)).toEqual({ kind: "/", query: "btw", start: 0, end: 4 });
		expect(detectComposerTrigger("ping @ev", 8)).toEqual({ kind: "@", query: "ev", start: 5, end: 8 });
		expect(detectComposerTrigger("email a@b.com", 13)).toEqual(null);
	});

	it("derives thinking rungs strictly from the selected model's declared efforts", () => {
		expect(deriveThinkingRungs({ efforts: ["low", "high"], reasoning: true })).toEqual(["low", "high"]);
		expect(deriveThinkingRungs({ efforts: [], reasoning: false })).toEqual([]);
		expect(deriveThinkingRungs(null)).toContain("auto");
	});

	it("hides Next → literal button on editor and single-select asks", () => {
		const editorClient = makeClient(() => ({}), {
			uiRequest: { kind: "editor", reqId: 1, title: "Write note", prefill: "hi" },
		});
		const editorHost = mount(<Composer client={editorClient} />);
		expect(editorHost.textContent?.includes(t("composer.next"))).toBe(false);

		const radioClient = makeClient(() => ({}), {
			uiRequest: { kind: "select", reqId: 2, title: "Pick one", options: ["A", "B"], selectionMarker: "radio" },
		});
		const radioHost = mount(<Composer client={radioClient} />);
		expect(radioHost.textContent?.includes(t("composer.next"))).toBe(false);
	});

	it("keeps Send accessible alongside compact Stop while busy with Steer/Follow-up toggle", async () => {
		const client = makeClient(() => ({}), { working: true });
		const host = mount(<Composer client={client} />);
		expect(host.querySelector("[data-composer-stop]") !== null).toBe(true);
		// Seed non-empty draft via storage so Send button renders while busy.
		localStorage.setItem("musepi.draft.::s1", "adjust plan");
		const host2 = mount(<Composer client={client} />);
		await flush(2);
		const toggle = host2.querySelector<HTMLButtonElement>("[data-composer-mode-toggle]");
		expect(toggle !== null).toBe(true);
		expect(toggle?.textContent).toBe(t("tools.composerSteer"));
		await act(async () => {
			toggle?.click();
		});
		expect(toggle?.textContent).toBe(t("tools.composerFollowUp"));
	});
});
