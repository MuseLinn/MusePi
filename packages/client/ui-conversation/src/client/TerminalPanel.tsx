import { Terminal } from "@xterm/xterm";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import type { RpcClient } from "@musepi/client-core";
import { t, useSystemTheme } from "@musepi/client-core";
import { onStreamKind, onStreamKinds } from "@musepi/client-core/src/lib/daemon-events-hub";
import { animateFlip, captureRectsByKey, type FlipPoint } from "@musepi/client-core/src/lib/flip";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { moveTabBefore } from "@musepi/client-core/src/lib/terminal-tab-order";
import { Icon } from "@musepi/client-ui-primitives";

/**
 * Multi-tab integrated terminal (ZCode/openchamber style). Each tab owns
 * one daemon pty (terminal.open id); the daemon already multiplexes, so
 * tabs are just independent xterm instances. Tab cwd lists are remembered
 * per project — reopening the dock (or the app) restores the same tab set
 * as fresh pties at the remembered directories.
 */
interface TabEntry {
	key: number;
	/** Working dir this tab's pty spawns in (may differ per tab). */
	cwd: string;
	label: string;
	/** Daemon terminal id for agent-owned tabs (attach, never re-open). */
	terminalId?: string;
	/** Who controls an agent tab right now (drives the hand-back chip). */
	control?: "agent" | "user";
	agentReleased?: boolean;
}

/** One row of the daemon's `terminal.list` answer. */
interface DaemonTerminalInfo {
	id: string;
	sessionId?: string;
	origin: "user" | "agent";
	control: "agent" | "user";
	title: string;
	cwd: string;
	state: "running" | "exited";
	agentReleased: boolean;
}

const TABS_KEY_PREFIX = "musepi-gui-terminal-tabs-";
const MAX_REMEMBERED = 6;

function readRememberedCwds(cwd: string): string[] {
	try {
		const raw = localStorage.getItem(`${TABS_KEY_PREFIX}${cwd}`);
		const parsed: unknown = raw ? JSON.parse(raw) : null;
		if (Array.isArray(parsed)) {
			const list = parsed.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, MAX_REMEMBERED);
			if (list.length > 0) return list;
		}
	} catch {
		/* ignore */
	}
	return [cwd];
}

function writeRememberedCwds(cwd: string, tabCwds: string[]): void {
	try {
		localStorage.setItem(`${TABS_KEY_PREFIX}${cwd}`, JSON.stringify(tabCwds.slice(-MAX_REMEMBERED)));
	} catch {
		/* ignore */
	}
}

type XtermPalette = {
	background: string;
	foreground: string;
	cursor: string;
	selectionBackground: string;
	black: string;
	red: string;
	green: string;
	yellow: string;
	blue: string;
	magenta: string;
	cyan: string;
	white: string;
	brightBlack: string;
	brightRed: string;
	brightGreen: string;
	brightYellow: string;
	brightBlue: string;
	brightMagenta: string;
	brightCyan: string;
	brightWhite: string;
};

/**
 * xterm palette matched to the app's light/dark scheme (CSS var strings
 * don't resolve inside xterm's canvas, so use concrete tokens).
 *
 * Mapping follows openchamber `convertThemeToXterm` semantics, expressed in
 * concrete hex because xterm's own color parser only handles hex/rgba/rgb.
 * Where musepi tokens name a slot we use the resolved token value (computed
 * via oklch→sRGB from tokens.css); where no token exists we pick a value
 * with WCAG ≥ 4:1 contrast vs the scheme foreground and document the source.
 */
export function xtermTheme(scheme: "light" | "dark"): XtermPalette {
	// Tokens with a direct oklch expression in tokens.css; color names map
	// to their dark/light computed hex.  Non-token slots get a contrast-safe
	// compatible value; see inline comments.
	const palette: Record<
		Exclude<keyof XtermPalette, "background" | "foreground" | "cursor" | "selectionBackground">,
		{ dark: string; light: string; note: string }
	> = {
		// surface / status tokens (direct token derivations)
		black: { dark: "#1a1a1e", light: "#2a2a2e", note: "darker than --fg for black-on-white contrast" },
		red: { dark: "#f05653", light: "#c92f33", note: "dark: --err oklch(0.66 0.19 25)" },
		green: { dark: "#68ca80", light: "#298646", note: "dark: --ok oklch(0.76 0.14 150)" },
		yellow: { dark: "#e4b33f", light: "#a37800", note: "dark: --warn oklch(0.79 0.14 85)" },
		magenta: { dark: "#b051c5", light: "#9d357e", note: "dark: --chart-4 oklch(0.6 0.19 320)" },
		cyan: { dark: "#5ad8e5", light: "#0087b8", note: "dark: --ring base oklch(0.817 0.112 205) (brand cyan)" },
		brightBlack: { dark: "#76706c", light: "#76706c", note: "dark: --fg-faint oklch(0.55 0.01 60)" },

		// no musepi syntax/blue token — blue chosen from the ocean-accent hue
		// (oklch 255) for palette coherence; contrast vs fg ≥ 4.5:1 in both schemes.
		blue: { dark: "#6ea5fe", light: "#2563eb", note: "no blue token; ocean-accent hue 255" },
		// bright variants reuse the same values as openchamber parity.
		brightRed: { dark: "#f05653", light: "#c92f33", note: "openchamber parity: same as red" },
		brightGreen: { dark: "#68ca80", light: "#298646", note: "openchamber parity: same as green" },
		brightYellow: { dark: "#e4b33f", light: "#a37800", note: "openchamber parity: same as yellow" },
		brightBlue: { dark: "#6ea5fe", light: "#2563eb", note: "openchamber parity: same as blue" },
		brightMagenta: { dark: "#b051c5", light: "#9d357e", note: "openchamber parity: same as magenta" },
		brightCyan: { dark: "#5ad8e5", light: "#0087b8", note: "openchamber parity: same as cyan" },
		white: {
			dark: "#d4d4d8",
			light: "#9e9e9e",
			note: "dark: --fg; light: mid-gray for visibility on white surfaces",
		},
		// elevated foreground analog — brighter than fg in dark, near-white in light.
		brightWhite: {
			dark: "#f4f4f5",
			light: "#f5f5f5",
			note: "dark: near-white; light: standard near-white (VSCode light+ parity)",
		},
	};

	const ansi = {} as { [K in keyof typeof palette]: string };
	for (const key of Object.keys(palette) as Array<keyof typeof palette>) {
		ansi[key] = palette[key][scheme];
	}
	return {
		...ansi,
		background: "rgba(0,0,0,0)",
		foreground: scheme === "dark" ? "#d4d4d8" : "#3f3f46",
		cursor: scheme === "dark" ? "#8b7cf6" : "#5b3df5",
		selectionBackground: "rgba(124, 92, 255, 0.3)",
	};
}

function baseName(p: string): string {
	const parts = p.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] || "home";
}

/** Prefer a friendly default label (e.g. bot display name) for the session's root cwd. */
export function terminalTabLabel(dir: string, rootCwd: string, defaultLabel?: string): string {
	const trimmed = defaultLabel?.trim();
	if (trimmed && dir === rootCwd) return trimmed;
	return baseName(dir) || "shell";
}

/** Resolve the text to attach to chat: fall back to the captured selection when xterm cleared on blur. */
export function resolveTerminalSelectionText(liveSelection: string | undefined, capturedSelection: string): string {
	return liveSelection || capturedSelection;
}

function TerminalTab({
	rpc,
	cwd,
	active,
	defaultLabel,
	onLabel,
	terminalId,
	onControlChange,
}: {
	rpc: RpcClient;
	cwd: string;
	active: boolean;
	defaultLabel?: string;
	onLabel(label: string): void;
	/** When set, attach to this daemon terminal instead of opening a fresh pty. */
	terminalId?: string;
	/** Control/release changes from daemon state events, for the tab strip. */
	onControlChange?(control: "agent" | "user", agentReleased: boolean): void;
}): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const termIdRef = useRef<string | null>(null);
	const termRef = useRef<Terminal | null>(null);
	const scheme = useSystemTheme();
	// The creation effect must NOT depend on `scheme` (a theme toggle would
	// dispose the pty), but a respawn (rpc/cwd change) must still seed the
	// CURRENT palette — read it through a ref at construction time; the
	// retint effect below owns live switches.
	const schemeRef = useRef(scheme);
	useEffect(() => {
		schemeRef.current = scheme;
	}, [scheme]);
	const [error, setError] = useState<string | null>(null);
	// Live xterm selection ("" = none). The attach chip renders only while a
	// selection exists; clicking dispatches it into the chat composer via
	// the shared musepi-gui-insert-text channel (openchamber attach-selection
	// parity — no separate transport).
	const [selection, setSelection] = useState("");
	// Agent-tab control state (daemon `terminal-state` events are authoritative).
	const [control, setControl] = useState<"agent" | "user" | undefined>(undefined);
	const [agentReleased, setAgentReleased] = useState(false);
	const { confirm } = useConfirm();
	// Last real user gesture inside the terminal (key/pointer/paste/IME). The
	// daemon treats input shortly after one as `typed` — xterm reports
	// protocol answers, focus reports and wheel input through the same data
	// event, and none of those should take an agent terminal over.
	const lastGestureAtRef = useRef(0);
	// Read through a ref: the creation effect must not re-run (it would
	// re-attach / re-open the pty) just because the parent re-rendered.
	const onControlChangeRef = useRef(onControlChange);
	useEffect(() => {
		onControlChangeRef.current = onControlChange;
	}, [onControlChange]);

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const term = new Terminal({
			fontFamily: "var(--font-terminal), Menlo, monospace",
			// openchamber parity: terminal font size is user-configurable
			// (settings → 外观), default 13px.
			fontSize: Number(localStorage.getItem("musepi-gui-terminal-font") ?? 13),
			scrollback: 10_000,
			cursorBlink: true,
			// The palette background is rgba(0,0,0,0) so the terminal blends
			// into the dock surface — but xterm honors alpha only with
			// allowTransparency (constructor-only). Without it the canvas
			// paints OPAQUE BLACK: invisible in dark mode, glaring in light
			// ("样式没了"). Theme rides the constructor too, so a respawn can
			// never flash/stick on the default black palette.
			allowTransparency: true,
			theme: xtermTheme(schemeRef.current),
		});
		termRef.current = term;
		term.open(host);

		let disposed = false;
		term.onSelectionChange(() => {
			if (disposed) return;
			setSelection(term.getSelection());
		});
		const unsub = onStreamKinds(
			rpc,
			["terminal-state", "terminal-output", "terminal-exit", "terminal-error"],
			event => {
				const p = event.payload as {
					id?: string;
					data?: string;
					code?: number;
					message?: string;
					control?: string;
					agentReleased?: boolean;
				} | null;
				if (!p?.id || p.id !== termIdRef.current || disposed) return;
				if (event.kind === "terminal-state") {
					if (p.control === "agent" || p.control === "user") {
						setControl(p.control);
						setAgentReleased(p.agentReleased === true);
						onControlChangeRef.current?.(p.control, p.agentReleased === true);
					}
				} else if (event.kind === "terminal-output" && typeof p.data === "string") {
					term.write(p.data);
				} else if (event.kind === "terminal-exit") {
					term.write(`\r\n\x1b[90m[process exited ${p.code ?? 0}]\x1b[0m\r\n`);
				} else if (event.kind === "terminal-error") {
					setError(p.message ?? "terminal error");
				}
			},
		);

		// Real gestures mark following xterm data as typed (the takeover
		// signal); protocol answers and programmatic paste() stay untyped.
		const markGesture = (): void => {
			lastGestureAtRef.current = Date.now();
		};
		host.addEventListener("keydown", markGesture);
		host.addEventListener("pointerdown", markGesture);
		host.addEventListener("paste", markGesture);
		host.addEventListener("compositionend", markGesture);

		const onData = (data: string): void => {
			const id = termIdRef.current;
			if (!id) return;
			const typed = Date.now() - lastGestureAtRef.current < 600;
			void rpc.request("terminal.input", { id, data, typed }).catch(() => {});
		};
		term.onData(onData);

		if (terminalId) {
			// Agent tab: subscribe to the existing daemon terminal; the daemon
			// replays its raw tail as the first output burst.
			termIdRef.current = terminalId;
			void rpc
				.request("terminal.attach", { id: terminalId })
				.then(() => {
					if (disposed) void rpc.request("terminal.detach", { id: terminalId }).catch(() => {});
				})
				.catch(err => setError(err instanceof Error ? err.message : String(err)));
		} else {
			void rpc
				.request<{ id: string }>("terminal.open", { cwd, cols: term.cols, rows: term.rows })
				.then((res: { id: string }) => {
					if (disposed) {
						void rpc.request("terminal.close", { id: res.id }).catch(() => {});
						return;
					}
					termIdRef.current = res.id;
				})
				.catch(err => setError(err instanceof Error ? err.message : String(err)));
		}

		const onResize = (): void => {
			const id = termIdRef.current;
			if (!id) return;
			void rpc.request("terminal.resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
		};
		term.onResize(onResize);
		// The pane/dock width is user-draggable — refit the xterm grid on
		// host size changes. Hidden tabs report 0×0, so skip those (the
		// observer fires again when the tab becomes visible). term.resize()
		// itself fires xterm's onResize, which sends the RPC — no duplicate
		// call needed here.
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(() => {
				if (!host.offsetParent) return;
				const dims = host.getBoundingClientRect();
				// Cap the columns so a transient oversized host width (layout not
				// settled at mount) can't compound into a runaway-wide xterm.
				term.resize(
					Math.min(400, Math.max(20, Math.floor(dims.width / 8))),
					Math.max(5, Math.floor(dims.height / 16)),
				);
			});
			ro.observe(host);
		}

		return () => {
			disposed = true;
			unsub();
			ro?.disconnect();
			host.removeEventListener("keydown", markGesture);
			host.removeEventListener("pointerdown", markGesture);
			host.removeEventListener("paste", markGesture);
			host.removeEventListener("compositionend", markGesture);
			const id = termIdRef.current;
			if (id) {
				// Agent tabs detach (the process lives on for its owner's next
				// visit); explicit tab close is the panel's RPC, not unmount's.
				if (terminalId) void rpc.request("terminal.detach", { id }).catch(() => {});
				else void rpc.request("terminal.close", { id }).catch(() => {});
			}
			termIdRef.current = null;
			termRef.current = null;
			term.dispose();
		};
	}, [rpc, cwd]);

	// Light/dark scheme switch → retint the xterm palette in place.
	useEffect(() => {
		const term = termRef.current;
		if (!term) return;
		term.options.theme = xtermTheme(scheme);
		term.refresh(0, term.rows - 1);
	}, [scheme]);

	// External command channel (e.g. the header dev-server button): the
	// ACTIVE tab executes whatever is broadcast on musepi-gui-terminal-cmd.
	// The header's project-actions stop button broadcasts
	// musepi-gui-terminal-stop, which sends Ctrl+C to the active tab
	// (openchamber projectActions.stopAction parity). paste() routes
	// through term.onData, so the bytes reach the daemon pty — write()
	// would only paint them on the display.
	useEffect(() => {
		const onCmd = (e: Event): void => {
			if (!active) return;
			const cmd = (e as CustomEvent<string>).detail;
			if (typeof cmd !== "string" || !cmd) return;
			termRef.current?.paste(`${cmd}\r`);
		};
		const onStop = (): void => {
			if (!active) return;
			termRef.current?.paste("\x03");
		};
		window.addEventListener("musepi-gui-terminal-cmd", onCmd);
		window.addEventListener("musepi-gui-terminal-stop", onStop);
		return () => {
			window.removeEventListener("musepi-gui-terminal-cmd", onCmd);
			window.removeEventListener("musepi-gui-terminal-stop", onStop);
		};
	}, [active]);

	// Tab label follows the cwd basename (active tab included). onLabel is a
	// fresh inline closure every parent render, so read it through a ref and
	// only react to cwd changes — otherwise the effect would re-fire each
	// render and setTabs would re-render the panel forever.
	const onLabelRef = useRef(onLabel);
	useEffect(() => {
		onLabelRef.current = onLabel;
	}, [onLabel]);
	useEffect(() => {
		// Agent tabs keep their daemon title; only fresh ptys follow the cwd / defaultLabel.
		if (cwd && !terminalId) onLabelRef.current(defaultLabel?.trim() || `${baseName(cwd)}`);
	}, [cwd, terminalId, defaultLabel]);

	const handBack = async (): Promise<void> => {
		const id = termIdRef.current;
		if (!id) return;
		const first = await rpc.request<{ state?: string }>("terminal.handBack", { id }).catch(() => null);
		if (first?.state === "needs-confirmation") {
			const ok = await confirm(t("tools.terminalHandBackConfirm"), t("tools.terminalHandBack"));
			if (!ok) return;
			await rpc.request("terminal.handBack", { id, confirmed: true }).catch(() => {});
		}
		// The daemon's terminal-state event flips the chip off.
	};

	if (error) {
		return (
			<div className="gui-tool-placeholder">
				<Icon name="terminal-box" className="h-6 w-6" />
				<span>{error}</span>
				<span className="text-[12px] text-[var(--color-text-faint)]">{t("transcript.toolNeedsDaemonBackend")}</span>
			</div>
		);
	}
	return (
		<div className="gui-terminal-wrap" style={{ display: active ? undefined : "none" }}>
			<div ref={hostRef} className="gui-terminal-host" style={{ display: active ? "block" : "none" }} />
			{active && terminalId && control === "user" && !agentReleased ? (
				<button
					type="button"
					className="gui-terminal-attach gui-terminal-handback"
					onClick={() => void handBack()}
					aria-label={t("tools.terminalHandBack")}
					title={t("tools.terminalHandBack")}
				>
					<span>{t("tools.terminalHandBack")}</span>
				</button>
			) : null}
			{active && selection ? (
				<button
					type="button"
					className="gui-terminal-attach"
					onMouseDown={e => {
						// Keep xterm focused & selection intact until onClick reads it.
						e.preventDefault();
					}}
					onClick={() => {
						const text = resolveTerminalSelectionText(termRef.current?.getSelection(), selection);
						if (!text) return;
						window.dispatchEvent(new CustomEvent("musepi-gui-insert-text", { detail: { text } }));
						termRef.current?.clearSelection();
						setSelection("");
					}}
					aria-label={t("general.attachSelectionChat")}
					title={t("general.attachSelectionChat")}
				>
					<Icon name="send-plane" className="h-3 w-3" />
					<span>{t("general.attachSelectionChat")}</span>
				</button>
			) : null}
		</div>
	);
}

export function TerminalPanel({
	rpc,
	cwd,
	defaultLabel,
	onAllClosed,
	sessionId,
}: {
	rpc: RpcClient;
	cwd: string;
	/** Friendly display name for tabs rooted at `cwd` (e.g. the bot's name instead of `bot-2`). */
	defaultLabel?: string;
	/** Last tab closed → fold the whole dock (the panel stays mounted, so
	 *  a fresh tab is re-seeded and survives the toggle). */
	onAllClosed?: () => void;
	/** Session whose agent terminals join the tab strip (discovered live). */
	sessionId?: string;
}): ReactNode {
	// Tabs seed from the project's remembered cwd list (fresh session =
	// same tab set as fresh pties; the pties themselves are always new).
	const [tabs, setTabs] = useState<TabEntry[]>(() =>
		readRememberedCwds(cwd).map((dir, i) => ({ key: i, cwd: dir, label: terminalTabLabel(dir, cwd, defaultLabel) })),
	);
	const [active, setActive] = useState(0);
	const [dragKey, setDragKey] = useState<number | null>(null);
	const [dropKey, setDropKey] = useState<number | null>(null);
	const seq = useRef(tabs.length);
	// Live tab count for the "last tab" check (state closures go stale on
	// rapid successive closes — the ref never does).
	const tabCountRef = useRef(tabs.length);
	tabCountRef.current = tabs.length;
	// FLIP settle on tab reorder/close (same pattern as the session tab
	// strip): tabs slide from their previous slot instead of teleporting.
	const tabsRef = useRef<HTMLDivElement | null>(null);
	const flipPrevRef = useRef<Map<string, FlipPoint> | null>(null);
	useLayoutEffect(() => {
		const root = tabsRef.current;
		if (!root) return;
		const prev = flipPrevRef.current;
		flipPrevRef.current = captureRectsByKey(root, "[data-terminal-tab-key]", "data-terminal-tab-key");
		if (prev) animateFlip(root, "[data-terminal-tab-key]", "data-terminal-tab-key", prev);
	}, [tabs]);

	// Persist the tab cwd list whenever it changes (closing the dock keeps
	// pties alive, so this effect — not onAllClosed — is the save point).
	// Agent tabs are daemon-owned processes, not remembered shells: they
	// reappear from terminal.list next visit, never from this list.
	const tabCwds = tabs
		.filter(x => !x.terminalId)
		.map(x => x.cwd)
		.join("\u0000");
	useEffect(() => {
		writeRememberedCwds(cwd, tabCwds.split("\u0000"));
	}, [cwd, tabCwds]);

	// Project switch (cwd change): reseed tabs from the new project's
	// memory — the panel is always mounted, so this is the only hook.
	// Keys move to the 1000-range so they never collide with the seed.
	const [seedCwd, setSeedCwd] = useState(cwd);
	if (cwd !== seedCwd) {
		setSeedCwd(cwd);
		const list = readRememberedCwds(cwd);
		setTabs(list.map((dir, i) => ({ key: 1000 + i, cwd: dir, label: terminalTabLabel(dir, cwd, defaultLabel) })));
		seq.current = 1000 + list.length;
		setActive(1000);
	}

	// Agent terminals discovered live: the agent opens one at any time, so
	// the panel polls terminal.list (and merges terminal-state events) while
	// mounted for a session. Tabs for vanished agent terminals drop out;
	// user tabs are never touched by discovery.
	const tabsStateRef = useRef(tabs);
	useEffect(() => {
		tabsStateRef.current = tabs;
	}, [tabs]);

	const mergeDaemonTerminals = useCallback((infos: readonly DaemonTerminalInfo[]): void => {
		const agents = infos.filter(info => info.origin === "agent" && !info.agentReleased);
		const aliveIds = new Set(agents.map(info => info.id));
		let next = tabsStateRef.current.filter(tab => !tab.terminalId || aliveIds.has(tab.terminalId));
		for (const info of agents) {
			const idx = next.findIndex(tab => tab.terminalId === info.id);
			if (idx === -1) {
				next = [
					...next,
					{
						key: seq.current++,
						cwd: info.cwd,
						label: info.title,
						terminalId: info.id,
						control: info.control,
						agentReleased: info.agentReleased,
					},
				];
			} else {
				next = next.map((tab, i) =>
					i === idx
						? { ...tab, label: info.title, control: info.control, agentReleased: info.agentReleased }
						: tab,
				);
			}
		}
		if (next.length > 0 && next !== tabsStateRef.current) setTabs(next);
	}, []);

	useEffect(() => {
		if (!rpc || !sessionId) return;
		let disposed = false;
		const discover = (): void => {
			void rpc
				.request<{ terminals?: DaemonTerminalInfo[] }>("terminal.list", { sessionId })
				.then(res => {
					if (!disposed) mergeDaemonTerminals(res?.terminals ?? []);
				})
				.catch(() => {});
		};
		discover();
		const timer = window.setInterval(discover, 5000);
		const unsub = onStreamKind(rpc, "terminal-state", event => {
			const p = event.payload as { sessionId?: string; id?: string } | null;
			if (!p?.id) return;
			if (p.sessionId !== undefined && p.sessionId !== sessionId) return;
			discover();
		});
		return () => {
			disposed = true;
			window.clearInterval(timer);
			unsub();
		};
	}, [rpc, sessionId, mergeDaemonTerminals]);

	const newTab = (dir: string): void => {
		const key = seq.current++;
		setTabs(ts => [...ts, { key, cwd: dir, label: terminalTabLabel(dir, cwd, defaultLabel) }]);
		setActive(key);
	};

	const closeTab = (key: number): void => {
		const closing = tabs.find(x => x.key === key);
		if (closing?.terminalId) {
			// Explicit user close kills the agent terminal; unmount alone
			// (reseed, dock toggle) only detaches.
			void rpc.request("terminal.close", { id: closing.terminalId }).catch(() => {});
		}
		const remaining = tabs.filter(x => x.key !== key);
		if (remaining.length === 0) {
			// Closing the last tab folds the dock; seed a fresh tab AND point
			// active at its key so reopening the dock never lands on a blank,
			// unselected pane.
			onAllClosed?.();
			const freshKey = seq.current++;
			setTabs([{ key: freshKey, cwd, label: terminalTabLabel(cwd, cwd, defaultLabel) }]);
			setActive(freshKey);
			return;
		}
		setTabs(remaining);
		setActive(a => {
			if (a !== key) return a;
			const idx = tabs.findIndex(x => x.key === key);
			const target = Math.min(Math.max(idx, 0), remaining.length - 1);
			return remaining[target]?.key ?? remaining[0]!.key;
		});
	};

	const activeKey = tabs.some(tab => tab.key === active) ? active : (tabs[0]?.key ?? active);

	return (
		<div className="gui-terminal flex h-full min-h-0 flex-col">
			<div ref={tabsRef} className="gui-terminal-tabs flex h-9 flex-shrink-0 items-center gap-1 px-2">
				{tabs.map(tab => (
					<div
						key={tab.key}
						data-terminal-tab-key={String(tab.key)}
						role="tab"
						aria-selected={tab.key === activeKey}
						tabIndex={0}
						draggable
						className={`gui-terminal-tab group flex h-[26px] max-w-[180px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px]${
							tab.key === activeKey ? " gui-terminal-tab--active" : ""
						}${dragKey === tab.key ? " gui-terminal-tab--dragging" : ""}${
							dropKey === tab.key && dragKey !== tab.key ? " gui-terminal-tab--drop-target" : ""
						}`}
						title={tab.label}
						onClick={() => setActive(tab.key)}
						onDragStart={e => {
							setDragKey(tab.key);
							e.dataTransfer.setData("text/plain", String(tab.key));
							e.dataTransfer.effectAllowed = "move";
						}}
						onDragEnd={() => {
							setDragKey(null);
							setDropKey(null);
						}}
						onDragOver={e => {
							e.preventDefault();
							e.dataTransfer.dropEffect = "move";
							if (dropKey !== tab.key) setDropKey(tab.key);
						}}
						onDragLeave={() => {
							if (dropKey === tab.key) setDropKey(null);
						}}
						onDrop={e => {
							e.preventDefault();
							const from = Number(e.dataTransfer.getData("text/plain"));
							if (Number.isInteger(from)) setTabs(ts => moveTabBefore(ts, from, tab.key));
							setDragKey(null);
							setDropKey(null);
						}}
						onKeyDown={e => {
							if (!e.altKey) return;
							const idx = tabs.findIndex(t => t.key === tab.key);
							if (idx < 0) return;
							const target =
								e.key === "ArrowLeft"
									? tabs[idx - 1]?.key
									: e.key === "ArrowRight"
										? tabs[idx + 1]?.key
										: undefined;
							if (target === undefined) return;
							e.preventDefault();
							setTabs(ts => moveTabBefore(ts, tab.key, target));
							setActive(tab.key);
						}}
						onAuxClick={e => {
							// Middle-click closes the tab (openchamber sortable-tabs-strip parity).
							if (e.button === 1) {
								e.preventDefault();
								closeTab(tab.key);
							}
						}}
					>
						<Icon name="terminal-box" className="h-3.5 w-3.5 shrink-0" />
						<span className="truncate">{tab.label}</span>
						{tab.terminalId ? (
							<span className="gui-terminal-tab-agent">{t("tools.terminalAgentMark")}</span>
						) : null}
						<button
							type="button"
							aria-label={t("settings.close")}
							title={t("settings.close")}
							className={`gui-term-close ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded text-[var(--color-text-faint)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] focus-visible:opacity-100${
								tab.key === activeKey ? " opacity-80" : " opacity-0 group-hover:opacity-100"
							}`}
							onClick={e => {
								e.stopPropagation();
								closeTab(tab.key);
							}}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					</div>
				))}
				<button
					type="button"
					aria-label={t("general.newTab")}
					title={t("general.newTab")}
					className="gui-terminal-new ml-0.5 flex h-[26px] w-6 items-center justify-center rounded-full text-[var(--color-text-faint)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
					onClick={() => newTab(cwd)}
				>
					<Icon name="add" className="h-3.5 w-3.5" />
				</button>
				<div className="ml-auto" />
			</div>
			<div className="gui-terminal-body min-h-0 flex-1 px-2.5 pb-2.5 pt-1">
				{tabs.map(tab => (
					<TerminalTab
						key={tab.key}
						rpc={rpc}
						cwd={tab.cwd}
						active={tab.key === activeKey}
						defaultLabel={tab.cwd === cwd ? defaultLabel : undefined}
						terminalId={tab.terminalId}
						onLabel={label => setTabs(ts => ts.map(x => (x.key === tab.key ? { ...x, label } : x)))}
						onControlChange={(control, agentReleased) =>
							setTabs(ts => ts.map(x => (x.key === tab.key ? { ...x, control, agentReleased } : x)))
						}
					/>
				))}
			</div>
		</div>
	);
}
