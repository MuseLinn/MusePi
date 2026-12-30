import "./happy-dom-shim"; // MUST be first: ScrollHeaderHost populates its portal ref on mount.
import { describe, expect, test } from "bun:test";
import { t } from "@musepi/client-core";
import { GroupedSessionList } from "@musepi/client-ui-sidebar/src/client/GroupedSessionList";
import { filterSessionTree } from "@musepi/client-ui-sidebar/src/client/session-list-shared";
import { SessionList, type SessionListNode } from "@musepi/client-ui-sidebar/src/client/SessionList";
import { SessionSearchBar } from "@musepi/client-ui-sidebar/src/client/SessionSearchBar";
import { SessionSidebar } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Sidebar session panel contracts (search + groups-tab structure):
 * - the search box reports the sessions a query kept, marks the matched
 *   fragments in row titles, and states an empty result instead of letting a
 *   section's "no sessions yet" fallback read as an empty workspace;
 * - the groups tab has NO 近期 duplication block, and sessions not in a
 *   manual group auto-group by project folder (ZCode 空间 parity).
 */

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

function node(id: string, label: string, updatedAt: string, parentId: string | null = null): SessionListNode {
	return {
		entry: { type: "session", id, parentId, timestamp: updatedAt, updatedAt, label },
		children: [],
	};
}

type Meta = {
	cwd?: string;
	model?: string;
	paused?: boolean;
	working?: boolean;
	status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
	modeId?: string;
	agentCount?: number;
};

/** Full sidebar render (groups tab by default) — the search box, the sections
 *  and the 近期 projection all live here. */
function sidebarHtml(options: {
	nodes: SessionListNode[];
	sessionMeta?: Map<string, Meta>;
	unread?: ReadonlySet<string>;
}): string {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	try {
		act(() => {
			root.render(
				<SessionSidebar
					nodes={options.nodes}
					sessionMeta={options.sessionMeta ?? new Map<string, Meta>()}
					selectedId={null}
					onSelect={() => {}}
					onNewSession={() => {}}
					onDisconnect={() => {}}
					onOpenConnect={() => {}}
					onOpenSettings={() => {}}
					onOpenSearch={() => {}}
					collapsed={false}
					onDeleteArchived={async () => true}
					unread={options.unread}
					connected
					daemonUrl="ws://localhost:8300"
					onReconnect={() => {}}
					hosts={[]}
					onSwitchHost={() => {}}
					onAddHost={() => {}}
					onRemoveHost={() => {}}
				/>,
			);
		});
		return host.innerHTML;
	} finally {
		act(() => root.unmount());
		host.remove();
	}
}

function barHtml(overrides: { open?: boolean; query?: string; matchCount?: number } = {}): string {
	return renderToStaticMarkup(
		<SessionSearchBar
			open={overrides.open ?? true}
			query={overrides.query ?? ""}
			matchCount={overrides.matchCount ?? 0}
			inputRef={createRef<HTMLInputElement>()}
			onQueryChange={() => {}}
			onOpenChange={() => {}}
		/>,
	);
}

function listHtml(searchQuery?: string): string {
	return renderToStaticMarkup(
		<SessionList
			nodes={[node("n1", "DeepSeek 重构", ago(HOUR))]}
			selectedId={null}
			onSelect={() => {}}
			searchQuery={searchQuery}
		/>,
	);
}

describe("分组 tab: 无近期重复区,底栏仍为日期分组", () => {
	test("renders each session exactly once — no 近期 block duplicating the groups below", () => {
		const html = sidebarHtml({ nodes: [node("fresh", "Fresh task", ago(1 * HOUR))] });
		// The row renders the label exactly once in its visible text. A
		// duplicated 近期 block would push this to 2. (The count was never
		// "title attribute + text": the row button never carried title={label}
		// — the original expectation of 2 failed from the commit that
		// introduced this test.)
		const occurrences = html.split("Fresh task").length - 1;
		expect(occurrences).toBe(1);
	});

	test("the groups tab stays date-grouped — no folder blocks duplicating the projects tab", () => {
		// The auto "spaces" folder grouping was reverted (design overlap with
		// the projects tab; imports auto-group into EDITABLE custom groups at
		// import time instead), so a session with a cwd must render only in
		// the date buckets here — no gui-project-block.
		const html = sidebarHtml({
			nodes: [node("a", "Alpha task", ago(1 * HOUR))],
			sessionMeta: new Map([["a", { cwd: "C:/repo/musepi-omp" }]]),
		});
		expect(html).not.toContain("gui-project-block");
		expect(html).toContain("Alpha task");
	});
});

describe("filterSessionTree", () => {
	test("counts what it keeps and prunes branches that cannot match", () => {
		const roots = [node("a", "DeepSeek refactor", ago(HOUR)), node("b", "Unrelated note", ago(HOUR))];
		const result = filterSessionTree(roots, "deep", n => n.entry.label ?? "");
		expect(result.matched).toBe(1);
		expect(result.nodes.map(n => n.entry.id)).toEqual(["a"]);
	});

	test("keeps a matched ancestor as a container without counting it", () => {
		const parent = {
			...node("p", "Parent task", ago(3 * HOUR)),
			children: [node("c", "Child deep dive", ago(HOUR))],
		};
		const result = filterSessionTree([parent], "deep", n => n.entry.label ?? "");
		expect(result.matched).toBe(1);
		expect(result.nodes.map(n => n.entry.id)).toEqual(["p"]);
		expect(result.nodes[0]!.children.map(n => n.entry.id)).toEqual(["c"]);
	});

	test("returns the list untouched for an empty query", () => {
		const roots = [node("a", "Anything", ago(HOUR))];
		const result = filterSessionTree(roots, "   ", () => "");
		expect(result.matched).toBe(0);
		expect(result.nodes).toBe(roots);
	});
});

describe("session search box", () => {
	test("reports the match count and the Escape affordance", () => {
		const html = barHtml({ query: "deep", matchCount: 3 });
		expect(html).toContain(t("settings.searchMatchCount", { count: 3 }));
		expect(html).toContain(t("settings.escClearClose"));
		expect(html).toContain('value="deep"');
		expect(html).toContain(t("settings.clear"));
	});

	test("renders the empty state when the query matches nothing", () => {
		const html = barHtml({ query: "zzz", matchCount: 0 });
		expect(html).toContain(t("settings.noMatchingSessions"));
		expect(html).not.toContain(t("settings.searchMatchCount", { count: 0 }));
	});

	test("shows neither a count nor the empty state without a query", () => {
		const html = barHtml({ query: "", matchCount: 0 });
		expect(html).toContain("<input");
		expect(html).not.toContain(t("settings.noMatchingSessions"));
		expect(html).not.toContain(t("settings.searchMatchCount", { count: 0 }));
	});

	test("stays inert rather than absent while closed (Reveal standard)", () => {
		const html = barHtml({ open: false });
		expect(html).toContain('aria-hidden="true"');
		expect(html).toContain("inert");
		expect(html).toContain("gui-collapse");
	});
});

describe("row title highlight", () => {
	test("marks the matched fragment and keeps the rest of the title", () => {
		const html = listHtml("deep");
		expect(html).toContain(">Deep</mark>");
		expect(html).toContain("Seek 重构");
	});

	test("marks nothing for a scattered subsequence match", () => {
		expect(listHtml("ds")).not.toContain("<mark");
	});

	test("renders plain titles when no search is active", () => {
		expect(listHtml()).not.toContain("<mark");
	});
});

describe("sidebar search affordance", () => {
	test("keeps the closed box mounted but inert (Reveal standard) behind a keyboard toggle", () => {
		const html = sidebarHtml({ nodes: [node("n1", "Task", ago(HOUR))] });
		// Conditional-block standard: the block stays mounted so its enter/exit
		// animates and its draft survives, and the closed state is inert +
		// aria-hidden — unreachable, not unrendered.
		expect(/class="gui-collapse[^"]*" aria-hidden="true" inert/.test(html)).toBe(true);
		// The toggle carries its own accelerator hint and reports the collapsed
		// state, so the box is reachable without a pointer.
		expect(/data-search-toggle="true"[^>]*aria-expanded="false"/.test(html)).toBe(true);
		expect(html).toContain(`aria-label="${t("settings.searchSessions")}"`);
	});
});

describe("date-grouped list under search", () => {
	test("keeps its empty-workspace fallback without a query", () => {
		const html = renderToStaticMarkup(
			<GroupedSessionList nodes={[]} selectedId={null} onSelect={() => {}} searchQuery="" />,
		);
		expect(html).toContain(t("transcript.noSessionsYet"));
	});

	test("drops the fallback while a query owns the result", () => {
		// A query can match only pinned/scheduled sessions; the sections that did
		// render carry the result, so the empty-workspace copy would contradict
		// what the user sees.
		const html = renderToStaticMarkup(
			<GroupedSessionList nodes={[]} selectedId={null} onSelect={() => {}} searchQuery="deep" />,
		);
		expect(html).not.toContain(t("transcript.noSessionsYet"));
	});
});
