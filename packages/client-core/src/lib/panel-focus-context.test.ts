import { describe, expect, it } from "bun:test";
import {
	dismissActivePanelContext,
	formatActivePanelContextHint,
	getActivePanelChipInfo,
	getActivePanelContextSnapshot,
	getActivePanelFocus,
	isActivePanelContextDismissed,
	resolvePanelContextHintForPrompt,
	resolvePanelContextHintForSend,
	restoreActivePanelContext,
	setActivePanelFocus,
	subscribeActivePanelFocus,
} from "./panel-focus-context";

describe("panel-focus-context", () => {
	it("stores, notifies, and deduplicates active panel focus", () => {
		setActivePanelFocus(null);
		const seen: Array<string | null> = [];
		const unsub = subscribeActivePanelFocus(focus => seen.push(focus?.filePath ?? focus?.url ?? null));
		try {
			setActivePanelFocus({
				surface: "files",
				label: "App.tsx",
				target: "src/App.tsx",
				filePath: "src/App.tsx",
				line: 42,
				sessionId: "s1",
			});
			// Identical payload does not re-notify.
			setActivePanelFocus({
				surface: "files",
				label: "App.tsx",
				target: "src/App.tsx",
				filePath: "src/App.tsx",
				line: 42,
				sessionId: "s1",
			});
			expect(getActivePanelFocus()?.filePath).toBe("src/App.tsx");
			expect(getActivePanelFocus()?.line).toBe(42);
			expect(seen).toEqual(["src/App.tsx"]);
		} finally {
			unsub();
			setActivePanelFocus(null);
		}
	});

	it("formats file (with lines), review diff, and browser hints while ignoring mismatched sessions", () => {
		expect(
			formatActivePanelContextHint(
				{
					surface: "files",
					label: "ContextPanel.tsx",
					filePath: "packages/client/ui-panel/src/client/ContextPanel.tsx",
					line: 120,
					sessionId: "s1",
				},
				"s1",
			),
		).toBe('[Active right panel: file "packages/client/ui-panel/src/client/ContextPanel.tsx" (line 120)]');

		expect(
			formatActivePanelContextHint(
				{
					surface: "files",
					label: "ContextPanel.tsx",
					filePath: "src/ContextPanel.tsx",
					line: 10,
					endLine: 25,
					sessionId: "s1",
				},
				"s1",
			),
		).toBe('[Active right panel: file "src/ContextPanel.tsx" (lines 10-25)]');

		expect(
			formatActivePanelContextHint(
				{
					surface: "review",
					label: "Review",
					reviewPath: "src/index.ts",
					sessionId: "s1",
				},
				"s1",
			),
		).toBe('[Active right panel: diff review "src/index.ts"]');

		expect(
			formatActivePanelContextHint(
				{
					surface: "browser",
					label: "OpenCode Docs",
					url: "https://opencode.ai/docs",
					sessionId: "s1",
				},
				"s1",
			),
		).toBe('[Active right panel: browser "https://opencode.ai/docs" (OpenCode Docs)]');

		// Different session must not leak context.
		expect(
			formatActivePanelContextHint(
				{
					surface: "files",
					label: "secret.ts",
					filePath: "src/secret.ts",
					sessionId: "s-other",
				},
				"s1",
			),
		).toBeNull();
	});

	it("builds concise chip labels and manages dismiss/auto-restore across target switches", () => {
		setActivePanelFocus(null);
		restoreActivePanelContext();

		const fileFocus = {
			surface: "files",
			label: "ContextPanel.tsx",
			filePath: "packages/client/ui-panel/src/client/ContextPanel.tsx",
			line: 88,
			sessionId: "s1",
		};
		setActivePanelFocus(fileFocus);
		expect(getActivePanelChipInfo(fileFocus, "s1")).toEqual({
			kind: "file",
			label: "ContextPanel.tsx:88",
			detail: "packages/client/ui-panel/src/client/ContextPanel.tsx:88",
		});
		expect(isActivePanelContextDismissed()).toBe(false);

		dismissActivePanelContext();
		expect(isActivePanelContextDismissed()).toBe(true);
		expect(getActivePanelContextSnapshot().dismissed).toBe(true);

		// Moving cursor within the same file keeps the user's dismissal intact.
		setActivePanelFocus({ ...fileFocus, line: 95 });
		expect(isActivePanelContextDismissed()).toBe(true);

		// Switching to a different file clears dismissal automatically.
		setActivePanelFocus({
			surface: "review",
			label: "Review",
			reviewPath: "src/foo.ts",
			sessionId: "s1",
		});
		expect(isActivePanelContextDismissed()).toBe(false);
		expect(getActivePanelChipInfo(getActivePanelFocus(), "s1")).toEqual({
			kind: "review",
			label: "Diff · foo.ts",
			detail: "src/foo.ts",
		});

		setActivePanelFocus(null);
	});

	it("attaches hint directly when composer chip is attached and suppresses when dismissed", () => {
		const focus = {
			surface: "files",
			label: "ChatView.tsx",
			filePath: "src/ChatView.tsx",
			line: 42,
			sessionId: "s1",
		};

		// Attached chip works even for natural phrasing without deictic keywords.
		expect(resolvePanelContextHintForSend("把这里的样式调紧凑一点", focus, "s1", { attached: true })).toBe(
			'[Active right panel: file "src/ChatView.tsx" (line 42)]',
		);

		// Dismissed chip never attaches, even with deictic keywords.
		expect(resolvePanelContextHintForSend("帮我看下右边这个文件", focus, "s1", { attached: false })).toBeNull();

		// Already explicitly named path does not duplicate.
		expect(resolvePanelContextHintForSend("帮我看下 src/ChatView.tsx", focus, "s1", { attached: true })).toBeNull();

		// Legacy heuristic fallback still works when `attached` is omitted.
		expect(resolvePanelContextHintForPrompt("帮我看下右边这个文件", focus, "s1")).toBe(
			'[Active right panel: file "src/ChatView.tsx" (line 42)]',
		);
		expect(resolvePanelContextHintForPrompt("你好，介绍一下 bun", focus, "s1")).toBeNull();
	});
});
