/**
 * Settings → 语音 → 听写处理步骤: the three output-pipeline stages every
 * finished dictation runs through, listed in execution order (cleanup →
 * word replacements → auto-enhance) with a Try box that previews the two
 * deterministic stages on a sample sentence.
 *
 * The keys stay in the daemon schema (`stt.cleanupFillers`,
 * `stt.wordReplacements`, `stt.autoEnhance`) so TUI parity and persistence
 * hold; the flat schema rows are excluded on the voice page because this
 * block renders them in pipeline order instead. Auto-enhance itself runs
 * in the composer through the session's Enhance path — the Try box cannot
 * preview it (no session here) and says so.
 */

import type { RpcClient } from "@musepi/client-core";
import { t, tLoose } from "@musepi/client-core";
import { X as CloseIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyDictationPostprocess, parseWordReplacements } from "../../lib/dictation-postprocess";

interface PairRow {
	id: number;
	from: string;
	to: string;
}

let nextPairRowId = 1;
function blankPairRow(): PairRow {
	return { id: nextPairRowId++, from: "", to: "" };
}

/** Rows → the `stt.wordReplacements` setting text (valid rows only). */
function serializePairs(rows: readonly PairRow[]): string {
	return rows
		.filter(row => row.from.trim())
		.map(row => `${row.from.trim()} => ${row.to.trim()}`)
		.join("\n");
}

function PipelineSwitch({
	label,
	checked,
	onChange,
}: {
	label: string;
	checked: boolean;
	onChange(next: boolean): void;
}): ReactNode {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			className={`gui-toggle${checked ? " gui-toggle--on" : ""}`}
			onClick={() => onChange(!checked)}
		>
			<span className="gui-toggle-knob" />
		</button>
	);
}

function Step({
	num,
	title,
	desc,
	control,
	children,
}: {
	num: number;
	title: string;
	desc: string;
	control: ReactNode;
	children?: ReactNode;
}): ReactNode {
	return (
		<div className="gui-dictation-step">
			<div className="gui-settings-row">
				<span className="gui-dictation-step-num" aria-hidden>
					{num}
				</span>
				<div className="min-w-0 flex-1">
					<div className="gui-settings-row-label">{title}</div>
					<div className="gui-settings-row-desc">{desc}</div>
				</div>
				{control}
			</div>
			{children}
		</div>
	);
}

export function DictationPipelineSettings({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [cleanup, setCleanup] = useState(true);
	const [autoEnhance, setAutoEnhance] = useState(false);
	const [rows, setRows] = useState<PairRow[]>(() => [blankPairRow()]);
	const [tryText, setTryText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const loadedRef = useRef(false);
	const saveTimer = useRef<number | null>(null);

	const commit = useCallback(
		(key: string, value: unknown): void => {
			if (!rpc) return;
			setError(null);
			void rpc.request("settings.set", { key, value }).catch(err => {
				setError(err instanceof Error ? err.message : String(err));
			});
		},
		[rpc],
	);

	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: ["stt.cleanupFillers", "stt.wordReplacements", "stt.autoEnhance"],
			})
			.then(values => {
				setCleanup(values?.["stt.cleanupFillers"] !== false);
				setAutoEnhance(values?.["stt.autoEnhance"] === true);
				const setting = typeof values?.["stt.wordReplacements"] === "string" ? values["stt.wordReplacements"] : "";
				const parsed = parseWordReplacements(setting);
				setRows(
					parsed.length
						? parsed.map(pair => ({ id: nextPairRowId++, from: pair.from, to: pair.to }))
						: [blankPairRow()],
				);
				loadedRef.current = true;
			})
			.catch(() => {});
	}, [rpc]);

	// Replacements save debounced: editing rows must not fire a
	// settings.set per keystroke. The serialized form is also what the
	// Try preview runs, so preview and saved state can never diverge.
	const serialized = useMemo(() => serializePairs(rows), [rows]);
	useEffect(() => {
		if (!loadedRef.current) return;
		if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
		saveTimer.current = window.setTimeout(() => commit("stt.wordReplacements", serialized), 600);
		return () => {
			if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
		};
	}, [serialized, commit]);

	const preview = useMemo(
		() => applyDictationPostprocess(tryText, { replacements: serialized, cleanup }).text,
		[tryText, serialized, cleanup],
	);

	const updateRow = (id: number, field: "from" | "to", value: string): void => {
		setRows(prev => prev.map(row => (row.id === id ? { ...row, [field]: value } : row)));
	};
	const deleteRow = (id: number): void => {
		setRows(prev => (prev.length <= 1 ? [blankPairRow()] : prev.filter(row => row.id !== id)));
	};
	const addRow = (): void => {
		setRows(prev => [...prev, blankPairRow()]);
	};

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-section-title">{tLoose("Dictation processing steps")}</div>
			<div className="gui-settings-section-desc">
				{tLoose("Runs in order on every finished dictation, top to bottom.")}
			</div>
			<div className="gui-dictation-steps">
				<Step
					num={1}
					title={tLoose("Clean up fillers")}
					desc={tLoose("Remove fillers (嗯/呃/um), immediate repeats, and simple self-corrections (不对…).")}
					control={
						<PipelineSwitch
							label={tLoose("Clean up fillers")}
							checked={cleanup}
							onChange={next => {
								setCleanup(next);
								commit("stt.cleanupFillers", next);
							}}
						/>
					}
				/>
				<Step
					num={2}
					title={tLoose("Word replacements")}
					desc={tLoose("One per line: heard text => replacement text. Applied after cleanup.")}
					control={<span className="gui-dictation-step-count">{rows.filter(row => row.from.trim()).length}</span>}
				>
					<div className="gui-dictation-pairs">
						{rows.map(row => (
							<div className="gui-dictation-pair" key={row.id}>
								<input
									type="text"
									className="gui-dictation-pair-input"
									value={row.from}
									placeholder={tLoose("Heard text")}
									aria-label={tLoose("Heard text")}
									spellCheck={false}
									onChange={e => updateRow(row.id, "from", e.target.value)}
								/>
								<span className="gui-dictation-pair-arrow" aria-hidden>
									→
								</span>
								<input
									type="text"
									className="gui-dictation-pair-input"
									value={row.to}
									placeholder={tLoose("Replacement (empty deletes)")}
									aria-label={tLoose("Replacement (empty deletes)")}
									spellCheck={false}
									onChange={e => updateRow(row.id, "to", e.target.value)}
								/>
								<button
									type="button"
									className="gui-icon-btn"
									aria-label={tLoose("Delete")}
									onClick={() => deleteRow(row.id)}
								>
									<MorphIcon icon={CloseIconData} size={14} />
								</button>
							</div>
						))}
					</div>
					<button type="button" className="gui-dictation-pair-add" onClick={addRow}>
						+ {tLoose("Add pair")}
					</button>
				</Step>
				<Step
					num={3}
					title={tLoose("Auto-enhance dictation")}
					desc={tLoose(
						"Rewrite the result with the session model. Numbers, code, and very short text skip; failures keep the original.",
					)}
					control={
						<PipelineSwitch
							label={tLoose("Auto-enhance dictation")}
							checked={autoEnhance}
							onChange={next => {
								setAutoEnhance(next);
								commit("stt.autoEnhance", next);
							}}
						/>
					}
				/>
			</div>
			<div className="gui-dictation-try">
				<div className="gui-dictation-try-head">
					<span className="gui-settings-row-label">{tLoose("Try it")}</span>
					<span className="gui-settings-row-desc">
						{tLoose(
							"Type a sample sentence to preview steps 1–2. Auto-enhance runs in the composer with the session model, so it is not previewed here.",
						)}
					</span>
				</div>
				<div className="gui-dictation-try-row">
					<input
						type="text"
						className="gui-dictation-try-input"
						value={tryText}
						placeholder={tLoose("Um, put it on Tuesday, no, Wednesday")}
						aria-label={tLoose("Try it")}
						onChange={e => setTryText(e.target.value)}
					/>
					<span className="gui-dictation-try-arrow" aria-hidden>
						→
					</span>
					<span className="gui-dictation-try-out" role="status">
						{tryText.trim() ? preview : t("settings.idle")}
					</span>
				</div>
			</div>
			{error && <div className="gui-settings-row-desc">{error}</div>}
		</div>
	);
}
