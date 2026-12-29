import { t } from "@musepi/client-core";
import { isElectron, pickDirectory, pickFile } from "@musepi/client-core/src/lib/electron";
import type { ExternalExecutableProbeResult } from "@musepi/client-core/src/lib/external-agent-config";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

type ProbeState =
	| { status: "idle" | "checking" }
	| { status: "success"; result: Extract<ExternalExecutableProbeResult, { available: true }> }
	| { status: "error"; result: Extract<ExternalExecutableProbeResult, { available: false }> };

export interface PathFieldInputProps {
	id?: string;
	name?: string;
	value: string;
	pathKind?: "executable" | "file" | "directory";
	placeholder?: string;
	disabled?: boolean;
	ariaLabel?: string;
	onChange(value: string): void;
	/** Called on blur / Enter / native pick / clear for commit-oriented forms (e.g. SchemaSettings). */
	onCommit?(value: string): void;
	/** Optional override for the native picker button. */
	onPick?(): Promise<string | null>;
	/** Optional live executable probe; shows a check button and resolved path/version status. */
	onProbe?(value: string): Promise<ExternalExecutableProbeResult>;
}

/**
 * Unified path input for executable, file, and directory settings:
 * - Shows an explicit placeholder instead of a bare empty box.
 * - Includes a clear (`×`) button when non-empty.
 * - Adds a native Electron Browse button (`pickDirectory` / `pickFile`) when supported.
 * - Supports live executable probing with resolved path & version feedback.
 */
export function PathFieldInput({
	id,
	name,
	value,
	pathKind = "file",
	placeholder,
	disabled = false,
	ariaLabel,
	onChange,
	onCommit,
	onPick,
	onProbe,
}: PathFieldInputProps): ReactNode {
	const [state, setState] = useState<ProbeState>({ status: "idle" });
	const valueRef = useRef(value);
	const requestRef = useRef(0);
	valueRef.current = value;

	const runProbe = useCallback(
		async (override?: string) => {
			if (!onProbe) return;
			const target = override ?? valueRef.current;
			const request = ++requestRef.current;
			setState({ status: "checking" });
			try {
				const result = await onProbe(target);
				if (request !== requestRef.current) return;
				setState(result.available ? { status: "success", result } : { status: "error", result });
			} catch (error) {
				if (request !== requestRef.current) return;
				setState({
					status: "error",
					result: {
						available: false,
						reason: "failed",
						error: error instanceof Error ? error.message : String(error),
					},
				});
			}
		},
		[onProbe],
	);

	useEffect(() => {
		if (!onProbe) return;
		void runProbe();
		return () => {
			requestRef.current++;
		};
	}, [onProbe, runProbe]);

	const canBrowse = Boolean(onPick) || isElectron();
	const handleBrowse = async (): Promise<void> => {
		if (disabled) return;
		let picked: string | null = null;
		if (onPick) {
			picked = await onPick();
		} else if (pathKind === "directory") {
			picked = await pickDirectory();
		} else {
			const files = await pickFile({ multiple: false });
			picked = files[0] ?? null;
		}
		if (!picked) return;
		onChange(picked);
		onCommit?.(picked);
		if (onProbe) void runProbe(picked);
	};

	const feedbackId = id ? `${id}-probe-feedback` : undefined;
	const showClear = value.length > 0 && !disabled;
	return (
		<div className="gui-plugin-config-control gui-plugin-config-control--path">
			<div className="gui-plugin-config-path-controls">
				<div className="gui-path-input-wrap">
					<input
						id={id}
						name={name}
						type="text"
						className={`gui-plugin-config-input gui-path-input${showClear ? " gui-path-input--has-clear" : ""}`}
						value={value}
						placeholder={placeholder}
						aria-label={ariaLabel ?? name}
						aria-describedby={onProbe ? feedbackId : undefined}
						aria-invalid={state.status === "error" || undefined}
						disabled={disabled}
						onChange={event => {
							if (onProbe) setState({ status: "idle" });
							onChange(event.target.value);
						}}
						onBlur={event => {
							onCommit?.(event.target.value);
							if (onProbe) void runProbe(event.target.value);
						}}
						onKeyDown={event => {
							if (event.key === "Enter") {
								onCommit?.(event.currentTarget.value);
								if (onProbe) void runProbe(event.currentTarget.value);
							}
						}}
					/>
					{showClear && (
						<button
							type="button"
							className="gui-path-input-clear"
							aria-label={t("tools.extConfigClear")}
							title={t("tools.extConfigClear")}
							onClick={() => {
								onChange("");
								onCommit?.("");
								if (onProbe) void runProbe("");
							}}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					)}
				</div>
				{canBrowse && (
					<button
						type="button"
						className="gui-plugin-config-probe"
						disabled={disabled}
						onClick={() => void handleBrowse()}
					>
						<Icon name={pathKind === "directory" ? "folder-open" : "file"} className="h-3 w-3" />
						{t("tools.extConfigBrowse")}
					</button>
				)}
				{onProbe && (
					<button
						type="button"
						className="gui-plugin-config-probe"
						disabled={disabled || state.status === "checking"}
						onClick={() => void runProbe()}
					>
						<Icon
							name={state.status === "checking" ? "loader-4" : "refresh"}
							className={`h-3 w-3${state.status === "checking" ? " animate-spin" : ""}`}
						/>
						{state.status === "checking"
							? t("tools.extConfigProbeChecking")
							: state.status === "idle"
								? t("tools.extConfigProbeCheck")
								: t("tools.extConfigProbeAgain")}
					</button>
				)}
			</div>
			{onProbe && (
				<div id={feedbackId} className="gui-plugin-config-feedback" role="status" aria-live="polite">
					{state.status === "success" && (
						<>
							<span className="gui-plugin-config-feedback--success">
								<Icon name="check" className="h-3 w-3" />
								{state.result.version || t("tools.extConfigProbeAvailable")}
							</span>
							<span className="gui-plugin-config-feedback-path" title={state.result.path}>
								{state.result.path}
							</span>
						</>
					)}
					{state.status === "error" && (
						<span className="gui-plugin-config-feedback--error">
							<Icon name="alert" className="h-3 w-3" />
							{state.result.reason === "not-found"
								? t("tools.extConfigProbeNotFound")
								: state.result.error || t("tools.extConfigProbeFailed")}
						</span>
					)}
				</div>
			)}
		</div>
	);
}
