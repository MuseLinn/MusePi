/**
 * Point and Chat full-screen overlay entry (point.html).
 *
 * Triggered by single-clicking the desktop pet or pressing Alt+Space globally.
 * Lets the user hover & pick OS windows, drag-select arbitrary regions (Ctrl/Cmd
 * for multi-select), switch target Bots live (avatar click / Tab / @mention),
 * and send the composed message + cropped screenshots straight into that Bot's
 * conversation (or a new workbench session when no Bot is selected).
 */
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import type { CompanionBotIdentity } from "@musepi/client-core/src/lib/companion";
import { setLocale, t } from "@musepi/client-locale";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { ArrowUp, AudioLines, GripVertical, Sparkles, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import {
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	StrictMode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createRoot } from "react-dom/client";
import { applyOverlayTheme } from "./lib/overlay-theme";

import "@musepi/client-core/src/styles/tokens.css";
import "./styles/gui-overlay-lite.css";
import "./styles/gui-pet.css";
import "./styles/point-window.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";

interface PointRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PointWindowItem {
	id: string;
	title: string;
	className?: string;
	pid?: number;
	rect: PointRect;
}

interface PointOpenPayload {
	source?: string;
	displayBounds: PointRect;
	workAreaLocal: PointRect;
	cursorLocal: { x: number; y: number };
	windows: PointWindowItem[];
	hasSnapshot: boolean;
	bots?: CompanionBotIdentity[];
	activeBotId?: string | null;
	theme?: "light" | "dark";
	accent?: string | null;
	locale?: string;
}

interface PointStateUpdate {
	bots?: CompanionBotIdentity[];
	activeBotId?: string | null;
	theme?: "light" | "dark";
	accent?: string | null;
	locale?: string;
}

interface PointSelectionChip {
	id: string;
	kind: "window" | "region";
	title: string;
	rect: PointRect;
	width: number;
	height: number;
	mimeType: string;
	dataUrl: string;
}

interface PointBridge {
	closePointAndChat?(): Promise<unknown>;
	cropPointSelection?(req: {
		rect: PointRect;
		kind: "window" | "region";
		title?: string;
		className?: string;
	}): Promise<{
		ok: boolean;
		id?: string;
		kind?: "window" | "region";
		title?: string;
		rect?: PointRect;
		width?: number;
		height?: number;
		mimeType?: string;
		dataUrl?: string;
		error?: string;
	}>;
	sendPointAndChat?(payload: {
		botId: string | null;
		text: string;
		images: Array<{ type: "image"; data: string; mimeType: string }>;
		targets: Array<{ kind: "window" | "region"; title: string; width: number; height: number }>;
		openInApp?: boolean;
	}): Promise<unknown>;
	petQuickCommand?(type: "new-chat" | "dictate" | "open-app" | "hide-pet"): Promise<unknown>;
	onPointOpen?(cb: (payload: PointOpenPayload) => void): () => void;
	onPointReset?(cb: () => void): () => void;
	onPointStateUpdate?(cb: (payload: PointStateUpdate) => void): () => void;
}

const MAX_CHIPS = 4;
const DRAG_REGION_MIN_PX = 6;
const PILL_WIDTH_PX = 560;
const PILL_EST_HEIGHT_PX = 148;

function hitTestWindow(windows: readonly PointWindowItem[], x: number, y: number): PointWindowItem | null {
	for (const win of windows) {
		const r = win.rect;
		if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return win;
	}
	return null;
}

function clampPill(pos: { x: number; y: number }, workArea: PointRect): { x: number; y: number } {
	const margin = 16;
	const width = Math.min(PILL_WIDTH_PX, Math.max(260, workArea.width - margin * 2));
	const maxX = Math.max(workArea.x + margin, workArea.x + workArea.width - width - margin);
	const maxY = Math.max(workArea.y + margin, workArea.y + workArea.height - PILL_EST_HEIGHT_PX - margin);
	return {
		x: Math.round(Math.min(Math.max(pos.x, workArea.x + margin), maxX)),
		y: Math.round(Math.min(Math.max(pos.y, workArea.y + margin), maxY)),
	};
}

const DARK_ACCENT_INK = "oklch(0.18 0.02 70)";
const LIGHT_ACCENT_INK = "oklch(0.985 0.005 85)";
const DARK_INK_LUMINANCE = 0.016;

function srgbChannelToLinear(value: number): number {
	const c = value / 255;
	return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function contrastInkForColor(color?: string): string {
	const raw = color?.trim();
	if (!raw) return DARK_ACCENT_INK;
	if (raw.startsWith("#")) {
		const hex = raw.slice(1);
		let r: number;
		let g: number;
		let b: number;
		if (hex.length === 3) {
			r = Number.parseInt(hex[0]! + hex[0]!, 16);
			g = Number.parseInt(hex[1]! + hex[1]!, 16);
			b = Number.parseInt(hex[2]! + hex[2]!, 16);
		} else if (hex.length === 6) {
			r = Number.parseInt(hex.slice(0, 2), 16);
			g = Number.parseInt(hex.slice(2, 4), 16);
			b = Number.parseInt(hex.slice(4, 6), 16);
		} else {
			return DARK_ACCENT_INK;
		}
		if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return DARK_ACCENT_INK;
		const luminance =
			0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
		const contrastWhite = (1 + 0.05) / (luminance + 0.05);
		const contrastDark = (luminance + 0.05) / (DARK_INK_LUMINANCE + 0.05);
		return contrastWhite >= contrastDark ? LIGHT_ACCENT_INK : DARK_ACCENT_INK;
	}
	const oklchMatch = /^oklch\(\s*([\d.]+)(%?)/i.exec(raw);
	if (oklchMatch) {
		const value = Number.parseFloat(oklchMatch[1]!);
		if (!Number.isNaN(value)) {
			const lightness = oklchMatch[2] === "%" ? value / 100 : value;
			return lightness < 0.68 ? LIGHT_ACCENT_INK : DARK_ACCENT_INK;
		}
	}
	return DARK_ACCENT_INK;
}

const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

function BotAvatarBadge({ bot, size }: { bot: CompanionBotIdentity | null; size: number }): ReactNode {
	if (!bot) {
		return <MorphIcon icon={Sparkles} size={Math.round(size * 0.56)} />;
	}
	const face = botFace(bot, FACE_IDS);
	return (
		<AgentAvatar
			state="listening"
			size={size}
			preset={face.preset}
			seed={face.seed}
			style={face.style}
			tint={bot.color}
			photoSrc={bot.photoSrc}
		/>
	);
}

function PointApp(): ReactNode {
	const bridge = (window as unknown as { electronAPI?: PointBridge }).electronAPI;
	const [workArea, setWorkArea] = useState<PointRect>({
		x: 0,
		y: 0,
		width: window.innerWidth,
		height: window.innerHeight,
	});
	const [windows, setWindows] = useState<PointWindowItem[]>([]);
	const [bots, setBots] = useState<CompanionBotIdentity[]>([]);
	const [activeBotId, setActiveBotId] = useState<string | null>(null);
	const [hoveredWin, setHoveredWin] = useState<PointWindowItem | null>(null);
	const [chips, setChips] = useState<PointSelectionChip[]>([]);
	const [text, setText] = useState("");
	const [menuOpen, setMenuOpen] = useState(false);
	const [menuQuery, setMenuQuery] = useState("");
	const [menuIndex, setMenuIndex] = useState(0);
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const [pillPos, setPillPos] = useState<{ x: number; y: number }>(() =>
		clampPill(
			{ x: (window.innerWidth - PILL_WIDTH_PX) / 2, y: window.innerHeight - PILL_EST_HEIGHT_PX - 64 },
			{ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
		),
	);
	const [rubberBand, setRubberBand] = useState<PointRect | null>(null);
	const [multiHint, setMultiHint] = useState(false);
	const [, setLocaleTick] = useState(0);

	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const pillWrapRef = useRef<HTMLDivElement | null>(null);
	const selectDragRef = useRef<{ startX: number; startY: number; active: boolean; dragging: boolean } | null>(null);
	const pillDragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
	const chipsRef = useRef(chips);
	chipsRef.current = chips;

	const activeBot = useMemo(() => {
		if (activeBotId) {
			const match = bots.find(b => b.id === activeBotId);
			if (match) return match;
		}
		return bots[0] ?? null;
	}, [bots, activeBotId]);

	const filteredBots = useMemo(() => {
		const q = menuQuery.trim().toLowerCase();
		if (!q) return bots;
		return bots.filter(b => b.name.toLowerCase().includes(q));
	}, [bots, menuQuery]);

	const resetLocal = useCallback(() => {
		setHoveredWin(null);
		setChips([]);
		setText("");
		setMenuOpen(false);
		setMenuQuery("");
		setMenuIndex(0);
		setPreviewUrl(null);
		setRubberBand(null);
		setMultiHint(false);
		selectDragRef.current = null;
		pillDragRef.current = null;
	}, []);

	const closeOverlay = useCallback(() => {
		resetLocal();
		void bridge?.closePointAndChat?.();
	}, [bridge, resetLocal]);

	// Initial theme application without importing lib/theme side effects.
	useEffect(() => {
		applyOverlayTheme(document.documentElement);
	}, []);

	// Subscribe to main-process open/reset/state-update pushes.
	useEffect(() => {
		const unsubOpen = bridge?.onPointOpen?.(payload => {
			resetLocal();
			if (typeof payload.locale === "string" && payload.locale) {
				setLocale(payload.locale);
				setLocaleTick(n => n + 1);
			}
			applyOverlayTheme(document.documentElement, {
				theme: payload.theme,
				accent: payload.accent,
			});
			const wa = payload.workAreaLocal;
			setWorkArea(wa);
			setWindows(Array.isArray(payload.windows) ? payload.windows : []);
			const nextBots = Array.isArray(payload.bots) ? payload.bots : [];
			setBots(nextBots);
			setActiveBotId(payload.activeBotId ?? nextBots[0]?.id ?? null);
			const defaultX = wa.x + (wa.width - Math.min(PILL_WIDTH_PX, wa.width - 32)) / 2;
			const defaultY = wa.y + wa.height - PILL_EST_HEIGHT_PX - 56;
			setPillPos(clampPill({ x: defaultX, y: defaultY }, wa));
			window.setTimeout(() => inputRef.current?.focus(), 40);
		});
		const unsubReset = bridge?.onPointReset?.(() => resetLocal());
		const unsubState = bridge?.onPointStateUpdate?.(update => {
			if (typeof update.locale === "string" && update.locale) {
				setLocale(update.locale);
				setLocaleTick(n => n + 1);
			}
			if (update.theme || update.accent) {
				applyOverlayTheme(document.documentElement, {
					theme: update.theme,
					accent: update.accent,
				});
			}
			if (Array.isArray(update.bots)) setBots(update.bots);
			if (typeof update.activeBotId === "string") setActiveBotId(update.activeBotId);
		});
		return () => {
			unsubOpen?.();
			unsubReset?.();
			unsubState?.();
		};
	}, [bridge, resetLocal]);

	// Auto-grow textarea height.
	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.style.height = "0px";
		el.style.height = `${Math.min(Math.max(el.scrollHeight, 24), 140)}px`;
	}, [text]);

	// Track Ctrl/Cmd modifier for multi-select hint.
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			setMultiHint(e.ctrlKey || e.metaKey);
			if (e.key === "Escape") {
				e.preventDefault();
				if (previewUrl) {
					setPreviewUrl(null);
					return;
				}
				if (menuOpen) {
					setMenuOpen(false);
					setMenuQuery("");
					inputRef.current?.focus();
					return;
				}
				closeOverlay();
			} else if (e.key === "Tab" && bots.length > 1 && !e.ctrlKey && !e.metaKey) {
				e.preventDefault();
				const idx = bots.findIndex(b => b.id === activeBot?.id);
				const nextIdx = (idx + (e.shiftKey ? -1 : 1) + bots.length) % bots.length;
				const nextBot = bots[nextIdx];
				if (nextBot) setActiveBotId(nextBot.id);
			}
		};
		const onKeyUp = (e: KeyboardEvent): void => {
			setMultiHint(e.ctrlKey || e.metaKey);
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("keyup", onKeyUp);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("keyup", onKeyUp);
		};
	}, [previewUrl, menuOpen, closeOverlay, bots, activeBot]);

	const attachCrop = useCallback(
		async (rect: PointRect, kind: "window" | "region", title: string, className?: string) => {
			if (chipsRef.current.length >= MAX_CHIPS) return;
			const result = await bridge?.cropPointSelection?.({ rect, kind, title, className });
			if (result?.ok && result.dataUrl && result.id) {
				const chip: PointSelectionChip = {
					id: result.id,
					kind: result.kind ?? kind,
					title: result.title || title,
					rect: result.rect ?? rect,
					width: result.width ?? Math.round(rect.width),
					height: result.height ?? Math.round(rect.height),
					mimeType: result.mimeType ?? "image/jpeg",
					dataUrl: result.dataUrl,
				};
				setChips(prev => (prev.length >= MAX_CHIPS ? prev : [...prev, chip]));
				inputRef.current?.focus();
			}
		},
		[bridge],
	);

	const onOverlayPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (e.button !== 0) return;
		if (pillWrapRef.current?.contains(e.target as Node)) return;
		if (menuOpen) {
			setMenuOpen(false);
			setMenuQuery("");
		}
		selectDragRef.current = { startX: e.clientX, startY: e.clientY, active: true, dragging: false };
		setRubberBand(null);
	};

	const onOverlayPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (pillDragRef.current) {
			const d = pillDragRef.current;
			setPillPos(
				clampPill({ x: d.originX + (e.clientX - d.startX), y: d.originY + (e.clientY - d.startY) }, workArea),
			);
			return;
		}
		const drag = selectDragRef.current;
		if (drag?.active) {
			const dx = e.clientX - drag.startX;
			const dy = e.clientY - drag.startY;
			if (!drag.dragging && Math.hypot(dx, dy) >= DRAG_REGION_MIN_PX) {
				drag.dragging = true;
				setHoveredWin(null);
			}
			if (drag.dragging) {
				const x = Math.min(drag.startX, e.clientX);
				const y = Math.min(drag.startY, e.clientY);
				setRubberBand({ x, y, width: Math.abs(dx), height: Math.abs(dy) });
			}
			return;
		}
		if (pillWrapRef.current?.contains(e.target as Node)) {
			setHoveredWin(null);
			return;
		}
		setHoveredWin(hitTestWindow(windows, e.clientX, e.clientY));
	};

	const onOverlayPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (pillDragRef.current) {
			pillDragRef.current = null;
			return;
		}
		const drag = selectDragRef.current;
		selectDragRef.current = null;
		if (!drag?.active) return;
		if (drag.dragging) {
			const x = Math.min(drag.startX, e.clientX);
			const y = Math.min(drag.startY, e.clientY);
			const width = Math.round(Math.abs(e.clientX - drag.startX));
			const height = Math.round(Math.abs(e.clientY - drag.startY));
			setRubberBand(null);
			if (width >= 16 && height >= 16) {
				void attachCrop({ x: Math.round(x), y: Math.round(y), width, height }, "region", `${width}×${height}`);
			}
			return;
		}
		const hit = hitTestWindow(windows, e.clientX, e.clientY);
		if (hit) {
			const replace = !e.ctrlKey && !e.metaKey && chipsRef.current.length > 0;
			if (replace) {
				setChips([]);
				chipsRef.current = [];
			}
			void attachCrop(hit.rect, "window", hit.title, hit.className);
		}
	};

	const handleTextChange = (next: string): void => {
		setText(next);
		const atMatch = /(?:^|\s)@([^\s@]*)$/.exec(next);
		if (atMatch && bots.length > 0) {
			setMenuOpen(true);
			setMenuQuery(atMatch[1] ?? "");
			setMenuIndex(0);
		} else if (menuOpen && menuQuery !== "") {
			setMenuOpen(false);
			setMenuQuery("");
		}
	};

	const pickBot = (bot: CompanionBotIdentity): void => {
		setActiveBotId(bot.id);
		setMenuOpen(false);
		setMenuQuery("");
		setText(prev => prev.replace(/(?:^|\s)@[^\s@]*$/, match => (match.startsWith(" ") ? " " : "")));
		inputRef.current?.focus();
	};

	const submit = useCallback(() => {
		const trimmed = text.trim();
		if (!trimmed && chips.length === 0) return;
		const images = chips
			.map(chip => ({
				type: "image" as const,
				data: chip.dataUrl.split(",")[1] ?? "",
				mimeType: chip.mimeType,
			}))
			.filter(img => img.data.length > 0);
		const targets = chips.map(chip => ({
			kind: chip.kind,
			title: chip.title,
			width: chip.width,
			height: chip.height,
		}));
		resetLocal();
		void bridge?.sendPointAndChat?.({
			botId: activeBot?.id ?? null,
			text: trimmed,
			images,
			targets,
			openInApp: false,
		});
	}, [text, chips, activeBot, bridge, resetLocal]);

	const botAccentStyle: CSSProperties | undefined = activeBot?.color
		? ({
				"--point-accent": activeBot.color,
				"--point-accent-fg": contrastInkForColor(activeBot.color),
			} as CSSProperties)
		: undefined;
	const placeholder = activeBot
		? t("settings.pointChatPlaceholderBot", { name: activeBot.name })
		: t("settings.pointChatPlaceholderDefault");

	return (
		<div
			className="point-overlay"
			style={botAccentStyle}
			onPointerDown={onOverlayPointerDown}
			onPointerMove={onOverlayPointerMove}
			onPointerUp={onOverlayPointerUp}
		>
			{chips.map((chip, idx) => (
				<div
					key={chip.id}
					className="point-picked-frame"
					style={{
						left: `${chip.rect.x}px`,
						top: `${chip.rect.y}px`,
						width: `${chip.rect.width}px`,
						height: `${chip.rect.height}px`,
					}}
				>
					<span className="point-picked-frame__index">{idx + 1}</span>
				</div>
			))}

			{hoveredWin && !rubberBand && (
				<div
					className="point-highlight"
					style={{
						left: `${hoveredWin.rect.x}px`,
						top: `${hoveredWin.rect.y}px`,
						width: `${hoveredWin.rect.width}px`,
						height: `${hoveredWin.rect.height}px`,
					}}
				>
					<span className="point-highlight__label">{hoveredWin.title}</span>
				</div>
			)}

			{rubberBand && (
				<div
					className="point-rubberband"
					style={{
						left: `${rubberBand.x}px`,
						top: `${rubberBand.y}px`,
						width: `${rubberBand.width}px`,
						height: `${rubberBand.height}px`,
					}}
				>
					<span className="point-rubberband__size">
						{Math.round(rubberBand.width)} × {Math.round(rubberBand.height)}
					</span>
				</div>
			)}

			<div
				ref={pillWrapRef}
				className="point-pill-wrap"
				style={{ left: `${pillPos.x}px`, top: `${pillPos.y}px` }}
				onPointerDown={e => e.stopPropagation()}
			>
				<div className="point-pill">
					{menuOpen && filteredBots.length > 0 && (
						<div className="point-menu" role="listbox" aria-label={t("settings.pointChatSwitchBot")}>
							{filteredBots.map((bot, i) => (
								<button
									key={bot.id}
									type="button"
									role="option"
									aria-selected={bot.id === activeBot?.id}
									className={`point-menu__row${i === menuIndex ? " point-menu__row--active" : ""}`}
									onClick={() => pickBot(bot)}
								>
									<BotAvatarBadge bot={bot} size={22} />
									<span>{bot.name}</span>
									{bot.color && <span className="point-menu__dot" style={{ background: bot.color }} />}
								</button>
							))}
						</div>
					)}

					{chips.length > 0 && (
						<div className="point-chips">
							{chips.map(chip => (
								<span key={chip.id} className="point-chip" title={chip.title}>
									<button
										type="button"
										className="point-chip__thumb"
										onClick={() => setPreviewUrl(chip.dataUrl)}
										aria-label={chip.title}
									>
										<img src={chip.dataUrl} alt="" draggable={false} />
									</button>
									<span className="point-chip__label">
										{chip.kind === "region" ? `${t("settings.pointChatRegion")} ${chip.title}` : chip.title}
									</span>
									<button
										type="button"
										className="point-chip__remove"
										aria-label={t("settings.petQuickbarRemoveAttachment", { name: chip.title })}
										onClick={() => setChips(prev => prev.filter(c => c.id !== chip.id))}
									>
										<MorphIcon icon={X} size={11} />
									</button>
								</span>
							))}
						</div>
					)}

					<div className="point-pill__row">
						<div
							className="point-pill__drag"
							aria-hidden="true"
							onPointerDown={e => {
								e.stopPropagation();
								pillDragRef.current = {
									startX: e.clientX,
									startY: e.clientY,
									originX: pillPos.x,
									originY: pillPos.y,
								};
							}}
						>
							<MorphIcon icon={GripVertical} size={14} />
						</div>
						<button
							type="button"
							className="point-bot-btn"
							aria-label={t("settings.pointChatSwitchBot")}
							aria-expanded={menuOpen}
							title={activeBot ? activeBot.name : t("settings.pointChatSwitchBot")}
							onClick={() => {
								if (bots.length === 0) return;
								setMenuOpen(open => !open);
								setMenuQuery("");
								setMenuIndex(0);
							}}
						>
							<BotAvatarBadge bot={activeBot} size={28} />
						</button>
						<textarea
							ref={inputRef}
							className="point-input"
							rows={1}
							value={text}
							placeholder={placeholder}
							aria-label={placeholder}
							onChange={e => handleTextChange(e.target.value)}
							onKeyDown={e => {
								if (menuOpen && filteredBots.length > 0) {
									if (e.key === "ArrowDown") {
										e.preventDefault();
										setMenuIndex(i => (i + 1) % filteredBots.length);
										return;
									}
									if (e.key === "ArrowUp") {
										e.preventDefault();
										setMenuIndex(i => (i - 1 + filteredBots.length) % filteredBots.length);
										return;
									}
									if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
										e.preventDefault();
										const picked = filteredBots[menuIndex];
										if (picked) pickBot(picked);
										return;
									}
								}
								if (e.key === "Enter") {
									if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
									if (e.shiftKey) return;
									e.preventDefault();
									submit();
								}
							}}
						/>
						<div className="point-actions">
							<button
								type="button"
								className="point-icon-btn"
								aria-label={t("settings.petQuickbarDictate")}
								title={t("settings.petQuickbarDictate")}
								onClick={() => {
									closeOverlay();
									void bridge?.petQuickCommand?.("dictate");
								}}
							>
								<MorphIcon icon={AudioLines} size={16} />
							</button>
							<button
								type="button"
								className="point-icon-btn"
								aria-label={t("settings.pointChatClose")}
								title={t("settings.pointChatClose")}
								onClick={closeOverlay}
							>
								<MorphIcon icon={X} size={15} />
							</button>
							<button
								type="button"
								className="point-send-btn"
								disabled={!text.trim() && chips.length === 0}
								aria-label={t("settings.petQuickbarSend")}
								title={t("settings.petQuickbarSend")}
								onClick={submit}
							>
								<MorphIcon icon={ArrowUp} size={16} />
							</button>
						</div>
					</div>

					<div className="point-hint">
						<span>{multiHint ? t("settings.pointChatHintMulti") : t("settings.pointChatHint")}</span>
						{activeBot && <span className="point-hint__bot">@{activeBot.name}</span>}
					</div>
				</div>
			</div>

			{previewUrl && (
				<div
					className="point-preview-backdrop"
					onPointerDown={e => e.stopPropagation()}
					onClick={() => setPreviewUrl(null)}
				>
					<img className="point-preview-img" src={previewUrl} alt="" />
				</div>
			)}
		</div>
	);
}

document.documentElement.dataset.transparentWindow = "true";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<PointApp />
	</StrictMode>,
);
