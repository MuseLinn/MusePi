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

import type { RailItem } from "@musepi/client-ui-layout/src/client/AppRail";
import type { IconName } from "@musepi/client-ui-primitives";
import { iconSpriteData } from "@musepi/client-ui-primitives";
import { type ExtensionDestination, mergeDestinations } from "@musepi/pi-coding-agent/extensibility/destinations";
// Icon DATA, not components: `MorphIcon` reads stroke-centreline geometry, so a
// component cannot be passed (it throws during the first render).
import { BotMessageSquare, Bot as BotNode, GitPullRequest, GitPullRequestArrow } from "lucide";

/** What the rail reads from a destination — built in or contributed alike.
 *  Narrower than the wire row on purpose: the rail never sees `extensionPath`. */
export type RailDestinationDescriptor = Pick<ExtensionDestination, "id" | "label" | "icon" | "panelId"> & {
	/** A named morph pair; only names in {@link MORPH_ICONS} take effect. */
	morphIcon?: { idle: string; current: string };
};

/** The host-owned presentation a descriptor cannot carry. */
export type RailItemDecoration = Pick<RailItem, "morphIcon" | "active" | "unread" | "onSelect">;

/** Most neutral sprite glyph for a plugin icon the sprite does not know: a
 *  visible placeholder beats an empty `<use>`, which reads as a broken button. */
const FALLBACK_ICON: IconName = "apps-2-ai";

function railIcon(name: string): IconName {
	// `hasOwn`, not `in`: a plugin icon named `toString` would pass `in` and
	// render an empty `<use>`, which reads as a broken button.
	return Object.hasOwn(iconSpriteData, name) ? (name as IconName) : FALLBACK_ICON;
}

/**
 * Morph pairs a plugin may name on the wire.
 *
 * The pair travels as two icon NAMES, so a plugin can only reach the shapes the
 * host already imports — this table IS that boundary. A name outside it drops
 * the pair and the destination keeps its static `icon`, because a morph is
 * decoration: a lane must never fail to appear over one.
 */
const MORPH_ICONS = {
	bot: { idle: BotNode, current: BotMessageSquare },
	// W456: 问题与拉取请求 (plugin-owned rail destination): idle pull-request
	// glyph morphs to the arrowed variant when the destination is current.
	prboard: { idle: GitPullRequest, current: GitPullRequestArrow },
} as const;

function railMorph(name?: { idle: string; current: string }): RailItem["morphIcon"] {
	if (!name) return undefined;
	const pair = Object.hasOwn(MORPH_ICONS, name.idle) ? MORPH_ICONS[name.idle as keyof typeof MORPH_ICONS] : undefined;
	return pair ? { idle: pair.idle, current: pair.current } : undefined;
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
		...(railMorph(destination.morphIcon) ? { morphIcon: railMorph(destination.morphIcon) } : {}),
		...decoration,
	};
}

/**
 * Translate contributed destinations into rail items.
 *
 * `onSelect` receives the destination id, so the host decides what selecting
 * it means (swap the surface, reveal the panel) — the item carries no knowledge
 * of the surface behind it. The wire `morphIcon` pair travels as two icon NAMES
 * and is resolved through {@link MORPH_ICONS}: a morph needs stroke-centreline
 * geometry (`MorphIcon`), and the sprite is made of fill shapes, so only
 * host-known names become a pair.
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
