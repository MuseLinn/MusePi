import { EXTENSION_SLOT_DECLARATION, type SlotKind } from "@musepi/collab-proto/extension-slots";

/** A declared seat id. The value stays a plain string: the daemon and the
 *  compiled-plugin bridge exchange ids, not objects. */
export type SlotId = string;

/**
 * Validate a seat id against the declaration authority.
 *
 * The declaration is owned by `@musepi/collab-proto/extension-slots`; this
 * helper exists so a capability package can name its own seats without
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
 * The typed seam: every seat's props, declared empty here and merged by whoever
 * owns the seat.
 *
 * This is the shape dsh uses (`SlotMap` augmentation), with MusePi's names. A
 * package that owns a seat writes
 *
 *     declare module "@musepi/client-ui-slots" {
 *         interface SlotPropsMap { "my.seat": MySeatProps }
 *     }
 *
 * and a contribution then registers against `"my.seat"` with props checked
 * against `MySeatProps`. Empty on purpose: the map is the union of what
 * consumers declare, not a table this package maintains.
 */
export interface SlotPropsMap {}

/** A seat id that has a declared props contract. */
export type DeclaredSlotId = keyof SlotPropsMap & string;

/**
 * The props a contribution receives in `name`.
 *
 * Falls back to `unknown` for a seat declared only in the runtime table: those
 * seats exist and render, they simply have no compile-time contract yet, and
 * typing them `never` would turn every existing contribution into an error.
 */
export type SlotPropsOf<K extends string> = K extends DeclaredSlotId ? SlotPropsMap[K] : unknown;

/**
 * A contribution's registration: the seat, and a component taking that seat's
 * props.
 *
 * The props parameter is derived from `SlotPropsMap`, so a contribution cannot
 * quietly receive a shape its seat does not pass. For an untyped seat the props
 * are `unknown` — the registration still type-checks, but reading a field off
 * them does not, which is the honest signal that the seat has no contract yet.
 */
export interface SlotContribution<K extends SlotId = SlotId> {
	slot: K;
	/** Stable id within the seat, used for replacement and ordering. */
	id: string;
	/** Render order within a `list` seat; ignored by `single`. */
	order?: number;
	render(props: SlotPropsOf<K>): unknown;
}

/** Capacity of a seat, from the runtime declaration. */
export type { SlotKind };

/**
 * Register a contribution with its seat's props already checked.
 *
 * The callable form of `SlotPropsMap`: a seat owner that cannot use
 * `declare module` (a plugin built without a declaration step) still gets the
 * same compile-time check, because the component's props are validated against
 * whatever the map says for `slot`.
 *
 * At runtime this only tags the contribution — the host owns rendering, and it
 * must not care whether the check happened through the map or through this call.
 */
export function declareSlotProps<K extends SlotId>(
	slot: K,
	contribution: SlotContribution<K>,
): SlotContribution<K> {
	// The seat must exist in the runtime table: a contribution into a seat the
	// daemon does not know renders nowhere, and failing here names the seat.
	if (!Object.hasOwn(EXTENSION_SLOT_DECLARATION.exact, slot)) {
		throw new Error(`Unknown extension slot: ${slot}`);
	}
	return contribution;
}