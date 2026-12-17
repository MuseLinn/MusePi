import { AppWindow, Library } from "lucide-react";
import type { ReactNode } from "react";
import { openLibraryFromChat } from "../../components/transcript/canvas-jump.js";
import { t } from "../../i18n/index.js";
import type { ToolRenderer, ToolRenderProps, ToolResultLike } from "../types";
import { detailsRecord, isRecord, num, str, truncate } from "../util";

/**
 * `library` tool renderer (W475) — the shared resource library's wire tool.
 *
 * The daemon stores/updates app snapshots, pins a revision, renames or
 * removes an app, and lists catalogue rows. The result may arrive partial or
 * not at all while streaming, so every field is read defensively from
 * `args` + `result.details` and the card degrades to a one-line summary.
 *
 * The chat card never dispatches RPCs: its buttons raise the window-level
 * `musepi-open-library` event via {@link openLibraryFromChat}, which the
 * desktop shell handles by opening the library at that entry.
 */

interface LibraryAppView {
	id?: string;
	name?: string;
	description?: string;
	rev?: number;
	pinnedRev?: number;
}

interface LibraryOwnerView {
	kind?: string;
	name?: string;
}

interface LibraryItemView {
	id?: string;
	kind?: string;
	category?: string;
	title?: string;
	owner?: LibraryOwnerView;
}

interface LibraryView {
	action: string;
	error: string;
	app?: LibraryAppView;
	items: LibraryItemView[];
	counts?: unknown;
	total?: number;
}

const LIST_LIMIT = 8;

function actionOf(args: Record<string, unknown>, details: Record<string, unknown> | null): string {
	const raw = str(details?.action) ?? str(args.action) ?? "";
	return raw.trim().toLowerCase();
}

function appOf(details: Record<string, unknown> | null): LibraryAppView | undefined {
	const raw = details?.app;
	if (!isRecord(raw)) return undefined;
	const id = str(raw.id)?.trim();
	const name = str(raw.name)?.trim();
	const description = str(raw.description)?.trim();
	const rev = num(raw.rev);
	const pinnedRev = num(raw.pinnedRev);
	return {
		...(id ? { id } : {}),
		...(name ? { name } : {}),
		...(description ? { description } : {}),
		...(rev !== null ? { rev } : {}),
		...(pinnedRev !== null ? { pinnedRev } : {}),
	};
}

function ownerOf(raw: unknown): LibraryOwnerView | undefined {
	if (!isRecord(raw)) return undefined;
	const kind = str(raw.kind)?.trim();
	const name = str(raw.name)?.trim();
	return kind || name ? { ...(kind ? { kind } : {}), ...(name ? { name } : {}) } : undefined;
}

function itemsOf(details: Record<string, unknown> | null): LibraryItemView[] {
	const raw = details?.items;
	if (!Array.isArray(raw)) return [];
	const out: LibraryItemView[] = [];
	for (const entry of raw) {
		if (!isRecord(entry)) continue;
		const id = str(entry.id)?.trim();
		const kind = str(entry.kind)?.trim();
		const category = str(entry.category)?.trim();
		const title = str(entry.title)?.trim() ?? str(entry.name)?.trim();
		const owner = ownerOf(entry.owner);
		out.push({
			...(id ? { id } : {}),
			...(kind ? { kind } : {}),
			...(category ? { category } : {}),
			...(title ? { title } : {}),
			...(owner ? { owner } : {}),
		});
	}
	return out;
}

/** Total row count from explicit counts/total first, else the item array. */
function listTotalOf(details: Record<string, unknown> | null, itemCount: number): number | null {
	if (!details) return null;
	const direct = num(details.total) ?? num(details.count);
	if (direct !== null && direct >= 0) return Math.floor(direct);
	const counts = details.counts;
	if (typeof counts === "number" && Number.isFinite(counts) && counts >= 0) return Math.floor(counts);
	if (isRecord(counts)) {
		const all = num(counts.all);
		if (all !== null && all >= 0) return Math.floor(all);
		let sum = 0;
		let any = false;
		for (const [key, value] of Object.entries(counts)) {
			if (key === "all") continue;
			const count = num(value);
			if (count !== null && count >= 0) {
				sum += count;
				any = true;
			}
		}
		if (any) return Math.floor(sum);
	}
	return itemCount > 0 ? itemCount : null;
}

function appNameFromArgs(args: Record<string, unknown>): string {
	const app = isRecord(args.app) ? args.app : null;
	return str(args.name)?.trim() || str(args.appName)?.trim() || (app ? str(app.name)?.trim() : "") || "";
}

function appNameOf(args: Record<string, unknown>, app: LibraryAppView | undefined): string {
	return app?.name?.trim() || appNameFromArgs(args);
}

function removedNameOf(args: Record<string, unknown>, details: Record<string, unknown> | null): string {
	const app = appOf(details);
	const named = appNameOf(args, app);
	if (named) return named;
	return (
		app?.id?.trim() ||
		str(details?.id)?.trim() ||
		str(details?.name)?.trim() ||
		(isRecord(args.app) ? str(args.app.id)?.trim() : "") ||
		str(args.id)?.trim() ||
		""
	);
}

function actionLabel(action: string): string {
	switch (action) {
		case "save":
			return t("tools.libraryActionSave");
		case "update":
			return t("tools.libraryActionUpdate");
		case "pin":
			return t("tools.libraryActionPin");
		case "rename":
			return t("tools.libraryActionRename");
		case "remove":
			return t("tools.libraryActionRemove");
		case "list":
			return t("tools.libraryActionList");
		default:
			return t("tools.toolLibrary");
	}
}

/** The variable summary after the action label: app name or row count. */
export function librarySummaryText(args: Record<string, unknown>, result?: ToolResultLike): string {
	const details = detailsRecord(result);
	const action = actionOf(args, details);
	const parts = [actionLabel(action)];
	if (action === "list") {
		const items = itemsOf(details);
		const total = listTotalOf(details, items.length);
		if (details && total !== null) parts.push(t("tools.libraryItemsTotal", { count: String(total) }));
	} else if (action === "remove") {
		const name = removedNameOf(args, details);
		if (name) parts.push(name);
	} else if (action === "save" || action === "update" || action === "pin" || action === "rename") {
		const name = appNameOf(args, appOf(details));
		if (name) parts.push(name);
	} else {
		const name = appNameOf(args, appOf(details));
		if (name) parts.push(name);
	}
	return parts.join(" · ");
}

function Summary({ args, result }: ToolRenderProps): string {
	return librarySummaryText(args, result);
}

function ErrorNote({ error }: { error: string }): ReactNode {
	return (
		<div className="tv-library-error" role="alert">
			{t("tools.libraryError", { error })}
		</div>
	);
}

function hasPinnedVersion(app: LibraryAppView): boolean {
	return app.pinnedRev !== undefined && Number.isFinite(app.pinnedRev) && app.pinnedRev >= 0;
}

function versionOf(app: LibraryAppView): { label: string; pinned: boolean } | null {
	if (hasPinnedVersion(app)) {
		return {
			label: t("tools.libraryVersionPinned", { version: String(Math.floor(app.pinnedRev as number) + 1) }),
			pinned: true,
		};
	}
	if (app.rev !== undefined && Number.isFinite(app.rev) && app.rev >= 0) {
		return {
			label: t("tools.libraryVersionLatest", { version: String(Math.floor(app.rev) + 1) }),
			pinned: false,
		};
	}
	return null;
}

function statusOf(action: string, app: LibraryAppView): string | null {
	switch (action) {
		case "save":
			return t("tools.libraryStatusSaved");
		case "update":
			return t("tools.libraryStatusUpdated");
		case "rename":
			return t("tools.libraryStatusRenamed");
		case "pin":
			return hasPinnedVersion(app) ? t("tools.libraryStatusPinned") : t("tools.libraryStatusUnpinned");
		default:
			return null;
	}
}

function AppBody({ action, app, error }: { action: string; app: LibraryAppView; error: string }): ReactNode {
	const name = app.name?.trim() || app.id?.trim() || t("tools.libraryUntitledApp");
	const version = versionOf(app);
	const status = statusOf(action, app);
	const description = app.description?.trim();
	return (
		<div className="tv-library">
			{error ? <ErrorNote error={error} /> : null}
			<div className="tv-library-app" data-library-app={action}>
				<div className="tv-library-app-head">
					<span className="tv-library-app-icon" aria-hidden="true">
						<Library size={18} strokeWidth={1.75} />
					</span>
					<div className="tv-library-app-copy">
						<div className="tv-library-app-name-row">
							<span className="tv-library-app-name">{name}</span>
							{version ? (
								<span
									className={`tv-library-app-version${version.pinned ? " tv-library-app-version--pinned" : ""}`}
									data-library-version={version.pinned ? "pinned" : "latest"}
								>
									{version.label}
								</span>
							) : null}
						</div>
						{status ? <div className="tv-library-app-status">{status}</div> : null}
						{description ? (
							<div className="tv-library-app-desc" title={description}>
								{truncate(description, 160)}
							</div>
						) : null}
					</div>
				</div>
				{app.id ? (
					<div className="tv-library-app-foot">
						<button
							type="button"
							className="tv-library-open"
							data-library-open-app={app.id}
							onClick={() => openLibraryFromChat(`app:${app.id}`)}
						>
							<AppWindow size={13} strokeWidth={1.9} aria-hidden="true" />
							<span>{t("tools.libraryOpenApp")}</span>
							<span className="tv-library-open-arrow" aria-hidden="true">
								→
							</span>
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
}

function categoryLabel(raw: string | undefined): string | null {
	switch (raw) {
		case "all":
			return t("tools.libraryCategoryAll");
		case "app":
			return t("tools.libraryCategoryApp");
		case "board":
			return t("tools.libraryCategoryBoard");
		case "artifact":
			return t("tools.libraryCategoryArtifact");
		case "doc":
			return t("tools.libraryCategoryDoc");
		case "image":
			return t("tools.libraryCategoryImage");
		case "video":
			return t("tools.libraryCategoryVideo");
		case "audio":
			return t("tools.libraryCategoryAudio");
		case "file":
			return t("tools.libraryCategoryFile");
		case "skill":
			return t("tools.libraryCategorySkill");
		default:
			return null;
	}
}

function sourceLabel(owner: LibraryOwnerView | undefined): string | null {
	if (!owner) return null;
	const name = owner.name?.trim();
	switch (owner.kind) {
		case "bot":
			return name || t("tools.librarySourceBot");
		case "workspace":
			return name || t("tools.librarySourceWorkspace");
		case "global":
			return t("tools.librarySourceGlobal");
		default:
			return name || null;
	}
}

function ItemRow({ item }: { item: LibraryItemView }): ReactNode {
	const title = item.title?.trim() || t("tools.libraryUntitledItem");
	const category = categoryLabel(item.category ?? item.kind);
	const source = sourceLabel(item.owner);
	const content = (
		<>
			<span className="tv-library-item-title">{title}</span>
			{category || source ? (
				<span className="tv-library-item-badges">
					{category ? <span className="tv-badge tv-badge--accent">{category}</span> : null}
					{source ? <span className="tv-badge">{source}</span> : null}
				</span>
			) : null}
		</>
	);
	if (!item.id) return <div className="tv-library-item tv-library-item--static">{content}</div>;
	return (
		<button
			type="button"
			className="tv-library-item"
			data-library-item={item.id}
			onClick={() => openLibraryFromChat(item.id as string)}
		>
			{content}
		</button>
	);
}

function ListBody({
	details,
	error,
	items,
}: {
	details: Record<string, unknown>;
	error: string;
	items: LibraryItemView[];
}): ReactNode {
	const total = listTotalOf(details, items.length);
	const shown = items.slice(0, LIST_LIMIT);
	return (
		<div className="tv-library">
			{error ? <ErrorNote error={error} /> : null}
			{total !== null ? (
				<div className="tv-library-total">{t("tools.libraryItemsTotal", { count: String(total) })}</div>
			) : null}
			{shown.length > 0 ? (
				<div className="tv-library-items">
					{shown.map((item, index) => (
						<ItemRow key={item.id ?? `item-${index}`} item={item} />
					))}
				</div>
			) : !error ? (
				<div className="tv-library-empty">{t("tools.libraryEmpty")}</div>
			) : null}
		</div>
	);
}

function Body({ args, result }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	if (!details) {
		return (
			<div className="tv-library">
				<div className="tv-library-fallback">{librarySummaryText(args, result)}</div>
			</div>
		);
	}
	const action = actionOf(args, details);
	const error = str(details.error)?.trim() ?? "";
	if (action === "list") {
		return <ListBody details={details} error={error} items={itemsOf(details)} />;
	}
	if (action === "remove") {
		const name = removedNameOf(args, details);
		return (
			<div className="tv-library">
				{error ? <ErrorNote error={error} /> : null}
				{!error || name ? (
					<div className="tv-library-removed" data-library-removed={name}>
						<span className="tv-library-removed-icon" aria-hidden="true">
							<Library size={14} strokeWidth={1.8} />
						</span>
						<span>{name ? t("tools.libraryRemoved", { name }) : t("tools.libraryRemovedUnnamed")}</span>
					</div>
				) : null}
			</div>
		);
	}
	const app = appOf(details);
	if ((action === "save" || action === "update" || action === "pin" || action === "rename") && app) {
		return <AppBody action={action} app={app} error={error} />;
	}
	return (
		<div className="tv-library">
			{error ? <ErrorNote error={error} /> : null}
			<div className="tv-library-fallback">{librarySummaryText(args, result)}</div>
		</div>
	);
}

export const libraryRenderer: ToolRenderer = { Summary, Body };
