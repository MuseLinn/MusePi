/**
 * Rail items a plugin contributes, in the host's rail shape.
 *
 * A destination is data (`ExtensionDestinationItem` on the wire), so a plugin
 * names its id, its literal label, an icon and — optionally — the second-tier
 * panel it owns; the host still owns the rail geometry, the icon lookup and
 * the hover peek. Merging with the built-ins happens upstream
 * (`mergeDestinations`), so this module only translates wire rows into
 * `RailItem`s and attaches the host's selection action.
 */
import type { RailItem } from "../components/AppRail";
import type { ExtensionDestinationItem } from "./slot-host";

/**
 * Translate contributed destinations into rail items.
 *
 * `onSelect` receives the destination id, so the host decides what selecting
 * it means (swap the surface, reveal the panel) — the rail item itself carries
 * no knowledge of the surface behind it. A destination without `panelId` leaves
 * the field unset, so the rail never floats a panel that destination does not
 * own.
 *
 * The wire `morphIcon` pair is dropped on purpose: it travels as two icon
 * NAMES, while a morph needs stroke-centreline geometry (`MorphIcon`) that the
 * OpenChamber sprite — all fill shapes — cannot supply. The destination keeps
 * its static `icon`, which is what the rail shows for a contributed entry.
 */
export function railItemsFrom(
	destinations: readonly ExtensionDestinationItem[],
	onSelect: (id: string) => void = () => {},
): RailItem[] {
	return destinations.map(destination => ({
		id: destination.id,
		label: destination.label,
		// The wire icon is a name string; `IconName` is a closed sprite key, so a
		// plugin icon outside the sprite renders blank instead of failing the
		// whole rail. Same lookup `SurfaceDescriptor.icon` already uses.
		icon: destination.icon as RailItem["icon"],
		...(destination.panelId ? { panelId: destination.panelId } : {}),
		onSelect: () => onSelect(destination.id),
	}));
}
