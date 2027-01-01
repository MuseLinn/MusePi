import { Disclosure, ScrollEdgeBlur, useScrollShadow } from "@musepi/client-ui-primitives/client";
import {
	ArrowUpRight,
	Check,
	ChevronRight,
	KeyRound,
	Link2,
	Monitor,
	Pencil,
	Plug,
	Plus,
	RefreshCw,
	ScanLine,
	Server,
	Smartphone,
	Terminal,
	Wifi,
	X,
} from "lucide-react";
import type { CSSProperties, FormEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t, tLoose } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { useBackLayer } from "../../lib/back-stack";
import { consumeNativeAuthVerified, readRequireAuthPref, requireSystemAuthIfEnabled } from "../../lib/biometric-auth";
import { isHarmonyShell, isNativeShell } from "../../lib/capacitor";
import type { ConnectionPhase } from "../../lib/client";
import { formatWhen } from "../../lib/format";
import { hapticSemantic } from "../../lib/haptics";
import {
	hostIdForLink,
	HOSTS_CHANGED_EVENT,
	hostSubtitle,
	loadResolvedHosts,
	removeHost,
	renameHost,
	type ResolvedHost,
} from "../../lib/hosts";
import {
	type DiscoveredHost,
	type LanDiscoveryHandle,
	startLanDiscovery,
	upsertDiscovered,
} from "../../lib/lan-discovery";
import { type LanPairRequestHandle, startLanPairRequest } from "../../lib/lan-pair-request";
import {
	DEFAULT_LOCAL_RUNTIME_PORTS,
	isLocalRuntimeLink,
	LOCAL_RUNTIME_STATUS_EVENT,
	type LocalRuntimeFetch,
	type LocalRuntimeProbeResult,
	probeLocalLinuxDaemon,
	publishLocalRuntimeStatus,
	readSavedLocalRuntimePort,
} from "../../lib/local-runtime";
import { secureGet, secureSet } from "../../lib/secure-store";
import { onNativeConnectIntent } from "../../lib/shell-bridge";
import { canScanQr } from "../../lib/surface";
import { useCollapseHeight } from "../../lib/use-collapse";
import { AccentToggle } from "./AccentToggle";
import { BlurText } from "./BlurText";
import { HostManager } from "./HostManager";
import { LanguageToggle } from "./LanguageToggle";
import { LocalRuntimePanel } from "./LocalRuntimePanel";
import { isMobileOnboardingDone, MOBILE_ONBOARDING_OPEN_EVENT, MobileOnboarding } from "./MobileOnboarding";
import { MuseBrandMark } from "./MuseBrandMark";
import { pressableProps } from "./Pressable";
import { QrScanner } from "./QrScanner";
import { ThemeToggle } from "./ThemeToggle";

export interface PushPairState {
	phase: "requesting" | "pending" | "approved" | "rejected" | "expired" | "error";
	host: DiscoveredHost;
	verifyCode?: string;
	expiresAt?: number;
	message?: string;
}

export interface ConnectScreenProps {
	defaultName: string;
	/** Deep-link fragment (a full collab link) pre-fills the input so a failed auto-connect still shows what to join. */
	defaultLink?: string;
	/** Active session link when viewing Connect as a destination, so Local Linux displays a Connected state. */
	currentLink?: string;
	error: string | null;
	/** Live connection phase while a handshake is in flight or has ended. */
	connectPhase?: ConnectionPhase | null;
	/** Ended/disconnect reason surfaced when the handshake fails before going live. */
	connectEndedReason?: string | null;
	/** Sanitized target label (host:port) shown in the connecting progress card. */
	connectTarget?: string | null;
	/** Cancel an in-flight connection attempt (calls `leave()`). */
	onCancelConnect?: () => void;
	/** Label of the previously working host when switching/pairing fails. */
	returnHostLabel?: string | null;
	/** Return to the previously working host in one tap. */
	onReturnToPreviousHost?: () => void;
	onConnect(link: string, name: string): void;
	/**
	 * Rendered as a tab DESTINATION while a session is live, not as the
	 * first-run wall.
	 *
	 * The two are different screens with the same markup: as a wall it may be
	 * dismissed ("skip"), because everything behind it is empty anyway; as a
	 * destination there is nothing to skip — you are already connected, and the
	 * reason you came here is to switch computers. `skipped` is persisted, so
	 * without this flag a returning user who had once dismissed the wall would
	 * find a collapsed card here instead of the saved computers.
	 */
	destination?: boolean;
	/** Optional Local Linux loopback probe overrides (primarily for tests). */
	localRuntimePorts?: readonly number[];
	localRuntimeFetch?: LocalRuntimeFetch;
	localRuntimeAutoProbe?: boolean;
	localRuntimeTimeoutMs?: number;
	/** Deterministic previews for gui-probe visual tests. */
	previewDiscoveredHosts?: readonly DiscoveredHost[];
	previewPushPair?: PushPairState | null;
}

export const PAIR_HOST_KEY = "musepi.collab.pairHost";
export const SKIP_KEY = "musepi.collab.skipped";
/** Pre-rename spelling; read so a device that skipped earlier stays skipped. */
export const LEGACY_SKIP_KEY = "omp-collab-skipped";

/** Pair endpoint port (daemon server.ts PAIR_PORT). */
const PAIR_PORT = 8301;

/**
 * A typed computer address as `host[:port]`.
 *
 * People paste what they see — `http://192.168.1.7`, a URL with a path, a
 * trailing slash — and the old `host.includes(":")` test turned those into
 * `ws://http://…` or `ws://1.2.3.4/:8301`, which threw a raw SyntaxError. Only
 * the host (and an explicit port) identify the pair endpoint, so the rest is
 * stripped here and the result is validated before a socket is opened.
 */
export function normalizePairHost(raw: string): string | null {
	let value = raw.trim();
	if (!value) return null;
	value = value.replace(/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//, "");
	const [authority] = value.split(/[/?#]/, 1);
	if (!authority) return null;
	// IPv6 literals keep their brackets; everything else allows one optional port.
	const match = /^(\[[0-9a-fA-F:]+\]|[^:\s]+)(?::(\d{1,5}))?$/.exec(authority);
	if (!match) return null;
	const host = match[1]!;
	const port = match[2] ?? String(PAIR_PORT);
	return `${host}:${port}`;
}

const SCANNED_LINK_SCHEME_RE = /^(wss?|https?|musepi-host):\/\//i;
const SCHEMELESS_ROOM_RE = /^[A-Za-z0-9.-]+(?::\d{1,5})?\/r\/[A-Za-z0-9_-]{10,64}/;

/**
 * The collab or direct-host link behind a scanned code, or null.
 *
 * A camera scans whatever is in front of it — a Wi-Fi join code, a product
 * barcode — and only MusePi transport links survive. Unwraps both
 * `musepi://connect?link=...` / `?url=...` and Desktop's
 * `musepi://pair?v=1&n=...&u=...&t=...`, plus direct `musepi-host://`,
 * `ws(s)://`, `http(s)://`, and scheme-less `host[:port]/r/<roomId>` links.
 */
export function linkFromScannedCode(raw: string): string | null {
	const value = raw.trim();
	if (!value) return null;
	try {
		const url = new URL(value);
		if (url.protocol === "musepi:") {
			if (url.hostname === "pair" || url.pathname === "//pair" || url.pathname === "/pair") {
				const primary = url.searchParams.get("u")?.trim() ?? "";
				if (!primary || !SCANNED_LINK_SCHEME_RE.test(primary)) return null;
				const token = url.searchParams.get("t")?.trim();
				if (!token) return primary;
				try {
					const target = new URL(primary);
					if (!target.searchParams.has("token")) target.searchParams.set("token", token);
					return target.toString();
				} catch {
					return primary;
				}
			}
			if (url.hostname === "connect" || url.pathname === "//connect" || url.pathname === "/connect") {
				const link = (url.searchParams.get("link") ?? url.searchParams.get("url"))?.trim() ?? "";
				return link && (SCANNED_LINK_SCHEME_RE.test(link) || SCHEMELESS_ROOM_RE.test(link)) ? link : null;
			}
			return null;
		}
		if (
			url.protocol === "musepi-host:" ||
			url.protocol === "ws:" ||
			url.protocol === "wss:" ||
			url.protocol === "http:" ||
			url.protocol === "https:"
		) {
			return value;
		}
		return null;
	} catch {
		return SCHEMELESS_ROOM_RE.test(value) ? value : null;
	}
}

/** True when two IPv4 private addresses appear to be on different /24 subnets. */
export function isSubnetMismatch(a: string | null | undefined, b: string | null | undefined): boolean {
	const parse = (raw: string | null | undefined): number[] | null => {
		if (!raw) return null;
		let host = raw.trim();
		try {
			if (host.includes("://")) host = new URL(host).hostname;
			else host = host.split(/[/?#]/, 1)[0]!.replace(/:\d+$/, "");
		} catch {
			return null;
		}
		const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
		if (!match) return null;
		const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
		const privateLan =
			octets[0] === 10 ||
			(octets[0] === 192 && octets[1] === 168) ||
			(octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31);
		return privateLan ? octets : null;
	};
	const first = parse(a);
	const second = parse(b);
	if (!first || !second) return false;
	return first[0] !== second[0] || first[1] !== second[1] || first[2] !== second[2];
}

/** Map a raw connection/handshake failure into actionable localized guidance. */
export function formatActionableConnectError(raw: string): string {
	const text = raw.trim();
	if (!text) return "";
	if (text === t("shell.security.authFailed")) {
		return text;
	}
	const lower = text.toLowerCase();
	if (lower.includes("device revoked") || lower.includes("device_revoked") || lower === "revoked") {
		return t("tools.connectDiagRevoked");
	}
	if (
		lower.includes("too many pair") ||
		lower.includes("too many attempts") ||
		lower.includes("rate limit") ||
		lower.includes("429")
	) {
		return t("tools.connectDiagRateLimited");
	}
	if (
		lower.includes("err_cert") ||
		lower.includes("certificate") ||
		lower.includes("tls") ||
		lower.includes("ssl") ||
		lower.includes("cert_")
	) {
		return t("tools.connectDiagTls");
	}
	if (lower.includes("subnet") || lower.includes("different network")) {
		return t("tools.connectDiagSubnet");
	}
	if (lower.includes("loopback") || (lower.includes("127.0.0.1") && lower.includes("unreachable"))) {
		return t("tools.connectDiagLoopback");
	}
	if (
		lower.includes("unreachable") ||
		lower.includes("econnrefused") ||
		lower.includes("failed to fetch") ||
		lower.includes("network") ||
		lower.includes("timed out") ||
		lower.includes("timeout")
	) {
		return t("settings.connectDiagUnreachable");
	}
	if (
		lower.includes("invalid") ||
		lower.includes("expired") ||
		lower.includes("not found") ||
		lower.includes("no such room") ||
		lower.includes("room") ||
		lower.includes("404")
	) {
		return t("settings.connectDiagInvalidCode");
	}
	if (
		lower.includes("unauthorized") ||
		lower.includes("forbidden") ||
		lower.includes("token") ||
		lower.includes("auth") ||
		lower.includes("401") ||
		lower.includes("403")
	) {
		return t("settings.connectDiagUnauthorized");
	}
	if (
		lower.includes("connection closed") ||
		lower.includes("connection lost") ||
		lower.includes("disconnected") ||
		lower.includes("closed")
	) {
		return t("settings.connectDiagClosed");
	}
	return tLoose(text);
}

/**
 * The pair host implied by where this page was served from, or null.
 *
 * A phone that opened the LAN page (`http://192.168.x.x:…`) is by definition
 * on the same network as that computer, so the pair form can start filled
 * instead of asking the user to retype an address they are already talking
 * to — the web-reachable slice of nearby-device pairing (comma's BLE
 * discovery needs a native radio; a browser page cannot scan, but it does
 * know its own origin). Only loopback/private/LAN origins qualify.
 */
export function pairHostFromLocationHref(href: string): string | null {
	let hostname: string;
	try {
		hostname = new URL(href).hostname;
	} catch {
		return null;
	}
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
	if (hostname === "localhost" || hostname.endsWith(".local")) return hostname;
	if (!ipv4) return null;
	const a = Number(ipv4[1]);
	const b = Number(ipv4[2]);
	const privateLan =
		a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
	return privateLan ? hostname : null;
}

/** Hostname (no port) of a saved candidate address, for pair-form quick picks. */
export function candidateHostname(address: string): string | null {
	try {
		return new URL(address.replace(/^wss?:/, "http:")).hostname || null;
	} catch {
		return null;
	}
}

/** Resolve a 6-digit pair code against the daemon's LAN pair endpoint
 *  (pair.resolve) to obtain the full collab webLink. */
export function resolvePairCodeOnLan(code: string, host: string): Promise<string> {
	const origin = normalizePairHost(host);
	if (!origin) return Promise.reject(new Error(t("settings.cannotReachComputerSame")));
	const url = `ws://${origin}`;
	return new Promise<string>((resolve, reject) => {
		let ws: WebSocket;
		try {
			ws = new WebSocket(url);
		} catch {
			reject(new Error(t("settings.cannotReachComputerSame")));
			return;
		}
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error(t("settings.pairCodeTimedOut")));
		}, 6000);
		ws.onopen = () => ws.send(JSON.stringify({ method: "pair.resolve", params: { code } }));
		ws.onmessage = e => {
			clearTimeout(timer);
			ws.close();
			try {
				const msg = JSON.parse(String(e.data)) as {
					result?: { webLink?: string };
					error?: { message?: string };
				};
				if (msg.result?.webLink) resolve(msg.result.webLink);
				else reject(new Error(msg.error?.message ?? t("settings.invalidExpiredPairCode")));
			} catch {
				reject(new Error(t("settings.invalidPairResponse")));
			}
		};
		ws.onerror = () => {
			clearTimeout(timer);
			reject(new Error(t("settings.cannotReachComputerSame")));
		};
	});
}

function SavedComputers({
	hosts,
	currentHostId,
	onConnect,
	onRemove,
	onRename,
	onOpenManager,
	onAddNew,
}: {
	hosts: readonly ResolvedHost[];
	currentHostId: string | null;
	onConnect(host: ResolvedHost): void;
	onRemove(id: string): void;
	onRename(id: string, label: string): void;
	onOpenManager(): void;
	onAddNew(): void;
}): ReactNode {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	// Escape cancels the rename; the blur that follows unmount must not then
	// commit the cancelled draft.
	const renameCancelled = useRef(false);
	const commitRename = (id: string): void => {
		setEditingId(null);
		if (renameCancelled.current) {
			renameCancelled.current = false;
			return;
		}
		onRename(id, draft);
	};
	return (
		<section
			className="sh-connect-recent sh-connect-instances"
			data-multi-instance-card="true"
			aria-label={t("shell.multiInstanceTitle")}
		>
			<div className="sh-connect-section-head">
				<span className="sh-connect-section-title">
					<Server size={14} aria-hidden="true" />
					<span className="sh-field-label">{t("shell.multiInstanceTitle")}</span>
					<span className="sh-connect-count">{hosts.length}</span>
				</span>
				<button
					type="button"
					className="sh-connect-manage-btn"
					data-open-host-manager="true"
					onClick={() => {
						hapticSemantic("tap");
						onOpenManager();
					}}
					{...pressableProps()}
				>
					<span>{t("shell.multiInstanceManage")}</span>
					<ChevronRight size={14} aria-hidden="true" />
				</button>
			</div>
			<div className="sh-connect-recent-list">
				{hosts.length === 0 ? (
					<div className="sh-connect-instances-empty">
						<p className="sh-connect-instances-empty-text">{t("shell.multiInstanceEmpty")}</p>
					</div>
				) : (
					hosts.map((host, index) => {
						const subtitle = hostSubtitle(host);
						const used = formatWhen(host.lastUsedAt);
						const editing = editingId === host.id;
						const isCurrent = currentHostId !== null && host.id === currentHostId;
						return (
							<div
								key={host.id}
								data-instance-id={host.id}
								data-instance-status={isCurrent ? "connected" : "saved"}
								className={`sh-connect-recent-item${index === 0 ? " sh-connect-recent-item--primary" : ""}${isCurrent ? " sh-connect-recent-item--active" : ""}`}
							>
								{editing ? (
									<form
										className="sh-connect-recent-edit"
										onSubmit={e => {
											e.preventDefault();
											commitRename(host.id);
										}}
									>
										<input
											autoFocus
											className="sh-input"
											value={draft}
											maxLength={40}
											aria-label={t("settings.hostName")}
											onChange={e => setDraft(e.target.value)}
											onBlur={() => commitRename(host.id)}
											onKeyDown={e => {
												if (e.key === "Escape") {
													e.preventDefault();
													renameCancelled.current = true;
													setEditingId(null);
												}
											}}
										/>
									</form>
								) : (
									<button
										type="button"
										className="sh-connect-recent-main"
										title={`${host.label}${subtitle ? ` · ${subtitle}` : ""}${used ? ` · ${used}` : ""}`}
										onClick={() => onConnect(host)}
										{...pressableProps({ tone: "strong" })}
									>
										<span className="sh-connect-recent-icon" aria-hidden="true">
											<Monitor size={18} />
										</span>
										<span className="sh-connect-recent-copy">
											<span className="sh-connect-recent-head">
												<span className="sh-connect-recent-name">{host.label}</span>
												<span
													className={`sh-connect-instance-pill${isCurrent ? " sh-connect-instance-pill--live" : ""}`}
												>
													{isCurrent ? t("shell.multiInstanceOnline") : t("shell.multiInstanceSaved")}
												</span>
											</span>
											{(subtitle !== "" || used !== "") && (
												<span className="sh-connect-recent-link">
													{subtitle}
													{subtitle !== "" && used !== "" ? " · " : ""}
													{used}
												</span>
											)}
										</span>
									</button>
								)}
								{!editing && (
									<div className="sh-connect-recent-acts">
										<button
											type="button"
											className="sh-connect-recent-act sh-connect-recent-rename"
											title={t("settings.rename")}
											aria-label={`${t("settings.rename")} ${host.label}`}
											onClick={() => {
												setDraft(host.label);
												renameCancelled.current = false;
												setEditingId(host.id);
											}}
											{...pressableProps()}
										>
											<Pencil size={14} aria-hidden="true" />
										</button>
										<button
											type="button"
											className="sh-connect-recent-act sh-connect-recent-rm"
											title={t("general.remove")}
											aria-label={`${t("general.remove")} ${host.label}`}
											onClick={() => onRemove(host.id)}
											{...pressableProps()}
										>
											<X size={15} aria-hidden="true" />
										</button>
									</div>
								)}
							</div>
						);
					})
				)}
				<button
					type="button"
					className="sh-connect-add-instance"
					data-add-instance="true"
					onClick={() => {
						hapticSemantic("tap");
						onAddNew();
					}}
					{...pressableProps()}
				>
					<Plus size={15} aria-hidden="true" />
					<span>{t("shell.multiInstanceAdd")}</span>
				</button>
			</div>
		</section>
	);
}

export function isLoopbackConnectTarget(target: string): boolean {
	try {
		const host = new URL(target).hostname.toLowerCase();
		return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
	} catch {
		return false;
	}
}

/** Remote-workspace entry point. Saved computers are the fastest route;
 *  QR is the primary new-connection action, while pair codes and links are
 *  progressively disclosed alternatives. */
export function ConnectScreen({
	defaultName,
	defaultLink,
	currentLink = "",
	error,
	connectPhase = null,
	connectEndedReason = null,
	connectTarget = null,
	onCancelConnect,
	returnHostLabel = null,
	onReturnToPreviousHost,
	onConnect,
	destination = false,
	localRuntimePorts,
	localRuntimeFetch,
	localRuntimeAutoProbe = true,
	localRuntimeTimeoutMs,
	previewDiscoveredHosts,
	previewPushPair,
}: ConnectScreenProps): ReactNode {
	const [link, setLink] = useState(defaultLink ?? "");
	const [name, setName] = useState(defaultName);
	const [localError, setLocalError] = useState<string | null>(null);
	const [recent, setRecent] = useState<ResolvedHost[]>([]);
	const [pairCode, setPairCode] = useState("");
	const [pairHost, setPairHost] = useState("");
	const [pairBusy, setPairBusy] = useState(false);
	const [discovered, setDiscovered] = useState<DiscoveredHost[]>([]);
	const [discoveryLive, setDiscoveryLive] = useState(false);
	const [lanScanNonce, setLanScanNonce] = useState(0);
	const [lanRefreshing, setLanRefreshing] = useState(false);
	const [pushPair, setPushPair] = useState<PushPairState | null>(null);
	const [pushPairNow, setPushPairNow] = useState(() => Date.now());
	const [hostManagerOpen, setHostManagerOpen] = useState(false);
	const [openMethod, setOpenMethod] = useState<"pair" | "link" | null>(null);
	const [scanning, setScanning] = useState(false);
	const [offline, setOffline] = useState(typeof navigator !== "undefined" && !navigator.onLine);
	const [skipped, setSkipped] = useState(() => {
		try {
			return localStorage.getItem(SKIP_KEY) === "1" || localStorage.getItem(LEGACY_SKIP_KEY) === "1";
		} catch {
			return false;
		}
	});
	const [showOnboarding, setShowOnboarding] = useState(() => !destination && !isMobileOnboardingDone());
	const shouldProbeLocal =
		localRuntimeAutoProbe &&
		!isHarmonyShell() &&
		(localRuntimeFetch !== undefined || (typeof window !== "undefined" && window.location?.href !== "about:blank"));
	const [localProbing, setLocalProbing] = useState<boolean>(shouldProbeLocal);
	const [localRuntime, setLocalRuntime] = useState<LocalRuntimeProbeResult | null>(null);
	const [localGuideOpen, setLocalGuideOpen] = useState(false);
	const localProbeAbortRef = useRef<AbortController | null>(null);
	const connectScrollRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(connectScrollRef);
	const pushPairHandleRef = useRef<LanPairRequestHandle | null>(null);
	const pushPairApproveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const authInFlightRef = useRef(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			localProbeAbortRef.current?.abort();
			pushPairHandleRef.current?.cancel();
			pushPairHandleRef.current = null;
			if (pushPairApproveTimerRef.current) clearTimeout(pushPairApproveTimerRef.current);
		};
	}, []);

	const runLocalProbe = useCallback(async (): Promise<void> => {
		localProbeAbortRef.current?.abort();
		const controller = new AbortController();
		localProbeAbortRef.current = controller;
		setLocalProbing(true);
		try {
			const next = await probeLocalLinuxDaemon({
				ports: localRuntimePorts,
				timeoutMs: localRuntimeTimeoutMs,
				fetchImpl: localRuntimeFetch,
				signal: controller.signal,
			});
			if (!mountedRef.current || controller.signal.aborted) return;
			setLocalRuntime(next);
			publishLocalRuntimeStatus(next);
		} finally {
			if (mountedRef.current && !controller.signal.aborted) {
				setLocalProbing(false);
			}
		}
	}, [localRuntimePorts, localRuntimeTimeoutMs, localRuntimeFetch]);

	useEffect(() => {
		if (!shouldProbeLocal || showOnboarding) return;
		void runLocalProbe();
	}, [shouldProbeLocal, showOnboarding, runLocalProbe]);

	// Keep the Connect screen card synchronized when the inline LocalRuntimePanel
	// (or MobileSettings) re-probes or persists a custom loopback port.
	useEffect(() => {
		const onStatus = (event: Event): void => {
			const detail = (event as CustomEvent<LocalRuntimeProbeResult>).detail;
			if (detail) setLocalRuntime(detail);
		};
		window.addEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
		return () => window.removeEventListener(LOCAL_RUNTIME_STATUS_EVENT, onStatus);
	}, []);

	useEffect(() => {
		const onOpenOnboarding = (): void => setShowOnboarding(true);
		window.addEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
		return () => window.removeEventListener(MOBILE_ONBOARDING_OPEN_EVENT, onOpenOnboarding);
	}, []);
	// Accordion bodies stay mounted so open/close can animate height
	// (useCollapseHeight drives --h; see shell.css .sh-connect-collapse).
	const pairBodyRef = useRef<HTMLDivElement | null>(null);
	const linkBodyRef = useRef<HTMLDivElement | null>(null);
	const pairInputRef = useRef<HTMLInputElement | null>(null);
	const linkInputRef = useRef<HTMLInputElement | null>(null);
	useCollapseHeight(openMethod === "pair", pairBodyRef);
	useEffect(() => {
		if (openMethod === null) return;
		const timer = setTimeout(() => {
			if (openMethod === "pair") {
				pairInputRef.current?.focus({ preventScroll: true });
			} else if (openMethod === "link") {
				linkInputRef.current?.focus({ preventScroll: true });
			}
		}, 140);
		return () => clearTimeout(timer);
	}, [openMethod]);
	// Offline banner: the PWA shell stays readable from cache when the network
	// drops; make the state explicit so "paste a link" failures aren't a mystery.
	useEffect(() => {
		const on = (): void => setOffline(false);
		const off = (): void => setOffline(true);
		window.addEventListener("online", on);
		window.addEventListener("offline", off);
		return () => {
			window.removeEventListener("online", on);
			window.removeEventListener("offline", off);
		};
	}, []);
	// Subscribe this card to locale changes: every label below flows through
	// t(), which reads the store non-reactively — without a useLocale()
	// subscriber here, switching languages only re-renders the toggle button
	// and the rest of the guide keeps the old language until remount.
	useLocale();
	useCollapseHeight(openMethod === "link", linkBodyRef);

	// Resolve host credentials asynchronously; public metadata never contains
	// share keys. The same resolved records also drive startup restoration.
	useEffect(() => {
		let alive = true;
		void loadResolvedHosts().then(hosts => {
			if (alive) setRecent(hosts);
		});
		void secureGet(PAIR_HOST_KEY).then(host => {
			if (!alive) return;
			// No remembered pair host: the page's own LAN origin is the
			// likeliest computer (see pairHostFromLocationHref).
			setPairHost(
				host ??
					(!isNativeShell() && !isHarmonyShell() ? pairHostFromLocationHref(window.location.href) : null) ??
					"",
			);
		});
		return () => {
			alive = false;
		};
	}, []);

	// Always-on near-field LAN discovery while ConnectScreen is active (and
	// restartable on demand via the Refresh button). Unsupported browser shells
	// resolve null cleanly while still surfacing the LAN discovery card & hint.
	useEffect(() => {
		if (showOnboarding || (skipped && !destination)) {
			setDiscoveryLive(false);
			return;
		}
		let alive = true;
		let handle: LanDiscoveryHandle | null = null;
		void lanScanNonce;
		void startLanDiscovery(host => {
			if (alive) setDiscovered(current => upsertDiscovered(current, host));
		}).then(started => {
			if (!alive || !started) {
				started?.stop();
				if (alive) setDiscoveryLive(false);
				return;
			}
			handle = started;
			setDiscoveryLive(true);
		});
		return () => {
			alive = false;
			handle?.stop();
		};
	}, [showOnboarding, skipped, destination, lanScanNonce]);

	useEffect(() => {
		if (!lanRefreshing) return;
		const timer = setTimeout(() => setLanRefreshing(false), 650);
		return () => clearTimeout(timer);
	}, [lanRefreshing]);

	const refreshLanDiscovery = useCallback((): void => {
		hapticSemantic("tick");
		setLanRefreshing(true);
		setLanScanNonce(n => n + 1);
	}, []);

	// Re-sync saved host list whenever the expandable HostManager sheet closes
	// or the native HarmonyOS bridge renames/forgets a host.
	useEffect(() => {
		if (hostManagerOpen) return;
		let alive = true;
		const reload = (): void => {
			void loadResolvedHosts().then(hosts => {
				if (alive) setRecent(hosts);
			});
		};
		reload();
		window.addEventListener(HOSTS_CHANGED_EVENT, reload);
		return () => {
			alive = false;
			window.removeEventListener(HOSTS_CHANGED_EVENT, reload);
		};
	}, [hostManagerOpen]);

	const completeConnect = useCallback(
		(target: string, who: string): void => {
			// Recording (host list + URL hash) happens in App.connect's onWelcome
			// hook, so a failed connect never pollutes the saved hosts.
			onConnect(target, who);
			hapticSemantic("confirm");
			// The native sheet stays open until the page accepts the submission
			// (HarmonyOS): a rejected code or unreachable host has to stay editable.
			if (isHarmonyShell()) window.harmonyNative?.closeConnectSheet?.();
		},
		[onConnect],
	);

	const connect = useCallback(
		(target: string, who: string): void => {
			if (isLoopbackConnectTarget(target) || !readRequireAuthPref() || consumeNativeAuthVerified()) {
				completeConnect(target, who);
				return;
			}
			if (authInFlightRef.current) return;
			authInFlightRef.current = true;
			setLocalError(null);
			void requireSystemAuthIfEnabled({
				title: t("shell.security.authPromptTitle"),
				subtitle: t("shell.security.authPromptSubtitle"),
			})
				.then(result => {
					if (!mountedRef.current) return;
					if (!result.authenticated) {
						setLocalError(t("shell.security.authFailed"));
						hapticSemantic("error");
						return;
					}
					completeConnect(target, who);
				})
				.finally(() => {
					authInFlightRef.current = false;
				});
		},
		[completeConnect],
	);

	const forgetHost = async (id: string): Promise<void> => {
		await removeHost(id);
		setRecent(await loadResolvedHosts());
	};

	const renameSavedHost = (id: string, label: string): void => {
		renameHost(id, label);
		void loadResolvedHosts().then(setRecent);
	};

	const runPair = useCallback(
		async (rawCode: string, rawHost: string): Promise<void> => {
			const code = rawCode.trim();
			const host = rawHost.trim();
			if (!code || !host) {
				setLocalError(t("settings.enterPairCodeComputer"));
				return;
			}
			setPairBusy(true);
			setLocalError(null);
			try {
				const webLink = await resolvePairCodeOnLan(code, host);
				localStorage.setItem(PAIR_HOST_KEY, host);
				void secureSet(PAIR_HOST_KEY, host);
				connect(webLink, name.trim() || t("settings.myPhone"));
			} catch (err) {
				setLocalError(err instanceof Error ? err.message : String(err));
				hapticSemantic("error");
			} finally {
				setPairBusy(false);
			}
		},
		[connect, name],
	);

	const runLink = useCallback(
		(rawLink: string, rawName: string): void => {
			const trimmed = rawLink.trim();
			if (!trimmed) {
				setLocalError(t("shell.pasteJoinLinkFirst"));
				return;
			}
			setLocalError(null);
			connect(trimmed, rawName.trim() || t("settings.myPhone"));
		},
		[connect],
	);

	const resolvePair = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
		e.preventDefault();
		await runPair(pairCode, pairHost);
	};

	const submit = (e: FormEvent<HTMLFormElement>): void => {
		e.preventDefault();
		runLink(link, name);
	};

	// HarmonyOS renders the connect form natively; push this mounted screen's
	// UI-aware handlers onto the shared bridge stack so App's fallback stays
	// intact once this screen unmounts (e.g. while disconnected on the chat
	// tab's welcome overlay).
	const intentHandlersRef = useRef<{
		runPair: (code: string, host: string) => Promise<void>;
		runLink: (url: string, deviceName: string) => void;
		connectHost: (id: string) => void;
		skip: () => void;
		returnToGuide: () => void;
		scanQr: () => void;
		scanResult: (raw: string) => void;
		onCancelConnect?: () => void;
	} | null>(null);
	useEffect(() => {
		return onNativeConnectIntent({
			pair: (code: string, host: string): void => {
				void intentHandlersRef.current?.runPair(code, host);
			},
			connectLink: (url: string, deviceName: string): void => {
				intentHandlersRef.current?.runLink(url, deviceName);
			},
			connectHost: (id: string): void => {
				intentHandlersRef.current?.connectHost(id);
			},
			skip: (): void => {
				intentHandlersRef.current?.skip();
			},
			returnToGuide: (): void => {
				intentHandlersRef.current?.returnToGuide();
			},
			openScanner: (): void => {
				intentHandlersRef.current?.scanQr();
			},
			scanResult: (link: string): void => {
				intentHandlersRef.current?.scanResult(link);
			},
			cancelConnect: (): void => {
				intentHandlersRef.current?.onCancelConnect?.();
			},
		});
	}, []);

	const skip = (): void => {
		try {
			localStorage.setItem(SKIP_KEY, "1");
			localStorage.removeItem(LEGACY_SKIP_KEY);
		} catch {
			// storage unavailable
		}
		setSkipped(true);
	};

	const returnToGuide = (): void => {
		try {
			localStorage.removeItem(SKIP_KEY);
		} catch {
			// storage unavailable
		}
		setSkipped(false);
	};

	// Open the camera scanner (getUserMedia + jsQR). This avoids
	// @capacitor-mlkit, whose Google Play Services barcode module is
	// unavailable on 卓易通 / HarmonyOS-compat and non-GMS devices.
	const scanQr = (): void => {
		setLocalError(null);
		setScanning(true);
	};

	// Native connect page (HarmonyOS tab 0) asks this page to do the work:
	// resolve a saved computer's credential and connect — the E2E link never
	// mirrors into ArkTS, so the native list holds public metadata only.
	const connectHost = useCallback(
		(id: string): void => {
			const host = recent.find(item => item.id === id);
			if (host) connect(host.link, host.deviceName);
		},
		[recent, connect],
	);

	// The native Scan Kit result arrives here as a raw collab link; the page
	// connects like any other manual entry.
	const scanResult = useCallback(
		(raw: string): void => {
			const link = linkFromScannedCode(raw);
			if (!link) {
				setLocalError(t("settings.scanNotPairCode"));
				hapticSemantic("error");
				return;
			}
			setLocalError(null);
			connect(link, name.trim() || t("settings.myPhone"));
		},
		[connect, name],
	);

	intentHandlersRef.current = {
		runPair,
		runLink,
		connectHost,
		skip,
		returnToGuide,
		scanQr,
		scanResult,
		onCancelConnect,
	};

	// Android back key while scanning: close the scanner overlay instead of
	// exiting the app (scanner priority 95 — ConnectScreen has no Session
	// layers beneath, so nothing competes).
	useBackLayer(
		95,
		scanning,
		useCallback(() => {
			setScanning(false);
			return true;
		}, []),
	);

	// An expanded accordion is a layer too. Measured on a device: with the pair
	// form open, one back press dismissed the keyboard and the NEXT one exited
	// the app — the form vanished with the press meant to close it, and a person
	// mid-pairing landed on their home screen. Below the scanner (95) because
	// the scanner is a full overlay opened from this card.
	useBackLayer(
		30,
		openMethod !== null || localGuideOpen,
		useCallback(() => {
			if (openMethod !== null) {
				setOpenMethod(null);
				return true;
			}
			if (localGuideOpen) {
				setLocalGuideOpen(false);
				return true;
			}
			return false;
		}, [openMethod, localGuideOpen]),
	);

	// Route through scanResult, not connect() directly: a camera scans
	// whatever is in front of it, and only linkFromScannedCode decides
	// whether the payload is a collab link at all. Connecting with the raw
	// string (the old path) presented a protocol error as if MusePi had
	// failed, instead of the "not a pair code" guidance.
	const onScanResult = (value: string): void => {
		setScanning(false);
		scanResult(value);
	};

	const onScanCancel = (): void => {
		setScanning(false);
	};

	const isInFlight = connectPhase === "connecting" || connectPhase === "waiting" || connectPhase === "reconnecting";
	const endedError =
		connectPhase === "ended" && connectEndedReason && connectEndedReason !== "closed" ? connectEndedReason : null;
	const shownRaw = localError ?? error ?? endedError;
	const shown = shownRaw ? formatActionableConnectError(shownRaw) : null;
	const progressLabel =
		connectPhase === "waiting"
			? t("settings.connectWaiting")
			: connectPhase === "reconnecting"
				? t("settings.connectReconnecting")
				: t("settings.connectInFlight");

	// Mirror the guide into the native connect page (HarmonyOS tab 0): the
	// shell paints its own ArkTS page over this one, so it needs the state
	// this card owns — skipped / offline / error / phase / target. Error text
	// is already localized here and rendered verbatim by the native side.
	useEffect(() => {
		if (!isHarmonyShell()) return;
		window.harmonyNative?.setConnectInfo?.(
			JSON.stringify({
				skipped,
				offline,
				error: shown ?? "",
				phase: connectPhase ?? "",
				target: connectTarget ?? "",
			}),
		);
	}, [skipped, offline, shown, connectPhase, connectTarget]);

	// Same mirror for the saved computers. Public metadata only — the rows
	// carry the same subtitle the web card shows (relay hint or the
	// computer's own name), and tapping one asks this page to connect.
	useEffect(() => {
		if (!isHarmonyShell()) return;
		const rows = recent.map(host => {
			return { id: host.id, label: host.label, subtitle: hostSubtitle(host) };
		});
		window.harmonyNative?.setHosts?.(JSON.stringify(rows));
	}, [recent]);

	// QR scanning is a web capability: getUserMedia + jsQR work in a phone
	// browser exactly as well as in a native WebView, so the entry follows
	// what the page can do rather than what surrounds it. A shell that denies
	// the camera still shows the row — the scanner reports the refusal and
	// points at the pair code, which is a better outcome than a missing entry.
	const canScan = canScanQr();

	const shownDiscovered = previewDiscoveredHosts ?? discovered;
	const shownPushPair = previewPushPair !== undefined ? previewPushPair : pushPair;

	useEffect(() => {
		if (shownPushPair?.phase !== "pending") return;
		setPushPairNow(Date.now());
		const timer = setInterval(() => setPushPairNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [shownPushPair?.phase]);

	const cancelPushPair = useCallback((): void => {
		pushPairHandleRef.current?.cancel();
		pushPairHandleRef.current = null;
		if (pushPairApproveTimerRef.current) {
			clearTimeout(pushPairApproveTimerRef.current);
			pushPairApproveTimerRef.current = null;
		}
		setPushPair(null);
	}, []);

	const fallbackToManualPair = useCallback(
		(host: DiscoveredHost, notice?: string): void => {
			cancelPushPair();
			setPairHost(host.pairPort === PAIR_PORT ? host.address : `${host.address}:${host.pairPort}`);
			setOpenMethod("pair");
			if (notice) setLocalError(notice);
		},
		[cancelPushPair],
	);

	const beginPushPair = useCallback(
		(host: DiscoveredHost): void => {
			cancelPushPair();
			setLocalError(null);
			const endpoint = host.pairPort === PAIR_PORT ? host.address : `${host.address}:${host.pairPort}`;
			setPairHost(endpoint);
			setPushPair({ phase: "requesting", host });
			const handle = startLanPairRequest({
				host: endpoint,
				deviceName: name.trim() || t("settings.myPhone"),
				onPending: info => {
					if (!mountedRef.current) return;
					setPushPairNow(Date.now());
					setPushPair({
						phase: "pending",
						host: info.hostName && !host.name ? { ...host, name: info.hostName } : host,
						verifyCode: info.verifyCode,
						expiresAt: info.expiresAt,
					});
				},
				onApproved: webLink => {
					if (!mountedRef.current) return;
					pushPairHandleRef.current = null;
					hapticSemantic("confirm");
					localStorage.setItem(PAIR_HOST_KEY, endpoint);
					void secureSet(PAIR_HOST_KEY, endpoint);
					setPushPair(current => (current ? { ...current, phase: "approved" } : { phase: "approved", host }));
					if (pushPairApproveTimerRef.current) clearTimeout(pushPairApproveTimerRef.current);
					pushPairApproveTimerRef.current = setTimeout(() => {
						if (!mountedRef.current) return;
						setPushPair(null);
						connect(webLink, name.trim() || t("settings.myPhone"));
					}, 380);
				},
				onRejected: reason => {
					if (!mountedRef.current) return;
					pushPairHandleRef.current = null;
					hapticSemantic("error");
					setPushPair({
						phase: "rejected",
						host,
						message: reason || t("shell.lanPairRejected"),
					});
				},
				onExpired: () => {
					if (!mountedRef.current) return;
					pushPairHandleRef.current = null;
					hapticSemantic("error");
					setPushPair({
						phase: "expired",
						host,
						message: t("shell.lanPairExpired"),
					});
				},
				onUnsupported: () => {
					if (!mountedRef.current) return;
					pushPairHandleRef.current = null;
					fallbackToManualPair(host, t("shell.lanPairUnsupported"));
				},
				onError: message => {
					if (!mountedRef.current) return;
					pushPairHandleRef.current = null;
					hapticSemantic("error");
					setPushPair({
						phase: "error",
						host,
						message,
					});
				},
			});
			pushPairHandleRef.current = handle;
		},
		[cancelPushPair, connect, fallbackToManualPair, name],
	);

	const currentHostId = currentLink ? hostIdForLink(currentLink) : null;
	const selectDiscoveredHost = useCallback(
		(host: DiscoveredHost): void => {
			hapticSemantic("select");
			const matchingSaved = recent.find(saved =>
				saved.candidates.some(candidate => candidateHostname(candidate.address) === host.address),
			);
			if (matchingSaved) {
				connect(matchingSaved.link, matchingSaved.deviceName);
				return;
			}
			beginPushPair(host);
		},
		[recent, connect, beginPushPair],
	);

	const savedComputers = (
		<SavedComputers
			hosts={recent}
			currentHostId={currentHostId}
			onConnect={host => connect(host.link, host.deviceName)}
			onRemove={id => void forgetHost(id)}
			onRename={renameSavedHost}
			onOpenManager={() => setHostManagerOpen(true)}
			onAddNew={() => setOpenMethod("pair")}
		/>
	);
	// Saved computers on a LAN address double as pair-form quick picks: one
	// tap fills the host (hostname only — the pair endpoint port is added by
	// normalizePairHost), no retyping an address the phone already knows.
	const lanQuickPicks = recent.flatMap(host => {
		const lan = host.candidates.find(candidate => candidate.kind === "lan");
		const hostname = lan ? candidateHostname(lan.address) : null;
		return hostname ? [{ id: host.id, label: host.label, hostname }] : [];
	});
	const originLanHost =
		typeof window !== "undefined" && !isNativeShell() && !isHarmonyShell()
			? pairHostFromLocationHref(window.location.href)
			: null;
	const doctorTarget = link.trim() || pairHost.trim() || connectTarget || "";
	const doctorLoopback = doctorTarget
		? isLoopbackConnectTarget(doctorTarget) || /^(127\.0\.0\.1|localhost|::1|\[::1\])(:\d+)?$/i.test(doctorTarget)
		: false;
	const doctorSubnetMismatch = Boolean(doctorTarget && originLanHost && isSubnetMismatch(doctorTarget, originLanHost));
	const doctorTls = /^((wss|https):\/\/)/i.test(doctorTarget);
	const renderBrandHeader = (showLockupMark: boolean): ReactNode => (
		<div className={`sh-connect-head${showLockupMark ? "" : " sh-connect-head--minimal"}`}>
			{showLockupMark && (
				<div className="sh-lockup">
					<MuseBrandMark size={26} variant="badge" className="sh-lockup-mark" />
					<BlurText text={t("shell.musepiCollab")} />
				</div>
			)}
			<div className="sh-connect-preferences">
				<ThemeToggle />
				<AccentToggle />
				<LanguageToggle />
			</div>
		</div>
	);

	// HarmonyOS paints this guide as a native ArkTS page (Index.ets connectRow)
	// and, on tab 0, covers whatever the WebView draws underneath. Rendering
	// both meant maintaining two copies of the same screen, and editing the one
	// that was hidden produced no visible change — that cost several rounds of
	// chasing a CSS fix that had always worked.
	//
	// What stays here is the part the native page does NOT own: this page is
	// still the connect engine. It resolves pair codes on the LAN, keeps the
	// saved-computer list, runs the QR scanner through getUserMedia, and owns
	// skipped/offline/error — all of which the native page drives over the
	// window.__musepi* bridge and mirrors back through harmonyNative.set*.
	// Only the markup below is skipped.
	if (isHarmonyShell()) {
		return null;
	}

	if (showOnboarding && !destination) {
		return <MobileOnboarding onComplete={() => setShowOnboarding(false)} />;
	}

	// A destination is never dismissible: the skipped flag belongs to the
	// first-run wall (see the prop's comment), and honouring it here would show
	// a collapsed card to anyone who once tapped "skip".
	if (skipped && !destination) {
		return (
			<div className="sh-connect-frame gui-scroll-frame">
				<div ref={connectScrollRef} className="sh-connect">
					<div className="sh-connect-atmosphere" aria-hidden="true" />
					<div className="sh-connect-card sh-connect-card--empty">
						{renderBrandHeader(true)}
						<div className="sh-connect-hero sh-connect-hero--compact">
							<h1>{t("settings.connectComputer")}</h1>
						</div>
						{savedComputers}
						<button
							type="button"
							className="sh-btn sh-btn-primary sh-connect-submit"
							onClick={returnToGuide}
							{...pressableProps()}
						>
							{t("settings.connectComputer")}
						</button>
					</div>
				</div>
				<ScrollEdgeBlur edge="top" />
				<ScrollEdgeBlur edge="end" />
			</div>
		);
	}

	const localRunning = localRuntime?.status === "running" && localRuntime.port !== null && localRuntime.url !== null;
	const localConnected = localRunning && isLocalRuntimeLink(currentLink, localRuntime.port);
	const localDisplayPort =
		localRuntime?.port ?? readSavedLocalRuntimePort() ?? localRuntimePorts?.[0] ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
	const localStatusLabel = localProbing
		? t("shell.localLinuxProbing")
		: localRunning
			? t("shell.localLinuxRunning", {
					port: String(localRuntime.port),
					latency: String(localRuntime.latencyMs ?? 0),
				})
			: t("shell.localLinuxOffline");

	const handleLocalConnect = (): void => {
		if (!localRunning || !localRuntime?.url) return;
		setLocalError(null);
		connect(localRuntime.url, t("settings.localLinux.title"));
	};

	const heroEmblem = (
		<div className="sh-connect-emblem-row">
			<div className="sh-connect-emblem" aria-hidden="true">
				<MuseBrandMark size={44} variant="orb" className="sh-connect-emblem-mark" />
			</div>
		</div>
	);

	const lanState = shownPushPair
		? shownPushPair.phase === "approved"
			? "found"
			: shownPushPair.phase === "rejected" || shownPushPair.phase === "expired" || shownPushPair.phase === "error"
				? "ready"
				: "pairing"
		: shownDiscovered.length > 0
			? "found"
			: discoveryLive || lanRefreshing
				? "scanning"
				: "ready";

	const lanStatusText = shownPushPair
		? shownPushPair.phase === "approved"
			? t("shell.lanPairApproved")
			: shownPushPair.phase === "requesting"
				? t("shell.lanPairRequesting", { host: shownPushPair.host.name ?? shownPushPair.host.address })
				: shownPushPair.phase === "pending"
					? t("shell.lanPairAwaitingTitle", { host: shownPushPair.host.name ?? shownPushPair.host.address })
					: shownPushPair.phase === "rejected"
						? t("shell.lanPairRejected")
						: shownPushPair.phase === "expired"
							? t("shell.lanPairExpired")
							: (shownPushPair.message ?? t("settings.cannotReachComputerSame"))
		: shownDiscovered.length > 0
			? t("shell.lanDiscoveryFoundCount", { count: String(shownDiscovered.length) })
			: discoveryLive || lanRefreshing
				? t("shell.lanDiscoveryScanning")
				: t("shell.lanDiscoveryReady");

	const formattedPushCode =
		shownPushPair?.verifyCode && shownPushPair.verifyCode.length === 6
			? `${shownPushPair.verifyCode.slice(0, 3)} ${shownPushPair.verifyCode.slice(3)}`
			: (shownPushPair?.verifyCode ?? "");
	const pushRemainingSec =
		shownPushPair?.expiresAt !== undefined
			? Math.max(0, Math.ceil((shownPushPair.expiresAt - pushPairNow) / 1000))
			: 60;
	const pushProgressRatio =
		shownPushPair?.expiresAt !== undefined ? Math.max(0, Math.min(1, pushRemainingSec / 60)) : 1;

	return (
		<div className="sh-connect-frame gui-scroll-frame">
			<div ref={connectScrollRef} className="sh-connect">
				<div className="sh-connect-atmosphere" aria-hidden="true" />
				<div className="sh-connect-card">
					{renderBrandHeader(false)}
					<section className="sh-connect-hero">
						{heroEmblem}
						<h1>{t("settings.mobileConnectTitle")}</h1>
						<p className="sh-connect-hero-sub">{t("settings.mobileConnectBody")}</p>
					</section>
					{offline && (
						<div className="sh-connect-offline" role="status">
							{t("settings.offlineShowingCached.info")}
						</div>
					)}

					{/* Always-visible Interactive Near-Field LAN Radar & Push-to-Approve card */}
					<section
						className={`sh-connect-lan${lanRefreshing ? " sh-connect-lan--pinging" : ""}${shownPushPair ? " sh-connect-lan--handshake" : ""}`}
						data-lan-discovery-card="true"
						data-lan-state={lanState}
						aria-label={t("shell.lanDiscoveryTitle")}
					>
						<div className="sh-connect-lan-head">
							<div className="sh-connect-lan-lead">
								<span
									className={`sh-radar-beacon${lanState === "found" ? " sh-radar-beacon--found" : ""}${lanState === "scanning" || lanState === "pairing" ? " sh-radar-beacon--active" : ""}`}
									aria-hidden="true"
								>
									<span className="sh-radar-ring sh-radar-ring-1" />
									<span className="sh-radar-ring sh-radar-ring-2" />
									<span className="sh-radar-ring sh-radar-ring-3" />
									<span className="sh-radar-sweep" />
									<span className="sh-radar-core">
										{lanState === "found" ? (
											<Monitor size={16} strokeWidth={2.2} />
										) : (
											<Wifi size={16} strokeWidth={2.2} />
										)}
									</span>
								</span>
								<div className="sh-connect-lan-copy">
									<span className="sh-connect-lan-title">{t("shell.lanDiscoveryTitle")}</span>
									<span className="sh-connect-lan-status" role="status" aria-live="polite">
										<span
											className={`sh-connect-lan-dot${
												lanState === "found"
													? " sh-connect-lan-dot--found"
													: lanState === "scanning" || lanState === "pairing"
														? " sh-connect-lan-dot--scanning"
														: ""
											}`}
											aria-hidden="true"
										/>
										<span>{lanStatusText}</span>
									</span>
								</div>
							</div>
							<button
								type="button"
								className="sh-connect-lan-refresh"
								data-lan-refresh="true"
								onClick={refreshLanDiscovery}
								title={t("shell.lanDiscoveryRefresh")}
								aria-label={t("shell.lanDiscoveryRefresh")}
								{...pressableProps()}
							>
								<RefreshCw
									size={15}
									className={lanRefreshing ? "sh-connect-local-spin" : undefined}
									aria-hidden="true"
								/>
							</button>
						</div>

						{shownPushPair ? (
							<div className="sh-pair-handshake" data-pair-handshake={shownPushPair.phase}>
								<div className="sh-pair-bridge" aria-hidden="true">
									<span className="sh-pair-bridge-node">
										<Smartphone size={15} strokeWidth={2} />
									</span>
									<span className="sh-pair-bridge-dots">
										<span className="sh-pair-bridge-dot" />
										<span className="sh-pair-bridge-dot" />
										<span className="sh-pair-bridge-dot" />
									</span>
									<span className="sh-pair-bridge-node sh-pair-bridge-node--host">
										<Monitor size={15} strokeWidth={2} />
									</span>
								</div>

								{shownPushPair.phase === "pending" && formattedPushCode ? (
									<div className="sh-pair-sas-panel">
										<div className="sh-pair-sas-code" data-pair-verify-code="true">
											{formattedPushCode}
										</div>
										<p className="sh-pair-sas-caption">{t("shell.lanPairVerifyCaption")}</p>
										<div className="sh-pair-timer">
											<span className="sh-pair-track" aria-hidden="true">
												<span
													className={`sh-pair-fill${pushRemainingSec <= 12 ? " is-urgent" : ""}`}
													style={{ transform: `scaleX(${pushProgressRatio})` }}
												/>
											</span>
											<span className="sh-pair-countdown">
												{t("shell.lanPairCountdown", { seconds: String(pushRemainingSec) })}
											</span>
										</div>
									</div>
								) : shownPushPair.phase === "approved" ? (
									<p className="sh-pair-outcome sh-pair-outcome--ok">
										<Check size={15} strokeWidth={2.4} aria-hidden="true" />
										<span>{t("shell.lanPairApproved")}</span>
									</p>
								) : shownPushPair.phase === "requesting" ? (
									<p className="sh-pair-sas-caption">
										{t("shell.lanPairRequesting", {
											host: shownPushPair.host.name ?? shownPushPair.host.address,
										})}
									</p>
								) : (
									<p className="sh-pair-outcome sh-pair-outcome--err">
										<span>
											{shownPushPair.phase === "rejected"
												? t("shell.lanPairRejected")
												: shownPushPair.phase === "expired"
													? t("shell.lanPairExpired")
													: (shownPushPair.message ?? t("settings.cannotReachComputerSame"))}
										</span>
									</p>
								)}

								{shownPushPair.phase !== "approved" && (
									<div className="sh-pair-handshake-actions">
										{shownPushPair.phase === "requesting" || shownPushPair.phase === "pending" ? (
											<button
												type="button"
												className="sh-pair-act-btn"
												data-pair-cancel="true"
												onClick={() => {
													hapticSemantic("tap");
													cancelPushPair();
												}}
												{...pressableProps()}
											>
												{t("shell.lanPairCancel")}
											</button>
										) : (
											<button
												type="button"
												className="sh-pair-act-btn sh-pair-act-btn--primary"
												data-pair-retry="true"
												onClick={() => {
													hapticSemantic("select");
													beginPushPair(shownPushPair.host);
												}}
												{...pressableProps()}
											>
												{t("shell.lanPairRetry")}
											</button>
										)}
										<button
											type="button"
											className="sh-pair-act-link"
											data-pair-use-code="true"
											onClick={() => {
												hapticSemantic("tap");
												fallbackToManualPair(shownPushPair.host);
											}}
											{...pressableProps()}
										>
											{t("shell.lanPairUseCode")}
										</button>
									</div>
								)}
							</div>
						) : shownDiscovered.length > 0 ? (
							<div className="sh-connect-lan-list">
								{shownDiscovered.map((host, idx) => {
									const isSaved = recent.some(saved =>
										saved.candidates.some(candidate => candidateHostname(candidate.address) === host.address),
									);
									return (
										<button
											key={host.id}
											type="button"
											className="sh-connect-lan-row sh-lan-host-enter"
											style={{ "--host-idx": idx } as CSSProperties}
											data-lan-host={host.id}
											onClick={() => selectDiscoveredHost(host)}
											{...pressableProps({ tone: "strong" })}
										>
											<span className="sh-connect-lan-row-ico" aria-hidden="true">
												<Monitor size={16} strokeWidth={2} />
											</span>
											<span className="sh-connect-lan-row-copy">
												<span className="sh-connect-lan-row-name">{host.name ?? host.address}</span>
												<span className="sh-connect-lan-row-addr">
													{host.address}:{host.pairPort}
												</span>
											</span>
											<span className="sh-connect-lan-row-cta">
												{isSaved ? t("shell.lanDiscoveryOneTapSaved") : t("shell.lanDiscoveryOneTapPair")}
											</span>
										</button>
									);
								})}
							</div>
						) : (
							<div className="sh-connect-lan-empty">
								<span className="sh-connect-lan-empty-text">{t("shell.lanDiscoveryPairHint")}</span>
								{originLanHost && (
									<button
										type="button"
										className="sh-connect-lan-origin-chip"
										onClick={() => {
											hapticSemantic("select");
											setPairHost(originLanHost);
											setOpenMethod("pair");
										}}
										{...pressableProps()}
									>
										<span>{originLanHost}</span>
										<ChevronRight size={13} aria-hidden="true" />
									</button>
								)}
							</div>
						)}
					</section>

					{savedComputers}

					<section
						className="sh-connect-local"
						data-local-status={localProbing ? "probing" : (localRuntime?.status ?? "offline")}
						aria-label={t("shell.localLinuxCardTitle")}
					>
						<div className="sh-connect-local-row">
							<div className="sh-connect-local-lead">
								<span className="sh-connect-local-ico" aria-hidden="true">
									<Terminal size={20} strokeWidth={2} />
								</span>
								<div className="sh-connect-local-copy">
									<div className="sh-connect-local-head">
										<span className="sh-connect-local-title">{t("shell.localLinuxCardTitle")}</span>
										<span className="sh-connect-local-addr">127.0.0.1:{localDisplayPort}</span>
									</div>
									<div
										className={`sh-connect-local-status${
											localRunning && !localProbing ? " sh-connect-local-status--running" : ""
										}`}
										role="status"
										aria-live="polite"
									>
										<span
											className={`sh-connect-local-dot${
												localProbing
													? " sh-connect-local-dot--probing"
													: localRunning
														? " sh-connect-local-dot--running"
														: ""
											}`}
											aria-hidden="true"
										/>
										<span>{localStatusLabel}</span>
									</div>
									<span className="sh-connect-local-env">{t("shell.localLinuxEnvHint")}</span>
								</div>
							</div>

							<div className="sh-connect-local-actions">
								<button
									type="button"
									className="sh-connect-local-refresh"
									disabled={localProbing}
									onClick={() => {
										hapticSemantic("tick");
										void runLocalProbe();
									}}
									title={t("shell.localLinuxRefresh")}
									aria-label={t("shell.localLinuxRefresh")}
									{...pressableProps({ disabled: localProbing })}
								>
									<RefreshCw
										size={15}
										className={localProbing ? "sh-connect-local-spin" : undefined}
										aria-hidden="true"
									/>
								</button>

								{localRunning ? (
									<>
										<button
											type="button"
											className={`sh-connect-local-cta${
												localConnected
													? " sh-connect-local-cta--connected"
													: " sh-connect-local-cta--primary"
											}`}
											data-local-connect=""
											onClick={handleLocalConnect}
											{...pressableProps()}
										>
											{localConnected ? (
												<>
													<Check size={15} aria-hidden="true" />
													<span>{t("shell.localLinuxConnected")}</span>
												</>
											) : (
												<>
													<Plug size={15} aria-hidden="true" />
													<span>{t("shell.localLinuxConnectOneTap")}</span>
												</>
											)}
										</button>
										<button
											type="button"
											className="sh-connect-local-guide-btn"
											aria-expanded={localGuideOpen}
											aria-label={
												localGuideOpen ? t("shell.localLinuxHideGuide") : t("shell.localLinuxSetupGuide")
											}
											title={
												localGuideOpen ? t("shell.localLinuxHideGuide") : t("shell.localLinuxSetupGuide")
											}
											onClick={() => {
												hapticSemantic("tick");
												setLocalGuideOpen(open => !open);
											}}
											{...pressableProps()}
										>
											<ChevronRight size={16} className="sh-connect-local-guide-chev" aria-hidden="true" />
										</button>
									</>
								) : (
									<button
										type="button"
										className="sh-connect-local-cta"
										data-local-guide-toggle=""
										aria-expanded={localGuideOpen}
										onClick={() => {
											hapticSemantic("tick");
											setLocalGuideOpen(open => !open);
										}}
										{...pressableProps()}
									>
										<span>
											{localGuideOpen ? t("shell.localLinuxHideGuide") : t("shell.localLinuxSetupGuide")}
										</span>
									</button>
								)}
							</div>
						</div>

						{localGuideOpen && (
							<div className="sh-connect-local-guide" data-local-guide-panel="">
								<div className="sh-connect-local-guide-inner">
									<LocalRuntimePanel
										currentLink={currentLink}
										onConnect={connect}
										bare
										compact
										initialResult={localRuntime}
										autoProbe={false}
										ports={localRuntimePorts}
										timeoutMs={localRuntimeTimeoutMs}
										fetchImpl={localRuntimeFetch}
									/>
								</div>
							</div>
						)}
					</section>

					<div className="sh-connect-methods-group">
						<div className="sh-connect-section-head">
							<span className="sh-field-label">{t("shell.connectSectionRemote")}</span>
						</div>
						<section
							className="sh-connect-methods sh-connect-deck"
							data-connect-deck="true"
							data-open-method={openMethod ?? "none"}
							aria-label={t("settings.newConnection")}
						>
							{canScan && (
								<button
									type="button"
									className="sh-connect-method sh-connect-method--scan sh-connect-hero-card"
									data-connect-method="scan"
									style={{ "--order": 0 } as CSSProperties}
									onClick={() => {
										hapticSemantic("tap");
										scanQr();
									}}
									{...pressableProps()}
								>
									<span className="sh-connect-method-ico sh-connect-hero-card-ico" aria-hidden="true">
										<ScanLine size={22} strokeWidth={2.1} />
									</span>
									<span className="sh-connect-method-body">
										<span className="sh-connect-method-title">{t("settings.scanQrCode")}</span>
										<span className="sh-connect-method-desc">{t("settings.scanDesktopShareQr")}</span>
									</span>
									<span className="sh-connect-hero-card-arrow" aria-hidden="true">
										<ArrowUpRight className="sh-connect-method-chev" size={17} />
									</span>
								</button>
							)}

							{/* Balanced 2-column glass tile row (Pair Code & Remote Link) */}
							<div className="sh-connect-deck-tiles" data-connect-tiles="true">
								<button
									type="button"
									className="sh-connect-method sh-connect-tile"
									data-connect-method="pair"
									data-active={openMethod === "pair" ? "true" : undefined}
									style={{ "--order": 1 } as CSSProperties}
									aria-expanded={openMethod === "pair"}
									aria-controls="sh-connect-panel-pair"
									onClick={() => {
										hapticSemantic("tap");
										if (isHarmonyShell()) {
											window.harmonyNative?.openPairSheet?.();
										} else {
											setOpenMethod(prev => (prev === "pair" ? null : "pair"));
										}
									}}
									{...pressableProps()}
								>
									<span className="sh-connect-tile-top">
										<span
											className="sh-connect-method-ico sh-connect-tile-ico sh-connect-tile-ico--pair"
											aria-hidden="true"
										>
											<KeyRound size={18} strokeWidth={2} />
										</span>
										<ChevronRight
											className="sh-connect-method-chev sh-connect-tile-chev"
											size={16}
											aria-hidden="true"
										/>
									</span>
									<span className="sh-connect-method-body sh-connect-tile-body">
										<span className="sh-connect-method-title">{t("settings.pairCode")}</span>
										<span className="sh-connect-method-desc">{t("settings.enter6DigitCode")}</span>
									</span>
								</button>

								<button
									type="button"
									className="sh-connect-method sh-connect-tile"
									data-connect-method="link"
									data-active={openMethod === "link" ? "true" : undefined}
									style={{ "--order": 2 } as CSSProperties}
									aria-expanded={openMethod === "link"}
									aria-controls="sh-connect-panel-link"
									onClick={() => {
										hapticSemantic("tap");
										if (isHarmonyShell()) {
											window.harmonyNative?.openLinkSheet?.();
										} else {
											setOpenMethod(prev => (prev === "link" ? null : "link"));
										}
									}}
									{...pressableProps()}
								>
									<span className="sh-connect-tile-top">
										<span
											className="sh-connect-method-ico sh-connect-tile-ico sh-connect-tile-ico--link"
											aria-hidden="true"
										>
											<Link2 size={18} strokeWidth={2} />
										</span>
										<ChevronRight
											className="sh-connect-method-chev sh-connect-tile-chev"
											size={16}
											aria-hidden="true"
										/>
									</span>
									<span className="sh-connect-method-body sh-connect-tile-body">
										<span className="sh-connect-method-title">{t("settings.pasteJoinLink")}</span>
										<span className="sh-connect-method-desc">{t("settings.pasteJoinLinkHint")}</span>
									</span>
								</button>
							</div>

							{/* Full-width fluid inline expansion panels below the 2-column tile row */}
							<div className="sh-connect-deck-panels">
								<div
									id="sh-connect-panel-pair"
									className={`sh-connect-collapse sh-connect-deck-panel${openMethod === "pair" ? " sh-connect-deck-panel--open" : ""}`}
									data-panel-method="pair"
									data-panel-open={openMethod === "pair" ? "true" : undefined}
									ref={pairBodyRef}
									aria-hidden={openMethod !== "pair"}
									inert={openMethod !== "pair"}
								>
									<form className="sh-connect-pair sh-connect-deck-form" onSubmit={e => void resolvePair(e)}>
										<div className="sh-connect-pair-row">
											{/* Shared-element morph ids (M1.10 §3.3 批次 B): the
											 * open method's input/button fly into the session
											 * composer's textarea/send on connect. Only one
											 * method body is open, so the visible pair wins the
											 * cache (collapsed bodies measure 0 and are skipped). */}
											<label className="sh-field sh-connect-pair-code">
												<span className="sh-field-label">{t("settings.pairCodeLabel")}</span>
												<input
													ref={pairInputRef}
													className="sh-input sh-input-mono"
													type="text"
													inputMode="numeric"
													pattern="[0-9]{6}"
													maxLength={6}
													value={pairCode}
													onChange={e => setPairCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
													placeholder="123456"
													autoComplete="off"
													data-morph-id="composer-input"
												/>
											</label>
											<label className="sh-field">
												<span className="sh-field-label">{t("settings.computerAddress")}</span>
												<input
													className="sh-input sh-input-mono"
													type="text"
													value={pairHost}
													onChange={e => setPairHost(e.target.value)}
													autoComplete="off"
													spellCheck={false}
												/>
											</label>
											{(discoveryLive || discovered.length > 0) && (
												<div className="sh-connect-pair-quick">
													<span className="sh-field-label">{t("settings.nearbyComputers")}</span>
													{discovered.length === 0 ? (
														<p className="sh-field-hint sh-connect-scanning">
															<span className="sh-connect-radar-dot" aria-hidden="true" />
															<span>{t("settings.scanningNearby")}</span>
														</p>
													) : (
														<div className="sh-connect-pair-found">
															{discovered.map(host => (
																<button
																	key={host.id}
																	type="button"
																	className="sh-connect-pair-found-row"
																	onClick={() => {
																		hapticSemantic("select");
																		setPairHost(
																			host.pairPort === 8301
																				? host.address
																				: `${host.address}:${host.pairPort}`,
																		);
																	}}
																>
																	<span className="sh-connect-pair-found-name">
																		{host.name ?? host.address}
																	</span>
																	<span className="sh-connect-pair-found-addr">{host.address}</span>
																</button>
															))}
														</div>
													)}
												</div>
											)}
											{lanQuickPicks.length > 0 && (
												<div className="sh-connect-pair-quick">
													<span className="sh-field-label">{t("settings.savedLanComputers")}</span>
													<div className="sh-connect-pair-chips">
														{lanQuickPicks.map(pick => (
															<button
																key={pick.id}
																type="button"
																className="sh-connect-pair-chip"
																onClick={() => {
																	hapticSemantic("select");
																	setPairHost(pick.hostname);
																}}
															>
																{pick.label}
															</button>
														))}
													</div>
												</div>
											)}
											<button
												className="sh-btn sh-btn-primary sh-connect-pair-submit"
												type="submit"
												disabled={pairBusy || pairCode.length !== 6 || !pairHost.trim()}
												data-morph-id="composer-send"
												{...pressableProps({
													disabled: pairBusy || pairCode.length !== 6 || !pairHost.trim(),
												})}
											>
												{pairBusy ? t("settings.connecting2") : t("settings.pair")}
											</button>
										</div>
										<p className="sh-field-hint">{t("settings.noAddressShown.info")}</p>
									</form>
								</div>

								<div
									id="sh-connect-panel-link"
									className={`sh-connect-collapse sh-connect-deck-panel${openMethod === "link" ? " sh-connect-deck-panel--open" : ""}`}
									data-panel-method="link"
									data-panel-open={openMethod === "link" ? "true" : undefined}
									ref={linkBodyRef}
									aria-hidden={openMethod !== "link"}
									inert={openMethod !== "link"}
								>
									<form className="sh-connect-pair sh-connect-deck-form" onSubmit={submit}>
										<label className="sh-field">
											<span className="sh-field-label">{t("settings.pasteJoinLink")}</span>
											<input
												ref={linkInputRef}
												className="sh-input sh-input-mono"
												type="text"
												value={link}
												onChange={e => setLink(e.target.value)}
												placeholder={t("shell.pasteCollabLinkAny")}
												spellCheck={false}
												autoComplete="off"
												data-morph-id="composer-input"
											/>
										</label>
										<label className="sh-field">
											<span className="sh-field-label">{t("shell.displayName")}</span>
											<input
												className="sh-input"
												type="text"
												value={name}
												onChange={e => setName(e.target.value)}
												placeholder={t("settings.myPhone")}
												spellCheck={false}
												autoComplete="off"
												maxLength={32}
											/>
										</label>
										<button
											className="sh-btn sh-btn-primary sh-connect-submit"
											type="submit"
											data-morph-id="composer-send"
											{...pressableProps()}
										>
											{t("settings.connect")}
										</button>
									</form>
								</div>
							</div>
						</section>
					</div>

					{isInFlight && (
						<div
							className="sh-connect-progress"
							data-connect-progress="true"
							data-connect-phase={connectPhase}
							role="status"
							aria-live="polite"
						>
							<div className="sh-connect-progress-copy">
								<span className="sh-connect-radar-dot" aria-hidden="true" />
								<span className="sh-connect-progress-text">
									{progressLabel}
									{connectTarget ? ` · ${t("settings.connectTargetLabel", { target: connectTarget })}` : ""}
								</span>
							</div>
							{onCancelConnect && (
								<button
									type="button"
									className="sh-btn"
									data-connect-cancel="true"
									onClick={() => {
										hapticSemantic("tap");
										onCancelConnect();
									}}
									{...pressableProps()}
								>
									{t("settings.connectCancel")}
								</button>
							)}
						</div>
					)}
					{shown && (
						<div key={shown} className="sh-connect-error" data-connect-error="true" role="alert">
							<div>{shown}</div>
							{returnHostLabel && onReturnToPreviousHost && (
								<button
									type="button"
									className="sh-btn sh-connect-return-btn"
									data-connect-return-host="true"
									onClick={() => {
										hapticSemantic("tap");
										onReturnToPreviousHost();
									}}
									{...pressableProps()}
								>
									{t("tools.connectReturnToHost", { host: returnHostLabel })}
								</button>
							)}
						</div>
					)}
					{!shown && returnHostLabel && onReturnToPreviousHost && (
						<button
							type="button"
							className="sh-btn sh-connect-return-btn"
							data-connect-return-host="true"
							onClick={() => {
								hapticSemantic("tap");
								onReturnToPreviousHost();
							}}
							{...pressableProps()}
						>
							{t("tools.connectReturnToHost", { host: returnHostLabel })}
						</button>
					)}
					{(shown || doctorLoopback || doctorSubnetMismatch) && (
						<Disclosure
							className="sh-connect-doctor"
							summary={t("tools.connectDoctorSummary")}
							data-connect-doctor="true"
						>
							<dl className="sh-connect-doctor-grid">
								<dt>{t("tools.connectDoctorOnline")}</dt>
								<dd>{offline ? t("tools.connectDoctorOnlineNo") : t("tools.connectDoctorOnlineYes")}</dd>
								{doctorTarget && (
									<>
										<dt>{t("tools.connectDoctorAddress")}</dt>
										<dd>
											<code>{doctorTarget}</code>
											{doctorLoopback && (
												<div className="sh-connect-doctor-warn">{t("tools.connectDoctorLoopbackWarn")}</div>
											)}
											{!doctorLoopback && doctorSubnetMismatch && (
												<div className="sh-connect-doctor-warn">{t("tools.connectDiagSubnet")}</div>
											)}
										</dd>
									</>
								)}
								{doctorTarget && (
									<>
										<dt>{t("settings.protocol")}</dt>
										<dd>{doctorTls ? t("tools.connectDoctorTlsOk") : t("tools.connectDoctorTlsPlain")}</dd>
									</>
								)}
							</dl>
						</Disclosure>
					)}
					{/* Which device am I? With more than one phone paired to the same
					 *  computers, the screen said nothing about the one in your hand —
					 *  and the name is not decoration: it is what the host lists and
					 *  what the desktop's session list shows. Read-only; the editable
					 *  name lives on the link form below, where connecting needs it. */}
					<div className="sh-connect-device">
						<Smartphone className="sh-connect-device-ico" size={14} aria-hidden="true" />
						<span className="sh-connect-device-label">{t("settings.mobile.thisDevice")}</span>
						<span className="sh-connect-device-name" title={t("settings.mobile.thisDeviceHint")}>
							{name.trim() !== "" ? name.trim() : t("settings.myPhone")}
						</span>
						<span className="sh-connect-device-platform">
							{isHarmonyShell()
								? t("settings.mobile.platformHarmony")
								: isNativeShell()
									? t("settings.mobile.platformAndroid")
									: t("settings.mobile.platformWeb")}
						</span>
					</div>
					{!destination && (
						<button type="button" className="sh-connect-skip" onClick={skip} {...pressableProps()}>
							{t("settings.skipNow")}
						</button>
					)}
				</div>
			</div>
			<ScrollEdgeBlur edge="top" />
			<ScrollEdgeBlur edge="end" />
			{scanning && <QrScanner onCancel={onScanCancel} onResult={onScanResult} />}
			<HostManager
				currentLink={currentLink}
				phase={currentLink ? "live" : "ended"}
				hideTrigger
				open={hostManagerOpen}
				onOpenChange={setHostManagerOpen}
				onSwitchTo={(target, who) => connect(target, who)}
				onLeave={() => setHostManagerOpen(false)}
				onAddHost={() => {
					setHostManagerOpen(false);
					setOpenMethod("pair");
				}}
			/>
		</div>
	);
}
