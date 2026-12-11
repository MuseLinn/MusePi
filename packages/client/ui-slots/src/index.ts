import { EXTENSION_SLOT_DECLARATION, type SlotKind } from "@musepi/collab-proto/extension-slots";

/** A declared slot id. The value stays a plain string: the daemon and the
 *  compiled-plugin bridge exchange ids, not objects. */
export type SlotId = string;

/**
 * Validate a slot id against the declaration authority.
 *
 * The declaration is owned by `@musepi/collab-proto/extension-slots`; this
 * helper exists so a capability package can name its own slots without
 * restating the table. A name missing from the table throws at module load,
 * which is where a typo should surface.
 */
export function defineSlot(name: string): SlotId {
	if (!Object.hasOwn(EXTENSION_SLOT_DECLARATION.exact, name)) {
		throw new Error(`Unknown extension slot: ${name}`);
	}
	return name;
}

/**
 * The typed seam: every slot's props, declared empty here and merged by whoever
 * owns the slot.
 *
 * This is the shape dsh uses (`SlotMap` augmentation), with MusePi's names. A
 * package that owns a slot writes
 *
 *     declare module "@musepi/client-ui-slots" {
 *         interface SlotPropsMap { "my.slot": MySeatProps }
 *     }
 *
 * and a contribution then registers against `"my.slot"` with props checked
 * against `MySeatProps`. Empty on purpose: the map is the union of what
 * consumers declare, not a table this package maintains.
 */
export interface SlotPropsMap {}

/** A slot id that has a declared props contract. */
export type DeclaredSlotId = keyof SlotPropsMap & string;

/**
 * The props a contribution receives in `name`.
 *
 * Falls back to `unknown` for a slot declared only in the runtime table: those
 * slots exist and render, they simply have no compile-time contract yet, and
 * typing them `never` would turn every existing contribution into an error.
 */
export type SlotPropsOf<K extends string> = K extends DeclaredSlotId ? SlotPropsMap[K] : unknown;

/**
 * A contribution's registration: the slot, and a component taking that slot's
 * props.
 *
 * The props parameter is derived from `SlotPropsMap`, so a contribution cannot
 * quietly receive a shape its slot does not pass. For an untyped slot the props
 * are `unknown` — the registration still type-checks, but reading a field off
 * them does not, which is the honest signal that the slot has no contract yet.
 */
export interface SlotContribution<K extends SlotId = SlotId> {
	slot: K;
	/** Stable id within the slot, used for replacement and ordering. */
	id: string;
	/** Render order within a `list` slot; ignored by `single`. */
	order?: number;
	/** Keyed slots: the dispatch key this contribution renders for
	 *  (the chat-node slot's multi-key spelling is `entryKinds` on the wire). */
	key?: string;
	/** Chain slots: pure election function over plain owner data. The first
	 *  non-null result in order wins and reaches the component as `matched`. */
	select?: (owner: SlotChainOwner) => unknown;
	render(props: SlotPropsOf<K>): unknown;
}

/** Owner context a chain contribution's `select` judges — plain data only. */
export interface SlotChainOwner {
	slot: string;
	sessionId?: string | null;
	cwd?: string;
}

/** Capacity of a slot, from the runtime declaration. */
export type { SlotKind };

/**
 * Register a contribution with its slot's props already checked.
 *
 * The callable form of `SlotPropsMap`: a slot owner that cannot use
 * `declare module` (a plugin built without a declaration step) still gets the
 * same compile-time check, because the component's props are validated against
 * whatever the map says for `slot`.
 *
 * At runtime this only tags the contribution — the host owns rendering, and it
 * must not care whether the check happened through the map or through this call.
 */
export function declareSlotProps<K extends SlotId>(slot: K, contribution: SlotContribution<K>): SlotContribution<K> {
	// The slot must exist in the runtime table: a contribution into a slot the
	// daemon does not know renders nowhere, and failing here names the slot.
	if (!Object.hasOwn(EXTENSION_SLOT_DECLARATION.exact, slot)) {
		throw new Error(`Unknown extension slot: ${slot}`);
	}
	return contribution;
}

// ── Session-info projection ─────────────────────────────────────────────────
// The host reduces a session to these facts and a section plugin renders them. They
// are contract, not implementation: two surfaces reading the same agent differently is
// the bug this shape prevents.

export interface SessionInfoPluginRow {
	id: string;
	/** 展示名(displayName → name → id 的优先级已合并)。 */
	label: string;
	active: boolean;
}

/** One live or finished subagent, already reduced to display facts. The host
 *  owns the projection (fraction, elapsed, cost) so a section plugin and the
 *  built-in fallback cannot read the same agent differently. */
export interface SessionInfoAgentRow {
	readonly id: string;
	readonly agent: string;
	readonly task: string;
	/** 0–100, floored and capped by the shared progress rule. */
	readonly percent: number;
	readonly blocked: boolean;
	readonly elapsed: string;
	readonly durationMs: number;
	readonly cost: number;
	readonly ended: boolean;
}

/** `chat.session-info.*` 分区收到的只读数据。 */
export interface SessionInfoSlotData {
	/** 运行中条目数。 */
	readonly runningPlugins: number;
	readonly pluginEntries: readonly SessionInfoPluginRow[];
	/** Live rows first, then ended rows, in the card's wire order. */
	readonly agents?: readonly SessionInfoAgentRow[];
	/** Open the trajectory surface for an agent row. */
	readonly openTrajectory?: () => void;
}
