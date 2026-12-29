import * as os from "node:os";
import { formatCollabWebLink, parseCollabLink } from "@musepi/collab-proto";
import { Spacer } from "@musepi/pi-tui";
import { APP_NAME } from "@musepi/pi-utils";
import { CollabHost } from "../collab/host";
import { type LanBeaconHandle, startLanBeacon } from "../collab/lan-beacon";
import {
	configuredExposure,
	findLanIpv4,
	isTailscaleIpv4,
	type LanShareUrls,
	LocalShareManager,
	shareCandidateUrls,
} from "../collab/local-share";
import { PairCodes, PairResolveLimiter } from "../collab/pair-codes";
import { CollabPeerLink } from "../collab/peer";
import type { SettingPath, SettingValue } from "../config/settings";
import { settings } from "../config/settings";
import type { DaemonWsHandle } from "../daemon/ws-transport";
import { parseExportArgs } from "../export/html/args";
import { shareSession } from "../export/share";
import {
	checkoutGithubPrWorktree,
	formatGithubInstallNextSteps,
	installGithubWorkflow,
	parseGithubWorkflowYaml,
	parsePrNumber,
} from "../github";
import { t } from "../i18n/index.js";
import type { InteractiveModeContext } from "../modes/types";
import { extractLastCodeBlock, extractLastCommand } from "../modes/utils/copy-targets";
import { theme } from "../render/theme/theme";
import { urlHyperlinkAlways } from "../tui";
import { copyToClipboard } from "../utils/clipboard";
import { probeRepoOrigin } from "../utils/github-agent-auth";
import { refreshStatusLine } from "./builtin-modes";
import { CollabQrCodeComponent } from "./helpers/collab-qrcode";
import { commandConsumed, errorMessage, parseSubcommand, usage } from "./helpers/parse";
import type { SlashCommandSpec } from "./types";

/** Scheme-less display form of a browser deep link: accent + underline, OSC-8 linked to the full URL. */
function collabWebLinkClickable(webLink: string): string {
	const display = theme.fg("accent", `\x1b[4m${webLink.replace(/^https?:\/\//, "")}\x1b[24m`);
	return urlHyperlinkAlways(webLink, display);
}

interface TuiPairState {
	codes: PairCodes;
	limiter: PairResolveLimiter;
	ws: DaemonWsHandle | null;
	beacon: LanBeaconHandle | null;
}

const tuiPairStates = new WeakMap<CollabHost, TuiPairState>();

async function armTuiLanPairing(ctx: InteractiveModeContext, host: CollabHost): Promise<string | null> {
	if (!ctx.collabTransport?.relay || !host.webLink) return null;
	let state = tuiPairStates.get(host);
	if (!state) {
		state = {
			codes: new PairCodes(),
			limiter: new PairResolveLimiter(),
			ws: null,
			beacon: null,
		};
		tuiPairStates.set(host, state);
	}
	const { code, expiresAt } = state.codes.mint(host.webLink);
	let pairPort = 8301;
	if (process.env.MUSEPI_DISABLE_LAN_BEACON !== "1") {
		const [{ PAIR_PORT }, { startDaemonWs }] = await Promise.all([
			import("../daemon/session-host"),
			import("../daemon/ws-transport"),
		]);
		pairPort = PAIR_PORT;
		if (!state.ws) {
			state.ws = await startDaemonWs({
				port: pairPort,
				host: "0.0.0.0",
				restrictToPrivateLan: true,
				onMessage: (conn, text) => {
					let req: { method?: unknown; params?: { code?: unknown } };
					try {
						req = JSON.parse(text) as { method?: unknown; params?: { code?: unknown } };
					} catch {
						conn.send({ error: { message: "invalid json" } });
						return;
					}
					if (req.method !== "pair.resolve") {
						conn.send({ error: { message: "unsupported method" } });
						return;
					}
					const presented = typeof req.params?.code === "string" ? req.params.code : "";
					const peer = conn.remoteAddress ?? "unknown";
					if (!state!.limiter.allowed(peer)) {
						conn.send({ error: { message: "too many pair attempts" } });
						return;
					}
					const webLink = state!.codes.spend(presented);
					if (!webLink) {
						state!.limiter.fail(peer);
						conn.send({ error: { message: "invalid or expired pair code" } });
						return;
					}
					conn.send({ result: { webLink } });
				},
				onClose: () => {},
			}).catch(() => null);
		}
		if (!state.beacon) {
			state.beacon = await startLanBeacon({
				name: os.hostname() || "MusePi",
				pairPort: state.ws?.port ?? pairPort,
			}).catch(() => null);
		}
	}
	const lanHost = findLanIpv4();
	const expiresInSec = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
	return `Pair code: ${code}${lanHost ? ` · address ${lanHost}:${state.ws?.port ?? pairPort}` : ""} (single-use, expires in ${expiresInSec}s)`;
}

async function stopTuiLanPairing(host: CollabHost | undefined): Promise<void> {
	if (!host) return;
	const state = tuiPairStates.get(host);
	if (!state) return;
	tuiPairStates.delete(host);
	state.codes.clear();
	await state.beacon?.close().catch(() => {});
	await state.ws?.close().catch(() => {});
}

/** Join hint printed by /collab: compact terminal link + clickable browser deep link. */
async function stopCollabSharing(ctx: InteractiveModeContext): Promise<void> {
	await stopTuiLanPairing(ctx.collabHost);
	await ctx.collabHost?.stop("host stopped");
	ctx.collabHost = undefined;
	if (ctx.collabTransport) {
		await ctx.collabTransport.stop();
		ctx.collabTransport = undefined;
	}
}

interface AltLinkInfo {
	label: string;
	webLink: string;
}

function isSelfSignedWebLink(webLink: string): boolean {
	const url = new URL(webLink);
	return url.protocol === "https:" && !url.hostname.endsWith(".ts.net");
}

function collabLinkHint(
	host: CollabHost,
	heading: string,
	view = false,
	alt: AltLinkInfo[] = [],
	certHint?: string,
): string {
	const bullet = theme.fg("accent", theme.format.bullet);
	// One link form: there is no read-only variant to choose.
	const link = host.link;
	const webLink = host.webLink;
	const rows = [
		theme.fg("success", heading),
		` ${bullet} ${theme.fg("muted", view ? t("commands.watchAnotherTerminal") : t("commands.joinAnotherTerminal"))} ${APP_NAME} join "${link}"`,
		` ${bullet} ${theme.fg("muted", t("commands.anyWebBrowser"))} ${collabWebLinkClickable(webLink)}`,
	];
	for (const a of alt) {
		rows.push(` ${bullet} ${theme.fg("muted", a.label)}: ${collabWebLinkClickable(a.webLink)}`);
	}
	if (certHint) {
		rows.push(theme.fg("dim", certHint));
	}
	rows.push(theme.fg("dim", view ? t("commands.anyoneLinkCan.info") : t("commands.anyoneLinkCan.info2")));
	return rows.join("\n");
}

function showCollabQrCode(ctx: InteractiveModeContext, webLink: string): void {
	try {
		ctx.present([new Spacer(1), new CollabQrCodeComponent(webLink)]);
	} catch (err) {
		ctx.showError(t("commands.failedRenderCollabWith0.info", errorMessage(err)));
	}
}

function showCollabLink(
	ctx: InteractiveModeContext,
	host: CollabHost,
	heading: string,
	view = false,
	alt: AltLinkInfo[] = [],
	qrWebLink?: string,
	certHint?: string,
): void {
	ctx.showStatus(collabLinkHint(host, heading, view, alt, certHint), { dim: false });
	// One link form since read-only links were retired: the QR encodes the
	// same link the status prints (host.webViewLink is always empty now).
	showCollabQrCode(ctx, qrWebLink ?? host.webLink);
}

interface LocalShareStart {
	host: CollabHost;
	transport: LocalShareManager;
	urls: LanShareUrls;
}

/**
 * Start a self-hosted share — a LAN relay or a cloudflared tunnel — and register
 * it as the session's collab host. Shared by `/collab lan|tunnel` and `/pair`,
 * which differ only in what they show afterwards. Returns null when startup
 * failed; the error has already been surfaced.
 */
async function startLocalShare(
	ctx: InteractiveModeContext,
	options: { port?: number; tunnelProvider?: string } = {},
): Promise<LocalShareStart | null> {
	const { port, tunnelProvider } = options;
	const transport = new LocalShareManager({
		port,
		onStatus: line => ctx.showStatus(line, { dim: true }),
	});
	const host = new CollabHost(ctx);
	let urls: LanShareUrls;
	try {
		urls = tunnelProvider ? await transport.startTunnel(tunnelProvider) : await transport.startLan();
		await host.start(urls.joinUrl, "", urls.webJoinUrl, shareCandidateUrls(urls));
	} catch (err) {
		await transport.stop().catch(() => {});
		const message = errorMessage(err);
		// EADDRINUSE from a previous share that never got torn down, or a
		// missing cloudflared binary (both common setup mistakes).
		const hint = /Failed to listen/i.test(message)
			? t("commands.text")
			: /is not installed/i.test(message)
				? t("commands.text2")
				: "";
		ctx.showError(
			tunnelProvider
				? t("commands.failedStartTunnelCollabWith0", message + hint)
				: t("commands.failedStartLanCollabWith0", message + hint),
		);
		return null;
	}
	ctx.collabHost = host;
	ctx.collabTransport = transport;
	return { host, transport, urls };
}

/**
 * Show how other devices reach a LAN share: the phone-scannable QR, one https
 * link per NIC (Tailscale first when a cert-free serve URL exists), the
 * plaintext fallback for browsers that refuse the self-signed cert, and the
 * host machine's own localhost link.
 */
function presentLanShare(ctx: InteractiveModeContext, started: LocalShareStart, heading: string): void {
	const { host, transport, urls } = started;
	let alt: AltLinkInfo[] = [];
	let qrWebLink: string | undefined;
	let certHint: string | undefined;
	// Other devices need the https link (insecure http cannot run WebCrypto);
	// the host machine itself joins over plaintext localhost instead.
	const lanIp = findLanIpv4();
	if (lanIp && transport.relay) {
		const local = `http://localhost:${transport.relay.port}/#${host.link.split(lanIp).join("localhost")}`;
		ctx.showStatus(`${t("commands.machineOpen")} ${collabWebLinkClickable(local)}`, { dim: true });
		const webLink = host.webLink;
		// A tailnet serve URL carries a real Let's Encrypt cert — no browser
		// warning — and supersedes the raw Tailscale IP link.
		let serveWebLink: string | undefined;
		if (urls.tailnetServeUrl) {
			const parsed = parseCollabLink(host.link);
			if (!("error" in parsed)) {
				// Preserve non-default Serve ports (e.g. :8443 fallback when :443 is busy).
				const serveHost = new URL(urls.tailnetServeUrl).host;
				serveWebLink = formatCollabWebLink(
					`wss://${serveHost}`,
					parsed.roomId,
					parsed.key,
					parsed.writeToken ?? new Uint8Array(),
					urls.tailnetServeUrl,
				);
			}
		}
		alt = (urls.alt ?? [])
			.filter(u => u.joinUrl !== urls.joinUrl)
			.map(u => {
				const ip = new URL(u.joinUrl).hostname;
				// The browser deep link is what matters for a phone; the terminal
				// join link is derivable from it. The raw Tailscale IP stays listed
				// even when serve is up: the MagicDNS name is unresolvable on hosts
				// whose manual DNS shadows Tailscale's split-DNS, so the 100.x
				// direct link is the reliable fallback.
				return {
					label: isTailscaleIpv4(ip) ? t("commands.tailscaleIp") : ip,
					webLink: webLink.split(lanIp).join(ip),
				};
			});
		if (serveWebLink) {
			alt.unshift({ label: t("commands.tailscale"), webLink: serveWebLink });
		}
		// No-encryption fallback: plain http is a non-secure context (no
		// crypto.subtle), so the peer degrades to plaintext frames — zero
		// warning, zero E2E.
		alt.push({
			label: t("commands.plaintextHttp"),
			webLink: `http://${lanIp}:${transport.relay.port}/#${host.link}`,
		});
		// QR is scanned by phones: prefer the zero-warning serve link, else the
		// Tailscale IP, else the LAN link.
		qrWebLink = serveWebLink ?? alt.find(a => isTailscaleIpv4(new URL(a.webLink).hostname))?.webLink ?? webLink;
		// Raw-LAN / Tailscale-IP https links carry the self-signed cert; warn up
		// front because the browser's certificate interstitial appears before any
		// in-page guidance can load. (Serve links end in .ts.net and carry a real
		// Let's Encrypt cert — excluded.)
		certHint = [webLink, ...alt.map(a => a.webLink)].some(isSelfSignedWebLink)
			? t("commands.firstVisitShowsSelf")
			: undefined;
	}
	showCollabLink(ctx, host, heading, false, alt, qrWebLink, certHint);
}

/**
 * Render a "<Prefix>: <state>" autocomplete status line, translating both
 * parts at render time (the locale is applied after this module loads and can
 * change at runtime). Pass already-translated or dynamic text as `state`.
 */
const statusLine = (prefix: string, state: string): string => `${t(prefix)}: ${state}`;

/** Transports `/collab tunnel` accepts inline; any other id comes from `collab.exposure`. */
const INLINE_TUNNEL_PROVIDERS = new Set(["cloudflared", "tailscale", "cpolar", "ngrok"]);

export const BUILTIN_COLLABORATION_SLASH_COMMANDS: ReadonlyArray<SlashCommandSpec> = [
	{
		name: "advisor",
		icon: "advisor",
		description: "Toggle the advisor (a second model that reviews each turn and injects notes)",
		acpDescription: "Toggle advisor",
		acpInputHint: "[on|off|status|dump [raw]|configure]",
		subcommands: [
			{ name: "on", description: "Enable the advisor" },
			{ name: "off", description: "Disable the advisor" },
			{ name: "status", description: "Show advisor status" },
			{ name: "dump", description: "Copy the advisor's transcript to clipboard", usage: "[raw]" },
			{ name: "configure", description: "Open the advisor configuration editor (TUI)" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			const stats = runtime.ctx.session.getAdvisorStats();
			if (stats.active && stats.advisors.length > 1)
				return statusLine("Advisor", `${t("settings.on")} (${stats.advisors.length} ${t("settings.advisors")})`);
			if (stats.active && stats.model)
				return statusLine("Advisor", `${t("settings.on")} (${stats.model.provider}/${stats.model.id})`);
			if (stats.configured) return statusLine("Advisor", t("commands.configuredNoModel"));
			return statusLine("Advisor", t("settings.off"));
		},

		handle: async (command, runtime) => {
			const { verb, rest } = parseSubcommand(command.args);
			if (!verb || verb === "toggle") {
				const active = runtime.session.toggleAdvisorEnabled();
				const configured = runtime.session.isAdvisorEnabled();
				if (active) {
					await runtime.output("Advisor enabled.");
				} else if (configured) {
					await runtime.output("Advisor setting enabled, but no model is assigned to the 'advisor' role.");
				} else {
					await runtime.output("Advisor disabled.");
				}
				return commandConsumed();
			}
			if (verb === "on") {
				const active = runtime.session.setAdvisorEnabled(true);
				await runtime.output(
					active ? "Advisor enabled." : "Advisor setting enabled, but no model is assigned to the 'advisor' role.",
				);
				return commandConsumed();
			}
			if (verb === "off") {
				runtime.session.setAdvisorEnabled(false);
				await runtime.output("Advisor disabled.");
				return commandConsumed();
			}
			if (verb === "status") {
				await runtime.output(runtime.session.formatAdvisorStatus());
				return commandConsumed();
			}
			if (verb === "dump") {
				const isRaw = rest.toLowerCase() === "raw";
				const text = runtime.session.formatAdvisorHistoryAsText({ compact: !isRaw });
				await runtime.output(text ?? "Advisor is not active for this session.");
				return commandConsumed();
			}
			if (verb === "configure") {
				await runtime.output(
					"/advisor configure opens an interactive editor and is only available in the interactive TUI.",
				);
				return commandConsumed();
			}
			return usage("Usage: /advisor [on|off|status|dump [raw]|configure]", runtime);
		},
		handleTui: async (command, runtime) => {
			const { verb, rest } = parseSubcommand(command.args);
			if (!verb || verb === "toggle") {
				const active = runtime.ctx.session.toggleAdvisorEnabled();
				const configured = runtime.ctx.session.isAdvisorEnabled();
				if (active) {
					runtime.ctx.showStatus("Advisor enabled.");
				} else if (configured) {
					runtime.ctx.showStatus("Advisor setting enabled, but no model is assigned to the 'advisor' role.");
				} else {
					runtime.ctx.showStatus("Advisor disabled.");
				}
				refreshStatusLine(runtime.ctx);
				runtime.ctx.editor.setText("");
				return;
			}
			if (verb === "on") {
				const active = runtime.ctx.session.setAdvisorEnabled(true);
				runtime.ctx.showStatus(
					active ? "Advisor enabled." : "Advisor setting enabled, but no model is assigned to the 'advisor' role.",
				);
				refreshStatusLine(runtime.ctx);
				runtime.ctx.editor.setText("");
				return;
			}
			if (verb === "off") {
				runtime.ctx.session.setAdvisorEnabled(false);
				runtime.ctx.showStatus("Advisor disabled.");
				refreshStatusLine(runtime.ctx);
				runtime.ctx.editor.setText("");
				return;
			}
			if (verb === "status") {
				await runtime.ctx.handleAdvisorStatusCommand();
				runtime.ctx.editor.setText("");
				return;
			}
			if (verb === "dump") {
				const isRaw = rest.toLowerCase() === "raw";
				runtime.ctx.handleAdvisorDumpCommand(isRaw);
				runtime.ctx.editor.setText("");
				return;
			}
			if (verb === "configure") {
				runtime.ctx.showAdvisorConfigure();
				runtime.ctx.editor.setText("");
				return;
			}
			runtime.ctx.showStatus("Usage: /advisor [on|off|status|dump [raw]|configure]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "export",
		icon: "export",
		description: "Export session to HTML file",
		inlineHint: "[--themes] [path]",
		allowArgs: true,
		handle: async (command, runtime) => {
			try {
				const { outputPath, useUserThemes } = parseExportArgs(command.args);
				if (outputPath === "--copy" || outputPath === "clipboard" || outputPath === "copy") {
					return usage("Use /dump to copy the session to clipboard.", runtime);
				}
				const filePath = await runtime.session.exportToHtml(outputPath, useUserThemes);
				await runtime.output(`Session exported to: ${filePath}`);
				return commandConsumed();
			} catch (err) {
				return usage(`Failed to export session: ${errorMessage(err)}`, runtime);
			}
		},
		handleTui: async (command, runtime) => {
			await runtime.ctx.handleExportCommand(command.text);
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "dump",
		icon: "clipboard",
		description: "Copy session transcript to clipboard (and write LLM request JSON to tmp)",
		acpDescription: "Return full transcript as plain text, with LLM request JSON path",
		allowArgs: true,
		handle: async (_command, runtime) => {
			const text = runtime.session.formatSessionAsText();
			if (!text) {
				await runtime.output("No messages to dump yet.");
				return commandConsumed();
			}
			let sidecarPath: string | undefined;
			try {
				sidecarPath = await runtime.session.dumpLlmRequestToTmpDir();
			} catch {
				// Sidecar is best-effort; the transcript is still output below.
			}
			const lines = [text];
			if (sidecarPath)
				lines.push(
					"",
					`LLM request JSON: ${sidecarPath}`,
					"This file persists on disk and may contain raw context/secrets — treat accordingly.",
				);
			await runtime.output(lines.join("\n"));
			return commandConsumed();
		},
		handleTui: async (_command, runtime) => {
			await runtime.ctx.handleDumpCommand();
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "share",
		icon: "share",
		description: "Share session via an encrypted link (share server or secret gist)",
		handle: async (_command, runtime) => {
			try {
				const result = await shareSession(runtime.sessionManager, {
					serverUrl: runtime.settings.get("share.serverUrl"),
					store: runtime.settings.get("share.store"),
					state: runtime.session.state,
					obfuscator: runtime.settings.get("share.redactSecrets") ? runtime.session.obfuscator : undefined,
				});
				const lines = [`Share URL: ${result.url}`];
				if (result.gistUrl) lines.push(`Gist: ${result.gistUrl}`);
				if (result.truncated) lines.push("Note: large content was trimmed to fit the share size limit.");
				await runtime.output(lines.join("\n"));
				return commandConsumed();
			} catch (err) {
				return usage(`Failed to share session: ${errorMessage(err)}`, runtime);
			}
		},
		handleTui: async (_command, runtime) => {
			await runtime.ctx.handleShareCommand();
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "collab",
		icon: "broadcast",
		description: "Share this session live via a relay",
		inlineHint: "[workspace|lan|tunnel [cloudflared|ngrok|tailscale]|start|view|stop|status] [relayUrl]",
		subcommands: [
			{
				name: "view",
				description: "Share a collab link (read-only links are retired; same access as start)",
			},
			{ name: "workspace", description: "Share the multi-session workspace (peers pick a session to watch)" },
			{ name: "lan", description: "Share on the local network (self-hosted relay)" },
			{ name: "tunnel", description: "Share via the configured tunnel (cloudflared, ngrok, or tailscale)" },
			{ name: "status", description: "Show link + participants" },
			{ name: "stop", description: "Stop sharing" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.collabHost) {
				return statusLine(
					"Collab",
					`${t("commands.hosting")} (${Math.max(0, runtime.ctx.collabHost.participants.length - 1)} ${t("commands.peers")})`,
				);
			}
			if (runtime.ctx.collabPeer?.readOnly) return statusLine("Collab", t("commands.readOnlyGuest"));
			if (runtime.ctx.collabPeer) return statusLine("Collab", t("commands.peer"));
			return statusLine("Collab", t("settings.off"));
		},
		handleTui: async (command, runtime) => {
			const ctx = runtime.ctx;
			ctx.editor.setText("");
			const args = command.args.trim();
			const { verb, rest } = parseSubcommand(args);
			if (verb === "stop") {
				if (!ctx.collabHost) {
					ctx.showStatus(t("commands.notHostingCollabSession"));
					return;
				}
				await stopCollabSharing(ctx);
				ctx.showStatus(t("commands.collabStopped"));
				return;
			}
			if (verb === "status") {
				if (ctx.collabHost) {
					const names = ctx.collabHost.participants.map(p =>
						p.role === "host" ? `${p.name} (host)` : p.readOnly ? `${p.name} (view-only)` : p.name,
					);
					ctx.showStatus(
						t("commands.collabWith0With1", names.join(", "), collabWebLinkClickable(ctx.collabHost.webLink)),
					);
				} else if (ctx.collabPeer) {
					ctx.showStatus(
						ctx.collabPeer.readOnly ? t("commands.collabSessionReadOnly") : t("commands.collabSessionGuest"),
					);
				} else {
					ctx.showStatus(t("commands.notCollabSession"));
				}
				return;
			}
			if (ctx.collabPeer) {
				ctx.showError(t("commands.alreadyCollabSessionGuest"));
				return;
			}
			if (verb === "workspace") {
				// Multi-session workspace share: peers land on a directory of
				// every known session and pick one to watch live. The TUI host
				// can only stream its own session; others list as history.
				const [arg0, arg1] = rest.trim().split(/\s+/);
				const isTunnel = arg0 === "tunnel";
				// `/collab workspace tunnel [cloudflared|ngrok|tailscale]` mirrors
				// the session share: an inline transport overrides `collab.exposure`.
				const providerArg = isTunnel && arg1 && INLINE_TUNNEL_PROVIDERS.has(arg1) ? arg1 : undefined;
				const provider = providerArg ?? configuredExposure();
				const transport = new LocalShareManager({
					onStatus: line => ctx.showStatus(line, { dim: true }),
				});
				const { listAllSessions } = await import("../session/session-listing");
				const currentId = ctx.sessionManager.getSessionId();
				const workspaceProvider = {
					listWorkspaceSessions: async () => {
						const all = await listAllSessions();
						const rows = all.map(s => ({
							id: s.id,
							title:
								(s.firstMessage && s.firstMessage !== "(no messages)" ? s.firstMessage : null)?.slice(0, 80) ??
								null,
							cwd: s.cwd ?? null,
							messageCount: s.messageCount,
							working: s.id === currentId ? ctx.session.isStreaming : false,
							paused: false,
							live: s.id === currentId,
							updatedAt: s.modified.getTime(),
						}));
						// The live session always leads the directory.
						return rows.sort((a, b) =>
							a.id === currentId ? -1 : b.id === currentId ? 1 : b.updatedAt - a.updatedAt,
						);
					},
					subscribeWorkspace: (cb: () => void) =>
						ctx.session.subscribe(event => {
							if (event.type === "agent_start" || event.type === "agent_end") cb();
						}),
					switchWorkspaceSession: async (sessionId: string) => sessionId === currentId,
				};
				ctx.workspace = workspaceProvider;
				const host = new CollabHost(ctx, "workspace");
				let urls: LanShareUrls;
				try {
					urls = isTunnel ? await transport.startTunnel(provider) : await transport.startLan();
					await host.start(urls.joinUrl, "", urls.webJoinUrl, shareCandidateUrls(urls));
				} catch (err) {
					await transport.stop().catch(() => {});
					ctx.workspace = undefined;
					ctx.showError(
						isTunnel
							? t("Failed to start tunnel workspace: {0}", errorMessage(err))
							: t("Failed to start LAN workspace: {0}", errorMessage(err)),
					);
					return;
				}
				ctx.collabHost = host;
				ctx.collabTransport = transport;
				const heading = t("Workspace collab started — peers can browse all sessions");
				if (isTunnel) {
					showCollabLink(ctx, host, heading, false);
				} else {
					presentLanShare(ctx, { host, transport, urls }, heading);
				}
				return;
			}
			if (verb === "lan" || verb === "tunnel") {
				const isTunnel = verb === "tunnel";
				// `/collab tunnel [cloudflared|ngrok|tailscale] [port]` — an inline
				// provider overrides `collab.exposure`, which is the default otherwise.
				const [arg0, arg1] = rest.trim().split(/\s+/);
				const providerArg = isTunnel && arg0 && INLINE_TUNNEL_PROVIDERS.has(arg0) ? arg0 : undefined;
				const provider = providerArg ?? configuredExposure();
				const portArg = providerArg ? arg1 : arg0;
				const port = parseInt(portArg ?? "", 10) || undefined;
				if (isTunnel) {
					const started = await startLocalShare(ctx, { port, tunnelProvider: provider });
					if (started) showCollabLink(ctx, started.host, t("commands.collabSessionStarted"), false);
					return;
				}
				const started = await startLocalShare(ctx, { port });
				if (started) presentLanShare(ctx, started, t("commands.collabSessionStarted2"));
				return;
			}
			const knownStartVerb = verb === "start" || verb === "view";
			const view = verb === "view";
			if (ctx.collabHost) {
				showCollabLink(ctx, ctx.collabHost, t("commands.collabSessionActive"), false);
				if (view) {
					ctx.showStatus("Note: read-only collab links are retired; this link grants full session access.", {
						dim: true,
					});
				}
				return;
			}
			const explicitUrl = knownStartVerb ? rest : args;
			const relayInput = explicitUrl || ctx.settings.get("collab.relayUrl") || "";
			if (!relayInput) {
				ctx.showError(t("commands.noRelayConfigured.info"));
				return;
			}
			// Scheme-less relay args default to wss (ws:// must be spelled out for localhost).
			const relayUrl = relayInput.includes("://") ? relayInput : `wss://${relayInput}`;
			const webUrl = ctx.settings.get("collab.webUrl") || "";
			const host = new CollabHost(ctx);
			try {
				await host.start(relayUrl, webUrl);
			} catch (err) {
				ctx.showError(t("commands.failedStartCollabSessionWith0", errorMessage(err)));
				return;
			}
			ctx.collabHost = host;
			showCollabLink(ctx, host, t("commands.collabSessionStarted3"), false);
			if (view) {
				ctx.showStatus("Note: read-only collab links are retired; this link grants full session access.", {
					dim: true,
				});
			}
		},
	},
	{
		name: "pair",
		icon: "broadcast",
		description: "Pair the MusePi mobile app with this machine (shows a QR to scan)",
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.collabHost) return statusLine("Pair", t("commands.readyScan"));
			return statusLine("Pair", t("commands.notSharingYet"));
		},
		// Peers never reach this handler: the dispatcher keeps every command
		// outside COLLAB_PEER_ALLOWED_COMMANDS host-only, and pairing starts a
		// host share (see executeBuiltinSlashCommand).
		handleTui: async (_command, runtime) => {
			const ctx = runtime.ctx;
			ctx.editor.setText("");
			// The app reaches this machine through a LAN share, so pairing implies
			// one: reuse the running share, otherwise start it.
			if (ctx.collabHost) {
				showCollabLink(ctx, ctx.collabHost, t("commands.scanQrMusepiApp"), false);
				const pairLine = await armTuiLanPairing(ctx, ctx.collabHost);
				if (pairLine) ctx.showStatus(pairLine, { dim: false });
				return;
			}
			const started = await startLocalShare(ctx, {});
			if (started) {
				presentLanShare(ctx, started, t("commands.scanQrMusepiApp"));
				const pairLine = await armTuiLanPairing(ctx, started.host);
				if (pairLine) ctx.showStatus(pairLine, { dim: false });
			}
		},
	},
	{
		name: "join",
		icon: "signIn",
		description: "Join a shared collab session",
		inlineHint: "<link>",
		allowArgs: true,
		handleTui: async (command, runtime) => {
			const ctx = runtime.ctx;
			ctx.editor.setText("");
			const link = command.args.trim();
			if (!link) {
				ctx.showError("Usage: /join <link>");
				return;
			}
			if (ctx.collabHost) {
				ctx.showError("Stop hosting first (/collab stop)");
				return;
			}
			if (ctx.collabPeer) {
				ctx.showError("Already in a collab session (/leave first)");
				return;
			}
			try {
				await new CollabPeerLink(ctx).join(link);
			} catch (err) {
				ctx.showError(`Failed to join collab session: ${errorMessage(err)}`);
			}
		},
	},
	{
		name: "leave",
		icon: "signOut",
		description: "Leave the collab session",
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.collabHost) return statusLine("Leave collab", t("commands.hosting"));
			if (runtime.ctx.collabPeer) return statusLine("Leave collab", t("commands.peer"));
			return statusLine("Leave collab", t("commands.notCollab"));
		},
		handleTui: async (_command, runtime) => {
			const ctx = runtime.ctx;
			ctx.editor.setText("");
			if (ctx.collabPeer) {
				await ctx.collabPeer.leave("left");
				return;
			}
			if (ctx.collabHost) {
				// Host leaving = stop sharing entirely: leaving the relay up would
				// leak the LAN ports and break the next /collab lan.
				await stopCollabSharing(ctx);
				ctx.showStatus(t("commands.collabStopped"));
				return;
			}
			ctx.showStatus(t("commands.notCollabSession"));
		},
	},
	{
		name: "browser",
		icon: "globe",
		description: "Toggle browser headless vs visible mode",
		acpInputHint: "[headless|visible]",
		subcommands: [
			{ name: "headless", description: "Switch to headless mode" },
			{ name: "visible", description: "Switch to visible mode" },
		],
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!runtime.ctx.settings.get("browser.enabled" as SettingPath))
				return statusLine("Browser", t("commands.disabled"));
			return runtime.ctx.settings.get("browser.headless" as SettingPath)
				? statusLine("Browser", t("commands.headless"))
				: statusLine("Browser", t("commands.visible"));
		},

		handle: async (command, runtime) => {
			const arg = command.args.toLowerCase();
			const enabled = runtime.settings.get("browser.enabled" as SettingPath) as boolean;
			if (!enabled) return usage("Browser tool is disabled (enable in settings).", runtime);
			const current = runtime.settings.get("browser.headless" as SettingPath) as boolean;
			let next = current;
			if (!arg) next = !current;
			else if (arg === "headless" || arg === "hidden") next = true;
			else if (arg === "visible" || arg === "show" || arg === "headful") next = false;
			else return usage("Usage: /browser [headless|visible]", runtime);
			runtime.settings.set("browser.headless" as SettingPath, next as SettingValue<SettingPath>);
			const tool = runtime.session.getToolByName("browser");
			if (tool && "restartForModeChange" in tool) {
				try {
					await (tool as { restartForModeChange: () => Promise<void> }).restartForModeChange();
				} catch (err) {
					// Setting was already mutated; surface the restart failure so the
					// user knows the browser is in an inconsistent state.
					await runtime.output(
						`Browser mode set to ${next ? "headless" : "visible"}, but restart failed: ${errorMessage(err)}`,
					);
					return commandConsumed();
				}
			}
			await runtime.output(`Browser mode: ${next ? "headless" : "visible"}`);
			return commandConsumed();
		},
		handleTui: async (command, runtime) => {
			const arg = command.args.toLowerCase();
			const current = settings.get("browser.headless" as SettingPath) as boolean;
			let next = current;
			if (!(settings.get("browser.enabled" as SettingPath) as boolean)) {
				runtime.ctx.showWarning("Browser tool is disabled (enable in settings)");
				runtime.ctx.editor.setText("");
				return;
			}
			if (!arg) {
				next = !current;
			} else if (arg === "headless" || arg === "hidden") {
				next = true;
			} else if (arg === "visible" || arg === "show" || arg === "headful") {
				next = false;
			} else {
				runtime.ctx.showStatus("Usage: /browser [headless|visible]");
				runtime.ctx.editor.setText("");
				return;
			}
			settings.set("browser.headless" as SettingPath, next as SettingValue<SettingPath>);
			const tool = runtime.ctx.session.getToolByName("browser");
			if (tool && "restartForModeChange" in tool) {
				try {
					await (tool as { restartForModeChange: () => Promise<void> }).restartForModeChange();
				} catch (error) {
					runtime.ctx.showWarning(`Failed to restart browser: ${errorMessage(error)}`);
					runtime.ctx.editor.setText("");
					return;
				}
			}
			runtime.ctx.showStatus(`Browser mode: ${next ? "headless" : "visible"}`);
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "copy",
		icon: "copy",
		description: "Pick text or code from the conversation to copy",
		allowArgs: true,
		handleTui: async (command, runtime) => {
			const arg = command.args.trim().toLowerCase();
			if (!arg) {
				runtime.ctx.showCopySelector();
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "code") {
				const block = extractLastCodeBlock(runtime.ctx.session.messages);
				if (!block) {
					runtime.ctx.showStatus("No code block to copy.");
					runtime.ctx.editor.setText("");
					return;
				}
				await copyToClipboard(block.code);
				runtime.ctx.showStatus("Copied code block to clipboard");
				runtime.ctx.editor.setText("");
				return;
			}
			if (arg === "cmd" || arg === "command") {
				const lastCommand = extractLastCommand(runtime.ctx.session.messages);
				if (!lastCommand) {
					runtime.ctx.showStatus("No command to copy.");
					runtime.ctx.editor.setText("");
					return;
				}
				await copyToClipboard(lastCommand.code);
				runtime.ctx.showStatus(`Copied ${lastCommand.kind === "bash" ? "bash command" : "eval code"} to clipboard`);
				runtime.ctx.editor.setText("");
				return;
			}
			runtime.ctx.showStatus("Usage: /copy [code|cmd]");
			runtime.ctx.editor.setText("");
		},
	},
	{
		name: "github",
		icon: "share",
		description: "Set up @musepi GitHub Runner, inspect status, or check out a PR into a worktree",
		acpDescription: "Manage GitHub @musepi runner and PR worktrees",
		acpInputHint: "<install|status|pr <number>>",
		allowArgs: true,
		subcommands: [
			{ name: "install", description: "Generate .github/workflows/musepi.yml", usage: "[model]" },
			{ name: "status", description: "Check .github/workflows/musepi.yml and repo slug" },
			{ name: "pr", description: "Check out a PR into an isolated local worktree", usage: "<number>" },
		],
		handle: async (command, runtime) => {
			const parts = command.args.trim().split(/\s+/).filter(Boolean);
			const sub = (parts[0] ?? "status").toLowerCase();
			if (sub === "status") {
				const origin = probeRepoOrigin(runtime.cwd);
				const root = origin.root ?? runtime.cwd;
				const wfPath = `${root}/.github/workflows/musepi.yml`;
				const file = Bun.file(wfPath);
				if (!(await file.exists())) {
					runtime.output(
						`No .github/workflows/musepi.yml found (${origin.slug ?? root}). Run /github install to set it up.`,
					);
					return;
				}
				const parsed = parseGithubWorkflowYaml(await file.text());
				runtime.output(
					[
						`GitHub @musepi Runner: configured${origin.slug ? ` (${origin.slug})` : ""}`,
						`  Workflow: ${wfPath}`,
						`  Model:    ${parsed.model ?? "unknown"}`,
						`  Identity: ${parsed.identityMode === "app" ? `MusePiBot (${parsed.appSlug ?? "musepibot"})` : "built-in GITHUB_TOKEN"}`,
						`  Secret:   ${parsed.secretName ?? "unknown"}`,
					].join("\n"),
				);
				return;
			}
			if (sub === "install") {
				const model = parts[1];
				try {
					const installed = await installGithubWorkflow({
						cwd: runtime.cwd,
						model,
						force: false,
					});
					runtime.output(
						formatGithubInstallNextSteps(installed, {
							tokenUrl: installed.tokenUrl,
							appSlug: installed.appSlug,
						}),
					);
				} catch (err) {
					runtime.output(`GitHub install failed: ${errorMessage(err)}`);
				}
				return;
			}
			if (sub === "pr") {
				const prNumber = parsePrNumber(parts[1]);
				if (prNumber === null) {
					runtime.output("Usage: /github pr <number>");
					return;
				}
				const result = await checkoutGithubPrWorktree({ cwd: runtime.cwd, number: prNumber });
				if ("error" in result) {
					runtime.output(`Failed to check out PR #${prNumber}: ${result.error}`);
					return;
				}
				runtime.output(
					`${result.reused ? "Reused" : "Checked out"} PR #${result.number}: ${result.title}\n  Worktree: ${result.worktreePath}\n  Branch: ${result.branch}`,
				);
				return;
			}
			runtime.output("Usage: /github <install [model]|status|pr <number>>");
		},
	},
];
