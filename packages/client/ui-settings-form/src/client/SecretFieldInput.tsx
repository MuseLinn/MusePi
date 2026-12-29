import { t } from "@musepi/client-core";
import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useState } from "react";

export interface SecretFieldInputProps {
	id?: string;
	name?: string;
	value: string;
	placeholder?: string;
	disabled?: boolean;
	ariaLabel?: string;
	onChange(value: string): void;
	onCommit?(value: string): void;
}

/** Masked secret input with an inline reveal/hide toggle. */
export function SecretFieldInput({
	id,
	name,
	value,
	placeholder,
	disabled = false,
	ariaLabel,
	onChange,
	onCommit,
}: SecretFieldInputProps): ReactNode {
	const [revealed, setRevealed] = useState(false);
	return (
		<div className="gui-secret-input-wrap">
			<input
				id={id}
				name={name}
				type={revealed ? "text" : "password"}
				className="gui-plugin-config-input gui-secret-input"
				value={value}
				placeholder={placeholder}
				aria-label={ariaLabel ?? name}
				autoComplete="off"
				spellCheck={false}
				disabled={disabled}
				onChange={event => onChange(event.target.value)}
				onBlur={event => onCommit?.(event.target.value)}
			/>
			<button
				type="button"
				className="gui-secret-input-toggle"
				disabled={disabled}
				aria-label={t("tools.extConfigToggleSecret")}
				aria-pressed={revealed}
				title={t("tools.extConfigToggleSecret")}
				onClick={() => setRevealed(prev => !prev)}
			>
				{revealed ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
			</button>
		</div>
	);
}
