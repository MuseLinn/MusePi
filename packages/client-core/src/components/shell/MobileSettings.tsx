import type { LucideIcon } from "lucide-react";
import {
	AudioLines,
	Bell,
	Check,
	ChevronLeft,
	ChevronRight,
	Database,
	Info,
	Languages,
	LogOut,
	Monitor,
	Palette,
	Pencil,
	ShieldCheck,
	Sparkles,
	SunMoon,
	Terminal,
	Trash2,
	Type,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { setLocale, type TranslationKey, t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { useBackLayer } from "../../lib/back-stack";
import {
	isSystemAuthAvailable,
	readRequireAuthPref,
	requireSystemAuthIfEnabled,
	writeRequireAuthPref,
} from "../../lib/biometric-auth";
import { isHarmonyShell, isNativeShell } from "../../lib/capacitor";
import type { ConnectionPhase, SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import {
	hostIdForLink,
	hostSubtitle,
	loadResolvedHosts,
	type ResolvedHost,
	removeHost,
	renameHost,
} from "../../lib/hosts.js";
import {
	DEFAULT_LOCAL_RUNTIME_PORTS,
	LOCAL_RUNTIME_STATUS_EVENT,
	type LocalRuntimeProbeResult,
	readSavedLocalRuntimePort,
} from "../../lib/local-runtime";
import { readMobilePref, writeMobilePref } from "../../lib/mobile-prefs.js";
import { publishFontScalePref } from "../../lib/native-prefs";
import { ACCENT_PRESETS, type AccentPreference, useAccentPreference } from "../../lib/theme.js";
import { VoicePanel } from "../panels/VoicePanel";
import { LocalRuntimePanel } from "./LocalRuntimePanel";
import { MOBILE_ONBOARDING_OPEN_EVENT, MobileOnboarding } from "./MobileOnboarding";
import { MuseBrandMark } from "./MuseBrandMark";
import { pressableProps } from "./Pressable";
import { Segmented } from "./Segmented";
import { ThemeToggle } from "./ThemeToggle";
import "../../styles/mobile-settings-split.css";

export type SettingsHeroVariant =
	| "appearance"
	| "local-linux"
	| "computers"
	| "notifications"
	| "voice"
	| "storage"
	| "about";

/** Bespoke pure-CSS animated atmospheric Hero Showcase card for MobileSettings
 *  sections and detail panes. Zero JS rAF; pauses cleanly under `.gui-motion-off`
 *  and `prefers-reduced-motion: reduce`. */
function SettingsHeroCard({
	variant,
	badge,
	compact = false,
}: {
	variant: SettingsHeroVariant;
	badge?: string;
	compact?: boolean;
}): ReactNode {
	const copy: Record<SettingsHeroVariant, { title: TranslationKey; desc: TranslationKey }> = {
		appearance: {
			title: "shell.settingsHeroAppearanceTitle",
			desc: "shell.settingsHeroAppearanceDesc",
		},
		"local-linux": {
			title: "shell.settingsHeroLocalTitle",
			desc: "shell.settingsHeroLocalDesc",
		},
		computers: {
			title: "shell.settingsHeroComputersTitle",
			desc: "shell.settingsHeroComputersDesc",
		},
		notifications: {
			title: "shell.settingsHeroNotificationsTitle",
			desc: "shell.settingsHeroNotificationsDesc",
		},
		voice: {
			title: "shell.settingsHeroVoiceTitle",
			desc: "shell.settingsHeroVoiceDesc",
		},
		storage: {
			title: "shell.settingsHeroStorageTitle",
			desc: "shell.settingsHeroStorageDesc",
		},
		about: {
			title: "shell.settingsHeroAboutTitle",
			desc: "shell.settingsHeroAboutDesc",
		},
	};
	const { title, desc } = copy[variant];

	return (
		<div
			className={`ms-hero-card ms-hero-card--${variant}${compact ? " ms-hero-card--compact" : ""}`}
			data-settings-hero={variant}
		>
			<div className="ms-hero-visual" aria-hidden="true">
				{variant === "appearance" && (
					<div className="ms-hero-appearance-stage">
						<span className="ms-hero-accent-orb" />
						<span className="ms-hero-glass-card ms-hero-glass-card--back" />
						<span className="ms-hero-glass-card ms-hero-glass-card--front">
							<Palette size={17} />
						</span>
					</div>
				)}
				{variant === "local-linux" && (
					<div className="ms-hero-local-stage">
						<span className="ms-hero-beacon-ring ms-hero-beacon-ring--outer" />
						<span className="ms-hero-beacon-ring ms-hero-beacon-ring--inner" />
						<span className="ms-hero-beacon-core">
							<Terminal size={18} />
						</span>
					</div>
				)}
				{variant === "computers" && (
					<div className="ms-hero-computers-stage">
						<span className="ms-hero-orbit-track">
							<span className="ms-hero-orbit-node" />
						</span>
						<span className="ms-hero-shield-halo">
							<ShieldCheck size={18} />
						</span>
					</div>
				)}
				{variant === "notifications" && (
					<div className="ms-hero-notify-stage">
						<span className="ms-hero-notify-glow" />
						<span className="ms-hero-bell">
							<Bell size={19} />
						</span>
						<span className="ms-hero-live-dot" />
					</div>
				)}
				{variant === "voice" && (
					<div className="ms-hero-voice-stage">
						<span className="ms-hero-wave-bar ms-hero-wave-bar--1" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--2" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--3" />
						<span className="ms-hero-wave-bar ms-hero-wave-bar--4" />
					</div>
				)}
				{variant === "storage" && (
					<div className="ms-hero-storage-stage">
						<svg className="ms-hero-storage-svg" viewBox="0 0 48 48" width="48" height="48">
							<circle className="ms-hero-storage-track" cx="24" cy="24" r="18" />
							<circle className="ms-hero-storage-arc" cx="24" cy="24" r="18" />
						</svg>
						<span className="ms-hero-storage-ico">
							<Database size={16} />
						</span>
					</div>
				)}
				{variant === "about" && (
					<div className="ms-hero-about-stage">
						<span className="ms-hero-brand-halo" />
						<MuseBrandMark size={38} variant="orb" className="ms-hero-brand-orb" />
					</div>
				)}
			</div>
			<div className="ms-hero-copy">
				<div className="ms-hero-head">
					<span className="ms-hero-title">{t(title)}</span>
					{badge !== undefined && badge !== "" && <span className="ms-hero-pill">{badge}</span>}
				</div>
				<p className="ms-hero-desc">{t(desc)}</p>
			</div>
		</div>
	);
}

const INTERFACE_FONT_SCALE_KEY = "musepi-gui-font-scale";
type InterfaceFontScale = "13" | "15" | "17";

function storedInterfaceFontScale(): InterfaceFontScale {
	const stored = localStorage.getItem(INTERFACE_FONT_SCALE_KEY);
	return stored === "13" || stored === "17" ? stored : "15";
}

/** Mobile uses three readable stops but shares the desktop preference key and
 * CSS variable, so remote and desktop typography cannot drift apart. */
export function InterfaceFontSizeControl(): ReactNode {
	const [value, setValue] = useState<InterfaceFontScale>(storedInterfaceFontScale);
	useEffect(() => {
		document.documentElement.style.setProperty("--gui-font-scale", `${value}px`);
		localStorage.setItem(INTERFACE_FONT_SCALE_KEY, value);
		// Sync emission only (the application above is unchanged): on
		// HarmonyOS the shell mirrors this stop for its native surfaces.
		publishFontScalePref(value);
	}, [value]);

	return (
		<Segmented
			className="sh-mobile-font-size"
			ariaLabel={t("settings.interfaceFontSize")}
			value={value}
			options={[
				{ value: "13", label: t("settings.fontSizeSmall") },
				{ value: "15", label: t("settings.fontSizeDefault") },
				{ value: "17", label: t("settings.fontSizeLarge") },
			]}
			onChange={next => setValue(next as InterfaceFontScale)}
		/>
	);
}

const TABBAR_MATERIAL_KEY = "musepi-tabbar-material";
type TabBarMaterial = "0" | "1" | "2" | "3";

/** HarmonyOS 7 immersive light-sense lets the user trade material thickness
 *  for battery. Four stops, mirroring the system settings language. */
export function TabBarMaterialControl(): ReactNode {
	const [value, setValue] = useState<TabBarMaterial>(() => {
		const stored = localStorage.getItem(TABBAR_MATERIAL_KEY);
		return stored === "1" || stored === "2" || stored === "3" ? stored : "0";
	});
	useEffect(() => {
		localStorage.setItem(TABBAR_MATERIAL_KEY, value);
		try {
			window.harmonyNative?.setTabBarMaterial?.(Number(value));
		} catch {
			// bridge absent — desktop web has no native bar
		}
	}, [value]);

	return (
		<Segmented
			className="sh-mobile-material"
			ariaLabel={t("settings.tabBarMaterial")}
			value={value}
			// Ordered by thickness, richest → lightest, so the stops read as a
			// gradient instead of an arbitrary list.
			options={[
				{ value: "1", label: t("settings.materialRegular") },
				{ value: "0", label: t("settings.materialBalanced") },
				{ value: "2", label: t("settings.materialThin") },
				{ value: "3", label: t("settings.materialUltraThin") },
			]}
			onChange={next => setValue(next as TabBarMaterial)}
		/>
	);
}

const ACCENT_LABEL: Record<Exclude<AccentPreference, "custom">, TranslationKey> = {
	theme: "settings.accentTheme",
	brand: "settings.accentBrand",
	mono: "settings.accentMono",
	ocean: "settings.accentOcean",
	jade: "settings.accentJade",
};

/**
 * Accent as a row of real swatches instead of a cycle button.
 *
 * The old control was one 40px dot that advanced to the next preset on tap:
 * it showed the *current* colour and hid the other four behind repeated
 * tapping, which is a guessing game on a phone. Each swatch renders inside its
 * own `data-accent` scope, so the preview IS the colour the tap will apply —
 * including the light-scheme variant the token file derives separately.
 */
function AccentSwatches(): ReactNode {
	const { accent, setAccent } = useAccentPreference();
	return (
		<div className="sh-accent-swatches" role="radiogroup" aria-label={t("settings.accent")}>
			{ACCENT_PRESETS.map(preset => {
				const label = t(ACCENT_LABEL[preset.id as Exclude<AccentPreference, "custom">]);
				const selected = accent === preset.id;
				const isTheme = preset.id === "theme";
				return (
					<button
						key={preset.id}
						type="button"
						role="radio"
						aria-checked={selected}
						aria-label={label}
						title={label}
						className="sh-accent-swatch-btn"
						data-accent={preset.id}
						data-preset={preset.id}
						onClick={() => setAccent(preset.id)}
					>
						<span className="sh-accent-swatch" aria-hidden="true">
							{selected ? (
								<Check size={14} strokeWidth={3} className="sh-accent-swatch-check" />
							) : isTheme ? (
								<Sparkles size={12} strokeWidth={2.4} className="sh-accent-swatch-glyph" />
							) : null}
						</span>
					</button>
				);
			})}
		</div>
	);
}

/**
 * Language as a two-stop segmented control. The shared `LanguageToggle` is one
 * 40px button showing the *target* language next to a glyph; inside a settings
 * row that read as a cramped "文EN" badge and never said which language was
 * currently active.
 */
function MobileLanguageControl(): ReactNode {
	const locale = useLocale();
	const current = locale.toLowerCase().startsWith("zh") ? "zh" : "en";
	return (
		<Segmented
			className="sh-mobile-language"
			ariaLabel={t("settings.language")}
			value={current}
			options={[
				{ value: "zh", label: t("settings.languageNameZh") },
				{ value: "en", label: t("settings.languageNameEn") },
			]}
			onChange={next => setLocale(next === "zh" ? "zh-CN" : "en-US")}
		/>
	);
}

/**
 * Saved computers, as an inline list.
 *
 * The old section reused the desktop `HostManager`, which needs a live
 * connection (`client`, `phase`) and opens a modal — so the one thing a user
 * wants after a failed connect ("which computers do I have, let me retry") was
 * the one thing the page refused to show. Everything here comes from the local
 * host store, so the list works offline, and connecting is just a callback.
 */
function MobileComputers({
	currentLink,
	onConnect,
	onLeave,
}: {
	currentLink: string;
	onConnect?(link: string, name: string): void;
	onLeave?(): void;
}): ReactNode {
	const [hosts, setHosts] = useState<ResolvedHost[] | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const currentId = currentLink ? hostIdForLink(currentLink) : null;

	useEffect(() => {
		let alive = true;
		void loadResolvedHosts().then(next => {
			if (alive) setHosts(next);
		});
		return () => {
			alive = false;
		};
	}, []);

	const commit = async (host: ResolvedHost): Promise<void> => {
		const label = draft.trim();
		if (label !== "" && label !== host.label) {
			await renameHost(host.id, label);
			setHosts(current => current?.map(item => (item.id === host.id ? { ...item, label } : item)) ?? null);
		}
		setEditing(null);
	};

	const remove = async (host: ResolvedHost): Promise<void> => {
		setBusy(host.id);
		try {
			await removeHost(host.id);
			setHosts(current => current?.filter(item => item.id !== host.id) ?? null);
			if (host.id === currentId) onLeave?.();
		} finally {
			setBusy(null);
		}
	};

	return (
		<div className="sh-mobile-computers">
			{hosts === null && <div className="sh-mobile-computers-empty">{t("settings.savedHostsLoading")}</div>}
			{hosts?.length === 0 && (
				<div className="sh-mobile-computers-empty">
					<span className="sh-mobile-computers-empty-ico" aria-hidden="true">
						<Monitor size={18} />
					</span>
					<span>{t("settings.noSavedHostsYet")}</span>
				</div>
			)}
			{hosts?.map(host => {
				const isCurrent = host.id === currentId;
				const address = host.candidates[0]?.address ?? "";
				if (editing === host.id) {
					return (
						<form
							key={host.id}
							className="sh-mobile-computer sh-mobile-computer--edit"
							onSubmit={event => {
								event.preventDefault();
								void commit(host);
							}}
						>
							<input
								// Focus lands in the field because the row just became one.
								autoFocus
								className="sh-input"
								value={draft}
								onChange={event => setDraft(event.target.value)}
								onBlur={() => void commit(host)}
								maxLength={40}
								aria-label={t("settings.hostName")}
							/>
						</form>
					);
				}
				return (
					<div key={host.id} className="sh-mobile-computer">
						<button
							type="button"
							className="sh-mobile-computer-main"
							disabled={isCurrent || !onConnect}
							onClick={() => onConnect?.(host.link, host.deviceName)}
						>
							<span className="sh-mobile-computer-icon" aria-hidden="true">
								<Monitor size={17} />
							</span>
							<span className="sh-mobile-computer-copy">
								<span className="sh-mobile-computer-name">
									{/* The label needs its own box: truncation belongs to the text,
									 *  not to the row, or the badge beside it is what gets
									 *  clipped when space runs out. */}
									<span className="sh-mobile-computer-label">{host.label}</span>
									{isCurrent && <span className="sh-mobile-computer-cur">{t("settings.current")}</span>}
								</span>
								{address !== "" && <span className="sh-mobile-computer-addr">{hostSubtitle(host)}</span>}
							</span>
						</button>
						<button
							type="button"
							className="sh-btn sh-btn-icon sh-mobile-computer-act"
							title={t("settings.rename")}
							aria-label={`${t("settings.rename")} ${host.label}`}
							onClick={() => {
								setDraft(host.label);
								setEditing(host.id);
							}}
						>
							<Pencil size={14} />
						</button>
						<button
							type="button"
							className="sh-btn sh-btn-icon sh-mobile-computer-act sh-mobile-computer-rm"
							title={t("settings.removeHost")}
							aria-label={`${t("settings.removeHost")} ${host.label}`}
							disabled={busy === host.id}
							onClick={() => void remove(host)}
						>
							<Trash2 size={14} />
						</button>
					</div>
				);
			})}
		</div>
	);
}

/**
 * A row's label, with the destination disc that makes a long list scannable.
 *
 * The disc is decorative: the row's own text is the accessible name. Its hue
 * comes from the SECTION (`data-tile`) when the section is one destination,
 * and from the row itself otherwise — the Appearance group holds four
 * different destinations, and painting all four one colour is exactly what
 * the disc exists to prevent.
 */
function SettingLabel({
	label,
	hint,
	icon: Icon,
	tile,
}: {
	label: string;
	hint?: string;
	icon?: LucideIcon;
	tile?: string;
}): ReactNode {
	return (
		<span className="sh-setting-label-row">
			{Icon && (
				<span className="sh-setting-tile" data-tile={tile} aria-hidden="true">
					<Icon />
				</span>
			)}
			<span className="sh-setting-label">
				{label}
				{hint !== undefined && <small className="sh-setting-hint">{hint}</small>}
			</span>
		</span>
	);
}

/** A settings sub-page id. The hub navigates; these are the destinations that
 *  used to be painted inline in the list. */
type SettingsPage = "local-linux" | "voice" | "storage" | "about";

const SETTINGS_SPLIT_MIN_WIDTH_PX = 720;

function readIsWideSettingsViewport(): boolean {
	if (typeof window === "undefined") return false;
	if (typeof window.innerWidth === "number" && window.innerWidth > 0) {
		return window.innerWidth >= SETTINGS_SPLIT_MIN_WIDTH_PX;
	}
	return typeof window.matchMedia === "function"
		? window.matchMedia(`(min-width: ${SETTINGS_SPLIT_MIN_WIDTH_PX}px)`).matches
		: false;
}

/** Reactive 2-column breakpoint hook for tablet / foldable / HarmonyOS PC widths (`>= 720px`). */
function useIsWideSettingsViewport(): boolean {
	const [wide, setWide] = useState<boolean>(readIsWideSettingsViewport);
	useEffect(() => {
		const sync = (): void => setWide(readIsWideSettingsViewport());
		sync();
		window.addEventListener("resize", sync);
		const media =
			typeof window.matchMedia === "function"
				? window.matchMedia(`(min-width: ${SETTINGS_SPLIT_MIN_WIDTH_PX}px)`)
				: null;
		media?.addEventListener?.("change", sync);
		return () => {
			window.removeEventListener("resize", sync);
			media?.removeEventListener?.("change", sync);
		};
	}, []);
	return wide;
}

/** Trailing readout for the Local Linux Runtime row, synchronized with live probe events. */
function useLocalRuntimeRowLabel(): string {
	const [status, setStatus] = useState<LocalRuntimeProbeResult | null>(null);
	useEffect(() => {
		const onStatus = (event: Event): void => {
			const detail = (event as CustomEvent<LocalRuntimeProbeResult>).detail;
			if (detail) setStatus(detail);
		};
		window.addEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
		return () => window.removeEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
	}, []);
	if (status?.status === "running" && status.port !== null) {
		return t("settings.localLinux.navStatusRunning", { port: String(status.port) });
	}
	if (status?.status === "unreachable") {
		return t("settings.localLinux.navStatusOffline");
	}
	const port = readSavedLocalRuntimePort() ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
	return `127.0.0.1:${port}`;
}

/** Approximate on-disk size of what the page cached, per origin. */
async function cacheFootprint(): Promise<number> {
	if (typeof caches === "undefined") return 0;
	let bytes = 0;
	try {
		const names = await caches.keys();
		for (const name of names) {
			const cache = await caches.open(name);
			const requests = await cache.keys();
			for (const request of requests) {
				const response = await cache.match(request);
				if (!response) continue;
				const buffer = await response.clone().arrayBuffer();
				bytes += buffer.byteLength;
			}
		}
	} catch {
		// A cache entry that vanished mid-count only makes the number smaller;
		// reporting 0 is more honest than failing the whole section.
		return 0;
	}
	return bytes;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** The hub row's trailing readout for the voice destination.
 *
 * It reads the same preference keys `VoicePanel` writes, so the row states what
 * the sub-page would open on without mounting a panel that needs a live client
 * and a daemon round trip. Re-reading on `storage` keeps it honest when the
 * sub-page (or the composer's own engine picker) changes it underneath. */
function useVoiceEngineLabel(): string {
	const read = (): string => {
		try {
			const engine = localStorage.getItem("omp.collab.tts.engine");
			if (engine === "daemon") return t("settings.voiceEngineDaemon");
			if (engine === "native") return t("settings.voiceEngineNative");
		} catch {
			// storage unavailable — the default below is still the truth
		}
		return t("settings.voiceEngineAuto");
	};
	const [label, setLabel] = useState(read);
	useEffect(() => {
		const sync = (): void => setLabel(read());
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);
	return label;
}

/** The cache size the storage sub-page will open on, so the hub row can state
 *  it instead of making the user open the page to find out. */
function useCacheFootprintLabel(): string {
	const [label, setLabel] = useState("—");
	useEffect(() => {
		let alive = true;
		void cacheFootprint().then(bytes => {
			if (alive) setLabel(formatBytes(bytes));
		});
		return () => {
			alive = false;
		};
	}, []);
	return label;
}

/** The installed app version, from the native package when there is one.
 *
 * The page had `0.7.6` typed into the markup while `build.gradle` said
 * `0.7.9`: a number that ships in the binary but is maintained by hand in two
 * places is wrong in at least one of them. `App.getInfo()` is the only source
 * that describes the running build. */
function useAppVersion(): string {
	const [version, setVersion] = useState(import.meta.env?.VITE_APP_VERSION ?? "");
	useEffect(() => {
		if (!isNativeShell()) return;
		let alive = true;
		void (async () => {
			try {
				const { App } = await import("@capacitor/app");
				const info = await App.getInfo();
				if (alive && info.version) setVersion(info.version);
			} catch {
				// bridge absent or denied — the build-time value stands
			}
		})();
		return () => {
			alive = false;
		};
	}, []);
	return version;
}

/**
 * A hub row that opens a sub-page, showing its current value on the right.
 *
 * `docs/mobile-app-redesign.md` §3 (from dsh-go `settings-ia.md`) states the
 * rule this satisfies: "能进入子页的行，右侧显示当前值 … 首页只做导航". The page
 * had been painting whole panels into the list instead — measured at 412px,
 * the settings screen was 3138px tall against a 718px viewport, and one
 * embedded panel alone (Voice) was 1637px of that. A hub of twelve rows that
 * each say what they currently are beats four screens of scroll.
 */
function SettingsNavRow({
	icon,
	tile,
	label,
	hint,
	value,
	active,
	onOpen,
}: {
	icon: LucideIcon;
	tile: string;
	label: string;
	hint?: string;
	/** What the sub-page currently reads as — the reason to open it is usually
	 *  to check this, so it belongs on the row. */
	value?: string;
	/** Highlights the currently visible destination in the 2-column split layout. */
	active?: boolean;
	onOpen(): void;
}): ReactNode {
	return (
		<button
			type="button"
			className={`sh-mobile-setting-row${active ? " sh-mobile-setting-row--active" : ""}`}
			aria-current={active ? "page" : undefined}
			onClick={onOpen}
			{...pressableProps()}
		>
			<SettingLabel label={label} hint={hint} icon={icon} tile={tile} />
			<span className="sh-mobile-setting-value">
				{value !== undefined && <span className="sh-setting-row-value">{value}</span>}
				<ChevronRight size={15} aria-hidden="true" />
			</span>
		</button>
	);
}

/** A sub-page: one leading back action, the title, then the real controls. */
function SettingsSubPage({
	title,
	onBack,
	children,
}: {
	title: string;
	onBack(): void;
	children: ReactNode;
}): ReactNode {
	return (
		<div className="sh-settings-subpage">
			<header className="sh-settings-subpage-head">
				<button
					type="button"
					className="sh-settings-subpage-back"
					onClick={onBack}
					aria-label={t("agents.botManageBack")}
					{...pressableProps()}
				>
					<ChevronLeft size={20} aria-hidden="true" />
				</button>
				<h2>{title}</h2>
			</header>
			{children}
		</div>
	);
}

/** A switch row: label, optional one-line hint, and an accessible toggle.
 *
 * Built on a native `button[role="switch"]` rather than a checkbox so the
 * pressed state announces itself and the whole row is the target — a phone
 * thumb misses 20px checkboxes, and the design spec's touch floor is 44px. */
function SettingSwitch({
	label,
	hint,
	checked,
	disabled,
	onChange,
	icon,
	tile,
}: {
	label: string;
	hint?: string;
	checked: boolean;
	disabled?: boolean;
	onChange(next: boolean): void;
	icon?: LucideIcon;
	tile?: string;
}): ReactNode {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			className="sh-mobile-setting-row sh-mobile-switch"
			disabled={disabled}
			onClick={() => onChange(!checked)}
		>
			<SettingLabel label={label} hint={hint} icon={icon} tile={tile} />
			<span className={`sh-switch${checked ? " sh-switch--on" : ""}`} aria-hidden="true">
				<span className="sh-switch-knob" />
			</span>
		</button>
	);
}

/**
 * Notification preferences.
 *
 * The permission itself belongs to the OS and cannot be granted from here —
 * when it is missing, the section says so and offers the system settings
 * route instead of a switch that would silently do nothing. The two event
 * switches are the page's own filter: which background events are worth
 * interrupting someone for.
 */
function MobileNotificationSettings(): ReactNode {
	const [onFinish, setOnFinish] = useState(() => readMobilePref("notifyOnFinish", true));
	const [onAsk, setOnAsk] = useState(() => readMobilePref("notifyOnAsk", true));
	// `"unknown"` until the plugin answers: rendering "denied" before the
	// probe resolves would flash a warning at every open.
	const [permission, setPermission] = useState<"unknown" | "granted" | "denied" | "unsupported">("unknown");

	useEffect(() => {
		if (!isNativeShell()) {
			setPermission("unsupported");
			return;
		}
		let alive = true;
		void (async () => {
			try {
				const { LocalNotifications } = await import("@capacitor/local-notifications");
				const status = await LocalNotifications.checkPermissions();
				if (alive) setPermission(status.display === "granted" ? "granted" : "denied");
			} catch {
				if (alive) setPermission("unsupported");
			}
		})();
		return () => {
			alive = false;
		};
	}, []);

	const requestPermission = (): void => {
		void (async () => {
			try {
				const { LocalNotifications } = await import("@capacitor/local-notifications");
				const status = await LocalNotifications.requestPermissions();
				setPermission(status.display === "granted" ? "granted" : "denied");
			} catch {
				setPermission("unsupported");
			}
		})();
	};

	const blocked = permission === "denied" || permission === "unsupported";
	const statusBadge =
		permission === "granted"
			? t("shell.devicesOnline")
			: permission === "denied"
				? t("shell.notificationPriorityCritical")
				: undefined;

	return (
		<section
			className="sh-mobile-settings-section"
			data-tile="notifications"
			aria-labelledby="mobile-notifications-title"
		>
			<h3 id="mobile-notifications-title">{t("settings.mobile.notifications")}</h3>
			<SettingsHeroCard variant="notifications" badge={statusBadge} compact />
			<div className="sh-setting-group">
				{permission === "denied" && (
					<button
						type="button"
						className="sh-mobile-setting-row sh-mobile-setting-row--warn"
						onClick={requestPermission}
					>
						<span className="sh-setting-label">{t("settings.mobile.notifyDenied")}</span>
						<span className="sh-mobile-setting-action">{t("settings.mobile.notifyDeniedAction")}</span>
						<ChevronRight size={16} aria-hidden="true" />
					</button>
				)}
				{permission === "unsupported" && (
					<div className="sh-mobile-setting-row sh-mobile-setting-row--muted">
						<span className="sh-setting-label">{t("settings.mobile.notifyUnsupported")}</span>
					</div>
				)}
				<SettingSwitch
					label={t("settings.mobile.notifyOnFinish")}
					hint={t("settings.mobile.notifyOnFinishHint")}
					icon={Bell}
					checked={onFinish}
					disabled={blocked}
					onChange={next => {
						setOnFinish(next);
						writeMobilePref("notifyOnFinish", next);
					}}
				/>
				<SettingSwitch
					label={t("settings.mobile.notifyOnAsk")}
					hint={t("settings.mobile.notifyOnAskHint")}
					icon={Bell}
					checked={onAsk}
					disabled={blocked}
					onChange={next => {
						setOnAsk(next);
						writeMobilePref("notifyOnAsk", next);
					}}
				/>
			</div>
		</section>
	);
}

/**
 * Storage and privacy.
 *
 * Two destructive actions with different blast radii, which is why they are
 * not one button: clearing cached assets costs a reload, clearing everything
 * costs the saved computers and their credentials. The confirm dialog states
 * the second consequence in one line — the design spec forbids a paragraph
 * here, and a user who has just lost their pairing needs to know why.
 */
function MobileStorageSettings({ onCleared, bare }: { onCleared(): void; bare?: boolean }): ReactNode {
	const [bytes, setBytes] = useState<number | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [done, setDone] = useState(false);

	useEffect(() => {
		void cacheFootprint().then(setBytes);
	}, []);

	const clearCache = (): void => {
		void (async () => {
			try {
				if (typeof caches !== "undefined") {
					const names = await caches.keys();
					await Promise.all(names.map(name => caches.delete(name)));
				}
			} catch {
				// best effort — a cache that refuses to clear is not worth an error state
			}
			setBytes(0);
			setDone(true);
			onCleared();
		})();
	};

	const clearAll = (): void => {
		setConfirmOpen(false);
		void (async () => {
			await clearCache();
			try {
				const keys = Object.keys(localStorage);
				for (const key of keys) {
					if (key.startsWith("musepi") || key.startsWith("omp")) localStorage.removeItem(key);
				}
			} catch {
				// storage unavailable — nothing further to remove
			}
			setDone(true);
			onCleared();
		})();
	};

	return (
		<section
			className="sh-mobile-settings-section"
			data-tile="storage"
			aria-labelledby={bare === true ? undefined : "mobile-storage-title"}
		>
			{/* On its own page the sub-page's h2 is already the heading; repeating
			 * it as an h3 puts the same words on two lines. */}
			{bare !== true && <h3 id="mobile-storage-title">{t("settings.mobile.storage")}</h3>}
			<div className="sh-setting-group">
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.cacheUsed")}</span>
					<span className="sh-mobile-setting-value">{bytes === null ? "—" : formatBytes(bytes)}</span>
				</div>
				<button type="button" className="sh-mobile-setting-row" onClick={clearCache}>
					<span className="sh-setting-label">
						{t("settings.mobile.clearCache")}
						<small className="sh-setting-hint">{t("settings.mobile.clearCacheHint")}</small>
					</span>
					{done && <span className="sh-mobile-setting-value">{t("settings.mobile.cleared")}</span>}
				</button>
				<button
					type="button"
					className="sh-mobile-setting-row sh-mobile-setting-row--danger"
					onClick={() => setConfirmOpen(true)}
				>
					<span className="sh-setting-label">
						{t("settings.mobile.clearAll")}
						<small className="sh-setting-hint">{t("settings.mobile.clearAllHint")}</small>
					</span>
				</button>
			</div>
			{confirmOpen && (
				<div className="sh-mobile-confirm" role="alertdialog" aria-labelledby="mobile-clear-title">
					<p id="mobile-clear-title" className="sh-mobile-confirm-title">
						{t("settings.mobile.clearConfirmTitle")}
					</p>
					<p className="sh-mobile-confirm-body">{t("settings.mobile.clearConfirmBody")}</p>
					<div className="sh-mobile-confirm-actions">
						<button type="button" className="sh-btn" onClick={() => setConfirmOpen(false)}>
							{t("settings.cancel")}
						</button>
						<button type="button" className="sh-btn sh-btn-danger" onClick={clearAll}>
							{t("settings.mobile.clearConfirmAction")}
						</button>
					</div>
				</div>
			)}
		</section>
	);
}

/** Version, platform and a diagnostics copy — the three things a support
 *  thread asks for first. */
function MobileAboutSettings({
	link,
	onOpenGuide,
	bare,
}: {
	link: string;
	onOpenGuide?(): void;
	bare?: boolean;
}): ReactNode {
	const [copied, setCopied] = useState(false);
	const version = useAppVersion();
	const platform = isHarmonyShell()
		? t("settings.mobile.platformHarmony")
		: isNativeShell()
			? t("settings.mobile.platformAndroid")
			: t("settings.mobile.platformWeb");

	const copyDiagnostics = (): void => {
		const lines = [
			`version: ${version !== "" ? version : "dev"}`,
			`platform: ${platform}`,
			`userAgent: ${navigator.userAgent}`,
			`link: ${link ? `${link.split(".")[0]}…` : "none"}`,
			`secure: ${window.isSecureContext === true}`,
			`storage: ${(() => {
				try {
					return localStorage.length;
				} catch {
					return "unavailable";
				}
			})()}`,
		];
		void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1600);
		});
	};

	return (
		<section
			className="sh-mobile-settings-section"
			data-tile="about"
			aria-labelledby={bare === true ? undefined : "mobile-about-title"}
		>
			{bare !== true && <h3 id="mobile-about-title">{t("settings.mobile.about")}</h3>}
			<div className="sh-setting-group">
				{onOpenGuide && (
					<SettingsNavRow
						icon={Sparkles}
						tile="accent"
						label={t("shell.guide.howMusepiWorks")}
						hint={t("shell.guide.howMusepiWorksHint")}
						onOpen={onOpenGuide}
					/>
				)}
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.version")}</span>
					<span className="sh-mobile-setting-value">{version !== "" ? version : "—"}</span>
				</div>
				<div className="sh-mobile-setting-row">
					<span className="sh-setting-label">{t("settings.mobile.platform")}</span>
					<span className="sh-mobile-setting-value">{platform}</span>
				</div>
				<button type="button" className="sh-mobile-setting-row" onClick={copyDiagnostics}>
					<span className="sh-setting-label">{t("settings.mobile.copyDiagnostics")}</span>
					{copied && <span className="sh-mobile-setting-value">{t("settings.mobile.diagnosticsCopied")}</span>}
				</button>
			</div>
		</section>
	);
}

/** Detail pane for the 2-column tablet / foldable / PC settings layout.
 *  Defined above `MobileSettings` so the hub list stays pure navigation. */
function SettingsDetailPane({
	activePage,
	client,
	currentLink,
	localRuntimeLabel,
	voiceEngine,
	cacheLabel,
	version,
	onConnect,
	onOpenGuide,
}: {
	activePage: SettingsPage;
	client?: SessionClient | null;
	currentLink: string;
	localRuntimeLabel: string;
	voiceEngine: string;
	cacheLabel: string;
	version: string;
	onConnect?(link: string, name: string): void;
	onOpenGuide(): void;
}): ReactNode {
	const title =
		activePage === "voice"
			? t("settings.voice")
			: activePage === "storage"
				? t("settings.mobile.storage")
				: activePage === "about"
					? t("settings.mobile.about")
					: t("settings.localLinux.title");
	const heroBadge =
		activePage === "voice"
			? voiceEngine
			: activePage === "storage"
				? cacheLabel
				: activePage === "about"
					? version || undefined
					: localRuntimeLabel;

	return (
		<aside className="ms-settings-detail" aria-label={title} data-detail-page={activePage}>
			<div className="ms-settings-detail-inner">
				<header className="ms-settings-detail-head">
					<h2>{title}</h2>
				</header>
				<SettingsHeroCard variant={activePage} badge={heroBadge} />
				<div className="ms-settings-detail-body">
					{activePage === "voice" && client ? (
						<div className="sh-settings-subpage ms-settings-detail-subpage">
							<VoicePanel client={client} />
						</div>
					) : activePage === "storage" ? (
						<MobileStorageSettings onCleared={() => {}} bare />
					) : activePage === "about" ? (
						<MobileAboutSettings link={currentLink} onOpenGuide={onOpenGuide} bare />
					) : (
						<LocalRuntimePanel currentLink={currentLink} onConnect={onConnect} bare />
					)}
				</div>
			</div>
		</aside>
	);
}

/** Full-screen mobile settings. Controls reuse the same preferences and host
 *  store as the connect screen and desktop header. */
export function MobileSettings({
	client,
	currentLink = "",
	phase,
	onSwitchTo,
	onConnectHost,
	onLeave,
}: {
	/** Absent on the connect screen: the settings tab then still manages saved
	 * computers (they live locally), but has no live session to talk to. */
	client?: SessionClient | null;
	currentLink?: string;
	phase?: ConnectionPhase;
	onSwitchTo?(link: string, name: string): void;
	/** Connect to a saved computer while nothing is connected. */
	onConnectHost?(link: string, name: string): void;
	onLeave?(): void;
}): ReactNode {
	// The hub is the page; a sub-page replaces the list. The Android back key
	// closes the sub-page before it reaches the tab bar, so one press never
	// leaves two layers (lib/back-stack's contract).
	const [page, setPage] = useState<SettingsPage | null>(null);
	const [onboardingOpen, setOnboardingOpen] = useState(false);
	const [requireAuth, setRequireAuth] = useState<boolean>(readRequireAuthPref);
	const [authAvailable, setAuthAvailable] = useState<boolean>(false);
	const openGuide = useCallback((): void => setOnboardingOpen(true), []);
	// Kept in a callback so the layer registers once per `active` change rather
	// than on every render (useBackLayer stores the handler in a ref).
	const closePage = useCallback((): boolean => {
		setPage(null);
		return true;
	}, []);
	const closeOnboarding = useCallback((): boolean => {
		setOnboardingOpen(false);
		return true;
	}, []);
	// Priority 65, ABOVE the panel's own 60 (app.tsx). The sub-page is one
	// layer deeper than the panel that hosts it, and `dispatchBack()` runs the
	// highest priority first — at 55 the panel consumed the press before the
	// sub-page saw it, so one back key closed BOTH layers and landed on the
	// transcript. Measured on device: `subPage: false` and `hub: false` from a
	// single press.
	useBackLayer(65, page !== null, closePage);
	useBackLayer(75, onboardingOpen, closeOnboarding);

	useEffect(() => {
		const onOpenOnboarding = (): void => setOnboardingOpen(true);
		window.addEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
		return () => window.removeEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
	}, []);

	useEffect(() => {
		let alive = true;
		void isSystemAuthAvailable().then(available => {
			if (alive) setAuthAvailable(available);
		});
		return () => {
			alive = false;
		};
	}, []);

	// Read before the sub-page returns below: a hook after a conditional return
	// changes the hook order between the hub and a sub-page, which React treats
	// as a different component.
	const voiceEngine = useVoiceEngineLabel();
	const cacheLabel = useCacheFootprintLabel();
	const version = useAppVersion();
	const localRuntimeLabel = useLocalRuntimeRowLabel();
	const isWide = useIsWideSettingsViewport();
	const connectHandler = client && onSwitchTo ? onSwitchTo : onConnectHost;
	const guardedConnectHandler = useCallback(
		(link: string, name: string): void => {
			if (!connectHandler) return;
			if (!readRequireAuthPref()) {
				connectHandler(link, name);
				return;
			}
			void requireSystemAuthIfEnabled({
				title: t("shell.security.authPromptTitle"),
				subtitle: t("shell.security.authPromptSubtitle"),
			}).then(result => {
				if (result.authenticated) {
					connectHandler(link, name);
				} else {
					hapticSemantic("error");
				}
			});
		},
		[connectHandler],
	);
	const computerConnectHandler = connectHandler ? guardedConnectHandler : undefined;
	const activeDetailPage: SettingsPage = page === "voice" && !client ? "local-linux" : (page ?? "local-linux");

	if (!isWide) {
		if (page === "voice" && client) {
			return (
				<SettingsSubPage title={t("settings.voice")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="voice" badge={voiceEngine} />
					<VoicePanel client={client} />
				</SettingsSubPage>
			);
		}
		if (page === "local-linux") {
			return (
				<SettingsSubPage title={t("settings.localLinux.title")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="local-linux" badge={localRuntimeLabel} />
					<LocalRuntimePanel currentLink={currentLink} onConnect={connectHandler} bare />
				</SettingsSubPage>
			);
		}
		if (page === "storage") {
			return (
				<SettingsSubPage title={t("settings.mobile.storage")} onBack={() => setPage(null)}>
					<SettingsHeroCard variant="storage" badge={cacheLabel} />
					<MobileStorageSettings onCleared={() => {}} bare />
				</SettingsSubPage>
			);
		}
		if (page === "about") {
			return (
				<>
					<SettingsSubPage title={t("settings.mobile.about")} onBack={() => setPage(null)}>
						<SettingsHeroCard variant="about" badge={version || undefined} />
						<MobileAboutSettings link={currentLink} onOpenGuide={openGuide} bare />
					</SettingsSubPage>
					{onboardingOpen && <MobileOnboarding onComplete={() => setOnboardingOpen(false)} />}
				</>
			);
		}
	}

	return (
		<div
			className="sh-mobile-settings"
			data-layout={isWide ? "split" : "single"}
			role="region"
			aria-label={t("settings.settings")}
		>
			<div className="ms-settings-master">
				{isWide && (
					<header className="ms-settings-master-head">
						<h1>{t("settings.settings")}</h1>
					</header>
				)}
				<section
					className="sh-mobile-settings-section"
					data-tile="appearance"
					aria-labelledby="mobile-appearance-title"
				>
					<h3 id="mobile-appearance-title">{t("settings.appearance")}</h3>
					<SettingsHeroCard variant="appearance" compact />
					<div className="sh-setting-group">
						<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
							<SettingLabel label={t("settings.theme")} icon={SunMoon} tile="theme" />
							<ThemeToggle />
						</div>
						<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
							<SettingLabel label={t("settings.accent")} icon={Palette} tile="accent" />
							<AccentSwatches />
						</div>
						<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
							<SettingLabel label={t("settings.interfaceFontSize")} icon={Type} tile="font" />
							<InterfaceFontSizeControl />
						</div>
						<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
							<SettingLabel label={t("settings.language")} icon={Languages} tile="language" />
							<MobileLanguageControl />
						</div>
						{isHarmonyShell() && (
							<div className="sh-mobile-setting-row sh-mobile-setting-row--stack">
								<span className="sh-setting-label">
									{t("settings.tabBarMaterial")}
									<small className="sh-setting-hint">{t("settings.materialHint")}</small>
								</span>
								<TabBarMaterialControl />
							</div>
						)}
					</div>
				</section>

				{/* Saved computers are local, so this section never depends on a live
				 * session: the moment a user needs it most is right after a failed
				 * connect. It also replaces the header switcher on phones — one list,
				 * one place, whether or not anything is connected. */}
				<section className="sh-mobile-settings-section" data-tile="computers" aria-labelledby="mobile-hosts-title">
					<h3 id="mobile-hosts-title">
						{t("settings.manageHosts")}
						{phase === "live" || phase === "workspace" ? (
							<span className="sh-setting-section-note">{t("transcript.connected")}</span>
						) : null}
					</h3>
					<SettingsHeroCard
						variant="computers"
						badge={phase === "live" || phase === "workspace" ? t("transcript.connected") : undefined}
						compact
					/>
					<div className="sh-setting-group">
						<MobileComputers currentLink={currentLink} onConnect={computerConnectHandler} onLeave={onLeave} />
						{(authAvailable || requireAuth) && (
							<SettingSwitch
								label={t("shell.security.requireAuth")}
								hint={t("shell.security.requireAuthHint")}
								icon={ShieldCheck}
								tile="computers"
								checked={requireAuth}
								onChange={next => {
									hapticSemantic("toggle");
									setRequireAuth(next);
									writeRequireAuthPref(next);
								}}
							/>
						)}
					</div>
				</section>

				{/* One group for all navigation destinations so every row carries its
				 * live readout on the right and opens in the right detail pane (>= 720px)
				 * or as a pushed sub-page on portrait phones (< 720px). */}
				<section className="sh-mobile-settings-section" data-tile="general" aria-labelledby="mobile-general-title">
					<h3 id="mobile-general-title">{t("settings.general")}</h3>
					<div className="sh-setting-group">
						<SettingsNavRow
							icon={Terminal}
							tile="local-linux"
							label={t("settings.localLinux.navTitle")}
							hint={t("settings.localLinux.navHint")}
							value={localRuntimeLabel}
							active={isWide && activeDetailPage === "local-linux"}
							onOpen={() => setPage("local-linux")}
						/>
						{client && (
							<SettingsNavRow
								icon={AudioLines}
								tile="voice"
								label={t("settings.voice")}
								value={voiceEngine}
								active={isWide && activeDetailPage === "voice"}
								onOpen={() => setPage("voice")}
							/>
						)}
						<SettingsNavRow
							icon={Database}
							tile="storage"
							label={t("settings.mobile.storage")}
							value={cacheLabel}
							active={isWide && activeDetailPage === "storage"}
							onOpen={() => setPage("storage")}
						/>
						<SettingsNavRow
							icon={Sparkles}
							tile="accent"
							label={t("shell.guide.howMusepiWorks")}
							hint={t("shell.guide.howMusepiWorksHint")}
							onOpen={openGuide}
						/>
						<SettingsNavRow
							icon={Info}
							tile="about"
							label={t("settings.mobile.about")}
							value={version !== "" ? version : undefined}
							active={isWide && activeDetailPage === "about"}
							onOpen={() => setPage("about")}
						/>
					</div>
				</section>

				<MobileNotificationSettings />

				{onLeave && (
					<button type="button" className="sh-mobile-disconnect" onClick={onLeave}>
						<LogOut size={17} aria-hidden />
						<span>{t("settings.disconnect2")}</span>
					</button>
				)}
			</div>

			{isWide && (
				<>
					<div className="ms-settings-divider" aria-hidden="true">
						<span className="ms-settings-divider-grip" />
					</div>
					<SettingsDetailPane
						activePage={activeDetailPage}
						client={client}
						currentLink={currentLink}
						localRuntimeLabel={localRuntimeLabel}
						voiceEngine={voiceEngine}
						cacheLabel={cacheLabel}
						version={version}
						onConnect={connectHandler}
						onOpenGuide={openGuide}
					/>
				</>
			)}
			{onboardingOpen && <MobileOnboarding onComplete={() => setOnboardingOpen(false)} />}
		</div>
	);
}
