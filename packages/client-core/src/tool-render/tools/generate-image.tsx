/**
 * `generate_image` — structured image-generation card.
 * Generated images travel in `details.images` (kept out of model context), so
 * the body merges them into the result before thumbnailing.
 *
 * Visual hierarchy:
 * - Running: shimmering aspect-ratio canvas with prompt inside.
 * - Error: dedicated muted error canvas (keeps failure visible without raw JSON).
 * - Completed: generated artwork first as the hero, caption underneath, and
 *   detailed prompt parameters tucked into a collapsible disclosure.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { Badge, Badges, InvalidArg, Kv, KvGrid, Note, PathText, ResultImages, ResultText, Row } from "../parts";
import type { ToolRenderer, ToolRenderProps, ToolResultBlock, ToolResultLike } from "../types";
import { detailsRecord, isRecord, normalizeWs, resultImagesOf, resultTextOf, str, truncate } from "../util";

/** Result with `details.images` (`{data, mimeType}[]`) appended as image blocks. */
function withDetailImages(result: ToolResultLike | undefined): ToolResultLike | undefined {
	const details = detailsRecord(result);
	if (!result || !details || !Array.isArray(details.images)) return result;
	const extra: ToolResultBlock[] = [];
	for (const img of details.images) {
		if (isRecord(img) && typeof img.data === "string" && typeof img.mimeType === "string") {
			extra.push({ type: "image", data: img.data, mimeType: img.mimeType });
		}
	}
	if (extra.length === 0) return result;
	return { content: [...result.content, ...extra], details: result.details, isError: result.isError };
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const subject = str(args.subject) ?? str(args.prompt);
	const aspect = str(args.aspect_ratio);
	const changes = Array.isArray(args.changes) ? args.changes.length : 0;
	const isError = result?.isError === true;
	return (
		<>
			{subject ? (
				<span>{truncate(normalizeWs(subject), 80)}</span>
			) : (
				args.subject !== undefined && <InvalidArg what="tools.subject" />
			)}{" "}
			{aspect && <Badge>{aspect}</Badge>}
			{changes > 0 && <Badge tone="accent">{t("tools.editWithCount", { count: String(changes) })}</Badge>}
			{isError && <Badge tone="error">{t("tools.error")}</Badge>}
		</>
	);
}

const PROMPT_FIELDS = [
	["subject", "tools.subject"],
	["action", "general.action"],
	["scene", "tools.scene"],
	["composition", "tools.composition"],
	["lighting", "tools.lighting"],
	["style", "tools.style"],
	["text", "tools.text"],
	["aspect_ratio", "tools.aspect"],
	["image_size", "tools.size"],
] as const;

function Body({ args, result, running }: ToolRenderProps): ReactNode {
	const changes = Array.isArray(args.changes) ? args.changes : null;
	const inputs = Array.isArray(args.input) ? args.input : null;
	const details = detailsRecord(result);
	const provider = str(details?.provider);
	const model = str(details?.model);
	const revised = str(details?.revisedPrompt);
	const isError = result?.isError === true;
	const paths: string[] = [];
	if (details && Array.isArray(details.imagePaths)) {
		for (const p of details.imagePaths) {
			if (typeof p === "string") paths.push(p);
		}
	}
	const merged = withDetailImages(result);
	const hasImages = resultImagesOf(merged).length > 0;
	const caption = str(args.subject) ?? str(args.prompt) ?? str(details?.revisedPrompt) ?? null;
	const aspectRatio = (str(args.aspect_ratio) ?? "1:1").replace(":", "/");
	const errorText = isError ? resultTextOf(result).trim() : "";

	if (running && !hasImages) {
		return (
			<div className="tr-img-placeholder" style={{ aspectRatio }}>
				<div className="tr-img-shimmer" aria-hidden="true" />
				<div className="tr-img-ph-title">{t("settings.generatingImage")}</div>
				{caption && (
					<div className="tr-img-ph-prompt">
						“{caption.length > 140 ? `${caption.slice(0, 140)}…` : caption}”
					</div>
				)}
			</div>
		);
	}

	if (isError && !hasImages) {
		return (
			<div className="tr-img-placeholder tr-img-placeholder--error" style={{ aspectRatio }}>
				<div className="tr-img-ph-title">{t("tools.error")}</div>
				{errorText && <div className="tr-img-ph-prompt">{truncate(errorText, 240)}</div>}
				{caption && <div className="tr-img-ph-badge">{truncate(normalizeWs(caption), 80)}</div>}
			</div>
		);
	}

	const hasDetails =
		PROMPT_FIELDS.some(([arg]) => args[arg] !== undefined) ||
		(changes !== null && changes.length > 0) ||
		(inputs !== null && inputs.length > 0) ||
		Boolean(provider || model || revised) ||
		paths.length > 0;

	const metaBadges = [provider, model, str(args.aspect_ratio), str(args.image_size)].filter(Boolean);

	return (
		<div className="tv-cells">
			{hasImages && (
				<figure className="tr-tool-image">
					<ResultImages result={merged} />
					{caption && <figcaption className="tr-tool-image-caption">{caption}</figcaption>}
				</figure>
			)}
			{metaBadges.length > 0 && <Badges items={metaBadges} />}
			{hasDetails && (
				<details className="tv-disclosure" open={!hasImages ? true : undefined}>
					<summary>{t("tools.subject")}</summary>
					<div className="tv-cells">
						<KvGrid>
							{PROMPT_FIELDS.map(([arg, label]) => {
								const value = args[arg];
								return (
									<Kv key={arg} k={t(label)}>
										{value === undefined ? null : (str(value) ?? <InvalidArg what={label} />)}
									</Kv>
								);
							})}
						</KvGrid>
						{changes && changes.length > 0 && (
							<div className="tv-list">
								{changes.map((change, i) => (
									<Row key={i} k={i === 0 ? t("tools.changes") : undefined}>
										{typeof change === "string" ? change : <InvalidArg what="change" />}
									</Row>
								))}
							</div>
						)}
						{inputs && inputs.length > 0 && (
							<div className="tv-list">
								{inputs.map((input, i) => {
									const path = isRecord(input) ? str(input.path) : null;
									const mime = isRecord(input) ? str(input.mime_type) : null;
									return (
										<Row key={i} k={i === 0 ? t("tools.input") : undefined}>
											{!isRecord(input) ? (
												<InvalidArg what="tools.input" />
											) : path ? (
												<PathText path={path} />
											) : mime ? (
												t("tools.base64ImageWithMime", { mime })
											) : (
												t("tools.base64Image")
											)}
										</Row>
									);
								})}
							</div>
						)}
						{revised && <Note>{t("tools.revisedWithValue", { value: truncate(revised, 400) })}</Note>}
						{paths.length > 0 && (
							<div className="tv-list">
								{paths.map((p, i) => (
									<Row key={i} k={i === 0 ? t("general.saved") : undefined}>
										<PathText path={p} />
									</Row>
								))}
							</div>
						)}
					</div>
				</details>
			)}
			{!hasImages && <ResultText result={result} maxLines={8} />}
		</div>
	);
}

export const generateImageRenderer: ToolRenderer = { Summary, Body };
