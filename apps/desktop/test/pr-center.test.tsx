import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { PrCenter, type RepoPickerModel } from "../src/plugins/pr-board/pr-center";

interface Call {
	method: string;
	params?: Record<string, unknown>;
}

interface IssueFixture {
	number: number;
	title: string;
	state: string;
	author: { login: string };
	labels: { name: string; color: string }[];
	updatedAt: string;
	createdAt: string;
	closedAt: string | null;
	url: string;
	body: string;
	assignees: { login: string }[];
	comments: { author: { login: string }; body: string; createdAt: string }[];
}

interface Deferred<T> {
	promise: Promise<T>;
	resolve(value?: T | PromiseLike<T>): void;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	localStorage.setItem("musepi-gui-prcenter-tab", "issues");
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	// The board persists scope/sort/selection/drafts per repo now; without
	// clearing, one test's pick becomes the next test's starting point.
	for (const key of Object.keys(localStorage)) {
		if (key.startsWith("musepi-gui-prcenter-")) localStorage.removeItem(key);
	}
	globalThis.ResizeObserver = OriginalResizeObserver;
	vi.restoreAllMocks();
});
const OriginalResizeObserver = globalThis.ResizeObserver;
afterAll(() => {
	globalThis.ResizeObserver = OriginalResizeObserver;
});

function mockBoardWidth(width: number): void {
	class Observer {
		constructor(readonly callback: (entries: { contentRect: { width: number } }[]) => void) {}
		observe(): void {
			this.callback([{ contentRect: { width } }]);
		}
		disconnect(): void {}
	}
	globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver;
}

function issue(number: number): IssueFixture {
	return {
		number,
		title: `Issue ${number}`,
		state: "OPEN",
		author: { login: "octocat" },
		labels: [],
		updatedAt: "2026-10-24T00:00:00Z",
		createdAt: "2026-10-24T00:00:00Z",
		closedAt: null,
		url: `https://github.com/o/r/issues/${number}`,
		body: number === 1 ? "**Bold body**" : "Second body",
		assignees: [],
		comments: [],
	};
}

function prFixture(number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		...issue(number),
		isDraft: false,
		headRefName: "feature/board",
		baseRefName: "main",
		statusCheckRollup: [],
		reviewers: [],
		assignees: [],
		additions: 10,
		deletions: 2,
		changedFiles: 3,
		mergeable: true,
		reviews: [],
		reviewComments: [],
		milestone: null,
		...overrides,
	};
}

function rpcWithDetails(
	detailRequests: Array<Deferred<{ issue: IssueFixture }> | undefined>,
	commentRequest?: Deferred<{ ok: boolean }>,
): { rpc: RpcClient; calls: Call[] } {
	const calls: Call[] = [];
	let detailIndex = 0;
	const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
		calls.push({ method, params });
		if (method === "github.issues") return Promise.resolve({ issues: [issue(1), issue(2)] });
		if (method === "github.issueView") {
			const number = Number(params?.number ?? 1);
			const pending = detailRequests[detailIndex++];
			if (pending) return pending.promise;
			return Promise.resolve({ issue: issue(number) });
		}
		if (method === "github.issueComment") {
			if (commentRequest) return commentRequest.promise;
			return Promise.resolve({ ok: true });
		}
		return Promise.resolve({});
	};
	return { rpc: { request } as unknown as RpcClient, calls };
}

async function flush(): Promise<void> {
	await act(async () => {
		await Bun.sleep(0);
	});
}

async function render(rpc: RpcClient): Promise<void> {
	await act(async () => {
		root.render(createElement(PrCenter, { rpc, cwd: "/repo" }));
	});
	await flush();
	await flush();
}

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(5);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

function pickerBoardRpc(): RpcClient {
	const request = (method: string): Promise<unknown> => {
		if (method === "github.prStatus") return Promise.resolve({ pr: null });
		if (method === "github.prs") return Promise.resolve({ prs: [] });
		return Promise.resolve({});
	};
	return { request } as unknown as RpcClient;
}

async function renderPicker(picker: RepoPickerModel, wrapClass?: string): Promise<void> {
	const center = createElement(PrCenter, { rpc: pickerBoardRpc(), cwd: "/repo", picker });
	await act(async () => {
		root.render(wrapClass ? createElement("div", { className: wrapClass }, center) : center);
	});
	await flush();
	await flush();
}

async function openPicker(): Promise<HTMLButtonElement> {
	const trigger = host.querySelector<HTMLButtonElement>(".gui-pr-repo-picker-trigger");
	expect(trigger === null).toBe(false);
	await act(async () => trigger!.click());
	await until(() => document.querySelector(".gui-pr-repo-picker-menu") !== null, "picker menu");
	// The opening focus hand-off runs on a timer after the portal mounts.
	await act(async () => {
		await Bun.sleep(5);
	});
	return trigger!;
}

function pickerItems(): HTMLButtonElement[] {
	return [...document.querySelectorAll<HTMLButtonElement>(".gui-pr-repo-picker-item")];
}

function key(target: HTMLElement, name: string): void {
	target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
}

/** Unmount + remount: only localStorage-backed state may survive this. */
async function remount(rpc: RpcClient): Promise<void> {
	act(() => root.unmount());
	root = createRoot(host);
	await render(rpc);
}

async function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"))!;
	const props = (input as unknown as Record<string, { onChange(event: unknown): void }>)[propsKey]!;
	input.value = text;
	await act(async () => props.onChange({ target: input, currentTarget: input }));
}

async function typeComment(text: string): Promise<void> {
	const composer = host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")!;
	const propsKey = Object.keys(composer).find(key => key.startsWith("__reactProps$"))!;
	const props = (composer as unknown as Record<string, { onChange(event: unknown): void }>)[propsKey]!;
	composer.value = text;
	await act(async () => props.onChange({ target: composer, currentTarget: composer }));
}

describe("PrCenter issue workspace", () => {
	test("tabs live in the toolbar; search sits at the top of the list column", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		const toolbar = host.querySelector(".gui-pr-toolbar");
		expect(toolbar === null).toBe(false);
		expect(toolbar?.querySelector(".gui-pane-subtabs") === null).toBe(false);
		// Search moved into the list column (the reference board's layout):
		// it scopes to the list it filters instead of floating in the page bar.
		expect(toolbar?.querySelector(".gui-pr-search") === null).toBe(true);
		expect(host.querySelector(".gui-pr-list .gui-pr-search") === null).toBe(false);
	});

	test("keeps the workspace in a constrained flex column for independent scrolling", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		const workspace = host.querySelector(".gui-pr-workspace");
		expect(workspace?.parentElement?.classList.contains("gui-pr-pane")).toBe(true);
		expect(workspace?.parentElement?.parentElement?.classList.contains("flex")).toBe(true);
		expect(workspace?.parentElement?.parentElement?.classList.contains("flex-col")).toBe(true);
		expect(workspace?.parentElement?.parentElement?.classList.contains("min-h-0")).toBe(true);
	});

	test("selects the first issue and renders its Markdown detail", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 1");
		expect(host.querySelector(".gui-pr-detail-title") === null).toBe(false);
		expect(host.querySelector(".gui-pr-detail-body strong")?.textContent).toBe("Bold body");
		expect(host.querySelector(".gui-pr-filter-row .gui-group-label") === null).toBe(true);
	});

	test("narrow boards keep the detail and open the list as a popup", async () => {
		mockBoardWidth(700);
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		expect(host.querySelector(".gui-pr-workspace--narrow") !== null).toBe(true);
		expect(host.querySelector(".gui-pr-workspace > .gui-pr-list") === null).toBe(true);
		const toggle = host.querySelector<HTMLButtonElement>(".gui-pr-list-toggle")!;
		await act(async () => toggle.click());
		const rows = document.body.querySelectorAll<HTMLButtonElement>(".gui-pr-list-popup .gui-pr-list-row");
		expect(rows.length).toBe(2);
		await act(async () => rows[1]?.click());
		await act(async () => Bun.sleep(150));
		expect(document.body.querySelector(".gui-pr-list-popup") === null).toBe(true);
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
	});

	test("posts a comment, clears the composer, and refreshes the detail", async () => {
		const { rpc, calls } = rpcWithDetails([]);
		await render(rpc);
		await typeComment("A useful note");
		const submit = host.querySelector<HTMLButtonElement>(".gui-pr-comment-submit");
		expect(submit?.disabled).toBe(false);
		await act(async () => submit?.click());
		await flush();
		await flush();
		expect(calls.find(call => call.method === "github.issueComment")?.params).toEqual({
			cwd: "/repo",
			number: 1,
			body: "A useful note",
		});
		expect(host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")?.value).toBe("");
		expect(calls.filter(call => call.method === "github.issueView").length).toBeGreaterThanOrEqual(2);
	});

	test("submits a non-empty comment with Ctrl+Enter", async () => {
		const { rpc, calls } = rpcWithDetails([]);
		await render(rpc);
		await typeComment("Keyboard note");
		const composer = host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")!;
		const propsKey = Object.keys(composer).find(key => key.startsWith("__reactProps$"))!;
		const props = (composer as unknown as Record<string, { onKeyDown(event: unknown): void }>)[propsKey]!;
		let prevented = false;
		await act(async () =>
			props.onKeyDown({
				key: "Enter",
				ctrlKey: true,
				metaKey: false,
				nativeEvent: { isComposing: false },
				preventDefault: () => {
					prevented = true;
				},
			}),
		);
		await flush();
		expect(prevented).toBe(true);
		expect(calls.find(call => call.method === "github.issueComment")?.params).toMatchObject({
			number: 1,
			body: "Keyboard note",
		});
	});

	test("an older detail response cannot replace the latest selection", async () => {
		const first = Promise.withResolvers<{ issue: IssueFixture }>();
		const second = Promise.withResolvers<{ issue: IssueFixture }>();
		const { rpc } = rpcWithDetails([first, second]);
		await render(rpc);
		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		expect(rows.length).toBe(2);
		await act(async () => rows[1]?.click());
		await act(async () => second.resolve({ issue: issue(2) }));
		await flush();
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
		await act(async () => first.resolve({ issue: issue(1) }));
		await flush();
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
		expect(host.querySelector(".gui-pr-detail")?.textContent).not.toContain("Bold body");
	});

	test("a comment finishing on the old item cannot replace the new selection", async () => {
		const second = Promise.withResolvers<{ issue: IssueFixture }>();
		const comment = Promise.withResolvers<{ ok: boolean }>();
		const { rpc } = rpcWithDetails([undefined, second], comment);
		await render(rpc);
		await typeComment("Comment from first");
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-comment-submit")?.click());
		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		await act(async () => rows[1]?.click());
		await act(async () => second.resolve({ issue: issue(2) }));
		await flush();
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
		await act(async () => comment.resolve({ ok: true }));
		await flush();
		await flush();
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
		expect(host.querySelector(".gui-pr-detail")?.textContent).not.toContain("Bold body");
	});

	test("comment drafts stay with their original item", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		await typeComment("Only for issue one");
		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		await act(async () => rows[1]?.click());
		await flush();
		expect(host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")?.value).toBe("");
	});

	test("an older filter response cannot replace the latest list", async () => {
		const first = Promise.withResolvers<{ issues: IssueFixture[] }>();
		const second = Promise.withResolvers<{ issues: IssueFixture[] }>();
		let listIndex = 0;
		const request = (method: string): Promise<unknown> => {
			if (method === "github.issues") {
				const pending = [first, second][listIndex++]!;
				return pending.promise;
			}
			if (method === "github.issueView") return Promise.resolve({ issue: issue(2) });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		const author = host.querySelector<HTMLInputElement>('input[aria-label="Filter by author"]')!;
		const propsKey = Object.keys(author).find(key => key.startsWith("__reactProps$"))!;
		const props = (author as unknown as Record<string, { onChange(event: unknown): void }>)[propsKey]!;
		author.value = "octocat";
		await act(async () => props.onChange({ target: author, currentTarget: author }));
		await act(async () => second.resolve({ issues: [issue(2)] }));
		await flush();
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(1);
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("Issue 2");
		await act(async () => first.resolve({ issues: [issue(1)] }));
		await flush();
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("Issue 2");
	});

	test("refreshes a stale list on window focus without refetching fresh data", async () => {
		let now = 1_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		const { rpc, calls } = rpcWithDetails([]);
		await render(rpc);
		expect(calls.filter(call => call.method === "github.issues").length).toBe(1);

		await act(async () => window.dispatchEvent(new Event("focus")));
		expect(calls.filter(call => call.method === "github.issues").length).toBe(1);
		now += 61_000;
		await act(async () => window.dispatchEvent(new Event("focus")));
		await flush();
		expect(calls.filter(call => call.method === "github.issues").length).toBe(2);
	});

	test("long PR branch metadata has a shrinkable wrapper", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const pr = {
			...issue(7),
			isDraft: false,
			headRefName: "feature/a-very-long-branch-name-that-must-not-widen-the-list",
			baseRefName: "main",
			statusCheckRollup: [],
			reviewers: [],
			assignees: [],
		};
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [pr] });
			if (method === "github.prView") return Promise.resolve({ pr });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		expect(host.querySelector(".gui-pr-list-branches") === null).toBe(false);
		expect(host.querySelector(".gui-pr-filter-row .gui-group-label") === null).toBe(true);
		expect(host.querySelector(".gui-pr-list > .gui-group-label") === null).toBe(true);
	});

	test("narrow PR creation keeps the popup and its form open while editing", async () => {
		mockBoardWidth(700);
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [] });
			if (method === "git.status") return Promise.resolve({ branch: "main", ahead: 1 });
			if (method === "git.branches") return Promise.resolve({ branches: ["main"] });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-list-toggle")?.click());
		// The create form sits behind its toggle now (it used to occupy the
		// list column permanently); open it the way a reader would.
		await act(async () => document.body.querySelector<HTMLButtonElement>(".gui-pr-create-toggle")?.click());
		const title = document.body.querySelector<HTMLInputElement>(".gui-pr-list-popup .gui-pr-create input")!;
		await act(async () => title.click());
		await act(async () => Bun.sleep(150));
		expect(document.body.querySelector(".gui-pr-list-popup") !== null).toBe(true);
	});

	test("a transient PR error keeps refresh and state filters available", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus" || method === "github.prs") return Promise.resolve({ error: "offline" });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		// Refresh moved to the footbar and state filters to the rail; an
		// error state must keep both reachable, or the board is a dead end.
		expect(host.querySelector(".gui-pr-footbar-refresh")?.getAttribute("aria-label")).toBe("Refresh");
		expect(host.querySelectorAll(".gui-pr-scope .gui-side-panel-row").length).toBeGreaterThan(0);
		expect(host.textContent).toContain("offline");
	});

	test("opens and quotes current PR review lines without trusting stale or escaping paths", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const detail = {
			...issue(7),
			isDraft: false,
			headRefName: "feature/review",
			baseRefName: "main",
			statusCheckRollup: [],
			reviewers: [],
			reviews: [
				{
					author: { login: "reviewer" },
					body: "Looks good overall",
					state: "APPROVED",
					submittedAt: "2026-10-25T00:00:00Z",
				},
			],
			reviewComments: [
				{
					id: 11,
					path: "src/example.ts",
					line: 12,
					originalLine: 12,
					startLine: null,
					originalStartLine: null,
					side: "RIGHT",
					startSide: null,
					diffHunk: "@@ -10,3 +10,3 @@\n+const answer = 42;",
					body: "Explain this constant",
					author: { login: "reviewer" },
					createdAt: "2026-10-25T00:00:00Z",
					inReplyToId: null,
					url: "https://github.com/o/r/pull/7#discussion_r11",
					outdated: false,
				},
				{
					id: 12,
					path: "src/example.ts",
					line: 12,
					originalLine: 12,
					startLine: null,
					originalStartLine: null,
					side: "RIGHT",
					startSide: null,
					diffHunk: "",
					body: "I will add a comment",
					author: { login: "octocat" },
					createdAt: "2026-10-25T00:01:00Z",
					inReplyToId: 11,
					url: "",
					outdated: false,
				},
				{
					id: 13,
					path: "src/old.ts",
					line: null,
					originalLine: 8,
					startLine: null,
					originalStartLine: null,
					side: "RIGHT",
					startSide: null,
					diffHunk: "@@ -8 +8 @@",
					body: "Old position",
					author: { login: "reviewer" },
					createdAt: "2026-10-25T00:02:00Z",
					inReplyToId: null,
					url: "",
					outdated: true,
				},
				{
					id: 14,
					path: "../outside.ts",
					line: 2,
					originalLine: 2,
					startLine: null,
					originalStartLine: null,
					side: "RIGHT",
					startSide: null,
					diffHunk: "",
					body: "Orphaned reply",
					author: { login: "reviewer" },
					createdAt: "2026-10-25T00:03:00Z",
					inReplyToId: 999,
					url: "",
					outdated: false,
				},
			],
		};
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [detail] });
			if (method === "github.prView") return Promise.resolve({ pr: detail });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);

		expect(host.querySelector(".gui-pr-reviews")?.textContent).toContain("Looks good overall");
		expect(host.querySelectorAll(".gui-pr-review-thread").length).toBe(3);
		expect(host.querySelector(".gui-pr-review-thread")?.textContent).toContain("I will add a comment");
		expect(host.querySelector(".gui-pr-review-diff")?.textContent).toContain("const answer = 42");
		const openButtons = host.querySelectorAll<HTMLButtonElement>(".gui-pr-review-open");
		expect(openButtons.length).toBe(3);
		expect(openButtons[0]?.disabled).toBe(false);
		expect(openButtons[1]?.disabled).toBe(true);
		expect(openButtons[2]?.disabled).toBe(true);

		let opened: Record<string, unknown> | undefined;
		let quoted: Record<string, unknown> | undefined;
		const onOpen = (event: Event): void => {
			opened = (event as CustomEvent<Record<string, unknown>>).detail;
		};
		const onQuote = (event: Event): void => {
			quoted = (event as CustomEvent<{ displayContext: Record<string, unknown> }>).detail.displayContext;
		};
		window.addEventListener("musepi-open-file", onOpen);
		window.addEventListener("musepi-gui-quote-append", onQuote);
		try {
			await act(async () => openButtons[0]?.click());
			await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-review-quote")?.click());
		} finally {
			window.removeEventListener("musepi-open-file", onOpen);
			window.removeEventListener("musepi-gui-quote-append", onQuote);
		}
		expect(opened).toEqual({ path: "src/example.ts", line: 12, column: 1, pin: true });
		expect(quoted).toMatchObject({
			kind: "file-quote",
			path: "src/example.ts",
			quote: "@@ -10,3 +10,3 @@\n+const answer = 42;",
			language: "diff",
		});
		expect(quoted?.comment).toContain("PR #7");
		expect(quoted?.comment).toContain("Explain this constant");
	});

	test("submits PR reviews and keeps a rejected change-request draft", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const detail = {
			...issue(7),
			isDraft: false,
			headRefName: "feature/review",
			baseRefName: "main",
			statusCheckRollup: [],
			reviewers: [],
			assignees: [],
		};
		const calls: Call[] = [];
		let reviewResult: { ok?: boolean; error?: string } = { ok: true };
		const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
			calls.push({ method, params });
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [detail] });
			if (method === "github.prView") return Promise.resolve({ pr: detail });
			if (method === "github.prReview") return Promise.resolve(reviewResult);
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		const approve = host.querySelector<HTMLButtonElement>(".gui-pr-review-approve")!;
		const requestChanges = host.querySelector<HTMLButtonElement>(".gui-pr-review-request-changes")!;
		expect(approve.disabled).toBe(false);
		expect(requestChanges.disabled).toBe(true);
		await act(async () => approve.click());
		await flush();
		expect(calls.find(call => call.method === "github.prReview")?.params).toEqual({
			cwd: "/repo",
			number: 7,
			event: "approve",
			body: "",
		});

		const composer = host.querySelector<HTMLTextAreaElement>(".gui-pr-review-composer textarea")!;
		const propsKey = Object.keys(composer).find(key => key.startsWith("__reactProps$"))!;
		const props = (composer as unknown as Record<string, { onChange(event: unknown): void }>)[propsKey]!;
		composer.value = "Please add regression coverage";
		await act(async () => props.onChange({ target: composer, currentTarget: composer }));
		reviewResult = { error: "review rejected" };
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-review-request-changes")?.click());
		await flush();
		expect(composer.value).toBe("Please add regression coverage");
		expect(host.querySelector(".gui-pr-error")?.textContent).toContain("review rejected");
		expect(calls.filter(call => call.method === "github.prReview").at(-1)?.params).toMatchObject({
			event: "request-changes",
			body: "Please add regression coverage",
		});
	});

	test("the picked issue is restored after a remount", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		await act(async () => rows[1]?.click());
		await flush();
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");

		await remount(rpc);
		expect(host.querySelector(".gui-pr-detail")?.textContent).toContain("Issue 2");
		expect(host.querySelector(".gui-pr-detail")?.textContent).not.toContain("Bold body");
	});

	test("a comment draft returns when its issue is picked again, and clears on post", async () => {
		const { rpc } = rpcWithDetails([]);
		await render(rpc);
		await typeComment("Draft for issue one");
		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		await act(async () => rows[1]?.click());
		await flush();
		await act(async () => rows[0]?.click());
		await flush();
		expect(host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")?.value).toBe(
			"Draft for issue one",
		);

		await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-comment-submit")?.click());
		await flush();
		const back = host.querySelectorAll<HTMLButtonElement>(".gui-pr-list-row");
		await act(async () => back[1]?.click());
		await flush();
		await act(async () => back[0]?.click());
		await flush();
		expect(host.querySelector<HTMLTextAreaElement>(".gui-pr-comment-composer textarea")?.value).toBe("");
	});

	test("the PR scope choice is restored after a remount", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const openPr = prFixture(5, { title: "Open one" });
		const mergedPr = prFixture(6, { title: "Merged one", state: "MERGED" });
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [openPr, mergedPr] });
			if (method === "github.prView") return Promise.resolve({ pr: mergedPr });
			return Promise.resolve({});
		};
		const rpc = { request } as unknown as RpcClient;
		await render(rpc);
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(1);
		const mergedScope = [...host.querySelectorAll<HTMLButtonElement>(".gui-pr-scope .gui-side-panel-row")].find(row =>
			row.textContent.includes("merged"),
		)!;
		await act(async () => mergedScope.click());
		await flush();
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("Merged one");

		await remount(rpc);
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(1);
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("Merged one");
	});

	test("a label chip narrows the PR list and toggles back off", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const bugPr = prFixture(5, { title: "Bugfix", labels: [{ name: "bug", color: "d73a4a" }] });
		const docsPr = prFixture(6, { title: "Docs", labels: [{ name: "documentation", color: "0075ca" }] });
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [bugPr, docsPr] });
			if (method === "github.prView") return Promise.resolve({ pr: bugPr });
			if (method === "git.status") return Promise.resolve({ branch: "feature/board", ahead: 0 });
			if (method === "git.branches") return Promise.resolve({ branches: ["main"] });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(2);
		const chip = [...host.querySelectorAll<HTMLButtonElement>(".gui-pr-label-chip")].find(c => c.title === "bug")!;
		await act(async () => chip.click());
		await flush();
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(1);
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("Bugfix");
		await act(async () => chip.click());
		await flush();
		expect(host.querySelectorAll(".gui-pr-list-row").length).toBe(2);
	});

	test("detail strips agent HTML markers, shows the rail once, and renders checks a single time", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const detail = prFixture(7, {
			title: "Ship it",
			body: "<!-- CURSOR_AGENT_PR_BODY_BEGIN -->\n\n**Shipped**",
			milestone: { title: "v1.0" },
			statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }],
		});
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [detail] });
			if (method === "github.prView") return Promise.resolve({ pr: detail });
			if (method === "github.prChecks")
				return Promise.resolve({
					checks: [
						{ name: "lint", bucket: "pass" },
						{ name: "test", bucket: "fail" },
					],
				});
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		const pane = host.querySelector(".gui-pr-detail")!;
		expect(pane.textContent).not.toContain("CURSOR_AGENT");
		expect(pane.querySelector(".gui-pr-detail-body strong")?.textContent).toBe("Shipped");
		// The old detail rendered the rollup flat under a collapsed toggle
		// (two check lists, one capped at 20). Now there is one list.
		expect(pane.querySelectorAll(".gui-pr-check-item").length).toBe(0);
		expect(pane.querySelector(".gui-pr-checks-toggle") === null).toBe(false);
		expect(pane.querySelector(".gui-pr-meta-rail") === null).toBe(false);
		expect(pane.querySelector(".gui-pr-meta-rail")?.textContent).toContain("v1.0");
	});

	test("the create-form draft survives switching subtabs", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [] });
			if (method === "git.status") return Promise.resolve({ branch: "feature/board", ahead: 2 });
			if (method === "git.branches") return Promise.resolve({ branches: ["main", "feature/board"] });
			if (method === "github.issues") return Promise.resolve({ issues: [] });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-pr-create-toggle")?.click());
		await flush();
		const title = host.querySelector<HTMLInputElement>(".gui-pr-create input")!;
		const body = host.querySelector<HTMLTextAreaElement>(".gui-pr-create textarea")!;
		await setInputValue(title, "My half-written PR");
		await setInputValue(body, "Draft body text");

		const subtabs = host.querySelectorAll<HTMLButtonElement>(".gui-pane-subtab");
		await act(async () => subtabs[1]?.click());
		await flush();
		await act(async () => subtabs[0]?.click());
		await flush();

		expect(host.querySelector<HTMLInputElement>(".gui-pr-create input")?.value).toBe("My half-written PR");
		expect(host.querySelector<HTMLTextAreaElement>(".gui-pr-create textarea")?.value).toBe("Draft body text");
	});

	test("a merged PR offers no reopen button (GitHub cannot reopen it)", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		localStorage.setItem("musepi-gui-prcenter-pr-scope:/repo", "merged");
		const detail = prFixture(6, { title: "Merged one", state: "MERGED" });
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [detail] });
			if (method === "github.prView") return Promise.resolve({ pr: detail });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		const actions = host.querySelector(".gui-pr-detail-actions");
		expect(actions === null).toBe(false);
		// No Close/Reopen state button at all; the outward actions remain.
		expect(actions?.textContent).not.toContain("Reopen");
		expect(actions?.textContent).not.toContain("Close");
		expect(actions?.textContent).toContain("browser");
	});

	test("bulk actions never send a merged row to prState closed and show state-aware verbs", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		localStorage.setItem("musepi-gui-prcenter-pr-scope:/repo", "all");
		const mergedPr = prFixture(6, { title: "Merged one", state: "MERGED" });
		const openPr = prFixture(5, { title: "Open one", state: "OPEN" });
		const closedPr = prFixture(4, { title: "Closed one", state: "CLOSED" });
		const calls: Call[] = [];
		const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
			calls.push({ method, params });
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [mergedPr, openPr, closedPr] });
			if (method === "github.prView") return Promise.resolve({ pr: mergedPr });
			if (method === "github.prState") return Promise.resolve({ ok: true });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		// Floating dock lives outside the scroll list so toggling never shifts rows.
		expect(host.querySelector(".gui-pr-list-shell > .gui-pr-bulk-wrap") === null).toBe(false);
		expect(host.querySelector(".gui-pr-list .gui-pr-bulk") === null).toBe(true);
		const checks = host.querySelectorAll<HTMLButtonElement>(".gui-pr-row-check");
		expect(checks.length).toBe(3);
		// Check the merged row only: no close/reopen button may appear, and no prState call may fire.
		await act(async () => checks[0]?.click());
		await flush();
		const dock = host.querySelector(".gui-pr-bulk")!;
		expect(dock.textContent).toContain("Merged");
		expect(dock.textContent).not.toContain("Close (");
		expect(dock.textContent).not.toContain("Reopen (");
		expect(calls.filter(call => call.method === "github.prState").length).toBe(0);

		// Adding an open row surfaces "Close (1)" verb and mixed breakdown.
		await act(async () => checks[1]?.click());
		await flush();
		expect(dock.textContent).toContain("2 selected");
		expect(dock.textContent).toContain("1 open");
		expect(dock.textContent).toContain("1 merged");
		expect(dock.textContent).toContain("Close (1)");
		expect(dock.textContent).not.toContain("Reopen (");

		// Adding a closed row surfaces "Reopen (1)" too.
		await act(async () => checks[2]?.click());
		await flush();
		expect(dock.textContent).toContain("Close (1)");
		expect(dock.textContent).toContain("Reopen (1)");

		// Clicking bulk close opens confirmation dialog before calling github.prState.
		const bulkCloseBtn = [...dock.querySelectorAll<HTMLButtonElement>("button")].find(b =>
			b.textContent?.includes("Close (1)"),
		)!;
		await act(async () => bulkCloseBtn.click());
		await flush();
		expect(calls.filter(call => call.method === "github.prState").length).toBe(0);
		const confirmDialog = document.querySelector(".gui-pr-confirm-dialog");
		expect(confirmDialog !== null).toBe(true);
		expect(confirmDialog?.textContent).toContain("#5");
		const confirmBtn = [...confirmDialog!.querySelectorAll<HTMLButtonElement>("button")].find(
			b => b.textContent?.trim() === "Close",
		)!;
		await act(async () => confirmBtn.click());
		await flush();
		expect(calls.filter(call => call.method === "github.prState").length).toBe(1);
	});

	test("the rail sort rows reorder the list by number", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const older = prFixture(5, {
			title: "Older",
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-03-01T00:00:00Z",
		});
		const newer = prFixture(9, {
			title: "Newer",
			createdAt: "2026-02-01T00:00:00Z",
			updatedAt: "2026-01-15T00:00:00Z",
		});
		const request = (method: string): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [older, newer] });
			if (method === "github.prView") return Promise.resolve({ pr: older });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		// Default sort is last-updated: #5 (Mar) before #9 (Jan).
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("#5");
		const byNumber = [...host.querySelectorAll<HTMLButtonElement>(".gui-pr-scope .gui-side-panel-row")].find(
			row => row.textContent.trim() === "Number",
		)!;
		await act(async () => byNumber.click());
		await flush();
		expect(host.querySelector(".gui-pr-list-row")?.textContent).toContain("#9");
	});

	test("the rail repo picker opens a portaled menu and switches the board project", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		let switched: string | null = null;
		await renderPicker({
			selection: "/repo",
			repos: [],
			locals: ["/repo", "/other"],
			onSwitch: (value: string) => {
				switched = value;
			},
		});
		const picker = host.querySelector(".gui-pr-repo-picker")!;
		expect(picker.textContent).toContain("repo");
		const trigger = host.querySelector<HTMLButtonElement>(".gui-pr-repo-picker-trigger")!;
		expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		// Closed: the items are not in the DOM at all (a real popup, not a
		// details element whose hidden content stays mounted inside the rail).
		expect(document.querySelectorAll(".gui-pr-repo-picker-item").length).toBe(0);

		await act(async () => trigger.click());
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") !== null, "picker menu");
		const menu = document.querySelector<HTMLElement>(".gui-pr-repo-picker-menu")!;
		expect(menu.closest(".gui-pr-repo-picker") === null).toBe(true);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const item = pickerItems().find(el => el.title === "/other")!;
		expect(item === undefined).toBe(false);
		await act(async () => item.click());
		expect(switched).toBe("/other");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		// The exit animation keeps the portal mounted briefly; it then unmounts.
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") === null, "picker menu closed");
		expect(document.activeElement === trigger).toBe(true);
	});

	test("picker menu rows keep aligned icon, label and check columns with clear selected state", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		await renderPicker({
			selection: "MuseLinn/MusePi",
			repos: [{ slug: "MuseLinn/MusePi", dir: "/repo" }, { slug: "MuseLinn/long-repository-name-for-team-docs" }],
			locals: ["/local/notes"],
			onSwitch: () => undefined,
		});
		const trigger = await openPicker();
		const menu = document.querySelector<HTMLElement>(".gui-pr-repo-picker-menu")!;
		const list = menu.querySelector<HTMLElement>(".gui-pr-repo-picker-list")!;
		expect(list.getAttribute("role")).toBe("menu");
		expect(trigger.getAttribute("aria-controls")).toBe(list.id);
		const items = pickerItems();
		expect(items.map(item => item.title)).toEqual(
			["All repositories", "/repo", "MuseLinn/long-repository-name-for-team-docs", "/local/notes"].map(
				(title, index) => (index === 0 ? items[0]!.title! : title),
			),
		);
		expect(items.every(item => item.getAttribute("role") === "menuitemradio")).toBe(true);
		expect(items.every(item => item.querySelectorAll(".gui-pr-repo-picker-icon").length === 1)).toBe(true);
		expect(items.every(item => item.querySelectorAll(".gui-pr-repo-picker-check").length === 1)).toBe(true);
		const active = items.filter(item => item.getAttribute("aria-checked") === "true");
		expect(active).toHaveLength(1);
		expect(active[0]?.title).toBe("/repo");
		expect(active[0]?.classList.contains("gui-pr-repo-picker-item--active")).toBe(true);
		expect(active[0]?.querySelector(".gui-pr-repo-picker-check svg") !== null).toBe(true);
		expect(
			items
				.filter(item => item !== active[0])
				.every(item => item.querySelector(".gui-pr-repo-picker-check svg") === null),
		).toBe(true);
		// Two named groups separated by hairlines (all -> repositories; repositories -> locals).
		expect(document.querySelectorAll(".gui-pr-repo-picker-group").length).toBe(2);
		expect(document.querySelectorAll(".gui-pr-repo-picker-sep").length).toBe(2);
	});

	test("picker menu supports keyboard navigation, Escape and outside-click dismissal", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const switched: string[] = [];
		await renderPicker({
			selection: "MuseLinn/MusePi",
			repos: [{ slug: "MuseLinn/MusePi", dir: "/repo" }, { slug: "MuseLinn/musepi-site" }],
			locals: ["/local/notes"],
			onSwitch: value => switched.push(value),
		});
		const trigger = host.querySelector<HTMLButtonElement>(".gui-pr-repo-picker-trigger")!;
		trigger.focus();
		// ArrowDown on the trigger opens the menu and focuses the checked row.
		await act(async () => key(trigger, "ArrowDown"));
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") !== null, "picker menu");
		await until(() => document.activeElement === pickerItems()[1], "checked row focus");
		expect(pickerItems()[1]?.title).toBe("/repo");

		await act(async () => key(pickerItems()[1]!, "ArrowDown"));
		expect(document.activeElement).toBe(pickerItems()[2]);
		await act(async () => key(pickerItems()[2]!, "End"));
		expect(document.activeElement).toBe(pickerItems()[3]);
		await act(async () => key(pickerItems()[3]!, "Home"));
		expect(document.activeElement).toBe(pickerItems()[0]);
		// ArrowUp wraps to the last row.
		await act(async () => key(pickerItems()[0]!, "ArrowUp"));
		expect(document.activeElement).toBe(pickerItems()[3]);

		// Escape closes the menu and hands focus back to the trigger.
		await act(async () => key(document.activeElement as HTMLElement, "Escape"));
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") === null, "escape closed menu");
		expect(document.activeElement === trigger).toBe(true);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");

		// ArrowUp opens with focus on the last row; choosing from the keyboard closes and selects.
		trigger.focus();
		await act(async () => key(trigger, "ArrowUp"));
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") !== null, "picker menu reopened");
		await until(() => document.activeElement === pickerItems()[3], "last row focus");
		await act(async () => {
			(document.activeElement as HTMLButtonElement).click();
		});
		expect(switched).toEqual(["/local/notes"]);
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") === null, "menu closed after pick");

		// Outside mousedown dismisses without stealing focus back to the trigger.
		await act(async () => trigger.click());
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") !== null, "picker menu third open");
		await act(async () => {
			document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		});
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") === null, "outside click closed menu");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	test("picker opened inside another floating menu stays open (nested narrow-board popup)", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const switched: string[] = [];
		await renderPicker(
			{
				selection: "MuseLinn/MusePi",
				repos: [{ slug: "MuseLinn/MusePi", dir: "/repo" }],
				locals: [],
				onSwitch: value => switched.push(value),
			},
			"gui-menu-popup",
		);
		const trigger = await openPicker();
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(document.querySelector(".gui-pr-repo-picker-menu") !== null).toBe(true);
		await act(async () => pickerItems()[0]!.click());
		expect(switched).toEqual(["__all__"]);
		await until(() => document.querySelector(".gui-pr-repo-picker-menu") === null, "nested menu closed");
	});

	test("AI summary is manual-only, shows resolved model pill, and allows quick switching", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const detail = prFixture(7, { title: "Ship it" });
		const calls: Call[] = [];
		const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
			calls.push({ method, params });
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [detail] });
			if (method === "github.prView") return Promise.resolve({ pr: detail });
			if (method === "settings.get") {
				return Promise.resolve({
					"session.summary.model": "",
					knownRoleIds: ["smol", "tiny"],
					resolvedRoleModels: {
						smol: { id: "gpt-5-mini", provider: "openai" },
						tiny: { id: "haiku-4", provider: "anthropic" },
					},
				});
			}
			if (method === "models.listAvailable") {
				return Promise.resolve([{ id: "gpt-5-mini", provider: "openai" }]);
			}
			if (method === "settings.set") return Promise.resolve({ ok: true });
			if (method === "github.summary") {
				return Promise.resolve({ summary: "**TL;DR** ready to merge", model: "openai/gpt-5-mini" });
			}
			return Promise.resolve({});
		};
		const rpc = { request } as unknown as RpcClient;
		await render(rpc);
		// Opening the detail must not spend a token.
		expect(calls.filter(call => call.method === "github.summary").length).toBe(0);
		// Model/role chip displays the active chain target (@smol · gpt-5-mini).
		const modelChip = host.querySelector<HTMLButtonElement>(".gui-pr-ai-model-chip")!;
		expect(modelChip.textContent).toContain("@smol · gpt-5-mini");
		// Idle button is compact ("Generate") without repeating "summary".
		const generate = host.querySelector<HTMLButtonElement>(
			'.gui-pr-ai-summary button[aria-label="Generate summary"]',
		)!;
		expect(generate.textContent?.trim()).toBe("Generate");
		await act(async () => generate.click());
		await flush();
		expect(calls.filter(call => call.method === "github.summary")).toEqual([
			{ method: "github.summary", params: { cwd: "/repo", kind: "pr", number: 7, locale: "en-US" } },
		]);
		expect(host.querySelector(".gui-pr-ai-summary-body")?.textContent).toContain("TL;DR");

		// Quick switcher menu updates session.summary.model via settings.set.
		await act(async () => modelChip.click());
		await until(() => document.querySelector(".gui-pr-ai-model-menu") !== null, "ai model menu");
		const tinyOption = [...document.querySelectorAll<HTMLButtonElement>(".gui-pr-ai-model-menu button")].find(
			b => b.querySelector(".gui-pr-repo-picker-label")?.textContent === "@tiny",
		)!;
		await act(async () => tinyOption.click());
		await flush();
		expect(calls.filter(call => call.method === "settings.set")).toEqual([
			{ method: "settings.set", params: { key: "session.summary.model", value: "@tiny" } },
		]);

		await remount(rpc);
		// Cached summary renders from localStorage — no second call.
		expect(host.querySelector(".gui-pr-ai-summary-body")?.textContent).toContain("TL;DR");
		expect(calls.filter(call => call.method === "github.summary").length).toBe(1);
	});

	test("supports unread markers, saved views, stacked PR chip, readiness pill, audience filter, and keyboard nav", async () => {
		localStorage.setItem("musepi-gui-prcenter-tab", "prs");
		const basePr = prFixture(10, {
			title: "Base PR",
			headRefName: "feat/base",
			baseRefName: "main",
			reviewDecision: "CHANGES_REQUESTED",
			reviews: [
				{ author: { login: "alice" }, state: "CHANGES_REQUESTED", body: "Human review" },
				{ author: { login: "musepibot[bot]" }, state: "COMMENTED", body: "Bot review" },
			],
		});
		const childPr = prFixture(11, {
			title: "Child PR",
			headRefName: "feat/child",
			baseRefName: "feat/base",
			updatedAt: "2026-10-25T00:00:00Z",
		});
		const request = (method: string, params?: Record<string, unknown>): Promise<unknown> => {
			if (method === "github.prStatus") return Promise.resolve({ pr: null });
			if (method === "github.prs") return Promise.resolve({ prs: [childPr, basePr] });
			if (method === "github.prView")
				return Promise.resolve({ pr: Number(params?.number) === 10 ? basePr : childPr });
			return Promise.resolve({});
		};
		await render({ request } as unknown as RpcClient);
		// Unread dots appear until marked read.
		expect(host.querySelectorAll(".gui-pr-unread-dot").length).toBe(2);
		// Stacked PR chip identifies parent #10 on #11.
		expect(host.querySelector(".gui-pr-stack-chip")?.textContent).toContain("#10");
		// Keyboard navigation (`j`) moves active selection to #10.
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
		});
		await flush();
		expect(host.querySelector(".gui-pr-detail-title")?.textContent).toContain("#10");
		// Merge readiness pill reflects CHANGES_REQUESTED.
		expect(host.querySelector(".gui-pr-readiness")?.textContent).toContain("Changes requested");
		// Audience Segmented filter hides bot review when Human is selected.
		const humanBtn = [...host.querySelectorAll<HTMLButtonElement>(".gui-pr-audience-bar button")].find(b =>
			b.textContent?.includes("Human"),
		)!;
		await act(async () => humanBtn.click());
		await flush();
		expect(host.querySelector(".gui-pr-reviews")?.textContent).toContain("Human review");
		expect(host.querySelector(".gui-pr-reviews")?.textContent).not.toContain("Bot review");
		// Keyboard `x` toggles bulk selection on active row; Escape clears.
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
		});
		await flush();
		expect(host.querySelector(".gui-pr-bulk-wrap--open") !== null).toBe(true);
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});
		await flush();
		expect(host.querySelector(".gui-pr-bulk-wrap--open")).toBe(null);
		// Mark all read clears unread dots.
		const markRead = host.querySelector<HTMLButtonElement>(".gui-pr-mark-read-btn")!;
		await act(async () => markRead.click());
		await flush();
		expect(host.querySelectorAll(".gui-pr-unread-dot").length).toBe(0);
	});

	test("a long issue list mounts only the visible window", async () => {
		const issues = Array.from({ length: 80 }, (_, index) => issue(index + 1));
		const rpc = {
			request: (method: string) => {
				if (method === "github.issues") return Promise.resolve({ issues });
				if (method === "github.issueView") return Promise.resolve({ issue: issues[0] });
				return Promise.resolve({});
			},
		} as unknown as RpcClient;
		await render(rpc);
		const titles = [...host.querySelectorAll(".gui-pr-list-title")].map(node => node.textContent);
		expect(titles.includes("Issue 1")).toBe(true);
		expect(titles.includes("Issue 80")).toBe(false);
		expect(titles.length).toBeLessThan(40);
	});
});
