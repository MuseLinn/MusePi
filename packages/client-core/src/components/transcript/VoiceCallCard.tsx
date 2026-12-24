/**
 * Transcript lifecycle dividers and post-call summary card for live voice calls.
 *
 * - `VoiceCallEventDivider`: quiet centered marker (`Started voice chat · 19:08`
 *   / `Stopped voice chat · 9m 01s`) with hairline rules.
 * - `VoiceCallSummaryCard`: compact recap card (icon, title, timestamp/duration,
 *   Open/Close toggle, bold headline + bullet summary, expandable transcript with
 *   copy button, and thumbs-up/down rating footer).
 */
import type { VoiceCallEventDetails, VoiceCallSummaryDetails } from "@musepi/pi-wire";
import { Check, Copy, FileText, Mic, ThumbsDown, ThumbsUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import { t } from "../../i18n/index.js";

function formatClock(timestamp: number): string {
	const d = new Date(timestamp);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatCallDuration(durationSeconds: number): string {
	const safe = Math.max(0, Math.floor(durationSeconds));
	const m = Math.floor(safe / 60);
	const s = safe % 60;
	if (m === 0) return t("voiceCall.durationSec", { s });
	return t("voiceCall.durationMinSec", { m, s: String(s).padStart(2, "0") });
}

export function VoiceCallEventDivider({ details }: { details: VoiceCallEventDetails }): ReactNode {
	const isStarted = details.event === "started";
	const label = isStarted ? t("voiceCall.started") : t("voiceCall.stopped");
	const meta = isStarted ? formatClock(details.timestamp) : formatCallDuration(details.durationSeconds ?? 0);
	return (
		<div className="tr-vcall-divider" role="separator" data-call-event={details.event}>
			<span className="tr-vcall-divider-line" aria-hidden="true" />
			<span className="tr-vcall-divider-pill">
				{isStarted ? <Mic size={12} aria-hidden /> : null}
				<span>{label}</span>
				{meta ? <span className="tr-vcall-divider-meta">· {meta}</span> : null}
			</span>
			<span className="tr-vcall-divider-line" aria-hidden="true" />
		</div>
	);
}

export interface VoiceCallSummaryCardProps {
	details: VoiceCallSummaryDetails;
	onRate?(callId: string, rating: "up" | "down" | null): void;
}

export function VoiceCallSummaryCard({ details, onRate }: VoiceCallSummaryCardProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const [rating, setRating] = useState<"up" | "down" | null>(details.rating ?? null);

	const timeText = formatClock(details.endedAt || details.startedAt);
	const durationText = formatCallDuration(details.durationSeconds);

	const handleCopy = (): void => {
		const text = details.transcript
			.map(
				line => `${line.role === "user" ? t("voiceCall.userLabel") : t("voiceCall.assistantLabel")}: ${line.text}`,
			)
			.join("\n");
		void navigator.clipboard?.writeText(text).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1600);
		});
	};

	const handleRate = (next: "up" | "down"): void => {
		const resolved = rating === next ? null : next;
		setRating(resolved);
		onRate?.(details.callId, resolved);
		if (!onRate && typeof window !== "undefined") {
			window.dispatchEvent(
				new CustomEvent("musepi-rate-voice-call", { detail: { callId: details.callId, rating: resolved } }),
			);
		}
	};

	return (
		<div className="tr-vcall-card-wrap">
			<article className="tr-vcall-card" data-call-id={details.callId} data-mode={details.mode}>
				<header className="tr-vcall-card-head">
					<span className="tr-vcall-card-ico" aria-hidden="true">
						<FileText size={15} />
					</span>
					<div className="tr-vcall-card-heading">
						<span className="tr-vcall-card-title">{t("voiceCall.transcriptTitle")}</span>
						<span className="tr-vcall-card-meta">
							{timeText}
							{timeText && durationText ? " · " : ""}
							{durationText}
						</span>
					</div>
					<button
						type="button"
						className="tr-vcall-card-toggle"
						onClick={() => setOpen(prev => !prev)}
						aria-expanded={open}
					>
						{open ? t("voiceCall.close") : t("voiceCall.open")}
					</button>
				</header>

				<div className="tr-vcall-card-summary">
					<h4 className="tr-vcall-card-headline">{details.title}</h4>
					{details.bullets.length > 0 ? (
						<ul className="tr-vcall-card-bullets">
							{details.bullets.map((item, idx) => (
								<li key={idx}>{item}</li>
							))}
						</ul>
					) : null}
				</div>

				<div className={`tr-vcall-card-drawer${open ? " is-open" : ""}`} aria-hidden={!open}>
					<div className="tr-vcall-card-drawer-inner">
						<div className="tr-vcall-card-transcript-head">
							<button type="button" className="tr-vcall-card-copy" onClick={handleCopy}>
								{copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
								<span>{copied ? t("voiceCall.copied") : t("voiceCall.copyTranscript")}</span>
							</button>
						</div>
						<div className="tr-vcall-card-lines">
							{details.transcript.map(line => (
								<div key={line.id} className={`tr-vcall-tline tr-vcall-tline--${line.role}`}>
									<span className="tr-vcall-tline-role">
										{line.role === "user" ? t("voiceCall.userLabel") : t("voiceCall.assistantLabel")}
									</span>
									<span className="tr-vcall-tline-text">{line.text}</span>
								</div>
							))}
						</div>
					</div>
				</div>
			</article>

			<footer className="tr-vcall-card-rate">
				<span>{t("voiceCall.rateCall")}</span>
				<button
					type="button"
					className={`tr-vcall-rate-btn${rating === "up" ? " is-active" : ""}`}
					aria-pressed={rating === "up"}
					aria-label={t("voiceCall.rateUp")}
					onClick={() => handleRate("up")}
				>
					<ThumbsUp size={13} aria-hidden />
				</button>
				<button
					type="button"
					className={`tr-vcall-rate-btn${rating === "down" ? " is-active" : ""}`}
					aria-pressed={rating === "down"}
					aria-label={t("voiceCall.rateDown")}
					onClick={() => handleRate("down")}
				>
					<ThumbsDown size={13} aria-hidden />
				</button>
			</footer>
		</div>
	);
}
