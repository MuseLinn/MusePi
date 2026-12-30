/**
 * Fallback preset chips for the welcome composer when the daemon's
 * `presets.list` RPC fails or returns empty. Derived from the built-in preset
 * inventory so a new built-in preset (ptc, minimal, …) cannot be forgotten here.
 */
import { BUILTIN_PRESET_MODES } from "@musepi/pi-coding-agent/presets/builtin-modes";

export const WELCOME_MODES_FALLBACK: { id: string; label: string }[] = BUILTIN_PRESET_MODES.filter(
	mode => mode.id !== "creator",
).map(mode => ({
	id: mode.id,
	label: mode.label,
}));
