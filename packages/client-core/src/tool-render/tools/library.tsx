import { AppWindow, Columns3, FileText, Image as ImageIcon, Library, Music, Sparkles, Video } from "lucide-react";
import type { ReactNode } from "react";
import { AppDocumentView } from "../../components/app-document-view";
import { openLibraryFromChat } from "../../components/transcript/canvas-jump.js";
import { t } from "../../i18n/index.js";
import type { ToolRenderer, ToolRenderProps, ToolResultLike } from "../types";
import { detailsRecord, isRecord, num, str, truncate } from "../util";

/**
 * `library` tool renderer (W475, visual upgrade W487) — the shared resource
 * library's wire tool.
 *
 * The card IS the deliverable: it renders as a complete application card
 * (optional real page preview, title, version/status capsules, primary open
 * action) with no fold chrome — no `.tv-head`, chevron, `.tv-body` or
 * accordion state. `library` stays in `ARTIFACT_TOOLS` so completed-round
 * folds keep the row visible; that exemption is a property of the deliverable,
 * not of a fold toggle.
 *
 * Catalogue (`list`), removal and error states are complete cards too. App
 * previews render only when the daemon attached a bounded, visual excerpt
 * (`details.preview`: html / deck-html / markdown); otherwise the card shows
 * an icon cover instead of a fabricated mock-up. The chat card never
 * dispatches RPCs: its buttons raise the window-level `musepi-open-library`
 * event via {@link openLibraryFromChat}.
 */

interface LibraryAppView {
	id?: string;
	name?: string;
	description?: string;
	rev?: number;
	pinnedRev?: number;
}

interface LibraryPreviewView {
	renderer: string;
	content: string;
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

const LIST_LIMIT = 8;
/** Only renderers the shared AppDocumentView paints visually may preview. */
const PREVIEW_RENDERERS: ReadonlySet<string> = new Set(["html", "deck-html", "markdown"]);
/** Defensive cap on the renderer side (daemon already caps the excerpt). */
const PREVIEW_MAX_CHARS = 80 * 1024;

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

function previewOf(details: Record<string, unknown> | null): LibraryPreviewView | undefined {
	const raw = details?.preview;
	if (!isRecord(raw)) return undefined;
	const renderer = str(raw.renderer)?.trim() ?? "";
	const content = typeof raw.content === "string" ? raw.content : "";
	if (!PREVIEW_RENDERERS.has(renderer)) return undefined;
	if (content.trim().length === 0 || content.length > PREVIEW_MAX_CHARS) return undefined;
	return { renderer, content };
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

/** Cover shown when no bounded visual excerpt was attached: a calm brand
 *  tile — never a fake UI mock-up. */
function AppCover({ name }: { name: string }): ReactNode {
	return (
		<div className="tv-library-cover" aria-hidden="true">
			<span className="tv-library-cover-orb tv-library-cover-orb--a" />
			<span className="tv-library-cover-orb tv-library-cover-orb--b" />
			<span className="tv-library-cover-tile">
				<Library size={30} strokeWidth={1.5} />
			</span>
			<span className="tv-library-cover-name">{name.slice(0, 1)}</span>
		</div>
	);
}

/** Real page thumbnail via the shared AppDocumentView: sandboxed iframe
 *  (allow-scripts only) / Markdown. Inert to pointer and keyboard so the
 *  card's single action stays the Open button. */
function AppPreview({ preview, title }: { preview: LibraryPreviewView; title: string }): ReactNode {
	return (
		<div className="tv-library-preview" data-library-preview={preview.renderer} aria-hidden="true" inert>
			<div className="tv-library-preview-doc">
				<AppDocumentView renderer={preview.renderer} content={preview.content} title={title} />
			</div>
		</div>
	);
}

function AppBody({
	action,
	app,
	preview,
	error,
}: {
	action: string;
	app: LibraryAppView;
	preview: LibraryPreviewView | undefined;
	error: string;
}): ReactNode {
	const name = app.name?.trim() || app.id?.trim() || t("tools.libraryUntitledApp");
	const version = versionOf(app);
	const status = statusOf(action, app);
	const description = app.description?.trim();
	return (
		<div className="tv-library tv-library--app">
			{error ? <ErrorNote error={error} /> : null}
			<div
				className={`tv-library-app${preview ? " tv-library-app--with-preview" : ""}`}
				data-library-app={action}
				data-library-has-preview={preview ? "true" : "false"}
			>
				{preview ? <AppPreview preview={preview} title={name} /> : <AppCover name={name} />}
				<div className="tv-library-card">
					<div className="tv-library-card-head">
						<div className="tv-library-app-name-row">
							<span className="tv-library-app-name" title={name}>
								{name}
							</span>
							{version ? (
								<span
									className={`tv-library-app-version${version.pinned ? " tv-library-app-version--pinned" : ""}`}
									data-library-version={version.pinned ? "pinned" : "latest"}
								>
									{version.label}
								</span>
							) : null}
						</div>
						{status ? (
							<span className="tv-library-app-status" data-library-status={action}>
								{status}
							</span>
						) : null}
					</div>
					{description ? (
						<p className="tv-library-app-desc" title={description}>
							{truncate(description, 160)}
						</p>
					) : null}
					{app.id ? (
						<div className="tv-library-app-foot">
							<button
								type="button"
								className="tv-library-open"
								data-library-open-app={app.id}
								onClick={() => openLibraryFromChat(`app:${app.id}`)}
							>
								<AppWindow size={14} strokeWidth={1.9} aria-hidden="true" />
								<span>{t("tools.libraryOpenApp")}</span>
								<span className="tv-library-open-arrow" aria-hidden="true">
									→
								</span>
							</button>
						</div>
					) : null}
				</div>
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

function categoryGlyph(raw: string | undefined): ReactNode {
	switch (raw) {
		case "app":
			return <AppWindow size={14} strokeWidth={1.8} />;
		case "board":
			return <Columns3 size={14} strokeWidth={1.8} />;
		case "artifact":
			return <Library size={14} strokeWidth={1.8} />;
		case "image":
			return <ImageIcon size={14} strokeWidth={1.8} />;
		case "video":
			return <Video size={14} strokeWidth={1.8} />;
		case "audio":
			return <Music size={14} strokeWidth={1.8} />;
		case "skill":
			return <Sparkles size={14} strokeWidth={1.8} />;
		default:
			return <FileText size={14} strokeWidth={1.8} />;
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
	const categoryKey = item.category ?? item.kind;
	const category = categoryLabel(categoryKey);
	const source = sourceLabel(item.owner);
	const content = (
		<>
			<span className="tv-library-item-icon" aria-hidden="true">
				{categoryGlyph(categoryKey)}
			</span>
			<span className="tv-library-item-title">{title}</span>
			{category || source ? (
				<span className="tv-library-item-badges">
					{category ? <span className="tv-badge tv-badge--accent tv-library-item-badge">{category}</span> : null}
					{source ? <span className="tv-badge tv-library-item-badge">{source}</span> : null}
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
		<div className="tv-library tv-library-list">
			{error ? <ErrorNote error={error} /> : null}
			<div className="tv-library-list-head">
				<span className="tv-library-list-title">
					<Library size={15} strokeWidth={1.8} aria-hidden="true" />
					<span>{t("tools.toolLibrary")}</span>
				</span>
				{total !== null ? (
					<span className="tv-library-total">{t("tools.libraryItemsTotal", { count: String(total) })}</span>
				) : null}
			</div>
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
	const error = str(details?.error)?.trim() ?? "";
	const action = actionOf(args, details);
	const renderCard = (content: ReactNode, extraClass = ""): ReactNode => (
		<div
			className={`tv-card tv-card--library${extraClass}${error ? " tv-card--error" : ""}`}
			data-library-card
			data-library-action={action || "unknown"}
		>
			{content}
		</div>
	);
	if (!details) {
		return renderCard(
			<div className="tv-library">
				<div className="tv-library-fallback">{librarySummaryText(args, result)}</div>
			</div>,
		);
	}
	if (action === "list") {
		return renderCard(
			<ListBody details={details} error={error} items={itemsOf(details)} />,
			" tv-library-card--list",
		);
	}
	if (action === "remove") {
		const name = removedNameOf(args, details);
		const removed = (
			<div className="tv-library">
				{error ? <ErrorNote error={error} /> : null}
				{!error || name ? (
					<div className="tv-library-removed" data-library-removed={name}>
						<span className="tv-library-removed-icon" aria-hidden="true">
							<Library size={15} strokeWidth={1.8} />
						</span>
						<span>{name ? t("tools.libraryRemoved", { name }) : t("tools.libraryRemovedUnnamed")}</span>
					</div>
				) : null}
			</div>
		);
		return renderCard(removed);
	}
	const app = appOf(details);
	const preview = previewOf(details);
	if ((action === "save" || action === "update" || action === "pin" || action === "rename") && app) {
		return renderCard(<AppBody action={action} app={app} preview={preview} error={error} />);
	}
	return renderCard(
		<div className="tv-library">
			{error ? <ErrorNote error={error} /> : null}
			<div className="tv-library-fallback">{librarySummaryText(args, result)}</div>
		</div>,
	);
}

/** Delivered as a complete card: `Card` bypasses ToolView's fold chrome and
 *  `Body` is the same component for hosts that mount the body directly. */
export const libraryRenderer: ToolRenderer = { Summary, Body, Card: Body, static: true };
