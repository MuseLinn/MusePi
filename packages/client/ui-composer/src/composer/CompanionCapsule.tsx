/**
 * CompanionCapsule (W480) — the resting shape of the desktop capsule styles.
 *
 * One presentational source of truth for both the floating pet window and
 * the settings preview: a quiet rounded pill holding the companion's circular
 * face, optionally followed by the associated bot's name (the Muse style).
 * Nothing else lives here — hover/focus controls (the hide button, the quick
 * bar) are the caller's chrome, so the pill stays a pill at rest.
 *
 * Styling lives in `apps/desktop/src/styles/gui-pet.css` (`.gui-pet-capsule`),
 * shared by the settings page and the pet window. Theme variables are the
 * document's own tokens; the pet window re-points `--pet-capsule-*` so the
 * pill reads light/near-white on light desktops and ink-glass on dark ones.
 */

import type { CompanionArtDescriptor, CompanionState, SpriteMood } from "@musepi/client-core/src/lib/companion";
import type { CompanionAccessory } from "@musepi/client-core/src/lib/companion-decor";
import type { CSSProperties, ReactNode } from "react";
import { CompanionArt, type CompanionFinish } from "./CompanionArt";

export type CompanionCapsuleKind = "pure" | "muse";

/** Avatar diameters inside the pill (px). Mirrored by the CSS custom property
 *  the wrapper publishes so layout and hitbox stay one measurement. */
export const COMPANION_CAPSULE_AVATAR: Record<CompanionCapsuleKind, number> = {
	pure: 34,
	muse: 38,
};

export function CompanionCapsule({
	kind,
	art,
	name,
	mood = "rest",
	state,
	gloss,
	finish,
	accessory,
	className,
	style,
	children,
}: {
	kind: CompanionCapsuleKind;
	art: CompanionArtDescriptor;
	/** Display name for the Muse style (already resolved + trimmed). */
	name?: string;
	mood?: SpriteMood;
	/** Session state (31-state axis), forwarded so multi-state SVG packages
	 *  (`svgset`) pick the same working/waiting/failed face as the main pet. */
	state?: CompanionState | null;
	gloss?: boolean;
	finish?: CompanionFinish;
	accessory?: CompanionAccessory;
	className?: string;
	style?: CSSProperties;
	/** Expanded-state chrome (the hide button) rendered inside the same pill. */
	children?: ReactNode;
}): ReactNode {
	const avatar = COMPANION_CAPSULE_AVATAR[kind];
	return (
		<div
			className={`gui-pet-capsule gui-pet-capsule--${kind}${className ? ` ${className}` : ""}`}
			data-capsule-style={kind}
			data-has-action={children ? "" : undefined}
			style={{ "--gui-pet-capsule-avatar": `${avatar}px`, ...style } as CSSProperties}
		>
			<span className="gui-pet-capsule__avatar" aria-hidden="true">
				<CompanionArt
					art={art}
					mood={mood}
					state={state}
					tier="micro"
					size={avatar}
					scale={avatar / 100}
					gloss={gloss}
					finish={finish}
					accessory={accessory}
				/>
			</span>
			{kind === "muse" ? (
				<span className="gui-pet-capsule__name" data-capsule-name title={name}>
					{name}
				</span>
			) : null}
			{children}
		</div>
	);
}
