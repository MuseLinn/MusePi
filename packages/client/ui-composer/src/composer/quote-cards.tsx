import { playPoof } from "@musepi/client-core";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { revealImageAnnotation } from "@musepi/client-core/src/lib/image-annotations";
import type { DisplayContext } from "@musepi/client-core/src/messages/display-context";
import {
	browserAnnotationTargetCount,
	displayContextQuote,
	officeQuoteLocation,
	withDisplayContextComment,
} from "@musepi/client-core/src/messages/display-context";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { Eye, EyeOff, FileText, Globe2, Image as ImageIcon, MessageSquareQuote, Pencil, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

type QuoteContext = Exclude<
	DisplayContext,
	{ kind: "attachment-ref" | "bot-message" | "im-channel" | "client-surface" }
>;
type ImageQuoteContext = Extract<DisplayContext, { kind: "file-quote" }> & {
	image: NonNullable<Extract<DisplayContext, { kind: "file-quote" }>["image"]>;
};
type GroupKind = QuoteContext["kind"] | "image-quote";
type ContextEntry = { context: QuoteContext; index: number };
type ContextGroup = {
	kind: GroupKind;
	label: string;
	icon: ReactNode;
	entries: ContextEntry[];
};

function fileName(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function isImageFileQuote(context: DisplayContext): context is ImageQuoteContext {
	return context.kind === "file-quote" && context.image !== undefined;
}

function ImageQuoteGroupList({
	entries,
	onRemove,
	onChange,
	onJump,
}: {
	entries: ContextEntry[];
	onRemove(index: number): void;
	onChange(index: number, context: QuoteContext): void;
	onJump(): void;
}): ReactNode {
	const [editingIndex, setEditingIndex] = useState<number | null>(null);
	const editInputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		if (editingIndex !== null) editInputRef.current?.focus();
	}, [editingIndex]);

	// Group image region annotations by their owning image attachment (targetPath or path).
	const buckets: Array<{
		key: string;
		label: string;
		targetPath: string;
		items: Array<{ context: ImageQuoteContext; index: number }>;
	}> = [];
	const byKey = new Map<string, (typeof buckets)[number]>();
	for (const entry of entries) {
		if (!isImageFileQuote(entry.context)) continue;
		const targetPath = entry.context.image.targetPath ?? entry.context.path;
		const key = targetPath.replace(/\\/g, "/").toLowerCase();
		let bucket = byKey.get(key);
		if (!bucket) {
			bucket = {
				key,
				label: fileName(entry.context.path),
				targetPath,
				items: [],
			};
			byKey.set(key, bucket);
			buckets.push(bucket);
		}
		bucket.items.push({ context: entry.context, index: entry.index });
	}

	return (
		<div className="gui-quote-image-groups">
			{buckets.map(bucket => (
				<div key={bucket.key} className="gui-quote-image-group">
					<button
						type="button"
						className="gui-quote-image-group-head"
						title={bucket.label}
						onClick={() => {
							revealImageAnnotation(bucket.targetPath);
							onJump();
						}}
					>
						<ImageIcon size={13} className="gui-quote-image-group-icon" />
						<span className="gui-quote-image-group-name">{bucket.label}</span>
						<span className="gui-quote-image-group-count">{bucket.items.length}</span>
					</button>
					<div className="gui-quote-image-group-items">
						{bucket.items.map(({ context, index }) => {
							const isEditing = editingIndex === index;
							return (
								<div key={context.image.id ?? index} className="gui-quote-image-item">
									{isEditing ? (
										<input
											ref={editInputRef}
											className="gui-quote-image-item-input"
											value={context.comment ?? ""}
											placeholder={t("annotation.commentPlaceholder")}
											onChange={event =>
												onChange(index, withDisplayContextComment(context, event.target.value))
											}
											onKeyDown={event => {
												if (event.key === "Enter" || event.key === "Escape") {
													event.preventDefault();
													setEditingIndex(null);
												}
											}}
											onBlur={() => setEditingIndex(null)}
										/>
									) : (
										<button
											type="button"
											className="gui-quote-image-item-body"
											onClick={() => {
												revealImageAnnotation(bucket.targetPath, context.image.id);
												onJump();
											}}
										>
											{context.comment?.trim() || t("annotation.commentPlaceholder")}
										</button>
									)}
									<div className="gui-quote-image-item-actions">
										<button
											type="button"
											className="gui-quote-image-item-btn"
											title="编辑评论"
											aria-label="编辑评论"
											onClick={event => {
												event.stopPropagation();
												setEditingIndex(curr => (curr === index ? null : index));
											}}
										>
											<Pencil size={12} />
										</button>
										<button
											type="button"
											className="gui-quote-image-item-btn"
											title={t("general.removeQuote")}
											aria-label={t("general.removeQuote")}
											onClick={event => {
												event.stopPropagation();
												const target =
													event.currentTarget.closest(".gui-quote-image-item") ?? event.currentTarget;
												playPoof(target, { mode: "vanish" });
												if (editingIndex === index) setEditingIndex(null);
												onRemove(index);
											}}
										>
											<Trash2 size={12} />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			))}
		</div>
	);
}

function QuoteEntry({
	entry,
	preview,
	focusComment,
	onPreview,
	onRemove,
	onChange,
}: {
	entry: ContextEntry;
	preview: boolean;
	/** Focus the comment field when this card opens with an existing comment,
	 * so the user lands where the quote can still be edited. */
	focusComment: boolean;
	onPreview(): void;
	onRemove(): void;
	onChange(context: QuoteContext): void;
}): ReactNode {
	const { context } = entry;
	const commentRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		if (focusComment) commentRef.current?.focus();
	}, [focusComment]);
	return (
		<div className="gui-quote-card">
			<div className="gui-quote-context-body">
				<div className="gui-quote-context-meta">
					{context.kind === "browser-annotation" ? (
						<>
							<span className="gui-quote-context-page" title={context.pageUrl}>
								{context.pageUrl}
							</span>
							<span className="gui-quote-context-count">{browserAnnotationTargetCount(context)}</span>
						</>
					) : context.kind === "file-quote" ? (
						<>
							<span className="gui-quote-context-page" title={context.path}>
								{fileName(context.path)}
								{context.pdf
									? ` · ${t("pdfPageRange", { start: context.pdf.startPage, end: context.pdf.endPage })}`
									: context.office
										? ` · ${officeQuoteLocation(context.office)}`
										: context.startLine !== undefined && context.endLine !== undefined
											? `:${context.startLine}-${context.endLine}`
											: ""}
							</span>
							{context.language ? <span className="gui-quote-context-count">{context.language}</span> : null}
						</>
					) : (
						<span className="gui-quote-context-page">{t("general.chatReferences")}</span>
					)}
				</div>
				<div className="gui-quote-context-preview" data-collapsed={!preview}>
					{preview && context.kind === "browser-annotation" && context.image ? (
						<img className="gui-quote-context-image" src={context.image} alt={t("settings.previewImage")} />
					) : null}
					<pre>{displayContextQuote(context)}</pre>
				</div>
				<label className="gui-quote-comment-label">
					<span>{t("annotation.commentLabel")}</span>
					<input
						ref={commentRef}
						className="gui-quote-comment"
						value={context.comment ?? ""}
						placeholder={t("annotation.commentPlaceholder")}
						aria-label={t("annotation.commentLabel")}
						onChange={event => onChange(withDisplayContextComment(context, event.target.value))}
					/>
				</label>
			</div>
			<div className="gui-quote-entry-actions">
				<button
					type="button"
					className="gui-quote-preview"
					onClick={onPreview}
					title={t("general.togglePreview")}
					aria-label={t("general.togglePreview")}
					aria-expanded={preview}
				>
					{/* Expanded state swaps the glyph (EyeOff) so the toggle reads
					    at a glance, not only through aria-expanded. */}
					{preview ? <EyeOff size={12} /> : <Eye size={12} />}
				</button>
				<button
					type="button"
					className="gui-quote-close"
					onClick={event => {
						const target = event.currentTarget.closest(".gui-quote-card") ?? event.currentTarget;
						playPoof(target, { mode: "vanish" });
						onRemove();
					}}
					title={t("general.removeQuote")}
					aria-label={t("general.removeQuote")}
				>
					<X size={12} />
				</button>
			</div>
		</div>
	);
}

function QuoteGroupChip({
	group,
	open,
	preview,
	onToggle,
	onPreview,
	onRemove,
	onChange,
}: {
	group: ContextGroup;
	open: boolean;
	preview: number | null;
	onToggle(): void;
	onPreview(index: number): void;
	onRemove(index: number): void;
	onChange(index: number, context: QuoteContext): void;
}): ReactNode {
	const menu = useFloatingMenu(
		open,
		next => {
			if (!next && open) onToggle();
		},
		// A quote card is a read/comment popover, not a modal: the page and the
		// transcript keep scrolling underneath it.
		{ blockPage: false },
	);
	return (
		<>
			<button
				ref={menu.anchorRef}
				type="button"
				className="gui-quote-chip"
				data-quote-kind={group.kind}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={onToggle}
			>
				{group.icon}
				<span>{group.label}</span>
				<span className="gui-quote-chip-count">{group.entries.length}</span>
			</button>
			{menu.renderMenu(
				<div
					className={`gui-quote-popup${group.kind === "image-quote" ? " gui-quote-popup--image" : ""}`}
					role="dialog"
					aria-label={group.label}
				>
					{group.kind === "image-quote" ? (
						<ImageQuoteGroupList
							entries={group.entries}
							onRemove={onRemove}
							onChange={onChange}
							onJump={() => {
								if (open) onToggle();
							}}
						/>
					) : (
						group.entries.map(entry => (
							<QuoteEntry
								key={entry.index}
								entry={entry}
								preview={preview === entry.index}
								focusComment={Boolean(entry.context.comment?.trim())}
								onPreview={() => onPreview(entry.index)}
								onRemove={() => onRemove(entry.index)}
								onChange={context => onChange(entry.index, context)}
							/>
						))
					)}
				</div>,
			)}
		</>
	);
}

export function QuoteCards({
	contexts,
	onRemove,
	onChange,
}: {
	contexts: DisplayContext[];
	onRemove(index: number): void;
	onChange(index: number, context: DisplayContext): void;
}): ReactNode {
	const [openKind, setOpenKind] = useState<GroupKind | null>(null);
	const [preview, setPreview] = useState<number | null>(null);
	const definitions: Array<Pick<ContextGroup, "kind" | "label" | "icon"> & { match(c: DisplayContext): boolean }> = [
		{
			kind: "image-quote",
			label: "图片批注",
			icon: <ImageIcon size={13} />,
			match: isImageFileQuote,
		},
		{
			kind: "file-quote",
			label: t("general.fileReferences"),
			icon: <FileText size={13} />,
			match: c => c.kind === "file-quote" && !c.image,
		},
		{
			kind: "chat-quote",
			label: t("general.chatReferences"),
			icon: <MessageSquareQuote size={13} />,
			match: c => c.kind === "chat-quote",
		},
		{
			kind: "browser-annotation",
			label: t("general.browserReferences"),
			icon: <Globe2 size={13} />,
			match: c => c.kind === "browser-annotation",
		},
	];
	const groups = definitions
		.map(definition => ({
			kind: definition.kind,
			label: definition.label,
			icon: definition.icon,
			entries: contexts.flatMap((context, index) =>
				definition.match(context) ? [{ context: context as QuoteContext, index }] : [],
			),
		}))
		.filter(group => group.entries.length > 0);
	useEffect(() => {
		if (openKind && !groups.some(group => group.kind === openKind)) {
			setOpenKind(null);
			setPreview(null);
		}
	}, [groups, openKind]);
	const toggle = (kind: GroupKind): void => {
		setOpenKind(current => (current === kind ? null : kind));
		setPreview(null);
	};
	return (
		<div className="gui-quote-contexts" aria-label={t("settings.quote")}>
			{groups.map(group => (
				<QuoteGroupChip
					key={group.kind}
					group={group}
					open={openKind === group.kind}
					preview={preview}
					onToggle={() => toggle(group.kind)}
					onPreview={index => setPreview(current => (current === index ? null : index))}
					onRemove={index => {
						setPreview(null);
						onRemove(index);
					}}
					onChange={onChange}
				/>
			))}
		</div>
	);
}
