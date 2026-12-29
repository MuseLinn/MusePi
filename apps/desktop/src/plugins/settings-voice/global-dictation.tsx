/**
 * Settings → 语音 → 全局听写: the desktop-only system dictation switch and its
 * global accelerator. The two schema keys stay the source of truth
 * (`dictation.globalEnabled`, `dictation.globalShortcut`); this block exists
 * because the row needs a key-capture control, which the generic schema UI
 * cannot express.
 *
 * The main process polls these keys every ten seconds and (re)registers the
 * shortcut, so a change here takes effect without restarting the app.
 */

import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { DotLevelMeter } from "@musepi/client-ui-composer/src/composer/DotLevelMeter";
import { VoiceOrb, type VoiceOrbPhase } from "@musepi/client-ui-composer/src/composer/VoiceOrb";
import { Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

const DEFAULT_SHORTCUT = "CommandOrControl+Alt+Space";

const SHORTCUT_KEYS = new Set([
	"Space",
	"Enter",
	"Tab",
	"Backspace",
	"Delete",
	"Insert",
	"Home",
	"End",
	"PageUp",
	"PageDown",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
]);

const MODIFIER_ORDER: Record<string, number> = {
	CommandOrControl: 0,
	LeftControl: 0,
	RightControl: 0,
	Alt: 1,
	LeftAlt: 1,
	RightAlt: 1,
	Shift: 2,
	LeftShift: 2,
	RightShift: 2,
	Super: 3,
	LeftSuper: 3,
	RightSuper: 3,
};

export function normalizeDictationAccelerator(raw: string): string {
	// Older builds stored Spacebar as a literal trailing space ("CommandOrControl+Alt+ ").
	const repaired = /\+ +$/.test(raw) ? raw.replace(/ +$/, "Space") : raw;
	const parts = repaired
		.split("+")
		.map(part => part.trim())
		.filter(Boolean);
	return parts.length > 0 ? parts.join("+") : DEFAULT_SHORTCUT;
}

function modifierTokenFromEvent(event: Pick<KeyboardEvent, "key" | "code" | "location">): string | null {
	switch (event.code) {
		case "AltLeft":
			return "LeftAlt";
		case "AltRight":
			return "RightAlt";
		case "ControlLeft":
			return "LeftControl";
		case "ControlRight":
			return "RightControl";
		case "ShiftLeft":
			return "LeftShift";
		case "ShiftRight":
			return "RightShift";
		case "MetaLeft":
			return "LeftSuper";
		case "MetaRight":
			return "RightSuper";
	}
	const loc = event.location;
	switch (event.key) {
		case "Alt":
			return loc === 1 ? "LeftAlt" : loc === 2 ? "RightAlt" : "Alt";
		case "Control":
			return loc === 1 ? "LeftControl" : loc === 2 ? "RightControl" : "CommandOrControl";
		case "Shift":
			return loc === 1 ? "LeftShift" : loc === 2 ? "RightShift" : "Shift";
		case "Meta":
			return loc === 1 ? "LeftSuper" : loc === 2 ? "RightSuper" : "Super";
		default:
			return null;
	}
}

function acceleratorMainKey(event: Pick<KeyboardEvent, "key" | "code">): string | null {
	if (event.key === "Escape" || event.code === "Escape") return null;
	if (event.key === " " || event.code === "Space") return "Space";
	if (event.code) {
		if (/^F([1-9]|1\d|2[0-4])$/.test(event.code)) return event.code;
		const letter = /^Key([A-Z])$/.exec(event.code);
		if (letter) return letter[1]!;
		const digit = /^Digit([0-9])$/.exec(event.code);
		if (digit) return digit[1]!;
		if (SHORTCUT_KEYS.has(event.code)) return event.code;
	}
	if (/^F([1-9]|1\d|2[0-4])$/.test(event.key)) return event.key;
	if (SHORTCUT_KEYS.has(event.key)) return event.key;
	if (event.key.length === 1 && event.key.trim().length === 1) return event.key.toUpperCase();
	return null;
}

function insertModifierToken(list: string[], token: string): string[] {
	const order = MODIFIER_ORDER[token] ?? 99;
	const withoutSameKind = list.filter(existing => (MODIFIER_ORDER[existing] ?? -1) !== order);
	return [...withoutSameKind, token].sort((a, b) => (MODIFIER_ORDER[a] ?? 99) - (MODIFIER_ORDER[b] ?? 99));
}

export function GlobalDictationSettings({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [enabled, setEnabled] = useState(false);
	const [shortcut, setShortcut] = useState(DEFAULT_SHORTCUT);
	const [trigger, setTrigger] = useState<"toggle" | "hold" | "doubleTap" | "holdOrDoubleTap">("toggle");
	const [capturing, setCapturing] = useState(false);
	const [heldPreview, setHeldPreview] = useState<string[]>([]);
	const capturingRef = useRef(false);
	const pendingModifiersRef = useRef<string[]>([]);
	const sawMainKeyRef = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const [registered, setRegistered] = useState<boolean | null>(null);

	const clearPendingCapture = useCallback((): void => {
		pendingModifiersRef.current = [];
		sawMainKeyRef.current = false;
		setHeldPreview([]);
	}, []);

	const enterCaptureMode = useCallback((): void => {
		if (capturingRef.current) return;
		clearPendingCapture();
		capturingRef.current = true;
		setCapturing(true);
		void window.electronAPI?.dictationSetCapturing?.(true)?.catch(() => {});
	}, [clearPendingCapture]);

	const exitCaptureMode = useCallback(async (): Promise<void> => {
		clearPendingCapture();
		if (!capturingRef.current) return;
		capturingRef.current = false;
		setCapturing(false);
		await window.electronAPI?.dictationSetCapturing?.(false)?.catch(() => {});
	}, [clearPendingCapture]);

	useEffect(
		() => () => {
			if (capturingRef.current) {
				capturingRef.current = false;
				void window.electronAPI?.dictationSetCapturing?.(false)?.catch(() => {});
			}
		},
		[],
	);

	const refreshStatus = useCallback((): void => {
		void window.electronAPI
			?.dictationStatus?.()
			.then(status => setRegistered(status?.registered ?? null))
			.catch(() => {});
	}, []);

	const load = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: ["dictation.globalEnabled", "dictation.globalShortcut", "dictation.globalTrigger"],
			})
			.then(values => {
				setEnabled(values?.["dictation.globalEnabled"] === true);
				const saved = values?.["dictation.globalShortcut"];
				if (typeof saved === "string") {
					const normalized = normalizeDictationAccelerator(saved);
					setShortcut(normalized);
					if (normalized !== saved) {
						void rpc
							.request("settings.set", { key: "dictation.globalShortcut", value: normalized })
							.then(() => window.electronAPI?.dictationSync?.())
							.then(() => refreshStatus())
							.catch(() => {});
					}
				}
				const savedTrigger = values?.["dictation.globalTrigger"];
				setTrigger(
					savedTrigger === "hold" || savedTrigger === "doubleTap" || savedTrigger === "holdOrDoubleTap"
						? savedTrigger
						: "toggle",
				);
			})
			.catch(() => {});
	}, [rpc, refreshStatus]);

	useEffect(() => {
		load();
	}, [load]);

	useEffect(() => {
		if (!enabled) {
			setRegistered(null);
			return;
		}
		let alive = true;
		const read = (): void => {
			void (
				window as unknown as { electronAPI?: { dictationStatus?: () => Promise<{ registered: boolean | null }> } }
			).electronAPI
				?.dictationStatus?.()
				.then(status => {
					if (alive) setRegistered(status?.registered ?? null);
				})
				.catch(() => {});
		};
		read();
		const timer = window.setInterval(() => {
			if (!document.hidden) read();
		}, 2000);
		return () => {
			alive = false;
			window.clearInterval(timer);
		};
	}, [enabled, shortcut]);

	const commit = useCallback(
		async (key: string, value: unknown): Promise<void> => {
			if (!rpc) return;
			setError(null);
			try {
				await rpc.request("settings.set", { key, value });
				await window.electronAPI?.dictationSync?.()?.catch(() => {});
				refreshStatus();
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			}
		},
		[rpc, refreshStatus],
	);

	const saveShortcut = useCallback(
		async (next: string): Promise<void> => {
			if (!rpc) return;
			setShortcut(next);
			setError(null);
			try {
				await rpc.request("settings.set", { key: "dictation.globalShortcut", value: next });
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				// Release capture mode BEFORE dictationSync so main registers the new
				// chord instead of returning early while capturingShortcut is true.
				await exitCaptureMode();
				await window.electronAPI?.dictationSync?.()?.catch(() => {});
				refreshStatus();
			}
		},
		[rpc, exitCaptureMode, refreshStatus],
	);

	const toggle = (): void => {
		const next = !enabled;
		setEnabled(next);
		void commit("dictation.globalEnabled", next);
	};

	const onShortcutKey = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
		event.preventDefault();
		event.stopPropagation();
		if (!capturingRef.current) return;
		if (event.key === "Escape" || event.code === "Escape") {
			void exitCaptureMode();
			return;
		}
		const modifierToken = modifierTokenFromEvent(event);
		if (modifierToken) {
			if (!sawMainKeyRef.current) {
				const nextPending = insertModifierToken(pendingModifiersRef.current, modifierToken);
				pendingModifiersRef.current = nextPending;
				setHeldPreview(nextPending);
			}
			return;
		}
		const key = acceleratorMainKey(event);
		if (!key) return;
		const modifiers: string[] = [];
		if (event.ctrlKey || event.metaKey) modifiers.push("CommandOrControl");
		if (event.altKey) modifiers.push("Alt");
		if (event.shiftKey) modifiers.push("Shift");
		// A bare letter would take that key from every application; a bare
		// F-key is the one safe modifier-less accelerator (Hex parity).
		if (modifiers.length === 0 && !/^F([1-9]|1\d|2[0-4])$/.test(key)) return;
		sawMainKeyRef.current = true;
		clearPendingCapture();
		const next = [...modifiers, key].join("+");
		void saveShortcut(next);
	};

	const onShortcutKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
		event.preventDefault();
		event.stopPropagation();
		if (!capturingRef.current || sawMainKeyRef.current || pendingModifiersRef.current.length === 0) return;
		if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
		const pending = pendingModifiersRef.current;
		clearPendingCapture();
		// Reject bare Shift to avoid colliding with ordinary typing / IME toggle.
		if (pending.length === 1 && /^(Left|Right)?Shift$/.test(pending[0]!)) return;
		void saveShortcut(pending.join("+"));
	};

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("settings.globalDictationTitle")}</div>
						<div className="gui-settings-row-desc">{t("settings.globalDictationHint")}</div>
					</div>
					{!enabled && (
						<span className="gui-dictation-shortcut-preview" aria-hidden="true">
							<ShortcutKeycaps accelerator={shortcut} />
						</span>
					)}
					<Switch checked={enabled} onChange={() => toggle()} ariaLabel={t("settings.globalDictationEnable")} />
				</div>
				<Reveal open={enabled} className="gui-dictation-reveal">
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.globalDictationShortcutLabel")}</div>
							<div className="gui-settings-row-desc">{t("settings.globalDictationShortcutNote")}</div>
						</div>
						<button
							type="button"
							className={`gui-dictation-shortcut${capturing ? " gui-dictation-shortcut--capturing" : ""}`}
							onClick={enterCaptureMode}
							onBlur={() => void exitCaptureMode()}
							onKeyDown={onShortcutKey}
							onKeyUp={onShortcutKeyUp}
							aria-label={t("settings.globalDictationShortcutLabel")}
						>
							{capturing ? (
								heldPreview.length > 0 ? (
									<ShortcutKeycaps accelerator={heldPreview.join("+")} />
								) : (
									t("settings.globalDictationPressKeys")
								)
							) : (
								<ShortcutKeycaps accelerator={shortcut} />
							)}
						</button>
					</div>
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("Trigger mode" as never)}</div>
							<div className="gui-settings-row-desc">
								{trigger === "hold"
									? t("Hold the shortcut while speaking; release to transcribe and paste." as never)
									: trigger === "doubleTap"
										? t("Double-tap the shortcut to start hands-free, tap again to finish." as never)
										: trigger === "holdOrDoubleTap"
											? t("Hold to talk, or double-tap to talk hands-free; tap again to finish." as never)
											: t("Press the shortcut once to start, press it again to finish." as never)}
							</div>
						</div>
						<Segmented
							ariaLabel={t("Trigger mode" as never)}
							className="gui-seg--compact shrink-0"
							value={trigger}
							options={[
								{ value: "toggle", label: t("Tap" as never) },
								{ value: "hold", label: t("Hold" as never) },
								{ value: "doubleTap", label: t("Double-tap" as never) },
								{ value: "holdOrDoubleTap", label: t("Hold or double-tap" as never) },
							]}
							onChange={next => {
								const platform = window.electronAPI?.platform;
								if (
									next !== "toggle" &&
									platform !== "win32" &&
									platform !== "darwin" &&
									platform !== "linux"
								) {
									setError(t("Hold and double-tap triggers need Windows, macOS, or Linux (X11)." as never));
									return;
								}
								setError(null);
								setTrigger(next);
								commit("dictation.globalTrigger", next);
							}}
						/>
					</div>
					{window.electronAPI?.platform !== "win32" &&
						window.electronAPI?.platform !== "darwin" &&
						window.electronAPI?.platform !== "linux" && (
							<div className="gui-settings-row-desc">
								{t("Hold and double-tap triggers need Windows, macOS, or Linux (X11)." as never)}
							</div>
						)}
					{enabled && registered === false && (
						<div className="gui-settings-row-desc gui-settings-row-desc--warn">
							{t("settings.globalDictationShortcutUnavailable")}
							{trigger !== "toggle" && window.electronAPI?.platform === "darwin" && (
								<>
									{" "}
									{t(
										"macOS needs Input Monitoring permission for hold triggers (System Settings → Privacy & Security)." as never,
									)}
								</>
							)}
							{trigger !== "toggle" && window.electronAPI?.platform === "linux" && (
								<>
									{" "}
									{t("Hold triggers need an X11 session; on Wayland the shortcut falls back to tap." as never)}
								</>
							)}
						</div>
					)}
					{error && (
						<div className="gui-settings-row-desc gui-settings-row-desc--warn" role="alert">
							{error}
						</div>
					)}
					<GlobalDictationPreview />
				</Reveal>
			</div>
		</div>
	);
}

type PreviewStage = "recording" | "transcribing" | "done" | "error";

function GlobalDictationPreview(): ReactNode {
	const [stage, setStage] = useState<PreviewStage>("recording");
	const orbPhase: VoiceOrbPhase =
		stage === "recording"
			? "recording"
			: stage === "transcribing"
				? "transcribing"
				: stage === "done"
					? "done"
					: "error";
	const title =
		stage === "recording"
			? `${t("settings.globalDictationListening")} 3s`
			: stage === "transcribing"
				? t("settings.globalDictationTranscribing")
				: stage === "done"
					? t("settings.globalDictationDone")
					: t("settings.globalDictationPasteFailed");
	const subtitle =
		stage === "recording"
			? t("Summarize this meeting into three action items…" as never)
			: stage === "transcribing"
				? t("Summarize this meeting into three action items…" as never)
				: stage === "done"
					? t("sensevoice · 180 ms · cleaned" as never)
					: t("Copied to clipboard. Press Ctrl+V to paste manually." as never);
	const actionLabel =
		stage === "recording"
			? t("settings.globalDictationCancel")
			: stage === "error"
				? t("settings.globalDictationCopy")
				: t("settings.globalDictationClose");
	return (
		<div className="gui-global-hud-preview-wrap">
			<div className="gui-global-hud-preview-head">
				<span className="gui-settings-row-desc">{t("Global dictation capsule preview" as never)}</span>
				<Segmented
					ariaLabel={t("Global dictation capsule preview state" as never)}
					className="gui-seg--compact shrink-0"
					value={stage}
					options={[
						{ value: "recording", label: t("Preview listening" as never) },
						{ value: "transcribing", label: t("Preview transcribing" as never) },
						{ value: "done", label: t("Preview done" as never) },
						{ value: "error", label: t("Preview error" as never) },
					]}
					onChange={next => setStage(next as PreviewStage)}
				/>
			</div>
			<div className="gui-global-hud-preview-stage">
				<div
					className={`gui-voice-strip gui-global-hud-preview-pill${stage === "transcribing" ? " gui-voice-strip--transcribing" : stage === "done" ? " gui-voice-strip--done" : stage === "error" ? " gui-global-hud-preview-pill--error" : " gui-voice-strip--has-text"}`}
					data-phase={stage}
				>
					<VoiceOrb
						phase={orbPhase}
						level={stage === "recording" ? 0.55 : 0}
						size={40}
						className="gui-voice-strip-orb"
					/>
					<div className="gui-voice-strip-body">
						<div className="gui-voice-strip-head">
							<span className="gui-voice-strip-label">{title}</span>
							{stage === "recording" && <DotLevelMeter level={0.55} small />}
						</div>
						<div className="gui-voice-strip-text">{subtitle}</div>
					</div>
					<span className="gui-global-hud-preview-action">{actionLabel}</span>
				</div>
			</div>
		</div>
	);
}

/** Accelerator rendered as keycap chips (Hex's key-tray read): one cap
 *  per chord part, platform glyphs for modifiers, caps for the key. */
function ShortcutKeycaps({ accelerator }: { accelerator: string }): ReactNode {
	const mac = navigator.platform.toLowerCase().includes("mac");
	const left = t("settings.globalDictationKeyLeft");
	const right = t("settings.globalDictationKeyRight");
	const ctrl = mac ? "⌘" : "Ctrl";
	const alt = mac ? "⌥" : "Alt";
	const shift = mac ? "⇧" : "Shift";
	const meta = mac ? "⌘" : "Win";
	const label = (part: string): string => {
		switch (part) {
			case "CommandOrControl":
			case "Command":
			case "Control":
				return ctrl;
			case "LeftControl":
				return `${left} ${mac ? "⌃" : "Ctrl"}`;
			case "RightControl":
				return `${right} ${mac ? "⌃" : "Ctrl"}`;
			case "Alt":
				return alt;
			case "LeftAlt":
				return `${left} ${alt}`;
			case "RightAlt":
				return `${right} ${alt}`;
			case "Shift":
				return shift;
			case "LeftShift":
				return `${left} ${shift}`;
			case "RightShift":
				return `${right} ${shift}`;
			case "Super":
			case "Meta":
			case "Win":
				return meta;
			case "LeftSuper":
				return `${left} ${meta}`;
			case "RightSuper":
				return `${right} ${meta}`;
			case "Space":
				return "Space";
			default:
				return part.length === 1 ? part.toUpperCase() : part;
		}
	};
	const parts = accelerator
		.split("+")
		.map(part => part.trim())
		.filter(Boolean);
	return (
		<>
			{parts.map((part, index) => (
				<span key={`${part}-${index}`} className="gui-dictation-keycap">
					{label(part)}
				</span>
			))}
		</>
	);
}
