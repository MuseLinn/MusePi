/**
 * One composer entry, two states.
 *
 * The session composer and the empty state used to be two components imported
 * side by side, so every behavior one of them learned (completion menus,
 * attachment intake, draft persistence, dictation) had to be copied into the
 * other. They now sit behind ONE entry with a mode discriminant and share the
 * controllers in `composer/` (useCompletion, useAttachments, useDictation,
 * long-paste, the frame). `mode` is optional for the session state so existing
 * session call sites read unchanged; the empty state must say `mode="hero"`.
 */

import { t } from "@musepi/client-core";
import {
	hasSidebarSessionDrag,
	readSidebarSessionDragData,
	SessionTabsWorkbenchContext,
	type SidebarSessionDragPayload,
	setActiveSidebarSessionDrag,
} from "@musepi/client-core/src/lib/session-tabs";
import { COMPOSER_MODEL_SLOT } from "@musepi/client-ui-composer/client";
import {
	insertReferenceIntoAddToChat,
	noteAddToChatFocus,
	readAddToChatValue,
} from "@musepi/client-ui-composer/src/composer/add-to-chat";
import { seedSessionTitle } from "@musepi/client-ui-composer/src/composer/use-composer-marks";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { SessionComposer, type SessionComposerProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { extractReferencedSessions } from "@musepi/client-ui-composer/src/composer/session-references";
import { SharedComposerEditorHost } from "@musepi/client-ui-composer/src/composer/shared-editor-host";
import {
	type ComposerSurface,
	ComposerSurfaceContext,
	createSurfaceSend,
} from "@musepi/client-ui-composer/src/composer/surface";
import { useAttachments } from "@musepi/client-ui-composer/src/composer/use-attachments";
import {
	clearWelcomeDraft,
	hasStagedWelcomeLaunch,
	readWelcomeDraft,
	stageWelcomeLaunch,
	subscribeWelcomeDraftRestore,
	writeWelcomeDraft,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";
import { HERO_AGENT_PRESET_SLOT } from "@musepi/client-ui-conversation/client";
import {
	type ComponentProps,
	type ComponentType,
	type DragEvent as ReactDragEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { registerHostModule } from "../lib/host-modules";
import { WorkbenchEngineSwitcher } from "./composer/WorkbenchEngineSwitcher";
import { WorkbenchLocalModelCapsule } from "./composer/WorkbenchLocalModelCapsule";

type HeroComposerProps = ComponentProps<typeof HeroComposer>;
type SlotHostProps = ComponentProps<NonNullable<SessionComposerProps["slotHost"]>>;

export const COMPOSER_INSERT_SESSION_REF_EVENT = "musepi:insert-session-ref";

export type ComposerProps = (({ mode?: "session" } & SessionComposerProps) | ({ mode: "hero" } & HeroComposerProps)) & {
	/** Optional callback notified when a dragged workbench session is dropped onto the composer. */
	onSessionReferenceDrop?: (payload: SidebarSessionDragPayload) => void;
};

/**
 * Append a `@history://<sessionId>` reference token to `currentText` using the
 * shared `session-references` contract, avoiding duplicate tokens for the same
 * conversation.
 */
export function appendSessionReferenceToken(currentText: string, sessionId: string): string {
	const trimmedId = sessionId.trim();
	if (!trimmedId) return currentText;
	if (extractReferencedSessions(currentText).includes(trimmedId)) return currentText;
	const token = `@history://${trimmedId}`;
	if (!currentText) return `${token} `;
	const sep = /\s$/.test(currentText) ? "" : " ";
	return `${currentText}${sep}${token} `;
}

export function Composer(props: ComposerProps): ReactNode {
	const hero = props.mode === "hero";
	// The draft lives HERE: this entry keeps its identity across a welcome ⇄
	// session flip (ChatView mounts it once in the composer host), so the text
	// survives the skin change. `carry` is the one-shot handoff the session skin
	// may adopt when that session has no stored draft of its own — without it
	// `useDraftPersistence` restores "" and the carried text disappears.
	const [draft, setDraft] = useState(() => (hero ? readWelcomeDraft().text : ""));
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const [carry, setCarry] = useState("");
	const [carryChips, setCarryChips] = useState(false);
	const [welcomeRestoreEpoch, setWelcomeRestoreEpoch] = useState(0);
	const prevHeroRef = useRef(hero);
	const welcomeHydratedRef = useRef(false);
	const [localPendingEdit, setLocalPendingEdit] = useState<{ text: string; replace?: boolean } | null>(null);
	const [sessionDropTarget, setSessionDropTarget] = useState<{ title: string } | null>(null);
	const dropHostRef = useRef<HTMLDivElement | null>(null);
	const dropDepthRef = useRef(0);
	const workbench = useContext(SessionTabsWorkbenchContext);
	// Attachment intake lives here too: chips added on the welcome surface are
	// the same array the session skin sends, so a pre-session chip is not lost
	// on the flip. Staging stays mode-aware — the draft surface has no session
	// to upload into yet (`stageFiles: false`), the session surface does.
	const intake = useAttachments(props.rpc, { stageFiles: !hero });
	const intakeRef = useRef(intake);
	intakeRef.current = intake;
	const heroInitialDraft = hero && !prevHeroRef.current ? readWelcomeDraft().text : draft;
	useLayoutEffect(() => {
		const enteringHero = hero && (!prevHeroRef.current || !welcomeHydratedRef.current);
		prevHeroRef.current = hero;
		if (!hero) {
			welcomeHydratedRef.current = false;
			return;
		}
		if (enteringHero) {
			const snap = readWelcomeDraft();
			setDraft(snap.text);
			draftRef.current = snap.text;
			if (snap.attachments.length > 0 || intakeRef.current.attachments.length > 0) {
				intakeRef.current.setAttachments(snap.attachments);
			}
			welcomeHydratedRef.current = true;
		}
	}, [hero]);
	useEffect(() => {
		if (!hero || !welcomeHydratedRef.current) return;
		writeWelcomeDraft(draftRef.current, intake.attachments);
	}, [hero, intake.attachments]);
	useEffect(() => {
		return subscribeWelcomeDraftRestore(restored => {
			setDraft(restored.text);
			draftRef.current = restored.text;
			intakeRef.current.setAttachments(restored.attachments);
			setWelcomeRestoreEpoch(v => v + 1);
		});
	}, []);
	const onDraftChange = useCallback(
		(text: string) => {
			setDraft(text);
			draftRef.current = text;
			if (hero) {
				writeWelcomeDraft(text, intakeRef.current.attachments);
				// The welcome surface may also hold chips; they ride the same flip.
				setCarryChips(true);
				setCarry(text);
				return;
			}
			setCarryChips(false);
			setCarry(prev => (prev !== "" && text === prev ? "" : prev));
		},
		[hero],
	);
	const heroOnSubmitProp = props.mode === "hero" ? props.onSubmit : undefined;
	const handleHeroSubmit = useCallback(
		(text: string, payload?: unknown) => {
			if (!hasStagedWelcomeLaunch()) {
				stageWelcomeLaunch({ text, attachments: intakeRef.current.attachments });
			}
			clearWelcomeDraft();
			setDraft("");
			draftRef.current = "";
			setCarry("");
			setCarryChips(false);
			heroOnSubmitProp?.(text, payload as never);
		},
		[heroOnSubmitProp],
	);
	const handoff = {
		initialDraft: hero ? heroInitialDraft : draft,
		onDraftChange,
		attachmentsApi: intake,
		...(hero ? {} : { carryDraft: carry, carryChips }),
	};
	const send =
		props.mode === "hero"
			? createSurfaceSend({ variant: "hero", onSubmit: (text, payload) => handleHeroSubmit(text, payload) })
			: createSurfaceSend({
					variant: "session",
					onSend: (text, images, deliverAs, displayContext, videos, correlation) =>
						props.onSend(text, images, deliverAs, displayContext as never, videos, correlation),
				});
	const surface: ComposerSurface = {
		variant: hero ? "hero" : "session",
		intake,
		initialDraft: hero ? heroInitialDraft : draft,
		onDraftChange,
		send,
		...(hero ? {} : { carryDraft: carry, carryChips }),
	};

	const isBotSession = !hero && Boolean((props as SessionComposerProps).canMentionBots);
	const isWorkbenchSurface = !isBotSession;
	const sessionEntries = !hero ? (props as SessionComposerProps).entries : undefined;
	const hasMessages = useMemo(
		() => Boolean(sessionEntries?.some(entry => entry.type === "message")),
		[sessionEntries],
	);

	const rawSlotHost = props.slotHost;
	const pendingEngine = workbench?.pendingEngine;
	const onPendingEngineChange = workbench?.onPendingEngineChange;
	const onStartNewSessionWithEngine = workbench?.onStartNewSessionWithEngine;

	const workbenchSlotHost = useMemo<ComponentType<SlotHostProps> | undefined>(() => {
		if (!isWorkbenchSurface) return rawSlotHost;
		const Inner = rawSlotHost;
		return function WorkbenchComposerSlotHost(slotProps: SlotHostProps): ReactNode {
			const contributed = Inner ? <Inner {...slotProps} /> : (slotProps.fallback ?? slotProps.children ?? null);
			if (!slotProps.rpc) return contributed;
			// Empty/new Workbench draft state (HeroComposer): show active runtime switcher
			// right beside the workspace/preset chips so users pick Native vs ACP/Codex/Claude
			// BEFORE sending their first prompt.
			if (hero && slotProps.slot === HERO_AGENT_PRESET_SLOT) {
				return (
					<>
						{contributed}
						<WorkbenchEngineSwitcher
							rpc={slotProps.rpc}
							sessionId={null}
							engine={pendingEngine ?? "native"}
							onEngineChange={next => onPendingEngineChange?.(next.engine)}
						/>
					</>
				);
			}
			// Active Workbench session: unlocked while empty (`hasMessages === false`),
			// locked read-only once messages exist (`hasMessages === true`) with a
			// "Start new session with another runtime" action instead of mid-stream mutation.
			if (!hero && slotProps.slot === COMPOSER_MODEL_SLOT) {
				return (
					<>
						<WorkbenchEngineSwitcher
							rpc={slotProps.rpc}
							sessionId={slotProps.sessionId ?? null}
							hasMessages={hasMessages}
							onStartNewSession={onStartNewSessionWithEngine}
						/>
						<WorkbenchLocalModelCapsule
							rpc={slotProps.rpc}
							sessionId={slotProps.sessionId ?? null}
							hasMessages={hasMessages}
							onStartNewSession={onStartNewSessionWithEngine}
						/>
						{contributed}
					</>
				);
			}
			return contributed;
		};
	}, [
		isWorkbenchSurface,
		rawSlotHost,
		hero,
		pendingEngine,
		onPendingEngineChange,
		hasMessages,
		onStartNewSessionWithEngine,
	]);

	// Clear drag highlight whenever a global drag finishes or cancels.
	useEffect(() => {
		if (!sessionDropTarget) return;
		const clear = (): void => {
			dropDepthRef.current = 0;
			setSessionDropTarget(null);
		};
		window.addEventListener("dragend", clear);
		window.addEventListener("drop", clear);
		return () => {
			window.removeEventListener("dragend", clear);
			window.removeEventListener("drop", clear);
		};
	}, [sessionDropTarget]);

	const resolveReferenceDrag = useCallback(
		(e: ReactDragEvent<HTMLDivElement>): SidebarSessionDragPayload | null => {
			if (!isWorkbenchSurface) return null;
			if (!hasSidebarSessionDrag(e.dataTransfer)) return null;
			const payload = readSidebarSessionDragData(e.dataTransfer);
			if (!payload || payload.isBot || !payload.sessionId) return null;
			return payload;
		},
		[isWorkbenchSurface],
	);

	const handleSessionDragEnter = useCallback(
		(e: ReactDragEvent<HTMLDivElement>): void => {
			const payload = resolveReferenceDrag(e);
			if (!payload) return;
			dropDepthRef.current += 1;
			e.preventDefault();
			e.stopPropagation();
			setSessionDropTarget(prev => (prev?.title === payload.title ? prev : { title: payload.title }));
		},
		[resolveReferenceDrag],
	);

	const handleSessionDragOver = useCallback(
		(e: ReactDragEvent<HTMLDivElement>): void => {
			const payload = resolveReferenceDrag(e);
			if (!payload) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
			setSessionDropTarget(prev => (prev?.title === payload.title ? prev : { title: payload.title }));
		},
		[resolveReferenceDrag],
	);

	const handleSessionDragLeave = useCallback((e: ReactDragEvent<HTMLDivElement>): void => {
		if (dropDepthRef.current <= 0) return;
		const related = e.relatedTarget as Node | null;
		if (related && e.currentTarget.contains(related)) return;
		dropDepthRef.current = 0;
		setSessionDropTarget(null);
	}, []);

	const insertSessionReference = useCallback(
		(payload: SidebarSessionDragPayload): void => {
			if (!payload.sessionId) return;
			seedSessionTitle(payload.sessionId, payload.title);
			const currentDraft = readAddToChatValue(intake.setAttachments) ?? draftRef.current;
			const nextDraft = appendSessionReferenceToken(currentDraft, payload.sessionId);
			if (nextDraft !== currentDraft) {
				// Target this composer's own registration key directly so dropping on
				// an unfocused split pane never steals/inserts into the focused pane.
				const mentionBody = `history://${payload.sessionId}`;
				noteAddToChatFocus(intake.setAttachments);
				const insertedLive = insertReferenceIntoAddToChat(intake.setAttachments, mentionBody);
				if (!insertedLive) {
					setDraft(nextDraft);
					draftRef.current = nextDraft;
					if (hero) {
						setCarryChips(true);
						setCarry(nextDraft);
					} else {
						setLocalPendingEdit({ text: nextDraft, replace: true });
					}
				}
			}
			props.onSessionReferenceDrop?.(payload);
		},
		[intake.setAttachments, hero, props.onSessionReferenceDrop],
	);

	// Accept center-of-pane drops forwarded by the workbench viewport onto this pane's composer.
	useEffect(() => {
		if (!isWorkbenchSurface) return;
		const host = dropHostRef.current;
		if (!host) return;
		const onForwardedRef = (event: Event): void => {
			const payload = (event as CustomEvent<SidebarSessionDragPayload>).detail;
			if (!payload || payload.isBot || !payload.sessionId) return;
			insertSessionReference(payload);
		};
		host.addEventListener(COMPOSER_INSERT_SESSION_REF_EVENT, onForwardedRef);
		return () => host.removeEventListener(COMPOSER_INSERT_SESSION_REF_EVENT, onForwardedRef);
	}, [isWorkbenchSurface, insertSessionReference]);

	const handleSessionDrop = useCallback(
		(e: ReactDragEvent<HTMLDivElement>): void => {
			const payload = resolveReferenceDrag(e);
			dropDepthRef.current = 0;
			setSessionDropTarget(null);
			if (!payload) return;
			e.preventDefault();
			e.stopPropagation();
			setActiveSidebarSessionDrag(null);
			insertSessionReference(payload);
		},
		[resolveReferenceDrag, insertSessionReference],
	);

	const { onSessionReferenceDrop: _dropCb, ...innerProps } = props;
	const sessionProps = innerProps as SessionComposerProps;
	const externalEngine =
		hero && isWorkbenchSurface && pendingEngine && pendingEngine !== "native" ? pendingEngine : null;
	const mergedPendingEdit = !hero ? (localPendingEdit ?? sessionProps.pendingEdit) : undefined;
	const handleEditConsumed = useCallback((): void => {
		setLocalPendingEdit(null);
		if (!hero) (innerProps as SessionComposerProps).onEditConsumed?.();
	}, [hero, innerProps]);

	return (
		<ComposerSurfaceContext.Provider value={surface}>
			<div
				ref={dropHostRef}
				className="gui-composer-session-drop-host"
				data-composer-session-drop={isWorkbenchSurface ? "true" : undefined}
				data-session-drop-active={sessionDropTarget ? "true" : undefined}
				onDragEnter={handleSessionDragEnter}
				onDragOver={handleSessionDragOver}
				onDragLeave={handleSessionDragLeave}
				onDrop={handleSessionDrop}
			>
				<SharedComposerEditorHost>
					{hero ? (
						<HeroComposer
							key={`hero-${welcomeRestoreEpoch}`}
							{...(innerProps as HeroComposerProps)}
							{...handoff}
							onSubmit={handleHeroSubmit}
							externalEngine={externalEngine}
							externalModelSlot={
								externalEngine ? (
									<WorkbenchLocalModelCapsule
										rpc={props.rpc}
										sessionId={null}
										engine={externalEngine}
										onEngineChange={next => onPendingEngineChange?.(next)}
									/>
								) : undefined
							}
							slotHost={workbenchSlotHost}
						/>
					) : (
						<SessionComposer
							{...sessionProps}
							{...handoff}
							pendingEdit={mergedPendingEdit}
							onEditConsumed={handleEditConsumed}
							slotHost={workbenchSlotHost}
						/>
					)}
				</SharedComposerEditorHost>
				{sessionDropTarget ? (
					<div
						className="gui-composer-session-drop-ring"
						data-composer-session-drop-ring=""
						role="status"
						aria-live="polite"
					>
						<span className="gui-composer-session-drop-pill">
							<span className="gui-composer-session-drop-action">{t("sessions.dropToReferenceSession")}</span>
							{sessionDropTarget.title ? (
								<span className="gui-composer-session-drop-name">{sessionDropTarget.title}</span>
							) : null}
						</span>
					</div>
				) : null}
			</div>
		</ComposerSurfaceContext.Provider>
	);
}

// The compiled input-card artifact imports this module through the host table
// (EXTENSION_HOST_MODULES "composer"); register the same instance the shell
// uses so the seat and the fallback share one component module.
registerHostModule("composer", { Composer });
