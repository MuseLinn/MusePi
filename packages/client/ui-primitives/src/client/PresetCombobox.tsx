/**
 * PresetCombobox — preset option chips paired with an editable text input.
 *
 * Follows MusePi's "Selection over Free-text" UX rule: surface common curated
 * choices (models, endpoints, templates) as one-click options while preserving
 * direct custom input for power users.
 */
import type { ReactNode } from "react";

export interface PresetOption {
	value: string;
	label: string;
	badge?: string;
}

export interface PresetComboboxProps {
	value: string;
	presets: readonly PresetOption[];
	placeholder?: string;
	disabled?: boolean;
	ariaLabel?: string;
	onChange: (value: string) => void;
	onCommit?: (value: string) => void;
}

export function PresetCombobox({
	value,
	presets,
	placeholder,
	disabled = false,
	ariaLabel,
	onChange,
	onCommit,
}: PresetComboboxProps): ReactNode {
	const normalized = value.trim();
	return (
		<div className="gui-preset-combobox">
			{presets.length > 0 && (
				<div className="gui-preset-chips" role="group" aria-label={ariaLabel ? `${ariaLabel} 预设` : "预设选项"}>
					{presets.map(preset => {
						const active = normalized === preset.value;
						return (
							<button
								key={preset.value}
								type="button"
								disabled={disabled}
								aria-pressed={active}
								className={`gui-preset-chip${active ? " is-active" : ""}`}
								onClick={() => {
									onChange(preset.value);
									onCommit?.(preset.value);
								}}
							>
								<span>{preset.label}</span>
								{preset.badge && <span className="gui-preset-chip-badge">{preset.badge}</span>}
							</button>
						);
					})}
				</div>
			)}
			<input
				type="text"
				className="gui-input gui-preset-input"
				value={value}
				placeholder={placeholder}
				disabled={disabled}
				aria-label={ariaLabel}
				onChange={e => onChange(e.target.value)}
				onBlur={e => onCommit?.(e.target.value)}
				onKeyDown={e => {
					if (e.key === "Enter") {
						e.currentTarget.blur();
						onCommit?.(e.currentTarget.value);
					}
				}}
			/>
		</div>
	);
}
