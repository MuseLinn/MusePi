/**
 * Confirmation dialog for duplicating a bot: pre-fills a smart deduplicated
 * name (selected on open for one-keystroke rename or instant Enter) and lets
 * the person opt into copying memory, knowledge, or scheduled routines while
 * keeping external channel bindings safely anchored to the source bot.
 */
import { useLocale } from "@musepi/client-core";
import { faceForRoomMember } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { DialogFrame, Icon, Reveal, Switch } from "@musepi/client-ui-primitives";
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import enUS from "./locale/en-US.json";
import zhCN from "./locale/zh-CN.json";

const DUPLICATE_NAME_SUFFIX_RE = /(?:\s+(?:copy|副本)(?:\s+\d+)?|\s*[（(]\s*(?:copy|副本|\d+)\s*[)）]|\s+\d+)$/i;

function stripDuplicateBotNameSuffix(sourceName: string): string {
	let stem = sourceName.trim();
	for (;;) {
		const next = stem.replace(DUPLICATE_NAME_SUFFIX_RE, "").trim();
		if (!next || next === stem) break;
		stem = next;
	}
	return stem || "Bot";
}

/**
 * Pure browser-side twin of the backend's `nextDuplicateBotName` rule: strips
 * trailing ` copy`, ` 副本`, `(N)` / `（N）`, or ` N` suffixes iteratively and
 * picks the lowest unused integer increment (`小紫 2`, `小紫 3`, …).
 */
export function nextDuplicateBotName(sourceName: string, existingNames: readonly string[]): string {
	const stem = stripDuplicateBotNameSuffix(sourceName).slice(0, 52).trimEnd() || "Bot";
	const taken = new Set(existingNames.map(name => name.trim().toLowerCase()).filter(Boolean));
	for (let n = 2; ; n += 1) {
		const candidate = `${stem} ${n}`;
		if (!taken.has(candidate.toLowerCase())) return candidate;
	}
}

export type DuplicateCopyKey = keyof typeof enUS.duplicate;

/** Resolve a localized string from this plugin's `duplicate` locale namespace. */
export function duplicateCopy(locale: string, key: DuplicateCopyKey, vars?: Record<string, string | number>): string {
	const dict = locale.startsWith("zh") ? zhCN.duplicate : enUS.duplicate;
	let text: string = dict[key] ?? enUS.duplicate[key] ?? key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
	}
	return text;
}

export interface DuplicateBotTarget {
	id: string;
	name: string;
	title?: string;
	avatar?: string;
	color?: string;
	photoSrc?: string;
}

export interface DuplicateBotConfirmInput {
	name: string;
	copyMemory: boolean;
	copyKnowledge: boolean;
	copyRoutines: boolean;
}

export interface DuplicateBotDialogProps {
	open: boolean;
	source: DuplicateBotTarget | null;
	existingNames: readonly string[];
	busy: boolean;
	onClose(): void;
	onConfirm(input: DuplicateBotConfirmInput): void;
}

export function DuplicateBotDialog({
	open,
	source,
	existingNames,
	busy,
	onClose,
	onConfirm,
}: DuplicateBotDialogProps): ReactNode {
	const locale = useLocale();
	const copy = useCallback(
		(key: DuplicateCopyKey, vars?: Record<string, string | number>) => duplicateCopy(locale, key, vars),
		[locale],
	);
	const titleId = useId();
	const descId = useId();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const [scrollFlags, setScrollFlags] = useState({ top: false, bottom: false });
	// Snapshot the last open target so DialogFrame's 180ms exit transition keeps
	// its face and heading rendered instead of collapsing to empty mid-fade.
	const lastSourceRef = useRef<DuplicateBotTarget | null>(source);
	if (source) lastSourceRef.current = source;
	const shown = source ?? lastSourceRef.current;

	const sourceId = source?.id ?? null;
	const suggestedName = useMemo(
		() => (source ? nextDuplicateBotName(source.name, existingNames) : ""),
		[source, existingNames],
	);
	const suggestedNameRef = useRef(suggestedName);
	suggestedNameRef.current = suggestedName;

	const [name, setName] = useState("");
	const [copyMemory, setCopyMemory] = useState(false);
	const [copyKnowledge, setCopyKnowledge] = useState(false);
	const [copyRoutines, setCopyRoutines] = useState(false);

	const measureScroll = useCallback((): void => {
		const el = bodyRef.current;
		if (!el) return;
		const top = el.scrollTop > 2;
		const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
		setScrollFlags(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
	}, []);

	// Re-seed only when the dialog opens or targets a different bot, not when
	// parent polling re-renders with fresh object/array references for the same
	// bot — otherwise typing a custom name or toggling scopes gets wiped mid-edit.
	useEffect(() => {
		if (!open || !sourceId) return;
		setName(suggestedNameRef.current);
		setCopyMemory(false);
		setCopyKnowledge(false);
		setCopyRoutines(false);
		const focusAndSelect = (): void => {
			const el = inputRef.current;
			if (!el) return;
			el.focus();
			el.select();
			measureScroll();
		};
		focusAndSelect();
		const raf = requestAnimationFrame(focusAndSelect);
		return () => cancelAnimationFrame(raf);
	}, [open, sourceId, measureScroll]);

	useEffect(() => {
		if (!open) return;
		measureScroll();
	}, [open, copyRoutines, measureScroll]);

	const trimmedName = name.trim();
	const canSubmit = Boolean(source) && trimmedName.length > 0 && !busy;

	const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (!canSubmit) return;
		onConfirm({
			name: trimmedName,
			copyMemory,
			copyKnowledge,
			copyRoutines,
		});
	};

	const face = shown
		? faceForRoomMember({
				id: shown.id,
				name: shown.name,
				avatar: shown.avatar,
				color: shown.color,
			})
		: null;

	return (
		<DialogFrame
			open={open && source !== null}
			onClose={() => {
				if (!busy) onClose();
			}}
			label={copy("title")}
			labelledBy={titleId}
			describedBy={descId}
			className="gui-dialog--duplicate-bot"
		>
			<form className="gui-duplicate-bot" onSubmit={handleSubmit} data-duplicate-bot-dialog={shown?.id ?? ""}>
				<header className="gui-duplicate-bot-head">
					{face && shown ? (
						<span className="gui-duplicate-bot-avatar" aria-hidden="true">
							<AgentAvatar
								state="listening"
								size={30}
								preset={face.preset}
								seed={face.seed}
								style={face.style}
								tint={face.tint}
								ink={face.faceColor}
								material={face.material}
								photoSrc={shown.photoSrc}
							/>
						</span>
					) : null}
					<div className="gui-duplicate-bot-heading">
						<h3 id={titleId} className="gui-duplicate-bot-title">
							{copy("title")}
						</h3>
						<p id={descId} className="gui-duplicate-bot-subtitle">
							{copy("subtitle", { name: shown?.name ?? "" })}
						</p>
					</div>
					<button
						type="button"
						className="gui-duplicate-bot-close"
						aria-label={copy("cancel")}
						data-duplicate-close="true"
						disabled={busy}
						onClick={onClose}
					>
						<Icon name="close" className="gui-duplicate-bot-close-icon" />
					</button>
				</header>

				<div
					ref={bodyRef}
					className="gui-duplicate-bot-body"
					data-scrolled-top={scrollFlags.top ? "true" : undefined}
					data-scrolled-bottom={scrollFlags.bottom ? "true" : undefined}
					onScroll={measureScroll}
				>
					<label className="gui-duplicate-bot-field">
						<span className="gui-duplicate-bot-label">{copy("nameLabel")}</span>
						<input
							ref={inputRef}
							type="text"
							className="gui-duplicate-bot-input"
							data-duplicate-name-input="true"
							value={name}
							onChange={event => setName(event.target.value)}
							placeholder={copy("namePlaceholder", { example: suggestedName || "Bot 2" })}
							maxLength={60}
							disabled={busy}
							aria-invalid={trimmedName.length === 0}
						/>
						{trimmedName.length === 0 ? (
							<span className="gui-duplicate-bot-error" role="alert">
								{copy("nameEmpty")}
							</span>
						) : null}
					</label>

					<div className="gui-duplicate-bot-field" role="group" aria-label={copy("scopeLabel")}>
						<span className="gui-duplicate-bot-label">{copy("scopeLabel")}</span>

						<div className="gui-duplicate-bot-scope-card">
							{/* Always-included core identity summary (locked on) */}
							<div className="gui-duplicate-bot-scope-row" data-duplicate-scope-locked="true">
								<div className="gui-duplicate-bot-scope-copy">
									<div className="gui-duplicate-bot-scope-title">{copy("alwaysIncludedTitle")}</div>
									<div className="gui-duplicate-bot-scope-desc">{copy("alwaysIncludedDesc")}</div>
								</div>
								<span className="gui-duplicate-bot-badge">{copy("alwaysIncludedBadge")}</span>
							</div>

							{/* Optional: Long-term memory */}
							<div className="gui-duplicate-bot-scope-row">
								<div className="gui-duplicate-bot-scope-copy">
									<div className="gui-duplicate-bot-scope-title">{copy("copyMemoryTitle")}</div>
									<div className="gui-duplicate-bot-scope-desc">{copy("copyMemoryDesc")}</div>
								</div>
								<Switch
									checked={copyMemory}
									onChange={setCopyMemory}
									disabled={busy}
									size="sm"
									ariaLabel={copy("copyMemoryTitle")}
									dataAttrs={{ "data-duplicate-toggle": "memory" }}
								/>
							</div>

							{/* Optional: Knowledge & approved skills */}
							<div className="gui-duplicate-bot-scope-row">
								<div className="gui-duplicate-bot-scope-copy">
									<div className="gui-duplicate-bot-scope-title">{copy("copyKnowledgeTitle")}</div>
									<div className="gui-duplicate-bot-scope-desc">{copy("copyKnowledgeDesc")}</div>
								</div>
								<Switch
									checked={copyKnowledge}
									onChange={setCopyKnowledge}
									disabled={busy}
									size="sm"
									ariaLabel={copy("copyKnowledgeTitle")}
									dataAttrs={{ "data-duplicate-toggle": "knowledge" }}
								/>
							</div>

							{/* Optional: Scheduled routines + independent-run warning */}
							<div className="gui-duplicate-bot-scope-row gui-duplicate-bot-scope-row--stack">
								<div className="gui-duplicate-bot-scope-row-head">
									<div className="gui-duplicate-bot-scope-copy">
										<div className="gui-duplicate-bot-scope-title">{copy("copyRoutinesTitle")}</div>
										<div className="gui-duplicate-bot-scope-desc">{copy("copyRoutinesDesc")}</div>
									</div>
									<Switch
										checked={copyRoutines}
										onChange={setCopyRoutines}
										disabled={busy}
										size="sm"
										ariaLabel={copy("copyRoutinesTitle")}
										dataAttrs={{ "data-duplicate-toggle": "routines" }}
									/>
								</div>
								<Reveal open={copyRoutines}>
									<div
										className="gui-duplicate-bot-warning"
										role="note"
										data-duplicate-routines-warning="true"
									>
										{copy("copyRoutinesWarning")}
									</div>
								</Reveal>
							</div>
						</div>

						{/* External channels stay anchored to the source bot */}
						<div className="gui-duplicate-bot-note" data-duplicate-channels-note="true">
							<svg
								viewBox="0 0 16 16"
								className="gui-duplicate-bot-note-icon"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<circle cx="8" cy="8" r="6.25" />
								<path d="M8 7.25v3.5" />
								<circle cx="8" cy="4.75" r="0.5" fill="currentColor" stroke="none" />
							</svg>
							<span>{copy("channelsNote")}</span>
						</div>
					</div>
				</div>

				<footer className="gui-duplicate-bot-foot">
					<button type="button" className="gui-btn" data-duplicate-cancel="true" onClick={onClose} disabled={busy}>
						{copy("cancel")}
					</button>
					<button
						type="submit"
						className={`gui-btn${canSubmit ? " gui-btn-primary" : ""}`}
						data-duplicate-submit={canSubmit ? "true" : "false"}
						disabled={!canSubmit}
					>
						{busy ? copy("confirming") : copy("confirm")}
					</button>
				</footer>
			</form>
		</DialogFrame>
	);
}
