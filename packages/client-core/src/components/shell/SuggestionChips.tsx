import { attachMagneticSheen } from "@musepi/client-motion/client";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { t, type TranslationKey } from "../../i18n/index.js";

/**
 * Empty-state draft suggestion chips (openchamber DraftPresetChips parity,
 * absorbed from the gui DraftComposer). Built-in entries are i18n-keyed
 * so labels/prompts localize at render; one tap fills the composer draft
 * via {@link onPick} and the user edits/sends from there. The first 8 chips
 * show collapsed; `+` reveals the rest with a staggered blur-in and morphs
 * into a collapse toggle.
 */

interface SuggestionDef {
	labelKey: TranslationKey;
	promptKey: TranslationKey;
}

/** Default collapsed set — the first 8 chips. */
const DEFAULT_SUGGESTIONS: SuggestionDef[] = [
	{ labelKey: "general.chipExploreCodebase", promptKey: "general.suggestExploreCodebase" },
	{ labelKey: "general.chipCatchMeUp", promptKey: "general.suggestCatchMeUp" },
	{ labelKey: "general.chipWeighOptions", promptKey: "general.suggestWeighOptions" },
	{ labelKey: "general.chipStartFeaturePlanning", promptKey: "general.suggestStartFeaturePlanning" },
	{ labelKey: "general.chipCreateGoal", promptKey: "general.suggestCreateGoal" },
	{ labelKey: "general.chipScheduleTask", promptKey: "general.suggestScheduleTask" },
	{ labelKey: "general.chipDebugIssue", promptKey: "general.suggestDebugIssue" },
	{ labelKey: "general.chipReviewChanges", promptKey: "general.suggestReviewChanges" },
];

/** Extra suggestions revealed by the `+` expansion. */
const EXTRA_SUGGESTIONS: SuggestionDef[] = [
	{ labelKey: "general.chipWriteTests", promptKey: "general.suggestWriteTests" },
	{ labelKey: "general.chipRefactor", promptKey: "general.suggestRefactor" },
	{ labelKey: "general.chipPerformance", promptKey: "general.suggestPerformance" },
	{ labelKey: "general.chipWebSearch", promptKey: "general.suggestWebSearch" },
	{ labelKey: "general.chipGenerateImage", promptKey: "general.suggestGenerateImage" },
	{ labelKey: "general.chipCreateBoard", promptKey: "general.suggestCreateBoard" },
	{ labelKey: "general.chipDrawDiagram", promptKey: "general.suggestDrawDiagram" },
];

function SuggestionChipButton({
	className,
	style,
	onClick,
	children,
}: {
	className: string;
	style?: CSSProperties;
	onClick(): void;
	children: ReactNode;
}): ReactNode {
	const btnRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const el = btnRef.current;
		if (!el) return;
		return attachMagneticSheen(el, { strengthPx: 2.5 });
	}, []);
	return (
		<button ref={btnRef} type="button" className={className} style={style} onClick={onClick}>
			{children}
		</button>
	);
}

export function SuggestionChips({
	onPick,
	compact = false,
}: {
	onPick(prompt: string): void;
	compact?: boolean;
}): ReactNode {
	const [expanded, setExpanded] = useState(false);
	const collapsed = compact ? DEFAULT_SUGGESTIONS.slice(0, 3) : DEFAULT_SUGGESTIONS;
	const items = !compact && expanded ? [...collapsed, ...EXTRA_SUGGESTIONS] : collapsed;
	return (
		<div className="sh-suggest">
			{items.map((s, i) => {
				const extra = i >= collapsed.length;
				const cls = extra
					? `sh-suggest-chip sh-suggest-chip--expand${expanded ? "" : " sh-suggest-chip--leaving"}`
					: "sh-suggest-chip";
				return (
					<SuggestionChipButton
						key={s.promptKey}
						className={cls}
						style={extra && expanded ? { animationDelay: `${(i - collapsed.length) * 40}ms` } : undefined}
						onClick={() => onPick(t(s.promptKey))}
					>
						{t(s.labelKey)}
					</SuggestionChipButton>
				);
			})}
			{!compact && (
				<button
					type="button"
					className="sh-suggest-chip sh-suggest-chip--more"
					title={expanded ? t("general.collapseSuggestions") : t("general.moreSuggestions")}
					aria-label={expanded ? t("general.collapseSuggestions") : t("general.moreSuggestions")}
					onClick={() => setExpanded(e => !e)}
				>
					{expanded ? "✕" : "+"}
				</button>
			)}
		</div>
	);
}
