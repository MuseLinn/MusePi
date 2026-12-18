/**
 * The built-in preset seats and their fallback labels.
 *
 * Leaf module with no Node imports: the desktop renderer's welcome chip
 * fallback and the daemon's template inventory both read this list, and a
 * drift test keeps it aligned with `BUILTIN_MODE_TEMPLATES`.
 */
export interface BuiltinPresetMode {
	readonly id: string;
	readonly label: string;
}

export const BUILTIN_PRESET_MODES: readonly BuiltinPresetMode[] = [
	{ id: "work", label: "Work" },
	{ id: "chat", label: "Chat" },
	{ id: "ptc", label: "PTC" },
	{ id: "minimal", label: "Minimal" },
	{ id: "design", label: "Design" },
	{ id: "creator", label: "Creator" },
];
