import { SIDEBAR_PANEL_SLOT_PREFIX } from "@musepi/client-ui-sidebar/client";
import { slotKindOf } from "@musepi/collab-proto/extension-slots";
import { FILE_WORKSPACE_SLOT, FILE_WORKSPACE_SURFACE } from "./file-workspace";

/**
 * Pure slot-selection core (dsh `ui-slots` SlotCore parity): which
 * contributed components a seat renders, decided from the registry list
 * alone — no React, no RPC, no DOM. The host (`slot-host.tsx`) owns
 * registry subscription, module loading and mounting; this module owns the
 * order/election rules both share, so they are unit-testable without a
 * renderer. Signatures stay generic over the structural component view so
 * `SlotComponent` satisfies them without a conversion.
 */
export interface SlotCoreComponent {
	slot: string;
	id?: string;
	order?: number;
	error?: string;
	availability?: string;
	key?: string;
	entryKinds?: readonly string[];
	code: string;
	url?: string;
}

/**
 * List-slot identity: an entry with an `id` is ONE addressable contribution, so
 * a later contributor with the same id replaces the earlier one in place
 * (reference semantics: replace or add a single pill by id). Entries without
 * an id cannot be addressed, so they all stay.
 */
export function mergeListSeatEntries<T extends { id?: string }>(items: readonly T[]): T[] {
	const out: T[] = [];
	const byId = new Map<string, number>();
	for (const item of items) {
		if (item.id === undefined) {
			out.push(item);
			continue;
		}
		const at = byId.get(item.id);
		if (at === undefined) {
			byId.set(item.id, out.length);
			out.push(item);
			continue;
		}
		out[at] = item;
	}
	return out;
}

export interface ChainOwnerContext {
	slot: string;
	sessionId?: string | null;
	cwd?: string;
}

export type ChainSelect = (owner: ChainOwnerContext) => unknown;

/** Chain election over already-sorted candidates: the first entry whose
 *  `select` returns non-null wins and receives that value as `matched`;
 *  entries without a select, errored entries, and throwing selects are
 *  skipped. Pure — the host owns module loading, this owns the order. */
export function electChainWinner<T extends { error?: string }>(
	items: readonly T[],
	selects: ReadonlyMap<T, ChainSelect | undefined>,
	owner: ChainOwnerContext,
): { item: T; matched: unknown } | null {
	for (const item of items) {
		if (item.error !== undefined) continue;
		const select = selects.get(item);
		if (select === undefined) continue;
		let matched: unknown;
		try {
			matched = select(owner);
		} catch {
			continue;
		}
		if (matched != null) return { item, matched };
	}
	return null;
}

/** Pick compiled components registered for one exact slot. For `keyed`
 *  slots the caller passes the dispatch key (`entryKey`): only entries
 *  whose `key` (or `entryKinds`, the chat-node spelling) carries it match,
 *  and the winner takes the cell like `single`. */
export function slotComponentsFor<T extends SlotCoreComponent>(
	all: readonly T[],
	slot: string,
	entryKey?: string,
): T[] {
	const matching = all
		.filter(c => c.slot === slot && ((c.code?.length ?? 0) > 0 || c.url || c.error))
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
	const kind = slotKindOf(slot);
	if (kind === "keyed") {
		// No dispatch key: return every candidate for caller-side
		// filtering (ChatView fetches all chat.node components and
		// dispatches by kind itself). Generic hosts must pass an
		// entryKey — SlotComponentHost renders fallback without one.
		if (entryKey === undefined) return mergeListSeatEntries(matching);
		return matching.filter(c => c.key === entryKey || c.entryKinds?.includes(entryKey) === true).slice(-1);
	}
	// `single` slots hold ONE occupant: the last contributor (by order, then
	// registration order) takes the slot, the earlier ones give way. Rendering
	// both would put two competing readouts in one place — e.g. two model
	// balances side by side with no way to tell which is authoritative.
	if (kind === "single") return matching.slice(-1);
	return mergeListSeatEntries(matching);
}

/** Pick compiled components whose slot starts with a namespace prefix
 *  (内核级 slot:PANEL_TAB_SLOT_PREFIX 等按前缀自动挂载)。 */
export function slotComponentsByPrefix<T extends SlotCoreComponent>(
	all: readonly T[],
	prefixes: readonly string[],
): T[] {
	return all
		.filter(c => prefixes.some(p => c.slot.startsWith(p)) && ((c.code?.length ?? 0) > 0 || c.url || c.error))
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** conversation.chat.node slot 派发: 从注册到 `conversation.chat.node`
 *  的组件中挑出声明处理该 kind 的。无 entryKinds 的组件不参与按 kind 派发
 *  (它面向其它精确槽位)。命中列表为空 -> slot 回退到内建渲染;
 *  命中 -> 命中组件\"拥有\"该节点渲染(可包含 children 基座做增强或完全自绘)。 */
export function selectTranscriptNodeComponents<T extends SlotCoreComponent>(
	components: readonly T[],
	kind: string,
): T[] {
	return components
		.filter(c => (c.entryKinds?.includes(kind) ?? false) === true)
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Pick the second-tier sidebar panel contributed for one rail destination.
 * A failed compile is treated as "no contribution" so the host keeps its
 * built-in fallback instead of mounting an error card inside the sidebar.
 */
export function selectSidebarPanelComponent<T extends SlotCoreComponent>(
	components: readonly T[],
	destination: string,
): T | undefined {
	return components.find(
		component => component.slot === `${SIDEBAR_PANEL_SLOT_PREFIX}${destination}` && !component.error,
	);
}

/** Resolve one extension surface for the column being rendered. */
export function selectPanelTabComponent<T extends SlotCoreComponent>(
	components: readonly T[],
	view: string,
): T | undefined {
	return components.find(component => {
		if (component.slot === FILE_WORKSPACE_SLOT) return view === FILE_WORKSPACE_SURFACE;
		if (view === FILE_WORKSPACE_SURFACE) return false;
		// Built-in surfaces keep their stable ids (browser); extension surfaces
		// use the ext:slot form. Both resolve through the same panel.tab registry.
		return component.slot === `panel.tab.${view}` || `ext:${component.slot}` === view;
	});
}

/** Panel tabs the rail already launches through a built-in surface. Their
 *  extension contribution renders the body; a second rail entry would show the
 *  same surface twice (browser appeared as two globes). The set must cover
 *  every slot a registry surface launches — git/jobs/review/trajectory were
 *  missing, so each rendered twice (its registry glyph plus a generic plug),
 *  and in the bot lane the plug entry also bypassed the registry's
 *  workbench-only lane gate, reopening git/review/trajectory there. */
const HOST_OWNED_PANEL_SLOTS: ReadonlySet<string> = new Set([
	FILE_WORKSPACE_SLOT,
	"panel.tab.browser",
	"panel.tab.notes",
	"panel.tab.artifacts",
	"panel.tab.git",
	"panel.tab.jobs",
	"panel.tab.review",
	"panel.tab.trajectory",
]);

export function selectLaunchablePanelTabs<T extends SlotCoreComponent>(components: readonly T[]): T[] {
	return components.filter(
		component => !HOST_OWNED_PANEL_SLOTS.has(component.slot) && component.availability !== "on-demand",
	);
}
