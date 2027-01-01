/**
 * `image_search` & `reverse_image_search` — Cordis-style client toolview plugin.
 *
 * Pure state derivation lives in `models/image-search-model.ts`; thumbnail grid
 * rendering delegates through the `tool.call.images` slot so gallery chrome can
 * be replaced independently of the tool rows.
 */
import { type ReactNode, useState } from "react";
import { t } from "../../i18n/index.js";
import { imageSearchCardModel, reverseImageCardModel } from "../models/image-search-model";
import { Badge, Badges, InvalidArg, Note, ResultText } from "../parts";
import { type ClientToolViewPlugin, resolveToolImageGallerySlot, type ToolImageGalleryProps } from "../slots";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { normalizeWs, truncate } from "../util";

function handleExternalLinkClick(e: React.MouseEvent<HTMLElement>): void {
	const linkEl = (e.target as HTMLElement).closest<HTMLElement>("a[href]");
	if (!linkEl || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
	const href = linkEl.getAttribute("href") ?? "";
	if (/^https?:\/\//i.test(href)) {
		e.preventDefault();
		window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: href } }));
	}
}

function ImageThumb({
	thumbnailUrl,
	imageUrl,
	alt,
}: {
	thumbnailUrl: string | null;
	imageUrl: string | null;
	alt: string;
}): ReactNode {
	const primary = thumbnailUrl ?? imageUrl;
	const fallback = thumbnailUrl && imageUrl && thumbnailUrl !== imageUrl ? imageUrl : null;
	const [stage, setStage] = useState<"primary" | "fallback" | "broken">(primary ? "primary" : "broken");

	const activeSrc = stage === "primary" ? primary : stage === "fallback" ? fallback : null;
	if (!activeSrc || stage === "broken") {
		return (
			<div className="tv-imgsearch-fallback" aria-hidden="true">
				<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
					<rect x="3" y="4" width="18" height="16" rx="2" />
					<circle cx="9" cy="10" r="1.5" />
					<path d="m21 16-5-5-6 6-2-2-5 5" />
				</svg>
			</div>
		);
	}

	return (
		<img
			className="tv-imgsearch-thumb"
			src={activeSrc}
			alt={alt}
			loading="lazy"
			decoding="async"
			referrerPolicy="no-referrer"
			onError={() => {
				if (stage === "primary" && fallback) {
					setStage("fallback");
				} else {
					setStage("broken");
				}
			}}
		/>
	);
}

/** Default `tool.call.images` gallery component rendered inside image-search cards. */
export function DefaultToolImageGallery({
	items,
	emptyText,
	mediaTitle,
	openImageLabel,
	untitledLabel,
	formatMatchPercent,
}: ToolImageGalleryProps): ReactNode {
	if (items.length === 0) {
		return <div className="tv-library-empty">{emptyText}</div>;
	}

	return (
		<div className="tv-imgsearch-grid">
			{items.map(item => {
				const title = item.title ?? untitledLabel;
				const overlayBadge =
					item.dimensions ??
					(item.similarityPercent !== null && formatMatchPercent
						? formatMatchPercent(item.similarityPercent)
						: null);

				return (
					<article key={item.id} className="tv-imgsearch-card">
						{item.mediaHref ? (
							<a
								className="tv-imgsearch-media"
								href={item.mediaHref}
								target="_blank"
								rel="noreferrer"
								title={mediaTitle}
							>
								<ImageThumb thumbnailUrl={item.thumbnailUrl} imageUrl={item.imageUrl} alt={title} />
								{overlayBadge && <span className="tv-imgsearch-dims">{overlayBadge}</span>}
							</a>
						) : (
							<div className="tv-imgsearch-media">
								<ImageThumb thumbnailUrl={item.thumbnailUrl} imageUrl={item.imageUrl} alt={title} />
								{overlayBadge && <span className="tv-imgsearch-dims">{overlayBadge}</span>}
							</div>
						)}
						<div className="tv-imgsearch-meta">
							{item.titleHref ? (
								<a
									className="tv-imgsearch-title"
									href={item.titleHref}
									target="_blank"
									rel="noreferrer"
									title={title}
								>
									{title}
								</a>
							) : (
								<span className="tv-imgsearch-title" title={title}>
									{title}
								</span>
							)}
							{item.snippet && <p className="tv-imgsearch-snippet">{truncate(item.snippet, 90)}</p>}
							<div className="tv-imgsearch-sub">
								{item.domain && <span className="tv-imgsearch-domain">{item.domain}</span>}
								{item.openImageHref && (
									<a className="tv-imgsearch-link" href={item.openImageHref} target="_blank" rel="noreferrer">
										{openImageLabel}
									</a>
								)}
							</div>
						</div>
					</article>
				);
			})}
		</div>
	);
}

function SearchSkeleton({ label }: { label: string | null }): ReactNode {
	return (
		<div className="tv-imgsearch-loading">
			{label && <div className="tv-imgsearch-loading-label">“{truncate(normalizeWs(label), 120)}”</div>}
			<div className="tv-imgsearch-grid" aria-hidden="true">
				{Array.from({ length: 4 }, (_, i) => (
					<div key={i} className="tv-imgsearch-card tv-imgsearch-card--skeleton">
						<div className="tv-imgsearch-media tv-imgsearch-shimmer" />
						<div className="tv-imgsearch-meta">
							<span className="tv-imgsearch-skel-line" />
							<span className="tv-imgsearch-skel-line tv-imgsearch-skel-line--dim" />
						</div>
					</div>
				))}
			</div>
		</div>
	);
}

function ImageSearchSummary({ args, result, running }: ToolRenderProps): ReactNode {
	const model = imageSearchCardModel(args, result, Boolean(running));
	return (
		<>
			{model.query === null ? (
				<InvalidArg what="query" />
			) : (
				<span className="tv-pattern">{truncate(normalizeWs(model.query), 80)}</span>
			)}
			{model.aspect && model.aspect !== "any" && <Badge>{model.aspect}</Badge>}
			{model.provider && <Badge>{model.provider}</Badge>}
			{model.phase === "ready" && (
				<Badge tone="accent">{t("tools.resultsWithCount", { count: String(model.items.length) })}</Badge>
			)}
		</>
	);
}

function ImageSearchBody({ args, result, running }: ToolRenderProps): ReactNode {
	const model = imageSearchCardModel(args, result, Boolean(running));

	if (model.phase === "running") {
		return <SearchSkeleton label={model.query} />;
	}
	if (model.phase === "error") {
		return <div className="tv-library-error">{model.errorText || t("tools.error")}</div>;
	}
	if (model.phase === "fallback") {
		return <ResultText result={result} />;
	}

	const Gallery = resolveToolImageGallerySlot() ?? DefaultToolImageGallery;

	return (
		<div className="tv-imgsearch" onClick={handleExternalLinkClick}>
			<Badges
				items={[
					model.provider,
					model.aspect && model.aspect !== "any" && model.aspect,
					t("tools.resultsWithCount", { count: String(model.items.length) }),
				]}
			/>
			{model.notes.map((note, i) => (
				<Note key={i}>{note}</Note>
			))}
			<Gallery
				items={model.items}
				emptyText={t("tools.imageSearchNoResults")}
				mediaTitle={t("tools.imageSearchOpenImage")}
				openImageLabel={t("tools.imageSearchOpenImage")}
				untitledLabel={t("tools.untitled")}
			/>
		</div>
	);
}

function ReverseImageSummary({ args, result, running }: ToolRenderProps): ReactNode {
	const model = reverseImageCardModel(args, result, Boolean(running));
	return (
		<>
			{model.inputLabel ? (
				<span className="tv-pattern">{truncate(model.inputLabel, 72)}</span>
			) : (
				<InvalidArg what="image_url" />
			)}
			{model.bestGuess && <Badge tone="accent">{truncate(model.bestGuess, 36)}</Badge>}
			{model.provider && <Badge>{model.provider}</Badge>}
			{model.phase === "ready" && (
				<Badge>{t("tools.resultsWithCount", { count: String(model.items.length) })}</Badge>
			)}
		</>
	);
}

function ReverseImageBody({ args, result, running }: ToolRenderProps): ReactNode {
	const model = reverseImageCardModel(args, result, Boolean(running));

	if (model.phase === "running") {
		return <SearchSkeleton label={model.inputRef} />;
	}
	if (model.phase === "error") {
		return <div className="tv-library-error">{model.errorText || t("tools.error")}</div>;
	}
	if (model.phase === "fallback") {
		return <ResultText result={result} />;
	}

	const Gallery = resolveToolImageGallerySlot() ?? DefaultToolImageGallery;

	return (
		<div className="tv-imgsearch" onClick={handleExternalLinkClick}>
			<Badges
				items={[
					model.provider,
					model.inputKind,
					t("tools.resultsWithCount", { count: String(model.items.length) }),
				]}
			/>
			{model.bestGuess && (
				<div className="tv-imgsearch-guess">
					<span className="tv-imgsearch-guess-k">{t("tools.imageSearchBestGuess")}</span>
					<span className="tv-imgsearch-guess-v">{model.bestGuess}</span>
				</div>
			)}
			{model.notes.map((note, i) => (
				<Note key={i}>{note}</Note>
			))}
			<Gallery
				items={model.items}
				emptyText={t("tools.imageSearchNoResults")}
				mediaTitle={t("tools.imageSearchOpenSource")}
				openImageLabel={t("tools.imageSearchOpenImage")}
				untitledLabel={t("tools.untitled")}
				formatMatchPercent={percent => t("tools.imageSearchMatchPercent", { percent: percent.toFixed(0) })}
			/>
		</div>
	);
}

export const imageSearchRenderer: ToolRenderer = {
	Summary: ImageSearchSummary,
	Body: ImageSearchBody,
};

export const reverseImageSearchRenderer: ToolRenderer = {
	Summary: ReverseImageSummary,
	Body: ReverseImageBody,
};

/** Default `tool.call.images` slot contributor. */
export const imageGallerySlotPlugin: ClientToolViewPlugin = {
	name: "tool-image-gallery-slot",
	inject: ["slots"],
	apply(ctx) {
		return ctx.slots.inject("tool.call.images", function* () {
			yield ctx.slots.register({ name: "tool.call.images" }, DefaultToolImageGallery);
		});
	},
};

/** Cordis-style client plugin registering `image_search` & `reverse_image_search` into `tool.call.toolview`. */
export const imageSearchToolviewPlugin: ClientToolViewPlugin = {
	name: "image-search-toolview",
	inject: ["slots"],
	apply(ctx) {
		return ctx.slots.inject("tool.call.toolview", function* () {
			yield ctx.slots.register({ name: "tool.call.toolview", key: "image_search" }, imageSearchRenderer);
			yield ctx.slots.register(
				{ name: "tool.call.toolview", key: "reverse_image_search" },
				reverseImageSearchRenderer,
			);
		});
	},
};
