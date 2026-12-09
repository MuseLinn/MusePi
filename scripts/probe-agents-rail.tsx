/**
 * Visual probe for the agents rail and drawer.
 *
 * Renders the REAL components (not a hand-built copy of their DOM) so the stylesheet
 * they import is the one under test, then screenshots them in headless Chrome. The
 * fixture exercises the cases the old flat rail could not express: a sub-subagent, a
 * sibling subtree that must stay contiguous, an orphan whose parent is gone, and a
 * parked agent waiting on the user.
 *
 * happy-dom is installed as a global first: the client package registers custom
 * elements at module scope, so importing it under plain Bun throws before rendering.
 *
 * Usage: bun scripts/probe-agents-rail.tsx <out-dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/" });
const globals = globalThis as unknown as Record<string, unknown>;
for (const key of [
	"window",
	"document",
	"HTMLElement",
	"customElements",
	"CustomEvent",
	"Event",
	"Node",
	"Element",
	"HTMLDivElement",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"getComputedStyle",
	"matchMedia",
]) {
	const value = (window as unknown as Record<string, unknown>)[key];
	if (value !== undefined) globals[key] = typeof value === "function" ? value.bind(window) : value;
}

const { renderToStaticMarkup } = await import("react-dom/server");
const { AgentsPanel } = await import("../packages/client-core/src/components/agents/AgentsPanel");
const wire = await import("@musepi/pi-wire");
type AgentSnapshot = import("@musepi/pi-wire").AgentSnapshot;
type SubagentProgressPayload = import("@musepi/pi-wire").SubagentProgressPayload;
void wire;

const outDir = process.argv[2] ?? join(import.meta.dir, "../.tmp/agents-probe");
mkdirSync(outDir, { recursive: true });

const base = (id: string, over: Partial<AgentSnapshot>): AgentSnapshot => ({
	id,
	displayName: id,
	kind: "sub",
	status: "idle",
	hasSessionFile: true,
	createdAt: 0,
	lastActivity: Date.now() - 60_000,
	...over,
});

const agents: AgentSnapshot[] = [
	base("Main", { kind: "main", displayName: "Main", status: "running", lastActivity: Date.now() - 2_000 }),
	base("scout", { displayName: "scout", parentId: "Main", status: "running", agentName: "scout" }),
	base("scout-1", { displayName: "scout-1", parentId: "scout", status: "running" }),
	base("scout-2", { displayName: "scout-2", parentId: "scout", status: "parked" }),
	base("designer", { displayName: "designer", parentId: "Main", status: "idle" }),
	base("orphan", { displayName: "orphan", parentId: "gone-parent", status: "idle" }),
];

const progress = new Map<string, SubagentProgressPayload>();
const payload = (id: string, over: Record<string, unknown>): SubagentProgressPayload => ({
	index: 0,
	agent: id,
	task: "investigate the parser",
	progress: {
		index: 0,
		id,
		agent: id,
		status: "running",
		task: "investigate the parser",
		description: "Investigate the parser and report the failure mode",
		currentTool: "grep",
		currentToolArgs: "pattern=parse(",
		recentTools: [],
		recentOutput: [],
		toolCount: 12,
		requests: 4,
		tokens: 18_400,
		cost: 0.021,
		durationMs: 92_000,
		resolvedModel: "deepseek/deepseek-chat",
		...over,
	} as SubagentProgressPayload["progress"],
});
progress.set("scout", payload("scout", {}));
progress.set("scout-1", payload("scout-1", { currentTool: "read", currentToolArgs: "src/parser.ts" }));
progress.set("scout-2", payload("scout-2", { awaitingApproval: true, currentTool: undefined }));
progress.set("designer", payload("designer", { currentTool: undefined, lastIntent: "waiting for the fleet" }));

const { createElement } = await import("react");
const markup = renderToStaticMarkup(
	createElement(AgentsPanel, {
		agents,
		progress,
		lifecycle: new Map(),
		selectedId: "scout-2",
		onSelect: () => {},
	}),
);

const html = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
/* The probe must load the same token sheet the app does, or every var() is null
   and the computed colours mean nothing. */
@import url("../../packages/client-core/src/styles/tokens.css");
@import url("../../packages/client-core/src/components/agents/agents.css");
html, body { margin: 0; background: var(--bg); color: var(--fg); }
#stage { width: 360px; padding: 8px; }
</style></head>
<body><div id="stage">${markup}</div></body></html>`;

const htmlPath = join(outDir, "agents-rail.html");
writeFileSync(htmlPath, html);

// The drawer is the other half of the same surface: it must state the assignment and
// the lineage before the transcript, so the probe renders it too.
const { AgentDrawer } = await import("../packages/client-core/src/components/agents/AgentDrawer");
const drawerAgent = agents.find(a => a.id === "scout-2")!;
// The drawer subscribes to the peer store for live progress; the probe supplies the
// same shape a real client exposes, with the fixture's frame already in it.
const drawerClient = {
	getSnapshot: () => ({
		agents,
		progress,
		lifecycle: new Map(),
		selectedId: null,
	}),
	subscribe: () => () => {},
	fetchTranscript: async () => ({ text: "", newSize: 0 }),
	sendAgentCmd: () => {},
} as never;
const drawerMarkup = renderToStaticMarkup(
	createElement(AgentDrawer, {
		agent: drawerAgent,
		client: drawerClient,
		host: undefined,
		onClose: () => {},
	}),
);
const drawerHtml = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
@import url("../../packages/client-core/src/styles/tokens.css");
@import url("../../packages/client-core/src/components/agents/agents.css");
html, body { margin: 0; background: var(--bg); color: var(--fg); }
</style></head>
<body>${drawerMarkup}</body></html>`;
const drawerPath = join(outDir, "agent-drawer.html");
writeFileSync(drawerPath, drawerHtml);
console.log(drawerPath);
