/**
 * `agnes_video_gen` — generated video card matching `generate_image`'s visual
 * language: shimmering aspect-ratio canvas while generating/queued, dedicated
 * error canvas on failure, and hero inline player with compact metadata when
 * completed.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { Badge, Badges, Kv, KvGrid, ResultText, ResultVideo } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, resultTextOf, str, truncate } from "../util";

/** `status` plus optional progress — the one compact line both parts show. */
function videoState(details: Record<string, unknown> | null): string | null {
	const status = str(details?.status);
	if (!status) return null;
	const progress = typeof details?.progress === "number" ? `${Math.round(details.progress)}%` : null;
	return progress ? `${status} · ${progress}` : status;
}

function sizeToAspectRatio(size: string | null): string {
	if (!size) return "16/9";
	const match = /^(\d+)\s*[xX*:]\s*(\d+)$/.exec(size.trim());
	if (!match) return "16/9";
	return `${match[1]}/${match[2]}`;
}

function Summary({ args, result }: ToolRenderProps): ReactNode {
	const prompt = str(args.prompt);
	const isError = result?.isError === true;
	const state = videoState(detailsRecord(result));
	return (
		<>
			{prompt ? <span>{truncate(prompt, 80)}</span> : null}{" "}
			{state ? <Badge>{state}</Badge> : null}
			{isError ? <Badge tone="error">{t("tools.error")}</Badge> : null}
		</>
	);
}

function Body({ args, result, running }: ToolRenderProps): ReactNode {
	const details = detailsRecord(result);
	const videoUrl = str(details?.videoUrl);
	const prompt = str(args.prompt);
	const queued = details?.async !== undefined;
	const state = videoState(details);
	const duration = typeof details?.durationSeconds === "number" ? `${details.durationSeconds}s` : null;
	const size = str(details?.size);
	const requestedSize = str(args.size);
	const displaySize = size ?? requestedSize;
	const aspectRatio = sizeToAspectRatio(displaySize);
	const isError = result?.isError === true;
	const errorText = isError ? resultTextOf(result).trim() : "";

	if ((running || queued) && !videoUrl) {
		return (
			<div className="tr-img-placeholder" style={{ aspectRatio }}>
				<div className="tr-img-shimmer" aria-hidden="true" />
				<div className="tr-img-ph-title">
					{state ? t("tools.videoGeneratingWithState", { state }) : t("tools.videoGenerating")}
				</div>
				{prompt && (
					<div className="tr-img-ph-prompt">
						“{prompt.length > 140 ? `${prompt.slice(0, 140)}…` : prompt}”
					</div>
				)}
				{(duration || displaySize) && (
					<div className="tr-img-ph-badge">{[displaySize, duration].filter(Boolean).join(" · ")}</div>
				)}
			</div>
		);
	}

	if (isError && !videoUrl) {
		return (
			<div className="tr-img-placeholder tr-img-placeholder--error" style={{ aspectRatio }}>
				<div className="tr-img-ph-title">{t("tools.error")}</div>
				{errorText && <div className="tr-img-ph-prompt">{truncate(errorText, 240)}</div>}
				{prompt && <div className="tr-img-ph-badge">{truncate(prompt, 80)}</div>}
			</div>
		);
	}

	const provider = str(details?.provider);
	const model = str(details?.model);
	const badges = [provider, model, state, duration, displaySize].filter(Boolean);

	return (
		<div className="tv-cells">
			{videoUrl ? <ResultVideo src={videoUrl} title={prompt ?? undefined} /> : null}
			{prompt ? <div className="tv-prose">{prompt}</div> : null}
			{badges.length > 0 ? <Badges items={badges} /> : null}
			{(state || duration || displaySize || provider || model) && (
				<details className="tv-disclosure">
					<summary>{t("tools.videoStatus")}</summary>
					<KvGrid>
						{provider ? <Kv k="Provider">{provider}</Kv> : null}
						{model ? <Kv k="Model">{model}</Kv> : null}
						{state ? <Kv k={t("tools.videoStatus")}>{state}</Kv> : null}
						{duration ? <Kv k={t("tools.videoDuration")}>{duration}</Kv> : null}
						{displaySize ? <Kv k={t("tools.videoSize")}>{displaySize}</Kv> : null}
					</KvGrid>
				</details>
			)}
			{videoUrl ? null : <ResultText result={result} />}
		</div>
	);
}

export const agnesVideoGenRenderer: ToolRenderer = {
	labelKey: "tools.toolAgnesVideoGen",
	Summary,
	Body,
};
