import {
	ThinkingLadderSlider as LadderSlider,
	type ThinkingLevel,
	thinkingLabel,
} from "@musepi/client-ui-settings-form";
import { resolveThinkingBrandTone } from "@musepi/client-ui-settings-form/src/client/thinking-tone";
import type { ReactNode } from "react";

/** Re-exported so every existing `ThinkingLevel` import site keeps one home. */
export type { ThinkingLevel } from "@musepi/client-ui-settings-form";

/**
 * The thinking block of a model menu: the same ladder the agent-island pane
 * draws (`LadderSlider`), seated under the model list.
 *
 * The composer used to spend two buttons on one decision — a model trigger and
 * a separate thinking trigger, each with its own popup. The reference (ds-bot)
 * puts the ladder at the foot of the model menu instead, so this is a section,
 * not a selector: the menu already belongs to the model it would apply to, and
 * the rungs are the only thing left to choose.
 *
 * `efforts` is the current model's REAL ladder (`models.detail` /
 * `session.thinkingInfo`): an empty ladder has no track at all, so the block
 * renders nothing rather than a dead slider or a disabled-looking one. Rungs
 * above `ceiling` stay visible as hollow dots — a model's limit is a fact
 * worth reading, and `LadderSlider` already clamps what a commit may land on.
 */
export function ThinkingSection({
	value,
	resolved = null,
	efforts,
	ceiling = null,
	hideHead = false,
	offLabel,
	showAuto = true,
	modelHint,
	onCommit,
}: {
	/** Configured state: an effort, `auto`, or null for off. */
	value: string | null | undefined;
	/** Effort `auto` resolved to for the current turn (secondary readout). */
	resolved?: string | null;
	/** The model's supported efforts, lowest first. Empty = no ladder. */
	efforts: readonly string[] | null | undefined;
	/** Model's top supported rung. */
	ceiling?: string | null;
	/** Hide the ladder's own head row (label + readout) for hosts that render
	 *  their single label/value row above it. Default keeps the head. */
	hideHead?: boolean;
	/** Label for the null rung; local engines show their own default instead of "off". */
	offLabel?: string;
	/** Local engines name their own efforts only: no synthetic `auto` rung. */
	showAuto?: boolean;
	/** Model or provider identifier used to pick a subtle brand tint. */
	modelHint?: string | null;
	onCommit(level: ThinkingLevel | null): void;
}): ReactNode {
	if (!efforts || efforts.length === 0) return null;
	const brandTone = resolveThinkingBrandTone(modelHint);
	return (
		<div className="gui-model-think" data-model-think="">
			<LadderSlider
				efforts={efforts}
				value={value ?? null}
				resolved={resolved}
				ceiling={ceiling}
				hideHead={hideHead}
				offLabel={offLabel}
				showAuto={showAuto}
				brandTone={brandTone}
				onCommit={level => onCommit(level as ThinkingLevel | null)}
			/>
		</div>
	);
}

/** Readout of the configured level, for triggers that show it as text. */
export function thinkingValueLabel(value: string | null | undefined, resolved?: string | null): string {
	if (value === "auto" && resolved) return `${thinkingLabel("auto")} · ${thinkingLabel(resolved)}`;
	return thinkingLabel(value);
}
