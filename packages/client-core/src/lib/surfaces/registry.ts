/*
 * Surface registry for the right toolbar/panel: each surface declares
 * id/label/icon/availability/defaultWidthFraction; the RightRail orders,
 * hides, and sizes the panel accordingly. Pure module data + persistence,
 * no React.
 */

import type { RpcClient } from "@musepi/client-core";
import {
	PANEL_WIDTH_COLLAPSE_PX,
	PANEL_WIDTH_DEFAULT_PX,
	PANEL_WIDTH_MAX_PX,
} from "@musepi/client-core/src/lib/layout-metrics";
import type { PanelTabDescriptor } from "@musepi/client-core/src/lib/panel-tabs";
import type { AgentSnapshot } from "@musepi/pi-wire";

export type SurfaceAvailability = "always" | "has-content";
export type SurfaceId =
	| "context"
	| "files"
	| "artifacts"
	| "trajectory"
	| "jobs"
	| "git"
	| "pr"
	| "diff"
	| "notes"
	| "browser"
	| "agent"
	| "session"
	| "session.agent"
	| (string & {}); // 扩展槽注入（panel.tab.* / rail.*）

export interface SurfaceProps {
	rpc: RpcClient | null;
	sessionId?: string | null;
	cwd?: string;
	/** Surfaces with open tabs (tab-primary model). Feeds the has-content
	 *  fallback: a has-content surface without its own predicate stays
	 *  visible while it has open tabs — a panel the user is working in must
	 *  not vanish on a state change. */
	openSurfaces?: ReadonlySet<string>;
	/** Which lane the open session belongs to. A bot or room session is a
	 *  conversation, not a workbench: several surfaces exist to inspect a
	 *  coding session's workspace and have nothing to say there. */
	lane?: "workbench" | "bot";
}

export type SurfaceGroup = "primary" | "secondary" | "tertiary";

export interface SurfaceDescriptor {
	id: SurfaceId;
	/** i18n key（用 t() 取 display） */
	label: string;
	/** i18n key — rail hover tooltip 的第二行。省略时 tooltip 只显示 label。 */
	description?: string;
	/** oc-icons 的 IconName */
	icon: string;
	/** 分组：primary 显式图标、secondary 折叠菜单、tertiary 不占 rail */
	group: SurfaceGroup;
	/** has-content：仅在“有内容”时出现在 rail（如无 diff/PR 时隐藏） */
	availability: SurfaceAvailability;
	/** 依赖会话：无 sessionId 时不可开启。rail 隐藏它；面板空态页把它渲染成
	 *  禁用项（保留“这里有什么”的信息，而不是假装不存在）。 */
	requiresSession?: boolean;
	/** 面板默认宽度占比（0..1），起步宽由它决定 */
	defaultWidthFraction: number;
	/** 可选：是否有一个对应“是否有内容”的判定 */
	hasContent?(ctx: SurfaceProps): boolean;
	render?(rpc: RpcClient | null, props: SurfaceProps): unknown;
}

export const COMPACTION_PANEL_SURFACE = "ext:panel.tab.compaction";

/** The agent's own session metadata tab, opened from the chat island. */
export const AGENT_INFO_SURFACE = "session.agent";

const INSPECTOR_SURFACES: ReadonlySet<string> = new Set([
	AGENT_INFO_SURFACE,
	COMPACTION_PANEL_SURFACE,
	"ext:panel.tab.side-question",
]);

/** Ephemeral inspector / helper tabs that visually separate from persistent
 *  workspace tabs (files, git, browser, artifacts) in the panel tab strip. */
export function isInspectorSurface(surfaceId: string): boolean {
	return INSPECTOR_SURFACES.has(surfaceId);
}

/** One tab per session (the target and the dedupe key are the session id). */
export function sessionAgentTabDescriptor(sessionId: string, label: string): PanelTabDescriptor {
	return {
		surface: AGENT_INFO_SURFACE,
		target: sessionId,
		dedupeKey: sessionId,
		label,
		readOnly: false,
	};
}

/** Address-only descriptor: summary content is re-read from the daemon. */
export function compactionTabDescriptor(entryId: string, label: string): PanelTabDescriptor {
	return {
		surface: COMPACTION_PANEL_SURFACE,
		target: entryId,
		dedupeKey: entryId,
		label,
		readOnly: true,
	};
}

/**
 * One subagent session tab. Identity is the AGENT id, not the address: a
 * live-progress row and a disk-roster row for the same agent must land on one
 * tab, even though only the roster knows the child session id.
 */
export function agentTabDescriptor(
	agent: Pick<AgentSnapshot, "id" | "displayName">,
	childSessionId?: string | null,
): PanelTabDescriptor {
	return {
		surface: "agent",
		target: childSessionId ?? agent.id,
		dedupeKey: agent.id,
		label: agent.displayName,
		readOnly: false,
	};
}

/* ── 内置 surface ─────────────────────────────────────────────── */
export const SURFACES: SurfaceDescriptor[] = [
	// Session views (formerly the panel header tabs) — VSCode Activity-Bar
	// unification: ONE rail drives the whole panel.
	{
		id: "context",
		label: "context",
		description: "surface description context",
		icon: "donut-chart",
		group: "primary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.5,
	},
	{
		id: "files",
		label: "files",
		description: "surface description files",
		icon: "folder",
		group: "primary",
		availability: "always",
		defaultWidthFraction: 0.5,
	},
	// Artifacts panel (设计板 W3): discovered artifact.manifest.json sidecars
	// in the workspace, with the entry-file viewer behind each card.
	// Background async jobs (Kimi parity): the composer chip opens this tab;
	// secondary so the rail keeps its primary icons while the surface stays
	// discoverable in the overflow menu.
	{
		id: "jobs",
		label: "general.backgroundJobs",
		description: "surface description jobs",
		icon: "task",
		group: "secondary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.5,
	},
	{
		id: "artifacts",
		label: "artifacts",
		description: "surface description artifacts",
		icon: "stack",
		group: "primary",
		availability: "always",
		defaultWidthFraction: 0.55,
	},
	{
		id: "trajectory",
		label: "trajectory",
		description: "surface description trajectory",
		icon: "list-unordered",
		group: "primary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.5,
	},
	// Workbench tool panes.
	// Git is a single rail entry (Phase 3 merge): the panel opens with a
	// view-local sub-tab bar switching workspace changes / commit history /
	// pull requests (see GitPanel in ContextPanel). The old 3 independent
	// git/diff/pr surfaces are folded into it.
	{
		id: "git",
		label: "git",
		description: "surface description git",
		icon: "git-branch",
		group: "primary",
		availability: "always",
		defaultWidthFraction: 0.55,
	},
	// Turn review (dsh changes-review parity): one turn's changed files with
	// their per-operation diffs, opened on demand from the turn-files card.
	// Secondary so the primary rail does not duplicate `git` while staying
	// reachable from the overflow menu and direct card clicks.
	{
		id: "review",
		label: "general.turnReview",
		description: "surface description review",
		icon: "history",
		group: "secondary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.55,
	},
	{
		id: "notes",
		label: "project knowledge",
		description: "surface description notes",
		icon: "book-open",
		group: "secondary",
		availability: "always",
		defaultWidthFraction: 0.5,
	},
	{
		id: "browser",
		label: "browser",
		description: "surface description browser",
		icon: "global",
		group: "primary",
		availability: "always",
		defaultWidthFraction: 0.6,
	},
	/* Agents hub (TUI Agent Hub parity): the session's roster; a swarm-card
	 * member row / roster row drills the trajectory detail into THIS view.
	 * Appended after the panes so the ⌘1..8 rail-order jump only shifts at
	 * the tail. */
	{
		id: "agents",
		label: "agents",
		description: "surface description agents",
		icon: "ai-agent",
		group: "primary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.5,
	},
	// Subagent session detail (agents-hub drill-down): one tab per agent, so
	// its live transcript + chat sit beside the roster instead of only in the
	// in-pane drawer. Tertiary: it never occupies the rail.
	{
		id: "agent",
		label: "agents.subagentTab",
		icon: "ai-agent",
		group: "tertiary",
		availability: "always",
		defaultWidthFraction: 0.5,
	},
	// A normal session shown beside the active chat. Unlike `agent`, the
	// target is an ordinary session id and the body is the full steerable
	// session view (transcript + composer + approval/ask dock). Tertiary:
	// opened from the session list, never from the rail.
	{
		id: "session",
		label: "general.sideSession",
		icon: "layout-right",
		group: "tertiary",
		availability: "always",
		defaultWidthFraction: 0.5,
	},
	// The ACTIVE session's own identity and controls, opened by the chat
	// island: the agent's orb and live state, the model list, the thinking
	// ladder, and the metadata the composer no longer carries. Tertiary —
	// the island is its launcher, never the rail.
	{
		id: AGENT_INFO_SURFACE,
		label: "general.agentInfoTab",
		icon: "ai-agent",
		group: "tertiary",
		availability: "always",
		requiresSession: true,
		defaultWidthFraction: 0.42,
	},
];

const byId = new Map<string, SurfaceDescriptor>(SURFACES.map(s => [s.id, s]));
export function surfaceById(id: string | null): SurfaceDescriptor | undefined {
	return id ? byId.get(id) : undefined;
}

/** 会话级表面（context / trajectory / agents）在没有 sessionId 时不能开启：
 *  它们读的都是会话状态，打开只会得到一屏占位。 */
export function surfaceRequiresSession(s: SurfaceDescriptor): boolean {
	return s.requiresSession === true;
}

/** 对于 has-content surface：有判定函数用它；否则退到"有打开的 tab 即可见"
 * —— 用户正在用的面板不因状态变化消失。会话级表面还要求当前有会话。 */
/** Surfaces that only mean something for a workbench session.
 *
 * A bot or room conversation has no project workspace, no diff and no git
 * branch of its own, so those panes would open onto an empty page that says
 * nothing. Listing them here hides them from the rail in that lane, and the
 * list is explicit rather than "everything except these" so a new surface
 * shows up by default instead of disappearing. `review` belongs here for
 * the same reason `trajectory` does: both read a coding session's turn
 * entries, and a bot lane's turns are conversation, not workbench edits. */
const WORKBENCH_ONLY_SURFACES: ReadonlySet<SurfaceId> = new Set(["git", "pr", "diff", "trajectory", "review"]);

export function surfaceVisible(s: SurfaceDescriptor, ctx: SurfaceProps): boolean {
	if (surfaceRequiresSession(s) && !ctx.sessionId) return false;
	// In a bot or room conversation, the workspace-shaped panes are not hidden
	// information — there is nothing to show.
	if (ctx.lane === "bot" && WORKBENCH_ONLY_SURFACES.has(s.id)) return false;
	if (s.availability === "always") return true;
	if (s.hasContent) return s.hasContent(ctx);
	return ctx.openSurfaces?.has(s.id) ?? false;
}

/** Whether the surface is lane-hidden (workbench-only in a bot lane) — the
 *  restore menu's filter: a surface this lane cannot show must not be
 *  offered back, while session-gating stays the rail's own concern. */
export function surfaceLaneHidden(s: SurfaceDescriptor, lane: SurfaceProps["lane"]): boolean {
	return lane === "bot" && WORKBENCH_ONLY_SURFACES.has(s.id);
}

/* ── 持久化 ───────────────────────────────────────────────────── */
export const SURFACE_ORDER_KEY = "musepi-gui-right-order";
export const SURFACE_CTX_PREFIX = "musepi-gui-right-ctx-";
export const SURFACE_WIDTHS_KEY = "musepi-gui-right-widths";
export const SURFACE_HIDDEN_KEY = "musepi-gui-right-hidden";
/** One width for the whole right panel — switching tabs must not resize it. */
export const SURFACE_WIDTH_KEY = "musepi-gui-right-width";

/** 每表面宽度（px），200–1200 钳制；非法整体丢弃。 */
export function readSurfaceWidths(): Record<string, number> {
	try {
		const raw = localStorage.getItem(SURFACE_WIDTHS_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
		const out: Record<string, number> = {};
		for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
			const px = Number(value);
			if (typeof id === "string" && id !== "" && Number.isFinite(px)) {
				out[id] = Math.min(1200, Math.max(200, Math.round(px)));
			}
		}
		return out;
	} catch {
		return {};
	}
}

function clampWidth(px: number): number {
	return Math.min(PANEL_WIDTH_MAX_PX, Math.max(PANEL_WIDTH_COLLAPSE_PX, Math.round(px)));
}

function readStoredPanelWidth(): number | null {
	try {
		const raw = localStorage.getItem(SURFACE_WIDTH_KEY);
		if (raw === null || raw.trim() === "") return null;
		const n = Number(raw);
		return Number.isFinite(n) ? clampWidth(n) : null;
	} catch {
		return null;
	}
}

/** One remembered width for the whole panel: shared key → first valid legacy
 *  per-surface value → the shared default.
 *
 * The default used to be `0.5 × 900` = 450 at the call site, which measured as a
 * near-1:1 split against the chat column; it comes from `layout-metrics.ts` now
 * so the open width, the reset width and the drag budget describe one panel. */
export function panelWidth(): number {
	const shared = readStoredPanelWidth();
	if (shared !== null) return shared;
	const legacy = Object.values(readSurfaceWidths())[0];
	if (legacy !== undefined) return legacy;
	return clampWidth(PANEL_WIDTH_DEFAULT_PX);
}

export function writePanelWidth(px: number): void {
	try {
		localStorage.setItem(SURFACE_WIDTH_KEY, String(clampWidth(px)));
	} catch {
		/* ignore */
	}
}

/** 用户隐藏的表面 id（rail 不渲染，⌘ 跳转跳过；面板已打开的不强制关闭）。 */
export function readHiddenSurfaces(): string[] {
	try {
		const raw = localStorage.getItem(SURFACE_HIDDEN_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((id): id is string => typeof id === "string" && id !== "");
	} catch {
		return [];
	}
}

export function writeHiddenSurfaces(ids: readonly string[]): void {
	try {
		localStorage.setItem(SURFACE_HIDDEN_KEY, JSON.stringify([...ids]));
	} catch {
		/* ignore */
	}
}

/** 读取（并按注册表兜底）工具栏顺序；返回稳定顺序的字面 id 列表。 */
export function readSurfaceOrder(cwd?: string): string[] {
	const key = cwd ? `${SURFACE_CTX_PREFIX}${cwd}` : SURFACE_ORDER_KEY;
	let order: string[] = [];
	try {
		const raw = localStorage.getItem(key);
		if (raw) order = JSON.parse(raw);
	} catch {
		/* ignore */
	}
	// 兜底 = 注册表顺序，并落掉已不存在的 id。Tertiary surfaces are tab hosts
	// opened by their owner (an agent's session), never rail entries — so they
	// are neither restored into the rail nor addressed by ⌘-digit shortcuts.
	const fallback = SURFACES.filter(s => s.group !== "tertiary").map(s => s.id);
	const validNew = order.filter(id => {
		const surface = byId.get(id);
		return surface !== undefined && surface.group !== "tertiary";
	});
	const missing = fallback.filter(id => !(validNew as string[]).includes(id));
	return [...validNew, ...missing];
}

export function writeSurfaceOrder(ids: string[], cwd?: string): void {
	const key = cwd ? `${SURFACE_CTX_PREFIX}${cwd}` : SURFACE_ORDER_KEY;
	try {
		localStorage.setItem(key, JSON.stringify(ids));
	} catch {
		/* ignore */
	}
}
