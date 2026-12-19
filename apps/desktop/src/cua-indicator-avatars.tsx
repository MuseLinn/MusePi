/**
 * Offscreen real-avatar renderer for the OS computer-use identity capsule
 * (#W559).
 *
 * The capsule is a sandboxed data-URL BrowserWindow without the React bundle.
 * This hidden component renders the same `AgentAvatar` the app uses for every
 * holder (orb / hex / spark / Aora / pet vector / spritesheet / punk / photo),
 * rasterizes it to a transparent PNG data URL and hands that to App, which
 * pushes it with the holder snapshot. Main validates the data URL and inserts
 * it as an escaped `<img>`; nothing here sends HTML.
 */
import { rasterizeElementToPngDataUrl } from "@musepi/client-core/src/lib/rasterize";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { avatarPresetId } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { memo, type ReactNode, useEffect, useRef } from "react";
import {
	CUA_AVATAR_CAPTURE_PIXEL_RATIO,
	CUA_AVATAR_CAPTURE_SIZE,
	CUA_AVATAR_MAX_DATA_URL,
	type CuaAvatarCapture,
	type CuaHolderEntry,
	resolveCuaAvatar,
} from "./lib/cua-avatar";

export type { CuaAvatarCapture, CuaHolderEntry } from "./lib/cua-avatar";

function waitForAvatarPaint(): Promise<void> {
	return new Promise(resolve => {
		let settled = false;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timeout);
			resolve();
		};
		// Timers survive hidden/occluded windows where rAF can be paused.
		const timeout = window.setTimeout(finish, 120);
		if (typeof requestAnimationFrame === "function") {
			requestAnimationFrame(() => requestAnimationFrame(finish));
		}
	});
}

export const CuaIndicatorAvatarCapture = memo(function CuaIndicatorAvatarCapture({
	holders,
	photoSources,
	onCaptured,
}: {
	holders: readonly CuaHolderEntry[];
	photoSources: Readonly<Record<string, string>>;
	onCaptured: (capture: CuaAvatarCapture) => void;
}): ReactNode {
	const nodes = useRef(new Map<string, HTMLDivElement>());
	const attempted = useRef(new Map<string, string>());
	const onCapturedRef = useRef(onCaptured);
	onCapturedRef.current = onCaptured;

	const defaultPreset = avatarPresetId();
	const specs = holders.map(entry => ({
		entry,
		avatar: resolveCuaAvatar(entry, {
			photoSrc: photoSources[entry.botId],
			defaultPreset,
		}),
	}));
	// Only avatar-relevant facts: a 1–2s holder poll with the same state and
	// face does not re-rasterize, while a state change or new photo does.
	const captureKey = specs.map(({ entry, avatar }) => `${entry.botId}\0${avatar.signature}`).join("\n");

	useEffect(() => {
		let cancelled = false;
		const pending = specs.filter(
			({ entry, avatar }) =>
				avatar.capturable && entry.botId !== "" && attempted.current.get(entry.botId) !== avatar.signature,
		);
		if (pending.length === 0) return;
		const run = async (): Promise<void> => {
			await waitForAvatarPaint();
			for (const { entry, avatar } of pending) {
				if (cancelled) return;
				const node = nodes.current.get(entry.botId);
				if (!node) continue;
				try {
					const dataUrl = await rasterizeElementToPngDataUrl(node, {
						pixelRatio: CUA_AVATAR_CAPTURE_PIXEL_RATIO,
						backgroundColor: null,
					});
					if (dataUrl.length > CUA_AVATAR_MAX_DATA_URL) {
						throw new Error("avatar snapshot exceeds the indicator data URL budget");
					}
					if (cancelled) return;
					attempted.current.set(entry.botId, avatar.signature);
					onCapturedRef.current({
						botId: entry.botId,
						signature: avatar.signature,
						dataUrl,
						state: avatar.state,
						preset: avatar.preset,
					});
				} catch {
					if (cancelled) return;
					// One failed raster is a single fallback attempt for this
					// state; keep the monogram and retry only when state changes.
					attempted.current.set(entry.botId, avatar.signature);
				}
			}
		};
		void run();
		return () => {
			cancelled = true;
		};
		// `captureKey` is the avatar-relevant projection of `specs`.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [captureKey]);

	return (
		<div
			aria-hidden="true"
			className="cua-indicator-avatar-capture"
			style={{
				position: "fixed",
				left: -10000,
				top: 0,
				width: 0,
				height: 0,
				overflow: "visible",
				pointerEvents: "none",
				zIndex: -1,
			}}
		>
			{specs.map(({ entry, avatar }) => (
				<div
					key={entry.botId}
					data-cua-avatar-capture={entry.botId}
					ref={node => {
						if (node) nodes.current.set(entry.botId, node);
						else nodes.current.delete(entry.botId);
					}}
					style={{
						width: CUA_AVATAR_CAPTURE_SIZE,
						height: CUA_AVATAR_CAPTURE_SIZE,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						background: "transparent",
					}}
				>
					<AgentAvatar
						state={avatar.state}
						signals={avatar.signals}
						pinnedMood={avatar.pinnedMood}
						preset={avatar.preset}
						seed={avatar.seed}
						size={CUA_AVATAR_CAPTURE_SIZE}
						tint={avatar.tint}
						style={avatar.style}
						ink={avatar.faceColor}
						material={avatar.material}
						photoSrc={avatar.photoSrc}
					/>
				</div>
			))}
		</div>
	);
});
