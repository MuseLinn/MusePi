/**
 * Confirmation dialog for duplicating a bot: pre-fills a smart deduplicated
 * name (selected on open for one-keystroke rename or instant Enter) and lets
 * the person opt into copying memory, knowledge, or scheduled routines while
 * keeping external channel bindings safely anchored to the source bot.
 */
import { useLocale } from "@musepi/client-core";
import { faceForRoomMember } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { DialogFrame, Reveal, Switch } from "@musepi/client-ui-primitives";
import {
	type CSSProperties,
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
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

const SCOPE_CARD_STYLE: CSSProperties = {
	borderRadius: "var(--radius-md)",
	border: "1px solid var(--color-border, color-mix(in oklab, var(--color-text) 14%, transparent))",
	background: "var(--color-surface-sunken, color-mix(in oklab, var(--color-text) 3%, transparent))",
};

const SCOPE_ROW_DIVIDER_STYLE: CSSProperties = {
	borderBottom: "1px solid var(--color-border, color-mix(in oklab, var(--color-text) 10%, transparent))",
};

const LOCKED_BADGE_STYLE: CSSProperties = {
	borderRadius: "var(--radius-full)",
	color: "var(--color-accent)",
	background: "var(--color-accent-soft, color-mix(in oklab, var(--color-accent) 12%, transparent))",
	border: "1px solid color-mix(in oklab, var(--color-accent) 26%, transparent)",
};

const ROUTINES_WARNING_STYLE: CSSProperties = {
	borderRadius: "var(--radius-sm)",
	color: "var(--color-warning, var(--color-accent))",
	background:
		"var(--color-warning-soft, color-mix(in oklab, var(--color-warning, var(--color-accent)) 10%, transparent))",
	border: "1px solid color-mix(in oklab, var(--color-warning, var(--color-accent)) 30%, transparent)",
};

const CHANNELS_NOTE_STYLE: CSSProperties = {
	borderRadius: "var(--radius-sm)",
	color: "var(--color-text-muted)",
	background: "var(--color-surface-sunken, color-mix(in oklab, var(--color-text) 4%, transparent))",
	border: "1px solid var(--color-border, color-mix(in oklab, var(--color-text) 10%, transparent))",
};

const TITLE_TEXT_STYLE: CSSProperties = {
	color: "var(--color-text)",
};

const MUTED_TEXT_STYLE: CSSProperties = {
	color: "var(--color-text-muted)",
};

const WARNING_TEXT_STYLE: CSSProperties = {
	color: "var(--color-warning, var(--color-accent))",
};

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
	// Snapshot the last open target so DialogFrame's 180ms exit transition keeps
	// its face and heading rendered instead of collapsing to empty mid-fade.
	const lastSourceRef = useRef<DuplicateBotTarget | null>(source);
	if (source) lastSourceRef.current = source;
	const shown = source ?? lastSourceRef.current;

	const suggestedName = useMemo(
		() => (source ? nextDuplicateBotName(source.name, existingNames) : ""),
		[source, existingNames],
	);

	const [name, setName] = useState("");
	const [copyMemory, setCopyMemory] = useState(false);
	const [copyKnowledge, setCopyKnowledge] = useState(false);
	const [copyRoutines, setCopyRoutines] = useState(false);

	// Re-seed every time the dialog opens for a bot, then focus + select the
	// pre-filled name so the person can type a custom name or hit Enter at once.
	useEffect(() => {
		if (!open || !source) return;
		setName(suggestedName);
		setCopyMemory(false);
		setCopyKnowledge(false);
		setCopyRoutines(false);
		const focusAndSelect = (): void => {
			const el = inputRef.current;
			if (!el) return;
			el.focus();
			el.select();
		};
		focusAndSelect();
		const raf = requestAnimationFrame(focusAndSelect);
		return () => cancelAnimationFrame(raf);
	}, [open, source, suggestedName]);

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
			className="gui-dialog--room-create"
		>
			<form className="gui-room-create" onSubmit={handleSubmit} data-duplicate-bot-dialog={shown?.id ?? ""}>
				<div className="flex items-center gap-2.5">
					{face && shown ? (
						<span
							className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden"
							style={{ borderRadius: "var(--radius-sm)" }}
							aria-hidden="true"
						>
							<AgentAvatar
								state="listening"
								size={28}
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
					<div className="min-w-0 flex-1">
						<div id={titleId} className="gui-room-create-title">
							{copy("title")}
						</div>
						<p id={descId} className="m-0 text-xs truncate" style={MUTED_TEXT_STYLE}>
							{copy("subtitle", { name: shown?.name ?? "" })}
						</p>
					</div>
				</div>

				<label className="gui-room-create-row">
					<span className="gui-room-create-label">{copy("nameLabel")}</span>
					<input
						ref={inputRef}
						type="text"
						className="gui-room-create-input"
						data-duplicate-name-input="true"
						value={name}
						onChange={event => setName(event.target.value)}
						placeholder={copy("namePlaceholder", { example: suggestedName || "Bot 2" })}
						maxLength={60}
						disabled={busy}
						aria-invalid={trimmedName.length === 0}
					/>
					{trimmedName.length === 0 ? (
						<span className="text-xs" style={WARNING_TEXT_STYLE} role="alert">
							{copy("nameEmpty")}
						</span>
					) : null}
				</label>

				<div className="gui-room-create-row" role="group" aria-label={copy("scopeLabel")}>
					<span className="gui-room-create-label">{copy("scopeLabel")}</span>

					<div className="flex flex-col overflow-hidden" style={SCOPE_CARD_STYLE}>
						{/* Always-included core identity summary (locked on) */}
						<div
							className="flex items-start justify-between gap-3 px-3 py-2.5"
							style={SCOPE_ROW_DIVIDER_STYLE}
							data-duplicate-scope-locked="true"
						>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium leading-5" style={TITLE_TEXT_STYLE}>
									{copy("alwaysIncludedTitle")}
								</div>
								<div className="mt-0.5 text-xs leading-4" style={MUTED_TEXT_STYLE}>
									{copy("alwaysIncludedDesc")}
								</div>
							</div>
							<span className="shrink-0 px-2 py-0.5 text-xs font-medium leading-4" style={LOCKED_BADGE_STYLE}>
								{copy("alwaysIncludedBadge")}
							</span>
						</div>

						{/* Optional: Long-term memory */}
						<div className="flex items-center justify-between gap-3 px-3 py-2.5" style={SCOPE_ROW_DIVIDER_STYLE}>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium leading-5" style={TITLE_TEXT_STYLE}>
									{copy("copyMemoryTitle")}
								</div>
								<div className="mt-0.5 text-xs leading-4" style={MUTED_TEXT_STYLE}>
									{copy("copyMemoryDesc")}
								</div>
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
						<div className="flex items-center justify-between gap-3 px-3 py-2.5" style={SCOPE_ROW_DIVIDER_STYLE}>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium leading-5" style={TITLE_TEXT_STYLE}>
									{copy("copyKnowledgeTitle")}
								</div>
								<div className="mt-0.5 text-xs leading-4" style={MUTED_TEXT_STYLE}>
									{copy("copyKnowledgeDesc")}
								</div>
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
						<div className="px-3 py-2.5">
							<div className="flex items-center justify-between gap-3">
								<div className="min-w-0 flex-1">
									<div className="text-sm font-medium leading-5" style={TITLE_TEXT_STYLE}>
										{copy("copyRoutinesTitle")}
									</div>
									<div className="mt-0.5 text-xs leading-4" style={MUTED_TEXT_STYLE}>
										{copy("copyRoutinesDesc")}
									</div>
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
									className="mt-2 px-2.5 py-1.5 text-xs leading-4"
									style={ROUTINES_WARNING_STYLE}
									role="note"
									data-duplicate-routines-warning="true"
								>
									{copy("copyRoutinesWarning")}
								</div>
							</Reveal>
						</div>
					</div>

					{/* External channels stay anchored to the source bot */}
					<div
						className="flex items-start gap-2 px-2.5 py-2 text-xs leading-4"
						style={CHANNELS_NOTE_STYLE}
						data-duplicate-channels-note="true"
					>
						<svg
							viewBox="0 0 16 16"
							className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-80"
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

				<div className="gui-room-create-actions">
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
				</div>
			</form>
		</DialogFrame>
	);
}
