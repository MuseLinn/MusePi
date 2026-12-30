import "@aora-bot/react/styles.css";
import { agentColor, agentFace, agentShape, CharacterMark, isListedShape, type ShapeId } from "@aora-bot/react";
import type { AgentSignals } from "@musepi/client-core/src/lib/agent-signals";
import { aoraStateFromSignals, type AoraSurface } from "@musepi/client-core/src/lib/aora-state";
import type { ReactNode } from "react";

export interface AoraAvatarProps {
	signals?: AgentSignals;
	seed?: string;
	size: number;
	still?: boolean;
	className?: string;
	/** Recolour the body itself (fill / accent), not a frame around it. */
	tint?: string;
	/** Concrete Aora body shape; when omitted, the seed still picks one. */
	shape?: string;
	/** Projection gate. Chat slots stay on the compact `avatar` subset; the
	 *  desktop companion and composer pet use `assistant` so drag, dictation
	 *  and the idle ladder survive. */
	surface?: AoraSurface;
}

/**
 * Aora character in a compact avatar slot. The shared signals resolve to one
 * of Aora's states for the avatar surface; the seed fixes the body so the same
 * session keeps the same character.
 */
export function AoraAvatar({
	signals,
	seed = "musepi",
	size,
	still,
	className,
	tint,
	shape,
	surface = "avatar",
}: AoraAvatarProps): ReactNode {
	const state = aoraStateFromSignals(signals ?? {}, surface);
	const agent = { id: seed };
	const body = shape && isListedShape(shape) ? (shape as ShapeId) : agentShape(agent);
	const ink = tint?.trim() ? { flat: tint.trim() } : undefined;
	return (
		<span
			className={className ? `gui-aora-avatar ${className}` : "gui-aora-avatar"}
			data-aora-state={state}
			style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: size, height: size }}
		>
			<CharacterMark
				shape={body}
				color={ink ? undefined : agentColor(agent)}
				ink={ink}
				face={agentFace(agent)}
				state={state}
				sizePx={size}
				seed={seed}
				autoPause
				paused={still}
				/* Eyes follow the pointer from 32px up; the chat avatar is 64 and
				 * the header one is 20, where a 2px pupil would read as noise. */
				followPointer={size >= 32}
				emphasis={signals?.interaction === "hover"}
				antics={false}
			/>
		</span>
	);
}
