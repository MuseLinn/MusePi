import { getLocaleSnapshot, type TranslationKey } from "@musepi/client-core";
import { notificationRelativeTime } from "@musepi/client-core/src/lib/notification-text";
import type { IconName } from "@musepi/client-ui-primitives";
import { LIBRARY_CATEGORIES, type LibraryCategory, type LibraryCounts, type LibraryItem } from "@musepi/library";

/**
 * Category, icon and label vocabulary for the resource library.
 *
 * One table serves the global page (W476), the bot panel and the all-bots
 * dialog (W477): the left navigation, the card tiles, the viewer badges and
 * the probe/test selectors all read from here so a new category is added in
 * one place. Labels are i18n keys, never resolved text — the helpers run at
 * render time in the caller's locale.
 */
export interface LibraryCategoryDef {
	id: LibraryCategory;
	labelKey: TranslationKey;
	icon: IconName;
}

export interface LibraryCategoryGroup {
	id: "assets" | "files" | "skills";
	labelKey: TranslationKey;
	items: readonly LibraryCategoryDef[];
}

export const LIBRARY_CATEGORY_GROUPS: readonly LibraryCategoryGroup[] = [
	{
		id: "assets",
		labelKey: "tools.libraryGroupAssets",
		items: [
			{ id: "all", labelKey: "tools.libraryCatAll", icon: "archive-stack" },
			{ id: "app", labelKey: "tools.libraryCatApp", icon: "apps-2-ai" },
			{ id: "board", labelKey: "tools.libraryCatBoard", icon: "layout-column" },
			{ id: "artifact", labelKey: "tools.libraryCatArtifact", icon: "sticky-note" },
		],
	},
	{
		id: "files",
		labelKey: "tools.libraryGroupFiles",
		items: [
			{ id: "doc", labelKey: "tools.libraryCatDoc", icon: "file-text" },
			{ id: "image", labelKey: "tools.libraryCatImage", icon: "file-image" },
			{ id: "video", labelKey: "tools.libraryCatVideo", icon: "file-video" },
			{ id: "audio", labelKey: "tools.libraryCatAudio", icon: "file-music" },
			{ id: "file", labelKey: "tools.libraryCatFile", icon: "file-copy-2" },
		],
	},
	{
		id: "skills",
		labelKey: "tools.libraryGroupSkills",
		items: [{ id: "skill", labelKey: "tools.libraryCatSkill", icon: "compass-3" }],
	},
];

export const LIBRARY_CATEGORY_META: Record<LibraryCategory, LibraryCategoryDef> = Object.fromEntries(
	LIBRARY_CATEGORY_GROUPS.flatMap(group => group.items).map(def => [def.id, def]),
) as Record<LibraryCategory, LibraryCategoryDef>;

/** Zeroed counts covering every category — used before the first list lands. */
export function emptyLibraryCounts(): LibraryCounts {
	const out = {} as LibraryCounts;
	for (const id of LIBRARY_CATEGORIES) out[id] = 0;
	return out;
}

/** Fill missing daemon keys (older payloads) so the sidebar never prints undefined. */
export function normalizeLibraryCounts(raw: Partial<LibraryCounts> | null | undefined): LibraryCounts {
	const out = emptyLibraryCounts();
	if (!raw) return out;
	for (const id of LIBRARY_CATEGORIES) {
		const value = raw[id];
		if (typeof value === "number" && Number.isFinite(value)) out[id] = value;
	}
	return out;
}

/** The tile glyph for one item: kind decides apps/boards/artifacts/skills, category decides files. */
export function libraryItemIcon(item: Pick<LibraryItem, "kind" | "category">): IconName {
	if (item.kind === "app") return "apps-2-ai";
	if (item.kind === "board") return "layout-column";
	if (item.kind === "artifact") return "sticky-note";
	if (item.kind === "skill") return "compass-3";
	switch (item.category) {
		case "image":
			return "file-image";
		case "video":
			return "file-video";
		case "audio":
			return "file-music";
		case "doc":
			return "file-text";
		default:
			return "file-copy-2";
	}
}

/** Localized category label for an item or category id. */
export function libraryCategoryLabelKey(category: LibraryCategory): TranslationKey {
	return LIBRARY_CATEGORY_META[category]?.labelKey ?? "tools.libraryCatAll";
}

const BASE = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Human owner label: bot name, workspace folder name, or empty for global items. */
export function libraryOwnerLabel(item: Pick<LibraryItem, "owner">): string {
	const owner = item.owner;
	if (!owner) return "";
	if (owner.kind === "bot") return owner.name?.trim() || owner.id;
	if (owner.kind === "workspace") return owner.name?.trim() || BASE(owner.path);
	return "";
}

/** One-character owner badge (first letter of the bot/workspace name). */
export function libraryOwnerInitial(item: Pick<LibraryItem, "owner">): string {
	const label = libraryOwnerLabel(item);
	if (!label) return "·";
	const first = Array.from(label.trim())[0] ?? "·";
	return first.toUpperCase();
}

/** Only accept a real hex colour from the daemon; anything else falls back to the theme dot. */
export function libraryOwnerColor(item: Pick<LibraryItem, "owner">): string | undefined {
	const color = item.owner?.kind === "bot" ? item.owner.color : undefined;
	return typeof color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(color.trim()) ? color.trim() : undefined;
}

/** Most recent timestamp an item carries (null when neither field is present). */
export function libraryItemTime(item: Pick<LibraryItem, "updatedAt" | "createdAt">): number | undefined {
	return item.updatedAt ?? item.createdAt;
}

/** Minute-aligned relative time in the active locale (`2 hours ago`, `昨天`). */
export function libraryTimeAgo(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return "";
	return notificationRelativeTime(ms, Date.now(), getLocaleSnapshot());
}

/** Compact byte label for file cards and the viewer meta row (`12.4 KB`). */
export function libraryFormatBytes(size: number | undefined): string {
	if (size === undefined || !Number.isFinite(size) || size < 0) return "";
	if (size < 1024) return `${Math.round(size)} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = size / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Lower-case extension (without dot) of a library file item, when it has one. */
export function libraryFileExt(item: Pick<LibraryItem, "file" | "title">): string {
	const fromRef = item.file?.ext;
	if (fromRef) return fromRef.replace(/^\./, "").toLowerCase();
	const name = item.file?.name ?? item.title;
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** A file's absolute-ish location for the viewer's meta line (workspace path or memory). */
export function libraryFilePathLabel(item: Pick<LibraryItem, "file">): string {
	const file = item.file;
	if (!file) return "";
	return file.path || file.rel || file.name;
}
