/**
 * /btw floating side-question card (TUI parity for the desktop GUI).
 *
 * Driven by the shared per-session `btw-store` so docking into the right-panel
 * `panel.tab.side-question` tab (or popping back out) preserves every turn on
 * the same `session.ephemeralAsk` channel and optional `provider/id` model
 * override.
 *
 * Portaled to `document.body` so ancestor transform/filter animations never
 * hijack `position: fixed`.
 */
import { Markdown, t } from "@musepi/client-core";
import type { BtwTurn } from "@musepi/client-core/src/lib/btw-store";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { GitBranch, PanelRightOpen, Sparkles, StopCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface BtwModelOption {
	value: string;
	label: string;
}

export function BtwFloatingCard({
	turns,
	asking,
	modelOverride,
	modelOptions = [],
	onModelChange,
	onAsk,
	onStop,
	onBranch,
	onDockToPanel,
	onClose,
}: {
	turns: readonly BtwTurn[];
	asking: boolean;
	modelOverride: string | null;
	modelOptions?: readonly BtwModelOption[];
	onModelChange?(model: string | null): void;
	onAsk(question: string): Promise<void> | void;
	onStop(): void;
	onBranch?: (question: string, replyText: string) => Promise<boolean>;
	onDockToPanel?: () => void;
	onClose(): void;
}): React.ReactNode {
	const [input, setInput] = useState("");
	const [inputFocused, setInputFocused] = useState(false);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (turns.length === 0) inputRef.current?.focus();
	}, [turns.length]);

	useEffect(() => {
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [turns.length, asking]);

	const submitFollowUp = (): void => {
		const q = input.trim();
		if (!q || asking) return;
		setInput("");
		void onAsk(q);
	};

	const selectOptions = [{ value: "__default__", label: "跟随默认模型" }, ...modelOptions];

	return createPortal(
		<div
			className="gui-btw-card gui-liquid-glass gui-pane-thick"
			role="dialog"
			aria-label="旁路提问"
			onKeyDown={e => {
				if (e.key === "Escape") onClose();
			}}
			style={{
				position: "fixed",
				bottom: 96,
				right: 24,
				zIndex: 2900,
				width: 420,
				maxWidth: "calc(100vw - 48px)",
				maxHeight: "calc(100dvh - 120px)",
			}}
		>
			<div className="gui-btw-head">
				<span className="gui-btw-icon" aria-hidden="true">
					<Sparkles size={13} />
				</span>
				<span className="gui-btw-title">旁路提问</span>
				{onModelChange && (
					<div className="gui-btw-model">
						<GuiSelect<string>
							ariaLabel="旁路提问模型"
							value={modelOverride ?? "__default__"}
							options={selectOptions}
							onChange={next => onModelChange(next === "__default__" ? null : next)}
						/>
					</div>
				)}
				{onDockToPanel && (
					<button
						type="button"
						className="gui-btw-x"
						title="停靠到右侧栏「侧边提问」"
						aria-label="停靠到侧栏"
						onClick={onDockToPanel}
					>
						<PanelRightOpen size={14} />
					</button>
				)}
				<button type="button" className="gui-btw-x" aria-label={t("settings.close")} onClick={onClose}>
					<X size={14} />
				</button>
			</div>
			<div className="gui-btw-body" ref={bodyRef}>
				{turns.length === 0 ? (
					<div className="gui-btw-empty">
						在不打断主对话的情况下随时追问；默认复用当前会话缓存，也可在右上角临时切换模型。
					</div>
				) : (
					turns.map((turn, i) => (
						<div className="gui-btw-turn" key={i}>
							<div className="gui-btw-q">{turn.question}</div>
							{turn.error ? (
								<div className="gui-btw-error">{turn.error}</div>
							) : asking && i === turns.length - 1 && turn.answer === "" ? (
								<div className="gui-btw-loading">
									<span className="gui-btw-spinner" aria-hidden />
									{t("settings.thinking")}
								</div>
							) : (
								<div className="gui-btw-a">
									<Markdown text={turn.answer || "…"} />
								</div>
							)}
							{!turn.error && turn.answer && !asking && i === turns.length - 1 && onBranch && (
								<div className="gui-btw-actions">
									<button
										type="button"
										className="gui-btw-branch"
										title={t("transcript.branchAnswer")}
										onClick={() => void onBranch(turn.question, turn.answer)}
									>
										<GitBranch size={12} />
										<span>{t("settings.branch")}</span>
									</button>
								</div>
							)}
						</div>
					))
				)}
			</div>
			<div className="gui-btw-foot">
				<div className="gui-btw-composer">
					{asking && (
						<button type="button" className="gui-btw-stop" onClick={onStop} title={t("settings.stop")}>
							<StopCircle size={13} />
							<span>{t("settings.stop")}</span>
						</button>
					)}
					<input
						ref={inputRef}
						className="gui-btw-input"
						value={input}
						placeholder={t("transcript.followUp")}
						disabled={asking}
						onChange={e => setInput(e.target.value)}
						onFocus={() => setInputFocused(true)}
						onBlur={() => setInputFocused(false)}
						onKeyDown={e => {
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								submitFollowUp();
							}
						}}
					/>
					<button
						type="button"
						className="gui-btw-send"
						disabled={asking || input.trim().length === 0}
						onClick={submitFollowUp}
					>
						{t("settings.ask")}
					</button>
				</div>
			</div>
			{inputFocused && <div className="gui-btw-hint">{t("transcript.enterAskEscCloses")}</div>}
		</div>,
		document.body,
	);
}
