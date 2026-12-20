import { recordPetInteraction } from "./pet-bond";

/**
 * Companion (pet) broadcast names.
 *
 * `musepi-` is the canonical spelling; the `omp-` names are the pre-rename
 * aliases, still dispatched so an out-of-tree listener keeps working. Consumers
 * subscribe through these constants, never a literal.
 */

export const PET_CHANGED_EVENT = "musepi-pet-changed";
/** @deprecated Pre-rename alias. Dispatched for compatibility only. */
const LEGACY_PET_CHANGED_EVENT = "omp-pet-changed";

export const PET_ACTIVITY_EVENT = "musepi-pet-activity";
/** @deprecated Pre-rename alias. Dispatched for compatibility only. */
const LEGACY_PET_ACTIVITY_EVENT = "omp-pet-activity";

/** Non-persistent gesture-axis micro-reaction broadcast (never stored). */
export const PET_INTERACTION_EVENT = "musepi-pet-interaction";
export type PetInteractionKind = "punct" | "send" | "complete" | "copy" | "slash";

const BOND_ID_BY_INTERACTION: Record<PetInteractionKind, string> = {
	punct: "typing_punct",
	send: "send_salute",
	slash: "slash_command",
	copy: "code_copied",
	complete: "task_complete",
};

export interface PetActivityDetail {
	kind: string;
	text: string;
	requestId: string;
	sessionId: string;
}

/** Broadcast a companion preference change under both spellings. */
export function dispatchPetChanged(): void {
	window.dispatchEvent(new CustomEvent(PET_CHANGED_EVENT));
	window.dispatchEvent(new CustomEvent(LEGACY_PET_CHANGED_EVENT));
}

/** Broadcast a pet activity bubble under both spellings. */
export function dispatchPetActivity(detail: PetActivityDetail): void {
	window.dispatchEvent(new CustomEvent(PET_ACTIVITY_EVENT, { detail }));
	window.dispatchEvent(new CustomEvent(LEGACY_PET_ACTIVITY_EVENT, { detail }));
}

/** Trigger a transient, non-persistent micro-reaction on the docked companion. */
export function dispatchPetInteraction(kind: PetInteractionKind): void {
	if (typeof window === "undefined") return;
	try {
		if (localStorage.getItem("musepi-gui-pet-micro-reactions") === "0") return;
	} catch {
		// localStorage unavailable
	}
	window.dispatchEvent(new CustomEvent(PET_INTERACTION_EVENT, { detail: { kind, at: Date.now() } }));
	recordPetInteraction(BOND_ID_BY_INTERACTION[kind]);
}
