import { Transcript, t } from "@musepi/client-core";
import {
	askBtwTurn,
	clearBtwTurns,
	popOutBtwToFloating,
	setBtwModelOverride,
	setBtwQuote,
	stopBtwTurn,
	useBtwSessionState,
} from "@musepi/client-core/src/lib/btw-store";
import { COMPOSER_LINE_PX, COMPOSER_PAD_Y, writeComposerFormProbe } from "@musepi/client-core/src/lib/composer-form";
import { ComposerFrame, type ComposerFrameAttachment } from "@musepi/client-core/src/lib/composer-frame";
import { GuiSelect } from "@musepi/client-ui-primitives";
import type { SessionEntry } from "@musepi/pi-wire";
import { ExternalLink, GitBranch, SendHorizontal, Sparkles, Square, Trash2, X } from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

interface ModelRow {
	provider: string;
	id: string;
	name?: string;
}

const EMPTY_ATTACHMENTS: ComposerFrameAttachment[] = [];
const EMPTY_ACTIVE_TOOLS = new Map<string, never>();
const NOOP = (): void => {};
const MAX_TEXTAREA_HEIGHT = 8 * COMPOSER_LINE_PX + COMPOSER_PAD_Y;

function readMessageLayout(): "flat" | "bubble" {
	try {
		return localStorage.getItem("musepi-gui-chat-layout") === "bubble" ? "bubble" : "flat";
	} catch {
		return "flat";
	}
}

function autosizeSideTextarea(el: HTMLTextAreaElement | null): void {
	if (!el) return;
	el.style.transition = "none";
	el.style.height = "0px";
	void el.offsetHeight;
	const contentHeight = el.scrollHeight;
	const computed = getComputedStyle(el);
	const measuredLine = Number.parseFloat(computed.lineHeight);
	const measuredPadY = Number.parseFloat(computed.paddingTop) + Number.parseFloat(computed.paddingBottom);
	writeComposerFormProbe(el, {
		contentHeight,
		lineHeight: Number.isFinite(measuredLine) && measuredLine > 0 ? measuredLine : COMPOSER_LINE_PX,
		paddingY: Number.isFinite(measuredPadY) && measuredPadY > 0 ? measuredPadY : COMPOSER_PAD_Y,
	});
	const minHeight = COMPOSER_LINE_PX + COMPOSER_PAD_Y;
	const target = Math.max(minHeight, Math.min(contentHeight, MAX_TEXTAREA_HEIGHT));
	el.style.height = `${target}px`;
	el.style.overflowY = contentHeight > MAX_TEXTAREA_HEIGHT + 4 ? "auto" : "hidden";
	el.style.transition = "";
}

/**
 * Right-panel side question tab (`panel.tab.side-question`).
 * Reuses the exact `<Transcript>` renderer and `<ComposerFrame>` rounded-capsule
 * composer from the main session view (without seasonal theme or pixel pets),
 * sharing the live `btw-store` with `BtwFloatingCard`.
 */
export default function SideQuestionPanelPage({ rpc, sessionId }: SlotComponentProps): ReactNode {
	const btw = useBtwSessionState(sessionId);
	const [draft, setDraft] = useState("");
	const [models, setModels] = useState<Array<{ value: string; label: string }>>([]);
	const [messageLayout, setMessageLayout] = useState<"flat" | "bubble">(readMessageLayout);
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const composingRef = useRef(false);

	useEffect(() => {
		const syncLayout = (): void => setMessageLayout(readMessageLayout());
		window.addEventListener("storage", syncLayout);
		return () => window.removeEventListener("storage", syncLayout);
	}, []);

	useEffect(() => {
		autosizeSideTextarea(taRef.current);
	}, [draft]);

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

	const transcriptEntries = useMemo<SessionEntry[]>(() => {
		const entries: SessionEntry[] = [];
		let parentId: string | null = null;
		for (let i = 0; i < btw.turns.length; i++) {
			const turn = btw.turns[i];
			if (!turn) continue;
			const userId = `btw-u-${i}`;
			const ts = new Date(Date.now() - (btw.turns.length - i) * 1000).toISOString();
			entries.push({
				type: "message",
				id: userId,
				parentId,
				timestamp: ts,
				message: {
					role: "user",
					content: turn.question,
					timestamp: Date.now(),
				},
			} as unknown as SessionEntry);
			parentId = userId;

			if (turn.error || turn.answer) {
				const assistantId = `btw-a-${i}`;
				const body = turn.error ? `> ⚠️ ${turn.error}` : turn.answer;
				entries.push({
					type: "message",
					id: assistantId,
					parentId,
					timestamp: ts,
					message: {
						role: "assistant",
						content: [{ type: "text", text: body }],
						timestamp: Date.now(),
					},
				} as unknown as SessionEntry);
				parentId = assistantId;
			}
		}
		return entries;
	}, [btw.turns]);

	const submitQuestion = useCallback(async () => {
		const question = draft.trim();
		if (!question || !rpc || !sessionId || btw.asking) return;
		setDraft("");
		await askBtwTurn(
			rpc,
			sessionId,
			question,
			t("transcript.btwUnavailableNoActive"),
			t("transcript.btwFailedCheckDaemon"),
		);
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
			if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				void submitQuestion();
			}
		},
		[submitQuestion],
	);

	const handleBranch = useCallback(
		async (question: string, replyText: string) => {
			if (!rpc || !sessionId) return;
			try {
				await rpc.request<{ ok?: boolean } | null>("session.btwBranch", {
					sessionId,
					question,
					replyText,
				});
			} catch {
				// Keep the docked panel open if daemon rejects.
			}
		},
		[rpc, sessionId],
	);

	const disabled = !rpc || !sessionId;
	const selectOptions = [{ value: "__default__", label: "跟随默认模型" }, ...models];
	const lastTurn = btw.turns[btw.turns.length - 1];
	const canBranch = Boolean(!btw.asking && lastTurn && !lastTurn.error && lastTurn.answer);
	const canSend = !disabled && !btw.asking && draft.trim().length > 0;

	const quoteRow =
		btw.quote && sessionId ? (
			<div className="gui-btw-quote">
				<span className="gui-btw-quote-text" title={btw.quote.text}>
					{btw.quote.text}
				</span>
				<button
					type="button"
					className="gui-btw-quote-x"
					aria-label="移除引用"
					title="移除引用"
					onClick={() => setBtwQuote(sessionId, null)}
				>
					<X size={12} />
				</button>
			</div>
		) : null;

	const footerRight =
		btw.asking && sessionId ? (
			<button
				type="button"
				className="gui-composer-send gui-composer-send--stop"
				onClick={() => stopBtwTurn(sessionId)}
				title={t("settings.stop")}
				aria-label={t("settings.stop")}
			>
				<Square size={11} fill="currentColor" />
			</button>
		) : (
			<button
				type="submit"
				className="gui-composer-send"
				disabled={!canSend}
				aria-label={t("settings.ask")}
				title={t("settings.ask")}
			>
				<SendHorizontal size={13} />
			</button>
		);

	return (
		<div className="gui-btw-panel">
			<div className="gui-btw-head gui-btw-head--panel">
				<span className="gui-btw-icon" aria-hidden="true">
					<Sparkles size={13} />
				</span>
				<span className="gui-btw-title">旁路提问</span>
				<div className="gui-btw-model">
					<GuiSelect<string>
						ariaLabel="旁路提问模型"
						value={btw.modelOverride ?? "__default__"}
						options={selectOptions}
						onChange={next => setBtwModelOverride(sessionId, next === "__default__" ? null : next)}
					/>
				</div>
				{sessionId && (
					<button
						type="button"
						className="gui-btw-x"
						title="弹出为独立浮窗"
						aria-label="弹出为浮窗"
						onClick={() => popOutBtwToFloating(sessionId)}
					>
						<ExternalLink size={13} />
					</button>
				)}
				{btw.turns.length > 0 && sessionId && (
					<button
						type="button"
						className="gui-btw-x"
						title="清空旁路记录"
						aria-label="清空"
						onClick={() => clearBtwTurns(sessionId)}
					>
						<Trash2 size={13} />
					</button>
				)}
			</div>

			<div className="gui-btw-transcript-wrap">
				<Transcript
					key={sessionId ? `btw-panel-${sessionId}` : "btw-panel-empty"}
					entries={transcriptEntries}
					sessionKey={sessionId ? `btw-panel-${sessionId}` : "btw-panel-empty"}
					branchEntries={transcriptEntries}
					stream={null}
					streamDone={!btw.asking}
					activeTools={EMPTY_ACTIVE_TOOLS}
					working={btw.asking}
					stickyUserPrompt={false}
					messageLayout={messageLayout}
					userGutter=""
					agentGutter=""
					emptySlot={
						<div className="gui-btw-empty gui-btw-empty--panel">
							{disabled
								? "请先打开一个会话，再发起旁路提问。"
								: "在不打断主对话的情况下随时追问；与旁路浮窗实时同步，默认复用当前会话缓存。"}
						</div>
					}
				/>
				{btw.asking && (
					<div className="gui-btw-panel-status">
						<span className="gui-btw-spinner" aria-hidden />
						<span>{t("settings.thinking")}</span>
					</div>
				)}
				{canBranch && lastTurn && (
					<div className="gui-btw-panel-actions">
						<button
							type="button"
							className="gui-btw-branch"
							title={t("transcript.branchAnswer")}
							onClick={() => void handleBranch(lastTurn.question, lastTurn.answer)}
						>
							<GitBranch size={12} />
							<span>{t("settings.branch")}</span>
						</button>
					</div>
				)}
			</div>

			<form onSubmit={handleSubmit} className="gui-btw-composer-dock">
				<ComposerFrame
					className="gui-btw-composer-frame"
					attachments={EMPTY_ATTACHMENTS}
					onRemoveAttachment={NOOP}
					onEditSketch={NOOP}
					aboveRow={quoteRow}
					footerLeft={null}
					footerRight={footerRight}
					chatInput={true}
					snow={false}
					pet={null}
					petStage={null}
					textLength={draft.length}
				>
					<div className="gui-ta-stack">
						<textarea
							ref={taRef}
							className="gui-ta"
							rows={1}
							value={draft}
							disabled={disabled || btw.asking}
							placeholder={disabled ? "无活动会话" : btw.quote ? "针对选中内容提问…" : "输入旁路问题…"}
							onChange={event => setDraft(event.target.value)}
							onCompositionStart={() => {
								composingRef.current = true;
							}}
							onCompositionEnd={() => {
								composingRef.current = false;
							}}
							onKeyDown={handleKeyDown}
						/>
					</div>
				</ComposerFrame>
			</form>
		</div>
	);
}
