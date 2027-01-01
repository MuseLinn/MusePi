/** `image_search` & `reverse_image_search` — thumbnail card grid renderers. */
import { type ReactNode, useState } from "react";
import { t } from "../../i18n/index.js";
import { Badge, Badges, InvalidArg, Note, ResultText } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, isRecord, normalizeWs, num, resultTextOf, str, truncate } from "../util";

function handleExternalLinkClick(e: React.MouseEvent<HTMLElement>): void {
	const linkEl = (e.target as HTMLElement).closest<HTMLElement>("a[href]");
	if (!linkEl || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
	const href = linkEl.getAttribute("href") ?? "";
	if (/^https?:\/\//i.test(href)) {
		e.preventDefault();
		window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url: href } }));
	}
}

function getDomain(url: string | null): string {
	if (!url) return "";
	try {
		return new URL(url).hostname.replace(/^www\./i, "");
	} catch {
		return "";
	}
}

function basenameOf(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/");
	const parts = normalized.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? filePath;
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

function ImageSearchSummary({ args, result }: ToolRenderProps): ReactNode {
	const query = str(args.query);
	const aspect = str(args.aspect);
	const details = detailsRecord(result);
	const count = details && Array.isArray(details.results) ? details.results.length : null;
	const provider = details ? str(details.provider) : null;
	return (
		<>
			{query === null ? (
				<InvalidArg what="query" />
			) : (
				<span className="tv-pattern">{truncate(normalizeWs(query), 80)}</span>
			)}
			{aspect && aspect !== "any" && <Badge>{aspect}</Badge>}
			{provider && <Badge>{provider}</Badge>}
			{count !== null && <Badge tone="accent">{t("tools.resultsWithCount", { count: String(count) })}</Badge>}
		</>
	);
}

function ImageSearchBody({ args, result, running }: ToolRenderProps): ReactNode {
	const query = str(args.query);
	const aspect = str(args.aspect);
	const details = detailsRecord(result);
	const isError = result?.isError === true;
	const provider = details ? str(details.provider) : null;
	const results = details && Array.isArray(details.results) ? details.results.filter(isRecord) : null;
	const notes =
		details && Array.isArray(details.notes) ? details.notes.filter((n): n is string => typeof n === "string") : [];

	if (running && !details) {
		return <SearchSkeleton label={query} />;
	}

	if (isError) {
		const errorText = resultTextOf(result).trim();
		return <div className="tv-library-error">{errorText || t("tools.error")}</div>;
	}

	if (!results) {
		return <ResultText result={result} />;
	}

	return (
		<div className="tv-imgsearch" onClick={handleExternalLinkClick}>
			<Badges
				items={[
					provider,
					aspect && aspect !== "any" && aspect,
					t("tools.resultsWithCount", { count: String(results.length) }),
				]}
			/>
			{notes.map((note, i) => (
				<Note key={i}>{note}</Note>
			))}
			{results.length === 0 ? (
				<div className="tv-library-empty">{t("tools.imageSearchNoResults")}</div>
			) : (
				<div className="tv-imgsearch-grid">
					{results.map((item, index) => {
						const title = str(item.title)?.trim() || t("tools.untitled");
						const imageUrl = str(item.imageUrl);
						const thumbnailUrl = str(item.thumbnailUrl);
						const sourceUrl = str(item.sourceUrl);
						const domain = str(item.sourceDomain) ?? getDomain(sourceUrl ?? imageUrl);
						const width = num(item.width);
						const height = num(item.height);
						const dims = width && height ? `${width}×${height}` : null;
						const primaryHref = imageUrl ?? sourceUrl;
						const footerHref = sourceUrl ?? imageUrl;

						return (
							<article key={`${imageUrl ?? sourceUrl ?? index}`} className="tv-imgsearch-card">
								{primaryHref ? (
									<a
										className="tv-imgsearch-media"
										href={primaryHref}
										target="_blank"
										rel="noreferrer"
										title={t("tools.imageSearchOpenImage")}
									>
										<ImageThumb thumbnailUrl={thumbnailUrl} imageUrl={imageUrl} alt={title} />
										{dims && <span className="tv-imgsearch-dims">{dims}</span>}
									</a>
								) : (
									<div className="tv-imgsearch-media">
										<ImageThumb thumbnailUrl={thumbnailUrl} imageUrl={imageUrl} alt={title} />
										{dims && <span className="tv-imgsearch-dims">{dims}</span>}
									</div>
								)}
								<div className="tv-imgsearch-meta">
									{footerHref ? (
										<a
											className="tv-imgsearch-title"
											href={footerHref}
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
									<div className="tv-imgsearch-sub">
										{domain && <span className="tv-imgsearch-domain">{domain}</span>}
										{sourceUrl && imageUrl && sourceUrl !== imageUrl && (
											<a className="tv-imgsearch-link" href={imageUrl} target="_blank" rel="noreferrer">
												{t("tools.imageSearchOpenImage")}
											</a>
										)}
									</div>
								</div>
							</article>
						);
					})}
				</div>
			)}
		</div>
	);
}

function ReverseImageSummary({ args, result }: ToolRenderProps): ReactNode {
	const imageUrl = str(args.image_url);
	const imagePath = str(args.image_path);
	const label = imageUrl ? getDomain(imageUrl) || truncate(imageUrl, 60) : imagePath ? basenameOf(imagePath) : null;
	const details = detailsRecord(result);
	const count = details && Array.isArray(details.matches) ? details.matches.length : null;
	const provider = details ? str(details.provider) : null;
	const bestGuess = details ? str(details.bestGuess) : null;

	return (
		<>
			{label ? <span className="tv-pattern">{truncate(label, 72)}</span> : <InvalidArg what="image_url" />}
			{bestGuess && <Badge tone="accent">{truncate(bestGuess, 36)}</Badge>}
			{provider && <Badge>{provider}</Badge>}
			{count !== null && <Badge>{t("tools.resultsWithCount", { count: String(count) })}</Badge>}
		</>
	);
}

function ReverseImageBody({ args, result, running }: ToolRenderProps): ReactNode {
	const imageUrl = str(args.image_url);
	const imagePath = str(args.image_path);
	const details = detailsRecord(result);
	const isError = result?.isError === true;
	const provider = details ? str(details.provider) : null;
	const bestGuess = details ? str(details.bestGuess) : null;
	const inputObj = details && isRecord(details.input) ? details.input : null;
	const inputKind = inputObj ? str(inputObj.kind) : null;
	const matches = details && Array.isArray(details.matches) ? details.matches.filter(isRecord) : null;
	const notes =
		details && Array.isArray(details.notes) ? details.notes.filter((n): n is string => typeof n === "string") : [];

	if (running && !details) {
		return <SearchSkeleton label={imageUrl ?? imagePath} />;
	}

	if (isError) {
		const errorText = resultTextOf(result).trim();
		return <div className="tv-library-error">{errorText || t("tools.error")}</div>;
	}

	if (!matches) {
		return <ResultText result={result} />;
	}

	return (
		<div className="tv-imgsearch" onClick={handleExternalLinkClick}>
			<Badges items={[provider, inputKind, t("tools.resultsWithCount", { count: String(matches.length) })]} />
			{bestGuess && (
				<div className="tv-imgsearch-guess">
					<span className="tv-imgsearch-guess-k">{t("tools.imageSearchBestGuess")}</span>
					<span className="tv-imgsearch-guess-v">{bestGuess}</span>
				</div>
			)}
			{notes.map((note, i) => (
				<Note key={i}>{note}</Note>
			))}
			{matches.length === 0 ? (
				<div className="tv-library-empty">{t("tools.imageSearchNoResults")}</div>
			) : (
				<div className="tv-imgsearch-grid">
					{matches.map((match, index) => {
						const title = str(match.title)?.trim() || t("tools.untitled");
						const pageUrl = str(match.pageUrl);
						const matchImg = str(match.imageUrl);
						const thumbUrl = str(match.thumbnailUrl);
						const domain = str(match.sourceDomain) ?? getDomain(pageUrl ?? matchImg);
						const snippet = str(match.snippet);
						const rawSim = num(match.similarity);
						const simPct = rawSim !== null ? (rawSim <= 1 ? rawSim * 100 : rawSim) : null;

						return (
							<article key={`${pageUrl ?? matchImg ?? index}`} className="tv-imgsearch-card">
								{pageUrl ? (
									<a
										className="tv-imgsearch-media"
										href={pageUrl}
										target="_blank"
										rel="noreferrer"
										title={t("tools.imageSearchOpenSource")}
									>
										<ImageThumb thumbnailUrl={thumbUrl} imageUrl={matchImg} alt={title} />
										{simPct !== null && (
											<span className="tv-imgsearch-dims">
												{t("tools.imageSearchMatchPercent", { percent: simPct.toFixed(0) })}
											</span>
										)}
									</a>
								) : (
									<div className="tv-imgsearch-media">
										<ImageThumb thumbnailUrl={thumbUrl} imageUrl={matchImg} alt={title} />
									</div>
								)}
								<div className="tv-imgsearch-meta">
									{pageUrl ? (
										<a
											className="tv-imgsearch-title"
											href={pageUrl}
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
									{snippet && <p className="tv-imgsearch-snippet">{truncate(snippet, 90)}</p>}
									<div className="tv-imgsearch-sub">
										{domain && <span className="tv-imgsearch-domain">{domain}</span>}
										{matchImg && matchImg !== pageUrl && (
											<a className="tv-imgsearch-link" href={matchImg} target="_blank" rel="noreferrer">
												{t("tools.imageSearchOpenImage")}
											</a>
										)}
									</div>
								</div>
							</article>
						);
					})}
				</div>
			)}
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
