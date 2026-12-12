import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { type MarketplaceCardEntry, resolveCardIcon } from "./types";

/**
 * The one icon renderer for marketplace surfaces — card, collection cover and
 * collection sheet all draw a plugin's mark through here.
 *
 * Precedence mirrors the desktop plugin list (`PluginIcon`):
 *  1. an http(s)/file artwork URI renders as an image (a broken URI falls
 *     back instead of leaving a blank tile);
 *  2. a declared text glyph (emoji, symbol — anything that is not an icon
 *     identifier) renders as that glyph, so bundled plugins keep the marks
 *     their manifests declare;
 *  3. an icon identifier (`lucide:wrench`, `wrench`, `tabler:test-pipe`) and
 *     entries with no icon resolve through {@link resolveCardIcon}.
 *
 * Before this existed, collection covers and sheets only ever drew the
 * resolved Lucide glyph: a plugin's own logo or emoji never reached the
 * cover, so every collection looked like a row of identical cubes.
 */
export interface MarketplaceEntryIconProps {
	entry: Pick<MarketplaceCardEntry, "icon" | "name" | "category" | "tags">;
	/** Lucide icon size in px; glyphs scale from it. Artwork fills its tile. */
	size?: number;
	strokeWidth?: number;
	style?: CSSProperties;
}

const ARTWORK_RE = /^(?:https?:\/\/|file:\/\/)/;
const IDENTIFIER_RE = /^[a-z0-9][a-z0-9:-]*$/i;

export function MarketplaceEntryIcon({
	entry,
	size = 18,
	strokeWidth = 1.75,
	style,
}: MarketplaceEntryIconProps): ReactNode {
	const [brokenArtwork, setBrokenArtwork] = useState<string | null>(null);
	const raw = entry.icon?.trim() ?? "";
	const artworkUri = ARTWORK_RE.test(raw) ? raw : null;
	if (artworkUri !== null && brokenArtwork !== artworkUri) {
		return (
			<img
				className="mp-entry-icon-artwork"
				src={artworkUri}
				alt=""
				loading="lazy"
				style={{
					width: "100%",
					height: "100%",
					display: "block",
					borderRadius: "inherit",
					objectFit: "contain",
					...style,
				}}
				onError={() => setBrokenArtwork(artworkUri)}
			/>
		);
	}
	if (raw.length > 0 && !IDENTIFIER_RE.test(raw) && artworkUri === null) {
		return (
			<span
				className="mp-entry-icon-glyph"
				style={{
					display: "block",
					maxWidth: "100%",
					overflow: "hidden",
					whiteSpace: "nowrap",
					fontSize: Math.round(size * 1.15),
					lineHeight: 1,
					userSelect: "none",
					...style,
				}}
			>
				{raw}
			</span>
		);
	}
	const Icon = resolveCardIcon(entry);
	return <Icon size={size} strokeWidth={strokeWidth} style={style} />;
}
