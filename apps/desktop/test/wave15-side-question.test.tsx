import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, type RpcClient, setLocale } from "@musepi/client-core";
import {
	askBtwTurn,
	BTW_THREADS_STORAGE_KEY,
	createBtwThread,
	deleteBtwThread,
	deriveBtwThreadTitle,
	formatSideQuestionRefsContext,
	getBtwSessionState,
	listBtwThreads,
	openBtwFloating,
	promoteBtwToSession,
	renameBtwThread,
	resetBtwStoreMemory,
	selectBtwThread,
	SIDE_QUESTION_INSERT_REF_EVENT,
	SIDE_QUESTION_JUMP_EVENT,
	type SideQuestionJumpDetail,
	type SideQuestionRefPayload,
} from "@musepi/client-core/src/lib/btw-store";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { SessionComposer } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { BtwFloatingCard } from "@musepi/client-ui-conversation/src/client/BtwFloatingCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import SideQuestionPanelPage from "../src/plugins/panel-side-question/page";
import { RightPanelEmptyHome } from "../src/plugins/panel/page";
import { setFieldValue } from "./input-driver";

let host: HTMLDivElement;
let root: Root;
let prevLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	prevLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	resetBtwStoreMemory();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	resetBtwStoreMemory();
	setLocale(prevLocale);
});

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function makeMockRpc(options?: {
	replyText?: string;
	thinkingMs?: number;
	thinkingSummary?: string;
	emitChunks?: string[];
}): {
	rpc: RpcClient;
	calls: Array<{ method: string; params: unknown }>;
} {
	const calls: Array<{ method: string; params: unknown }> = [];
	const listeners = new Set<(event: Record<string, unknown>) => void>();
	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "models.listAvailable") {
				return [{ provider: "openai", id: "gpt-5", name: "GPT-5" }];
			}
			if (method === "session.ephemeralAsk") {
				const sid = (params as { sessionId?: string })?.sessionId;
				for (const chunk of options?.emitChunks ?? []) {
					for (const listener of listeners) {
						listener({ kind: "ephemeral-ask-chunk", sessionId: sid, delta: chunk });
					}
				}
				return {
					replyText: options?.replyText ?? "支线回答内容。",
					...(options?.thinkingMs !== undefined ? { thinkingMs: options.thinkingMs } : {}),
					...(options?.thinkingSummary ? { thinkingSummary: options.thinkingSummary } : {}),
				};
			}
			if (method === "session.btwBranch") {
				return { ok: true, sessionId: "sess-branched-1", sessionFile: "/tmp/branched.jsonl" };
			}
			if (method === "artifact.list") {
				return { rootPath: "/repo", truncated: false, artifacts: [] };
			}
			if (method === "session.jobs") {
				return { running: [], recent: [] };
			}
			return {};
		},
		addEventListener: (listener: (event: Record<string, unknown>) => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	} as unknown as RpcClient;
	return { rpc, calls };
}

function makePanelShell(sessionId: string): {
	shell: PanelShellProps;
	views: string[];
	openedTabs: Array<{ surface: string; label?: string }>;
} {
	const { rpc } = makeMockRpc();
	const views: string[] = [];
	const openedTabs: Array<{ surface: string; label?: string }> = [];
	const shell: PanelShellProps = {
		open: true,
		cwd: "/repo",
		rpc,
		snap: {
			sessionId,
			structureRev: 1,
			working: false,
			state: { cwd: "/repo" },
			entries: [],
			agents: [
				{
					id: "sub-1",
					displayName: "helper-agent",
					kind: "sub",
					parentId: sessionId,
					status: "idle",
					hasSessionFile: false,
					createdAt: Date.now(),
					lastActivity: Date.now(),
				},
			],
			progress: new Map(),
			projections: new Map(),
		} as unknown as PanelShellProps["snap"],
		panelTabs: {
			tabs: [],
			activeId: null,
			split: false,
			columnActive: [null, null],
			open: (desc: { surface: string; label?: string }) => {
				openedTabs.push(desc);
				return "tab-1";
			},
			close: () => {},
			activate: () => {},
			pin: () => {},
			reorder: () => {},
			setSplit: () => {},
			moveToColumn: () => {},
			setSplitRatio: () => {},
		} as unknown as PanelShellProps["panelTabs"],
		onViewChange: view => {
			if (view) views.push(view);
		},
		agentId: null,
		onAgentSelect: () => {},
	};
	return { shell, views, openedTabs };
}

describe("Wave-15 Stream 15A — AGY-Grade Side Question", () => {
	test("multi-thread per-session store persists to localStorage v2, hydrates, renames, streams & promotes", async () => {
		const { rpc, calls } = makeMockRpc({
			replyText: "最终回答：使用增量状态树。",
			thinkingMs: 2400,
			thinkingSummary: "对比了两种方案并收敛到增量状态树。",
			emitChunks: ["最终回答：", "使用增量状态树。"],
		});

		const longTitle = deriveBtwThreadTitle("这是一个超过二十四个字符的非常长的支线提问标题需要被截断");
		expect(longTitle.length).toBeLessThanOrEqual(24);

		const t1 = createBtwThread("sess-A", {
			title: "架构选型",
			originAnchor: { turnId: "turn-1", promptPreview: "帮我设计架构", quoteText: "状态存储方案" },
		});
		await askBtwTurn(rpc, "sess-A", "为什么要分会话持久化？", "无会话", "失败");

		const t2 = createBtwThread("sess-A", { title: "性能优化" });
		await askBtwTurn(rpc, "sess-A", "如何避免 rAF 泄漏？", "无会话", "失败");

		createBtwThread("sess-B", { title: "另一个会话的支线" });

		expect(listBtwThreads("sess-A").map(th => th.id)).toEqual([t2.id, t1.id]);
		expect(listBtwThreads("sess-B").length).toBe(1);

		renameBtwThread("sess-A", t2.id, "零 rAF 优化");
		selectBtwThread("sess-A", t1.id);
		expect(getBtwSessionState("sess-A").activeThreadId).toBe(t1.id);
		expect(getBtwSessionState("sess-A").turns[0]?.thinkingMs).toBe(2400);
		expect(getBtwSessionState("sess-A").turns[0]?.thinkingSummary).toContain("增量状态树");

		// Verify persistence in localStorage under musepi-gui-btw-threads.v2.
		const raw = localStorage.getItem(BTW_THREADS_STORAGE_KEY);
		expect(typeof raw).toBe("string");
		expect(raw).toContain("架构选型");
		expect(raw).toContain("零 rAF 优化");

		// Clear in-memory cache and verify lossless re-hydration.
		resetBtwStoreMemory();
		const hydrated = getBtwSessionState("sess-A");
		expect(hydrated.threads.length).toBe(2);
		expect(hydrated.activeThreadId).toBe(t1.id);
		expect(hydrated.originAnchor?.turnId).toBe("turn-1");
		expect(hydrated.turns[0]?.answer).toBe("最终回答：使用增量状态树。");

		// Promote active thread to full session via session.btwBranch.
		const promoted = await promoteBtwToSession(rpc, "sess-A", t1.id);
		expect(promoted.ok).toBe(true);
		expect(promoted.sessionId).toBe("sess-branched-1");
		expect(calls.some(c => c.method === "session.btwBranch")).toBe(true);

		// Delete thread updates persisted list cleanly.
		deleteBtwThread("sess-A", t1.id);
		expect(listBtwThreads("sess-A").length).toBe(1);
		expect(getBtwSessionState("sess-A").activeThreadId).toBe(t2.id);
	});

	test("BtwFloatingCard renders origin anchor + View jump + thinking readout + per-reply actions on every turn", async () => {
		const jumpEvents: SideQuestionJumpDetail[] = [];
		const insertEvents: SideQuestionRefPayload[] = [];
		const onJump = (e: Event): void => {
			jumpEvents.push((e as CustomEvent<SideQuestionJumpDetail>).detail);
		};
		const onInsert = (e: Event): void => {
			insertEvents.push((e as CustomEvent<SideQuestionRefPayload>).detail);
		};
		window.addEventListener(SIDE_QUESTION_JUMP_EVENT, onJump);
		window.addEventListener(SIDE_QUESTION_INSERT_REF_EVENT, onInsert);

		// Transcript target node to verify highlight fallback on jump.
		const transcriptHost = document.createElement("div");
		transcriptHost.className = "gui-transcript";
		const entryNode = document.createElement("div");
		entryNode.dataset.entryId = "entry-42";
		entryNode.textContent = "原始引用段落内容";
		transcriptHost.appendChild(entryNode);
		document.body.appendChild(transcriptHost);

		const branched: Array<{ q: string; a: string }> = [];
		await act(async () => {
			root.render(
				<BtwFloatingCard
					sessionId="sess-float"
					threadId="th-1"
					threadTitle="缓存策略"
					originAnchor={{
						turnId: "entry-42",
						promptPreview: "解释缓存失效逻辑",
						quoteText: "原始引用段落内容",
					}}
					turns={[
						{
							id: "turn-a",
							question: "第一个问题",
							answer: "第一条详细回答",
							thinkingMs: 1800,
							thinkingSummary: "先检查了 LRU 过期条件。",
						},
						{
							id: "turn-b",
							question: "第二个问题",
							answer: "第二条详细回答",
							thinkingMs: 3200,
						},
					]}
					asking={false}
					modelOverride={null}
					onAsk={() => {}}
					onStop={() => {}}
					onBranch={async (q, a) => {
						branched.push({ q, a });
						return true;
					}}
					onClose={() => {}}
				/>,
			);
		});
		await flush();

		const card = document.body.querySelector<HTMLElement>(".gui-btw-card");
		expect(card === null).toBe(false);

		// Origin anchor card + 查看 button.
		const origin = card!.querySelector<HTMLElement>("[data-btw-origin]");
		expect(origin === null).toBe(false);
		expect(origin?.textContent).toContain("从“解释缓存失效逻辑”开始");
		expect(origin?.textContent).toContain("原始引用段落内容");

		const viewBtn = card!.querySelector<HTMLButtonElement>("[data-btw-origin-view]");
		expect(viewBtn === null).toBe(false);
		act(() => viewBtn?.click());
		expect(jumpEvents).toEqual([{ sessionId: "sess-float", turnId: "entry-42", quoteText: "原始引用段落内容" }]);
		expect(entryNode.dataset.btwJumpHighlight).toBe("true");

		// Thinking duration readout toggles summary.
		const thinkingBtns = [...card!.querySelectorAll<HTMLButtonElement>("[data-btw-thinking-toggle]")];
		expect(thinkingBtns.length).toBe(2);
		expect(thinkingBtns[0]?.textContent).toContain("思考了 2s");
		act(() => thinkingBtns[0]?.click());
		expect(card!.textContent).toContain("先检查了 LRU 过期条件。");

		// Action bar rendered under EVERY completed reply (2 turns = 2 bars).
		const actionBars = [...card!.querySelectorAll<HTMLElement>("[data-btw-turn-actions]")];
		expect(actionBars.length).toBe(2);

		// Click "插入到主对话中" on the FIRST turn.
		const firstInsertBtn = actionBars[0]?.querySelector<HTMLButtonElement>('[data-btw-action="insert-main"]');
		expect(firstInsertBtn === null).toBe(false);
		act(() => firstInsertBtn?.click());
		expect(insertEvents.length).toBe(1);
		expect(insertEvents[0]?.threadId).toBe("th-1");
		expect(insertEvents[0]?.title).toBe("缓存策略");
		expect(insertEvents[0]?.question).toBe("第一个问题");
		expect(insertEvents[0]?.fullAnswer).toBe("第一条详细回答");

		// Click Branch on the FIRST turn.
		const firstBranchBtn = actionBars[0]?.querySelector<HTMLButtonElement>('[data-btw-action="branch"]');
		await act(async () => {
			firstBranchBtn?.click();
		});
		expect(branched).toEqual([{ q: "第一个问题", a: "第一条详细回答" }]);

		window.removeEventListener(SIDE_QUESTION_JUMP_EVENT, onJump);
		window.removeEventListener(SIDE_QUESTION_INSERT_REF_EVENT, onInsert);
		transcriptHost.remove();
	});

	test("SessionComposer receives musepi:insert-side-question-ref chip, renders removable pill & sends structured context", async () => {
		const { rpc } = makeMockRpc();
		const sent: string[] = [];

		await act(async () => {
			root.render(
				<SessionComposer
					rpc={rpc}
					sessionId="sess-comp"
					cwd="/repo"
					working={false}
					keepModelChip={false}
					quotes={[]}
					onQuotesChange={() => {}}
					onSend={text => {
						sent.push(text);
					}}
					onStop={() => {}}
				/>,
			);
		});
		await flush();

		const payload: SideQuestionRefPayload = {
			sessionId: "sess-comp",
			threadId: "th-comp",
			title: "索引方案",
			question: "是否需要复合索引？",
			answerSnippet: "建议在 (session_id, created_at) 上建立联合索引。",
			fullAnswer: "建议在 (session_id, created_at) 上建立联合索引以加速分页查询。",
		};

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent<SideQuestionRefPayload>(SIDE_QUESTION_INSERT_REF_EVENT, { detail: payload }),
			);
		});

		const chip = host.querySelector<HTMLElement>("[data-side-question-ref-chip]");
		expect(chip === null).toBe(false);
		expect(chip?.textContent).toContain("索引方案");
		expect(chip?.textContent).toContain("建议在 (session_id, created_at)");

		// Removing works cleanly.
		const removeBtn = chip?.querySelector<HTMLButtonElement>(".gui-btw-ref-chip-remove");
		expect(removeBtn === null).toBe(false);
		await act(async () => removeBtn?.click());
		expect(host.querySelector("[data-side-question-ref-chip]") === null).toBe(true);

		// Re-insert and send without extra text: structured block lands cleanly in onSend and clears chip.
		await act(async () => {
			window.dispatchEvent(
				new CustomEvent<SideQuestionRefPayload>(SIDE_QUESTION_INSERT_REF_EVENT, { detail: payload }),
			);
		});
		const sendBtn = host.querySelector<HTMLButtonElement>("button.gui-composer-send");
		expect(sendBtn === null).toBe(false);
		expect(sendBtn?.disabled).toBe(false);
		await act(async () => sendBtn?.click());

		expect(sent.length).toBe(1);
		expect(sent[0]).toBe(formatSideQuestionRefsContext([payload]));
		expect(sent[0]).toContain('<side-question-ref title="索引方案">');
		expect(sent[0]).toContain("Q: 是否需要复合索引？");
		expect(sent[0]).toContain("A: 建议在 (session_id, created_at) 上建立联合索引以加速分页查询。");
		expect(host.querySelector("[data-side-question-ref-chip]") === null).toBe(true);
	});

	test("RightPanelEmptyHome renders 分支问题 (N) between Subagents and Tasks, opens thread & deletes cleanly", async () => {
		const t1 = createBtwThread("sess-home", {
			title: "SQL 索引调优",
			originAnchor: { promptPreview: "排查慢查询" },
		});
		const t2 = createBtwThread("sess-home", {
			title: "CSS 动效降级",
			originAnchor: { promptPreview: "检查 prefers-reduced-motion" },
		});

		const { shell, views } = makePanelShell("sess-home");
		await act(async () => {
			root.render(<RightPanelEmptyHome panelShell={shell} />);
		});
		await flush();

		const sectionNames = [...host.querySelectorAll<HTMLElement>("[data-rp-section]")].map(s => s.dataset.rpSection);
		const subIdx = sectionNames.indexOf("subagents");
		const sideIdx = sectionNames.indexOf("sideQuestions");
		const taskIdx = sectionNames.indexOf("tasks");
		expect(subIdx).toBeGreaterThanOrEqual(0);
		expect(sideIdx).toBe(subIdx + 1);
		expect(taskIdx).toBe(sideIdx + 1);

		const sideSection = host.querySelector<HTMLElement>('[data-rp-section="sideQuestions"]');
		expect(sideSection?.textContent).toContain("分支问题");
		expect(sideSection?.textContent).toContain("(2)");
		expect(sideSection?.textContent).toContain("SQL 索引调优");
		expect(sideSection?.textContent).toContain("CSS 动效降级");

		// Clicking a thread row selects it and opens panel.tab.side-question.
		const rowBtn = host.querySelector<HTMLButtonElement>(`[data-rp-side-question="${t1.id}"]`);
		expect(rowBtn === null).toBe(false);
		act(() => rowBtn?.click());
		expect(getBtwSessionState("sess-home").activeThreadId).toBe(t1.id);
		expect(getBtwSessionState("sess-home").viewMode).toBe("docked");
		expect(views).toContain("ext:panel.tab.side-question");

		// Clicking trash deletes the thread and updates count to (1).
		const delBtn = host.querySelector<HTMLButtonElement>(`[data-rp-side-question-delete="${t2.id}"]`);
		expect(delBtn === null).toBe(false);
		expect(delBtn?.getAttribute("aria-label")).toBe("删除分支问题");
		act(() => delBtn?.click());
		expect(listBtwThreads("sess-home").length).toBe(1);
		expect(host.querySelector('[data-rp-section="sideQuestions"]')?.textContent).toContain("(1)");
	});

	test("SideQuestionPanelPage shows 支线提问: <title>, Promote, New (+), Delete, Origin Anchor & per-reply actions", async () => {
		const { rpc, calls } = makeMockRpc({
			replyText: "右侧栏回答完成。",
			thinkingMs: 1500,
		});
		openBtwFloating("sess-panel", undefined, {
			text: "这段配置为什么要单独拆分？",
			turnId: "msg-9",
			promptPreview: "拆分配置模块",
		});
		await askBtwTurn(rpc, "sess-panel", "拆分有什么收益？", "无会话", "失败");

		await act(async () => {
			root.render(<SideQuestionPanelPage rpc={rpc} sessionId="sess-panel" />);
		});
		await flush();

		const titleBtn = host.querySelector<HTMLButtonElement>("[data-btw-panel-title]");
		expect(titleBtn === null).toBe(false);
		expect(titleBtn?.textContent).toContain("支线提问:");
		expect(host.querySelector("[data-btw-origin]")?.textContent).toContain("从“拆分配置模块”开始");
		expect(host.querySelector("[data-btw-thinking-toggle]")?.textContent).toContain("思考了 2s");
		expect(host.querySelectorAll("[data-btw-turn-actions]").length).toBe(1);

		// Promote button opens workspace menu; choosing current calls session.btwBranch and dispatches session switch.
		const openedSessions: Array<{ sessionId?: string; refresh?: boolean }> = [];
		const onOpenSession = (e: Event): void => {
			openedSessions.push((e as CustomEvent<{ sessionId?: string; refresh?: boolean }>).detail);
		};
		window.addEventListener("musepi-gui-open-session", onOpenSession);

		const promoteBtn = host.querySelector<HTMLButtonElement>("[data-btw-promote]");
		expect(promoteBtn === null).toBe(false);
		expect(promoteBtn?.disabled).toBe(false);
		await act(async () => promoteBtn?.click());
		const currentBtn = host.querySelector<HTMLButtonElement>('[data-btw-promote-mode="current"]');
		const worktreeBtn = host.querySelector<HTMLButtonElement>('[data-btw-promote-mode="worktree"]');
		expect(currentBtn === null).toBe(false);
		expect(worktreeBtn === null).toBe(false);
		await act(async () => currentBtn?.click());
		await flush();
		expect(calls.some(c => c.method === "session.btwBranch")).toBe(true);
		expect(openedSessions).toEqual([{ sessionId: "sess-branched-1", refresh: true }]);
		window.removeEventListener("musepi-gui-open-session", onOpenSession);

		// Inline title edit works cleanly.
		act(() => titleBtn?.click());
		const titleInput = host.querySelector<HTMLInputElement>(".gui-btw-title-input");
		expect(titleInput === null).toBe(false);
		await act(async () => {
			if (titleInput) {
				setFieldValue(titleInput, "配置拆分收益");
				titleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			}
		});
		expect(host.querySelector("[data-btw-panel-title]")?.textContent).toContain("支线提问: 配置拆分收益");

		// New thread (+) creates a fresh empty thread.
		const newBtn = host.querySelector<HTMLButtonElement>("[data-btw-new-thread]");
		expect(newBtn === null).toBe(false);
		act(() => newBtn?.click());
		expect(listBtwThreads("sess-panel").length).toBe(2);

		// Delete thread removes active thread.
		const deleteBtn = host.querySelector<HTMLButtonElement>("[data-btw-delete-thread]");
		expect(deleteBtn === null).toBe(false);
		act(() => deleteBtn?.click());
		expect(listBtwThreads("sess-panel").length).toBe(1);
	});
});
