/**
 * Rail items from merged destinations.
 *
 * A destination is data (`ExtensionDestination`): id, literal label, icon and —
 * optionally — the second-tier panel it owns. The host owns everything else
 * (icon geometry, selection, unread, the action), so this module joins the
 * descriptor with the host's decoration in ONE place. That join is why
 * `panelId` cannot be lost between two id-keyed literals: the descriptor is the
 * only owner of it, and `RailItem.panelId` is populated straight from it.
 */
import { type ExtensionDestination, mergeDestinations } from "@musepi/pi-coding-agent/extensibility/destinations";
import type { RailItem } from "../components/AppRail";
import type { IconName } from "../vendor/oc-icons/icons";
import { iconSpriteData } from "../vendor/oc-icons/sprite";

/** What the rail reads from a destination — built in or contributed alike.
 *  Narrower than the wire row on purpose: the rail never sees `extensionPath`. */
export type RailDestinationDescriptor = Pick<ExtensionDestination, "id" | "label" | "icon" | "panelId">;

/** The host-owned presentation a descriptor cannot carry. */
export type RailItemDecoration = Pick<RailItem, "morphIcon" | "active" | "unread" | "onSelect">;

/** Most neutral sprite glyph for a plugin icon the sprite does not know: a
 *  visible placeholder beats an empty `<use>`, which reads as a broken button. */
const FALLBACK_ICON: IconName = "apps-2-ai";

function railIcon(name: string): IconName {
	return name in iconSpriteData ? (name as IconName) : FALLBACK_ICON;
}

/**
 * One rail item from a descriptor plus its host decoration.
 *
 * `panelId` comes from the descriptor only — never from the decoration — so a
 * built-in and a plugin destination resolve their pane by the same rule, and a
 * descriptor without `panelId` leaves the field unset (the rail then floats no
 * panel and reports none).
 */
export function railItemFrom(destination: RailDestinationDescriptor, decoration: RailItemDecoration): RailItem {
	return {
		id: destination.id,
		label: destination.label,
		icon: railIcon(destination.icon),
		...(destination.panelId ? { panelId: destination.panelId } : {}),
		...decoration,
	};
}

/**
 * Translate contributed destinations into rail items.
 *
 * `onSelect` receives the destination id, so the host decides what selecting
 * it means (swap the surface, reveal the panel) — the item carries no knowledge
 * of the surface behind it. The wire `morphIcon` pair is dropped on purpose:
 * it travels as two icon NAMES, while a morph needs stroke-centreline geometry
 * (`MorphIcon`) that the OpenChamber sprite — all fill shapes — cannot supply.
 */
export function railItemsFrom(
	destinations: readonly RailDestinationDescriptor[],
	onSelect: (id: string) => void = () => {},
): RailItem[] {
	return destinations.map(destination => railItemFrom(destination, { onSelect: () => onSelect(destination.id) }));
}

/**
 * Merge built-in and contributed destinations and build the rail column.
 *
 * A decorated destination (all built-ins) keeps its host behaviour; anything
 * else is a plugin contribution, marked current when it is the selected one and
 * selecting through `selectContributed`. `panelId` rides on whichever
 * descriptor declared it, so a built-in keeps its `home` / `scheduled` /
 * `capability` pane and a plugin addresses its own.
 */
export function railDestinationsFrom(
	builtin: readonly ExtensionDestination[],
	contributed: readonly ExtensionDestination[],
	decorations: Readonly<Record<string, RailItemDecoration>>,
	activeContributedId: string | null,
	selectContributed: (id: string) => void,
): RailItem[] {
	return mergeDestinations(builtin, contributed).map(destination =>
		railItemFrom(
			destination,
			decorations[destination.id] ?? {
				active: destination.id === activeContributedId,
				onSelect: () => selectContributed(destination.id),
			},
		),
	);
}
