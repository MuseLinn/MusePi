import { Markdown, t } from "@musepi/client-core";
import {
	askBtwTurn,
	clearBtwTurns,
	popOutBtwToFloating,
	setBtwModelOverride,
	stopBtwTurn,
	useBtwSessionState,
} from "@musepi/client-core/src/lib/btw-store";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { ExternalLink, StopCircle } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

interface ModelRow {
	provider: string;
	id: string;
	name?: string;
}

/**
 * Right-panel side question tab (`panel.tab.side-question`).
 * Shares the exact per-session `btw-store` and `session.ephemeralAsk` channel
 * with `BtwFloatingCard`, so docking / popping out preserves every turn and
 * uses the same optional `provider/id` model override.
 */
export default function SideQuestionPanelPage({ rpc, sessionId }: SlotComponentProps): ReactNode {
	const btw = useBtwSessionState(sessionId);
	const [draft, setDraft] = useState("");
	const [models, setModels] = useState<Array<{ value: string; label: string }>>([]);
	const listEndRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		listEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, [btw.turns.length, btw.asking]);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<ModelRow[]>("models.listAvailable", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				setModels(
					rows
						.filter(r => r && typeof r.provider === "string" && typeof r.id === "string")
						.map(r => {
							const key = `${r.provider}/${r.id}`;
							return { value: key, label: r.name ? `${r.name} (${r.provider})` : key };
						}),
				);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const submitQuestion = useCallback(async () => {
		const question = draft.trim();
		if (!question || !rpc || !sessionId || btw.asking) return;
		setDraft("");
		await askBtwTurn(rpc, sessionId, question, t("transcript.btwUnavailableNoActive"), t("transcript.btwFailedCheckDaemon"));
	}, [draft, rpc, sessionId, btw.asking]);

	const handleSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			void submitQuestion();
		},
		[submitQuestion],
	);

	const handleKeyDown = useCallback(
		(event: KeyboardEvent<HTMLTextAreaElement>) => {
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				void submitQuestion();
			}
		},
		[submitQuestion],
	);

	const disabled = !rpc || !sessionId;
	const selectOptions = [{ value: "__default__", label: "跟随默认模型" }, ...models];

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: "10px" }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "8px",
					paddingBottom: "6px",
					borderBottom: "1px solid var(--border)",
					fontSize: "12px",
				}}
			>
				<span style={{ fontWeight: 600, color: "var(--color-text)", flex: "0 0 auto" }}>侧边提问</span>
				<div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flex: "1 1 auto", justifyContent: "flex-end" }}>
					<div className="gui-btw-model">
						<GuiSelect<string>
							ariaLabel="侧边提问模型"
							value={btw.modelOverride ?? "__default__"}
							options={selectOptions}
							onChange={next => setBtwModelOverride(sessionId, next === "__default__" ? null : next)}
						/>
					</div>
					{sessionId && (
						<button
							type="button"
							title="弹出为旁路浮窗"
							aria-label="弹出为浮窗"
							onClick={() => popOutBtwToFloating(sessionId)}
							style={{
								background: "transparent",
								border: "none",
								color: "var(--color-text-muted)",
								cursor: "pointer",
								padding: "2px 4px",
								display: "inline-flex",
								alignItems: "center",
							}}
						>
							<ExternalLink size={13} />
						</button>
					)}
					{btw.turns.length > 0 && sessionId ? (
						<button
							type="button"
							onClick={() => clearBtwTurns(sessionId)}
							style={{
								background: "transparent",
								border: "none",
								color: "var(--color-text-muted)",
								cursor: "pointer",
								fontSize: "12px",
								padding: "2px 4px",
								flex: "0 0 auto",
							}}
						>
							清空
						</button>
					) : null}
				</div>
			</div>

			<div
				style={{
					flex: 1,
					minHeight: 0,
					overflowY: "auto",
					overflowX: "hidden",
					display: "flex",
					flexDirection: "column",
					gap: "12px",
				}}
			>
				{btw.turns.length === 0 ? (
					<div
						style={{
							flex: 1,
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							textAlign: "center",
							padding: "24px 16px",
							fontSize: "12px",
							lineHeight: "18px",
							color: "var(--color-text-muted)",
						}}
					>
						{disabled
							? "请先打开一个会话再发起侧边提问。"
							: "与旁路提问浮窗共享同一份对话记录（走 session.ephemeralAsk，不打断主对话）。"}
					</div>
				) : (
					btw.turns.map((entry, idx) => (
						<div key={idx} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
							<div
								style={{
									alignSelf: "flex-end",
									maxWidth: "90%",
									padding: "7px 11px",
									borderRadius: "var(--radius-lg)",
									border: "1px solid var(--border)",
									fontSize: "13px",
									lineHeight: "19px",
									whiteSpace: "pre-wrap",
									color: "var(--color-text)",
								}}
							>
								{entry.question}
							</div>
							{entry.error ? (
								<div
									style={{
										padding: "7px 11px",
										borderRadius: "var(--radius-lg)",
										border: "1px solid var(--border)",
										fontSize: "12px",
										lineHeight: "18px",
										color: "var(--color-danger, inherit)",
									}}
								>
									{entry.error}
								</div>
							) : btw.asking && idx === btw.turns.length - 1 && !entry.answer ? (
								<div style={{ fontSize: "12px", color: "var(--color-text-muted)" }}>思考中…</div>
							) : (
								<div className="tr-md" style={{ fontSize: "13px", lineHeight: "1.55" }}>
									<Markdown text={entry.answer || "…"} />
								</div>
							)}
						</div>
					))
				)}
				<div ref={listEndRef} />
			</div>

			<form
				onSubmit={handleSubmit}
				className="gui-composer-card"
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: "8px",
					padding: "8px 10px",
					borderRadius: "var(--radius-lg)",
					border: "1px solid var(--border)",
					background: "transparent",
				}}
			>
				{btw.asking && sessionId && (
					<button
						type="button"
						onClick={() => stopBtwTurn(sessionId)}
						title="停止等待"
						style={{
							background: "transparent",
							border: "none",
							color: "var(--color-text-muted)",
							cursor: "pointer",
							padding: "3px",
							display: "inline-flex",
						}}
					>
						<StopCircle size={14} />
					</button>
				)}
				<textarea
					value={draft}
					disabled={disabled || btw.asking}
					rows={1}
					placeholder={disabled ? "无活动会话" : "输入侧边问题，Enter 发送…"}
					onChange={event => setDraft(event.target.value)}
					onKeyDown={handleKeyDown}
					style={{
						flex: 1,
						resize: "none",
						border: "none",
						outline: "none",
						background: "transparent",
						color: "var(--color-text)",
						fontSize: "13px",
						lineHeight: "20px",
						fontFamily: "inherit",
						maxHeight: "112px",
					}}
				/>
				<button
					type="submit"
					disabled={disabled || btw.asking || draft.trim().length === 0}
					aria-label="发送侧边提问"
					style={{
						background: "transparent",
						border: "1px solid var(--border)",
						borderRadius: "var(--radius-md)",
						padding: "4px 10px",
						fontSize: "12px",
						color: "var(--color-text)",
						cursor: disabled || btw.asking || draft.trim().length === 0 ? "default" : "pointer",
						opacity: disabled || btw.asking || draft.trim().length === 0 ? 0.45 : 1,
					}}
				>
					发送
				</button>
			</form>
		</div>
	);
}
