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

import { COMPOSER_MODEL_SLOT } from "@musepi/client-ui-composer/client";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { SessionComposer, type SessionComposerProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import {
	type ComposerSurface,
	ComposerSurfaceContext,
	createSurfaceSend,
} from "@musepi/client-ui-composer/src/composer/surface";
import { useAttachments } from "@musepi/client-ui-composer/src/composer/use-attachments";
import { type ComponentProps, type ComponentType, type ReactNode, useCallback, useMemo, useState } from "react";
import { registerHostModule } from "../lib/host-modules";
import { WorkbenchEngineSwitcher } from "./composer/WorkbenchEngineSwitcher";

type HeroComposerProps = ComponentProps<typeof HeroComposer>;
type SlotHostProps = ComponentProps<NonNullable<SessionComposerProps["slotHost"]>>;

export type ComposerProps = ({ mode?: "session" } & SessionComposerProps) | ({ mode: "hero" } & HeroComposerProps);

export function Composer(props: ComposerProps): ReactNode {
	// The draft lives HERE: this entry keeps its identity across a welcome ⇄
	// session flip (ChatView mounts it once in the composer host), so the text
	// survives the skin change. `carry` is the one-shot handoff the session skin
	// may adopt when that session has no stored draft of its own — without it
	// `useDraftPersistence` restores "" and the carried text disappears.
	const [draft, setDraft] = useState("");
	const [carry, setCarry] = useState("");
	const [carryChips, setCarryChips] = useState(false);
	const hero = props.mode === "hero";
	const onDraftChange = useCallback(
		(text: string) => {
			setDraft(text);
			if (hero) {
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
	// Attachment intake lives here too: chips added on the welcome surface are
	// the same array the session skin sends, so a pre-session chip is not lost
	// on the flip. Staging stays mode-aware — the draft surface has no session
	// to upload into yet (`stageFiles: false`), the session surface does.
	const intake = useAttachments(props.rpc, { stageFiles: !hero });
	const handoff = {
		initialDraft: draft,
		onDraftChange,
		attachmentsApi: intake,
		...(hero ? {} : { carryDraft: carry, carryChips }),
	};
	const send =
		props.mode === "hero"
			? createSurfaceSend({ variant: "hero", onSubmit: (text, payload) => props.onSubmit(text, payload as never) })
			: createSurfaceSend({
					variant: "session",
					onSend: (text, images, deliverAs, displayContext, videos, correlation) =>
						props.onSend(text, images, deliverAs, displayContext as never, videos, correlation),
				});
	const surface: ComposerSurface = {
		variant: hero ? "hero" : "session",
		intake,
		initialDraft: draft,
		onDraftChange,
		send,
		...(hero ? {} : { carryDraft: carry, carryChips }),
	};
	// Workbench sessions (not Bot/Room lanes) mount the runtime switcher right
	// beside the composer model slot so users can toggle Native <-> ACP/Codex/Claude.
	const isWorkbenchSession = !hero && !(props as SessionComposerProps).canMentionBots;
	const rawSlotHost = props.slotHost;
	const workbenchSlotHost = useMemo<ComponentType<SlotHostProps> | undefined>(() => {
		if (!isWorkbenchSession) return rawSlotHost;
		const Inner = rawSlotHost;
		return function WorkbenchComposerSlotHost(slotProps: SlotHostProps): ReactNode {
			const contributed = Inner ? <Inner {...slotProps} /> : (slotProps.fallback ?? slotProps.children ?? null);
			if (slotProps.slot !== COMPOSER_MODEL_SLOT || !slotProps.rpc) return contributed;
			return (
				<>
					<WorkbenchEngineSwitcher rpc={slotProps.rpc} sessionId={slotProps.sessionId ?? null} />
					{contributed}
				</>
			);
		};
	}, [isWorkbenchSession, rawSlotHost]);

	return (
		<ComposerSurfaceContext.Provider value={surface}>
			{hero ? (
				<HeroComposer {...props} {...handoff} />
			) : (
				<SessionComposer {...props} {...handoff} slotHost={workbenchSlotHost} />
			)}
		</ComposerSurfaceContext.Provider>
	);
}

// The compiled input-card artifact imports this module through the host table
// (EXTENSION_HOST_MODULES "composer"); register the same instance the shell
// uses so the seat and the fallback share one component module.
registerHostModule("composer", { Composer });
