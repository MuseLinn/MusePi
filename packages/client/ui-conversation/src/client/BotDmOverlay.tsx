import { type RpcClient, Transcript, t } from "@musepi/client-core";
import { useSideSessionStore } from "@musepi/client-core/src/lib/use-side-session-store";
import { useStore } from "@musepi/client-core/src/lib/use-store";
import type { ToolRenderHost } from "@musepi/client-core/src/tool-render/types";
import { DmCloseCapsule } from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { type ReactNode, useCallback, useEffect } from "react";

/**
 * Floating overlay for a two-bot private conversation (ds-bot ExchangeDialog /
 * rakazo PeerMessagesOverlay parity).
 *
 * Mounted over the active chat column so the underlying conversation keeps its
 * scroll position, composer draft, and live stream intact. The shared top
 * `.gui-agent-island-body` floats above this overlay (`z-index`) and springs
 * directly from the current bot's avatar island into the two-bot `BotDmCapsule`.
 */
export function BotDmOverlay({
	sessionId,
	activeSessionId,
	rpc,
	messageLayout,
	messageWidth,
	host,
	roomAvatar,
	roomSpeakerTint,
	onClose,
	onOpenBot,
	onQuote,
}: {
	sessionId: string;
	activeSessionId: string | null;
	rpc: RpcClient | null;
	messageLayout: "bubble" | "flat";
	messageWidth: number;
	host: ToolRenderHost;
	roomAvatar?(botId: string): ReactNode;
	roomSpeakerTint?(botId: string, name: string): string | undefined;
	onClose(): void;
	onOpenBot?(botId: string): void;
	onQuote?(text: string, messageId?: string): void;
}): ReactNode {
	const { store, loading, error, retry } = useSideSessionStore(sessionId, rpc, activeSessionId);
	const subscribe = useCallback((cb: () => void) => (store ? store.subscribe(cb) : () => {}), [store]);
	const getSnap = useCallback(() => store?.getSnapshot() ?? null, [store]);
	const snap = useStore(subscribe, getSnap);

	// Close on Escape while the overlay is open (unless an inner control handled it).
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [onClose]);

	return (
		<div
			className="gui-dm-overlay"
			role="dialog"
			aria-modal="false"
			aria-label={t("agents.directMessage")}
			data-bot-dm-overlay=""
		>
			<div className="gui-transcript gui-dm-overlay-scroll">
				{loading && !snap ? (
					<div className="gui-dm-overlay-state">{t("general.sideSessionLoading")}</div>
				) : error && !snap ? (
					<div className="gui-dm-overlay-state">
						<span>{error}</span>
						<button type="button" className="gui-btn-ghost" onClick={retry}>
							{t("general.retry")}
						</button>
					</div>
				) : snap ? (
					<Transcript
						entries={snap.entries}
						stream={null}
						streamDone={true}
						activeTools={snap.activeTools}
						working={snap.working}
						roundDurations={snap.roundDurations}
						sessionKey={sessionId}
						lane="bot"
						botChat
						directRoom
						messageLayout={messageLayout}
						messageWidth={messageWidth}
						host={host}
						roomAvatar={roomAvatar}
						roomSpeakerTint={roomSpeakerTint}
						onOpenBot={onOpenBot}
						onQuote={onQuote}
					/>
				) : null}
				<div className="gui-chat-tail-spacer flex-shrink-0" style={{ height: "64px" }} aria-hidden="true" />
			</div>
			<DmCloseCapsule onClose={onClose} />
			<div aria-hidden="true" className="gui-chat-fade gui-chat-fade--top">
				<span className="gui-chat-fade-layer" />
			</div>
			<div aria-hidden="true" className="gui-chat-fade gui-chat-fade--end">
				<span className="gui-chat-fade-layer" />
			</div>
		</div>
	);
}
