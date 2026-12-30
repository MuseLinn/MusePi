import type { RpcClient } from "@musepi/client-core";
import { useSlotComponents } from "@musepi/client-core/src/lib/slot-registry";
import { COMPOSER_DOCK_SLOT } from "@musepi/client-ui-composer/client";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { SessionComposer, type SlotHostProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import { AgentIsland } from "@musepi/client-ui-conversation/src/client/AgentIsland";
import { MessageTreeButton } from "@musepi/client-ui-conversation/src/client/MessageTree";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import { Icon } from "@musepi/client-ui-primitives";
import type { SessionEntry } from "@musepi/pi-wire";
import { Columns2 as Columns2IconData, Info as InfoIconData, Maximize2 as Maximize2IconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function makeMessageEntry(id: string, role: "user" | "assistant", text: string, timestamp: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp,
		message: {
			role,
			content: [{ type: "text", text }],
			timestamp,
		},
	} as unknown as SessionEntry;
}

const now = Date.now();
const rightEntries = [
	makeMessageEntry("ru1", "user", "hello?", now - 11 * 3_600_000),
	makeMessageEntry("ra1", "assistant", "Hello! How can I help you today?", now - 11 * 3_600_000 + 16_000),
];

const registryRpc = {
	request: async (method: string) => {
		if (method === "extensions.list") {
			return {
				version: 1,
				extensions: [],
				components: [
					{
						slot: COMPOSER_DOCK_SLOT,
						id: "activity",
						extensionId: "musepi-stats-pills",
						code: "export default () => null;",
					},
					{
						slot: COMPOSER_DOCK_SLOT,
						id: "usage",
						extensionId: "musepi-stats-pills",
						code: "export default () => null;",
					},
				],
			};
		}
		if (method === "session.resume") {
			return {
				cwd: "/workspace/Projects",
				initial: {
					entries: rightEntries,
					cursor: rightEntries.length,
					isStreaming: false,
					projections: {
						values: {
							contextUsage: {
								tokens: 12000,
								contextWindow: 128000,
								percent: 9.4,
								model: "opencode-go/muse-ember-1.1",
							},
						},
						seq: 1,
					},
				},
			};
		}
		if (method === "settings.get") return {};
		if (method === "session.list") return [];
		if (method === "session.todos") return { items: [] };
		if (method === "session.contextUsage") {
			return { tokens: 75800, contextWindow: 128000, percent: 59.2, model: "opencode-go/muse-ember-1.1" };
		}
		return null;
	},
	addEventListener: () => () => {},
	dispose: () => {},
} as unknown as RpcClient;

const wrappedRpc = new Proxy(registryRpc, {
	get(target, prop, recv) {
		if (prop === "request") {
			return async (method: string, params?: Record<string, unknown>) => {
				if (method === "extensions.list") return { version: 1, extensions: [], components: [] };
				return target.request(method, params);
			};
		}
		return Reflect.get(target, prop, recv);
	},
});

function ProbeSlotHost({ slot, registryRpc: r }: SlotHostProps): React.ReactNode {
	if (slot !== COMPOSER_DOCK_SLOT || r !== registryRpc) return null;
	return (
		<div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 11.5, color: "var(--color-text-muted)" }}>
			<span
				className="gui-stat-pill"
				style={{ padding: "2px 8px", borderRadius: 999, border: "1px solid var(--border)" }}
			>
				12 turns · 206.9 tok/s
			</span>
			<span
				className="gui-stat-pill"
				style={{ padding: "2px 8px", borderRadius: 999, border: "1px solid var(--border)" }}
			>
				167.4K tokens
			</span>
		</div>
	);
}

function ProbePanelTools(): React.ReactNode {
	return (
		<>
			<button type="button" className="gui-pane-tool" aria-label="New tab">
				<Icon name="add" className="h-3.5 w-3.5" />
			</button>
			<button type="button" className="gui-pane-tool" aria-label="Split panel">
				<MorphIcon icon={Columns2IconData} size={14} spring="snappy" reducedMotion="user" className="h-3.5 w-3.5" />
			</button>
			<button type="button" className="gui-pane-tool" aria-label="Maximize panel">
				<MorphIcon
					icon={Maximize2IconData}
					size={14}
					spring="snappy"
					reducedMotion="user"
					className="h-3.5 w-3.5"
				/>
			</button>
		</>
	);
}

function ProbeWinOverlay(): React.ReactNode {
	return (
		<div
			data-probe-win-overlay="true"
			style={{
				position: "absolute",
				top: 0,
				right: 0,
				width: 150,
				height: 40,
				display: "flex",
				alignItems: "center",
				justifyContent: "flex-end",
				gap: 18,
				paddingRight: 16,
				pointerEvents: "none",
				zIndex: 40,
				color: "var(--color-text-muted)",
				fontSize: 12,
				background: "color-mix(in oklab, var(--color-danger) 8%, transparent)",
			}}
		>
			<span>—</span>
			<span>□</span>
			<span>×</span>
		</div>
	);
}

const SHARED_PROBE_VARS = {
	"--gui-header-h": "40px",
	"--gui-shell-inset-top": "0px",
	"--gui-card-gutter": "8px",
	"--gui-shell-rail-gap": "8px",
	"--gui-overlay-right-w": "150px",
	"--gui-chrome-right-gap": "8px",
	"--gui-global-utility-w": "36px",
	"--gui-global-controls-width": "186px",
	"--gui-right-dock-w": "332px",
} as React.CSSProperties;

function SplitParityScene(): React.ReactNode {
	useSlotComponents(registryRpc, COMPOSER_DOCK_SLOT);
	return (
		<div
			data-probe-shell="split"
			style={{
				position: "fixed",
				inset: 0,
				display: "flex",
				flexDirection: "column",
				width: "100vw",
				height: "100vh",
				background: "var(--bg)",
				...SHARED_PROBE_VARS,
			}}
		>
			<div className="gui-workbench-topbar gui-workbench-topbar--split" data-right-dock-lifted="true">
				<header
					className="gui-header gui-header--session gui-header--split gui-header--dock-lifted flex flex-shrink-0 items-center gap-2 px-4"
					data-split-active="true"
					data-right-dock-lifted="true"
					style={{ height: 40 }}
				>
					<div
						className="gui-header-menu"
						style={{
							position: "fixed",
							left: 16,
							top: 6,
							height: 28,
							display: "flex",
							alignItems: "center",
							gap: 4,
						}}
					>
						<button type="button" data-header-trigger="command" className="gui-header-command">
							<Icon name="search" className="h-3.5 w-3.5" />
							<span className="gui-header-command-label">运行命令</span>
						</button>
						<button
							type="button"
							data-header-trigger="global-pause"
							className="gui-pause-btn gui-global-pause-btn gui-tool-btn--p2"
						>
							□
						</button>
						<button
							type="button"
							data-header-trigger="mini-chat"
							className="gui-tool-btn gui-tool-btn--p2 h-7 w-7"
						>
							◎
						</button>
					</div>
					<div className="ml-auto flex shrink-0 items-center gap-1">
						<div
							className="gui-header-global-controls flex shrink-0 items-center gap-1"
							style={{ width: 28, justifyContent: "flex-end" }}
						>
							<span className="gui-tool-btn gui-tool-btn--p2 inline-flex h-7 w-7 items-center justify-center">
								♢
							</span>
						</div>
					</div>
				</header>
			</div>
			<div
				className="gui-workbench-frame"
				data-split-active="true"
				data-right-dock-lifted="true"
				style={{
					display: "flex",
					flexDirection: "row",
					flex: "1 1 0%",
					minWidth: 0,
					minHeight: 0,
					marginRight: "var(--gui-card-gutter)",
					background: "transparent",
					boxSizing: "border-box",
				}}
			>
				<div
					className="gui-split-tree"
					style={{
						display: "grid",
						gridTemplateColumns: "1fr 1fr",
						gap: 0,
						flex: "1 1 0",
						minWidth: 0,
						minHeight: 0,
					}}
				>
					<div
						className="gui-split-leaf"
						data-pane="left"
						style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}
					>
						<div
							className="gui-split-pane-shell gui-split-pane-shell--top-row gui-split-pane-shell--focused flex min-h-0 min-w-0 flex-1 flex-col"
							data-top-left="true"
							data-bottom-left="true"
						>
							<div className="gui-split-pane-header gui-split-pane-header--top-row gui-split-pane-header--focused">
								<div className="gui-split-pane-identity">
									<span className="gui-split-pane-indicator" />
									<span className="gui-split-pane-title">MusePi / 运行环境与模型</span>
								</div>
								<div className="gui-split-pane-actions">
									<button
										type="button"
										data-split-pane-session-info="true"
										className="gui-split-pane-btn"
										aria-label="Session info"
									>
										<MorphIcon icon={InfoIconData} size={13} spring="snappy" reducedMotion="user" />
									</button>
									<button type="button" className="gui-split-pane-btn" aria-label="Open in IDE">
										<Icon name="code" className="h-3.5 w-3.5" />
									</button>
								</div>
							</div>
							<div
								className="gui-split-pane-card"
								style={{
									display: "flex",
									flex: 1,
									minHeight: 0,
									flexDirection: "column",
									position: "relative",
								}}
							>
								<div
									className="gui-chat-column"
									style={{
										display: "flex",
										flex: 1,
										minHeight: 0,
										flexDirection: "column",
										position: "relative",
									}}
								>
									<div className="gui-chat-head">
										<div className="gui-chat-head-left" />
										<AgentIsland
											working={false}
											status="idle"
											roleId="coder"
											expanded={false}
											onClick={() => {}}
											avatar={<AgentAvatar state="listening" size={28} seed="probe-split-left" />}
											name="助手"
											roleTag="编码"
											statusLabel="空闲"
											lastActivity="10 小时前"
											pods={[]}
											openPodId={null}
											onTogglePod={() => {}}
										/>
										<div className="gui-chat-head-right">
											<div className="gui-surface-mode" role="tablist">
												<button
													type="button"
													role="tab"
													aria-selected="true"
													className="gui-surface-mode-btn gui-surface-mode-btn--on"
												>
													<Icon name="chat-history" className="h-3 w-3" />
													对话
												</button>
												<button
													type="button"
													role="tab"
													aria-selected="false"
													className="gui-surface-mode-btn"
												>
													<Icon name="apps-2-ai" className="h-3 w-3" />
													地图
												</button>
											</div>
											<MessageTreeButton entries={rightEntries} onJump={() => {}} />
										</div>
									</div>
									<div
										className="gui-transcript"
										style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "52px 20px 140px" }}
									>
										<div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 14 }}>
											<div
												style={{ padding: "8px 14px", borderRadius: 14, background: "var(--accent-muted)" }}
											>
												hello?
											</div>
										</div>
									</div>
									<div className="gui-composer-wrap gui-composer-wrap--floating flex flex-col px-5 pb-1">
										<SessionComposer
											working={false}
											onSend={() => {}}
											onStop={() => {}}
											rpc={registryRpc}
											registryRpc={registryRpc}
											slotHost={ProbeSlotHost}
											sessionId="probe-split-left"
											cwd="/workspace/Projects"
											entries={rightEntries}
											quotes={[]}
											onQuotesChange={() => {}}
											keepModelChip={false}
											showPets={false}
										/>
									</div>
								</div>
							</div>
						</div>
					</div>

					<div
						className="gui-split-leaf gui-split-leaf--focused"
						data-pane="right"
						style={{
							display: "flex",
							flexDirection: "column",
							minWidth: 0,
							minHeight: 0,
							borderLeft: "1px solid var(--border)",
						}}
					>
						<div className="gui-split-pane-shell gui-split-pane-shell--top-row flex min-h-0 min-w-0 flex-1 flex-col">
							<div className="gui-split-pane-header gui-split-pane-header--top-row gui-split-pane-header--top-right">
								<div className="gui-split-pane-identity">
									<span className="gui-split-pane-indicator" />
									<span className="gui-split-pane-title">MusePi / 是否在使用acp运行时</span>
								</div>
								<div className="gui-split-pane-actions" style={{ opacity: 1 }}>
									<button
										type="button"
										data-split-pane-session-info="true"
										className="gui-split-pane-btn"
										aria-label="Session info"
									>
										<MorphIcon icon={InfoIconData} size={13} spring="snappy" reducedMotion="user" />
									</button>
									<button type="button" className="gui-split-pane-btn" aria-label="Open in IDE">
										<Icon name="code" className="h-3.5 w-3.5" />
									</button>
									<button type="button" className="gui-split-pane-btn" aria-label="Close">
										<Icon name="close" className="h-3.5 w-3.5" />
									</button>
								</div>
							</div>
							<div
								className="gui-split-pane-card"
								style={{
									display: "flex",
									flex: 1,
									minHeight: 0,
									flexDirection: "column",
									position: "relative",
								}}
							>
								<SideSessionView
									sessionId="probe-split-right"
									label="是否在使用acp运行时"
									hideHeader
									peerChrome
									rpc={wrappedRpc}
									registryRpc={registryRpc}
									slotHost={ProbeSlotHost}
									showPets={false}
									activeSessionId="probe-split-left"
								/>
							</div>
						</div>
					</div>
				</div>

				<aside className="gui-workbench-right-dock flex min-h-0 flex-none flex-row" style={{ width: 332 }}>
					<aside className="gui-pane-right--inner flex min-h-0 flex-1 flex-col" style={{ width: 288 }}>
						<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
							<div className="gui-pane-head" data-gui-window-drag="band">
								<div className="gui-pane-head-strip">
									<div className="gui-surface-tabs flex items-center gap-1">
										<span
											className="gui-surface-tab gui-surface-tab--active"
											style={{ padding: "3px 10px", fontSize: 12, whiteSpace: "nowrap" }}
										>
											本回合改动
										</span>
									</div>
								</div>
								<div className="gui-pane-head-tools">
									<ProbePanelTools />
								</div>
							</div>
							<div
								className="gui-pane-body-wrap"
								style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
							>
								本会话还没有文件改动
							</div>
						</div>
					</aside>
					<div className="gui-right-rail flex flex-col items-center py-2" style={{ width: 44, flex: "none" }}>
						<button type="button" className="gui-right-rail-btn" aria-label="Changes">
							<Icon name="git-branch" className="h-4 w-4" />
						</button>
					</div>
				</aside>
			</div>
			<ProbeWinOverlay />
		</div>
	);
}

function SingleDockLiftedScene(): React.ReactNode {
	return (
		<div
			data-probe-shell="single"
			style={{
				position: "fixed",
				inset: 0,
				display: "flex",
				flexDirection: "column",
				width: "100vw",
				height: "100vh",
				background: "var(--bg)",
				...SHARED_PROBE_VARS,
			}}
		>
			<div className="gui-workbench-topbar" data-right-dock-lifted="true">
				<header
					className="gui-header gui-header--session gui-header--dock-lifted flex flex-shrink-0 items-center gap-2 px-4"
					data-right-dock-lifted="true"
					style={{ height: 40 }}
				>
					<div
						className="gui-header-menu"
						style={{
							position: "fixed",
							left: 16,
							top: 6,
							height: 28,
							display: "flex",
							alignItems: "center",
							gap: 4,
						}}
					>
						<button type="button" data-header-trigger="command" className="gui-header-command">
							<Icon name="search" className="h-3.5 w-3.5" />
							<span className="gui-header-command-label">运行命令</span>
						</button>
						<button
							type="button"
							data-header-trigger="global-pause"
							className="gui-pause-btn gui-global-pause-btn gui-tool-btn--p2"
						>
							□
						</button>
						<button
							type="button"
							data-header-trigger="mini-chat"
							className="gui-tool-btn gui-tool-btn--p2 h-7 w-7"
						>
							◎
						</button>
					</div>
					<span className="gui-breadcrumb-title" style={{ marginLeft: 184 }}>
						MusePi / 运行环境与模型
					</span>
					<div className="ml-auto flex shrink-0 items-center gap-1">
						<div className="gui-header-session-controls flex shrink-0 items-center gap-1">
							<span className="gui-tool-btn inline-flex h-7 w-7 items-center justify-center">⋯</span>
							<span className="gui-pause-btn inline-flex h-7 w-7 items-center justify-center">i</span>
							<span className="gui-pause-btn inline-flex h-7 w-7 items-center justify-center">⏸</span>
						</div>
						<div
							className="gui-header-global-controls flex shrink-0 items-center gap-1"
							style={{ width: 28, justifyContent: "flex-end" }}
						>
							<span className="gui-tool-btn gui-tool-btn--p2 inline-flex h-7 w-7 items-center justify-center">
								♢
							</span>
						</div>
					</div>
				</header>
				<div className="gui-right-panel-head-slot">
					<div className="gui-pane-head" data-gui-window-drag="band">
						<div className="gui-pane-head-strip">
							<div className="gui-surface-tabs flex items-center gap-1">
								<span
									className="gui-surface-tab gui-surface-tab--active"
									style={{ padding: "3px 10px", fontSize: 12, whiteSpace: "nowrap" }}
								>
									本回合改动
								</span>
							</div>
						</div>
						<div className="gui-pane-head-tools">
							<ProbePanelTools />
						</div>
					</div>
				</div>
			</div>
			<div
				className="gui-workbench-frame"
				data-split-active="false"
				data-right-dock-lifted="true"
				style={{
					display: "flex",
					flexDirection: "row",
					flex: "1 1 0%",
					minHeight: 0,
					minWidth: 0,
					marginTop: 0,
					marginRight: "var(--gui-card-gutter)",
				}}
			>
				<div className="gui-chat-surface flex min-h-0 flex-1 flex-col">
					<div className="flex min-h-0 flex-1">
						<div className="gui-scenes relative min-h-0 min-w-0 flex-1" style={{ padding: 20, fontSize: 13 }}>
							Single-session transcript area
						</div>
						<aside className="gui-pane-right--inner flex min-h-0 flex-none flex-col" style={{ width: 288 }}>
							<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
								<div
									className="gui-pane-body-wrap"
									style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
								>
									本会话还没有文件改动
								</div>
							</div>
						</aside>
						<div className="gui-right-rail flex flex-col items-center py-2" style={{ width: 44, flex: "none" }}>
							<button type="button" className="gui-right-rail-btn" aria-label="Changes">
								<Icon name="git-branch" className="h-4 w-4" />
							</button>
						</div>
					</div>
				</div>
			</div>
			<ProbeWinOverlay />
		</div>
	);
}

function EmptyHomeLiftedScene(): React.ReactNode {
	return (
		<div
			className="gui-main flex flex-row"
			data-probe-shell="empty-home"
			style={{
				position: "fixed",
				inset: 0,
				background: "var(--bg-sunken, var(--bg))",
				...SHARED_PROBE_VARS,
			}}
		>
			<div className="gui-rail" style={{ width: 52, flex: "none" }} />
			<div className="gui-side-keeper" data-panel="home" style={{ width: 220, flex: "none" }}>
				<div className="gui-pane-side" style={{ height: "100%", borderRadius: "var(--radius-2xl)" }} />
			</div>
			<div style={{ flex: "1 1 0%", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
				<div className="gui-workbench-topbar" data-right-dock-lifted="true">
					<header
						className="gui-header gui-header--welcome gui-header--dock-lifted flex flex-shrink-0 items-center gap-2 px-4"
						data-right-dock-lifted="true"
						style={{ height: 40 }}
					>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							<div
								className="gui-header-global-controls flex shrink-0 items-center gap-1"
								style={{ width: 28, justifyContent: "flex-end" }}
							>
								<span className="gui-tool-btn gui-tool-btn--p2 inline-flex h-7 w-7 items-center justify-center">
									♢
								</span>
							</div>
						</div>
					</header>
					<div className="gui-right-panel-head-slot">
						<div className="gui-pane-head" data-gui-window-drag="band">
							<div className="gui-pane-head-strip" />
							<div className="gui-pane-head-tools">
								<ProbePanelTools />
							</div>
						</div>
					</div>
				</div>
				<div
					className="gui-workbench-frame"
					data-split-active="false"
					data-right-dock-lifted="true"
					data-empty-home="true"
					style={{
						display: "flex",
						flexDirection: "row",
						flex: "1 1 0%",
						minHeight: 0,
						minWidth: 0,
						marginTop: 0,
						marginRight: "var(--gui-card-gutter)",
					}}
				>
					<div className="gui-chat-surface flex min-h-0 flex-1 flex-col">
						<div className="flex min-h-0 flex-1">
							<div className="gui-scenes relative min-h-0 min-w-0 flex-1">
								<div className="gui-scene gui-scene-welcome flex h-full w-full flex-col">
									<div
										className="gui-welcome-card flex min-h-0 flex-1 flex-col"
										style={{ background: "oklch(0.95 0.04 125)", padding: 24 }}
									>
										Empty Home Wallpaper
									</div>
								</div>
							</div>
							<aside className="gui-pane-right--inner flex min-h-0 flex-none flex-col" style={{ width: 288 }}>
								<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
									<div
										className="gui-pane-body-wrap"
										style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
									>
										搜索功能、文件、产物或输入 URL…
									</div>
								</div>
							</aside>
							<div
								className="gui-right-rail flex flex-col items-center py-2"
								style={{ width: 44, flex: "none" }}
							>
								<button type="button" className="gui-right-rail-btn" aria-label="Changes">
									<Icon name="git-branch" className="h-4 w-4" />
								</button>
							</div>
						</div>
					</div>
				</div>
			</div>
			<ProbeWinOverlay />
		</div>
	);
}

const rectOf = (body: ParentNode, sel: string) => {
	const el = body.querySelector<HTMLElement>(sel);
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return {
		top: Math.round(r.top),
		bottom: Math.round(r.bottom),
		left: Math.round(r.left),
		right: Math.round(r.right),
		height: Math.round(r.height),
		width: Math.round(r.width),
		centerX: Math.round(r.left + r.width / 2),
	};
};

function RightPanelSplitLiftedScene({ panelWidth = 360 }: { panelWidth?: number }): React.ReactNode {
	return (
		<div
			data-probe-shell={panelWidth === 360 ? "right-panel-split" : "right-panel-narrow"}
			style={
				{
					position: "fixed",
					inset: 0,
					display: "flex",
					flexDirection: "column",
					width: "100vw",
					height: "100vh",
					background: "var(--bg)",
					...SHARED_PROBE_VARS,
					"--gui-right-dock-w": `${panelWidth + 44}px`,
				} as React.CSSProperties
			}
		>
			<div className="gui-workbench-topbar" data-right-dock-lifted="true">
				<header
					className="gui-header gui-header--session gui-header--dock-lifted flex flex-shrink-0 items-center gap-2 px-4"
					data-right-dock-lifted="true"
					style={{ height: 40 }}
				>
					<span className="gui-breadcrumb-title">MusePi / 运行环境与模型</span>
					<div className="ml-auto flex shrink-0 items-center gap-1">
						<div
							className="gui-header-global-controls flex shrink-0 items-center gap-1"
							style={{ width: 28, justifyContent: "flex-end" }}
						>
							<span className="gui-tool-btn gui-tool-btn--p2 inline-flex h-7 w-7 items-center justify-center">
								♢
							</span>
						</div>
					</div>
				</header>
				<div className="gui-right-panel-head-slot">
					{panelWidth < 340 ? (
						<div className="gui-pane-head" data-gui-window-drag="band">
							<div className="gui-pane-head-strip">
								<div className="gui-surface-tabs flex items-center gap-1">
									<span
										className="gui-surface-tab gui-surface-tab--active"
										style={{ padding: "3px 8px", fontSize: 12, whiteSpace: "nowrap" }}
									>
										本回合改动
									</span>
								</div>
							</div>
							<div className="gui-pane-head-tools">
								<ProbePanelTools />
							</div>
						</div>
					) : null}
				</div>
			</div>
			<div
				className="gui-workbench-frame"
				data-split-active="false"
				data-right-dock-lifted="true"
				style={{
					display: "flex",
					flexDirection: "row",
					flex: "1 1 0%",
					minHeight: 0,
					minWidth: 0,
					marginTop: 0,
					marginRight: "var(--gui-card-gutter)",
				}}
			>
				<div className="gui-chat-surface flex min-h-0 flex-1 flex-col">
					<div className="flex min-h-0 flex-1">
						<div className="gui-scenes relative min-h-0 min-w-0 flex-1" style={{ padding: 20, fontSize: 13 }}>
							Chat transcript area
						</div>
						<aside
							className="gui-pane-right--inner flex min-h-0 flex-none flex-col"
							style={{ width: panelWidth }}
						>
							<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
								{panelWidth >= 340 ? (
									<div className="gui-pane-columns">
										<div className="gui-pane-col" style={{ flexGrow: 0.5 }}>
											<div className="gui-pane-head" data-gui-window-drag="band">
												<div className="gui-pane-head-strip">
													<div className="gui-surface-tabs flex items-center gap-1">
														<span
															className="gui-surface-tab gui-surface-tab--active"
															style={{ padding: "3px 8px", fontSize: 12, whiteSpace: "nowrap" }}
														>
															概览
														</span>
													</div>
												</div>
												<div className="gui-pane-head-tools">
													<button type="button" className="gui-pane-tool" aria-label="New tab col 1">
														<Icon name="add" className="h-3.5 w-3.5" />
													</button>
												</div>
											</div>
											<div
												className="gui-pane-col-body"
												style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
											>
												左栏内容
											</div>
										</div>
										<div className="gui-pane-split-divider" />
										<div className="gui-pane-col gui-pane-col--second" style={{ flexGrow: 0.5 }}>
											<div className="gui-pane-head" data-gui-window-drag="band">
												<div className="gui-pane-head-strip">
													<div className="gui-surface-tabs flex items-center gap-1">
														<span
															className="gui-surface-tab gui-surface-tab--active"
															style={{ padding: "3px 8px", fontSize: 12, whiteSpace: "nowrap" }}
														>
															概览
														</span>
													</div>
												</div>
												<div className="gui-pane-head-tools">
													<ProbePanelTools />
												</div>
											</div>
											<div
												className="gui-pane-col-body"
												style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
											>
												右栏内容
											</div>
										</div>
									</div>
								) : (
									<div
										className="gui-pane-body-wrap"
										style={{ padding: 12, fontSize: 12, color: "var(--color-text-muted)" }}
									>
										窄单栏内容
									</div>
								)}
							</div>
						</aside>
						<div className="gui-right-rail flex flex-col items-center py-2" style={{ width: 44, flex: "none" }}>
							<button type="button" className="gui-right-rail-btn" aria-label="Changes">
								<Icon name="git-branch" className="h-4 w-4" />
							</button>
						</div>
					</div>
				</div>
			</div>
			<ProbeWinOverlay />
		</div>
	);
}

function MatrixStateScene({
	mode,
}: {
	mode:
		| "empty-home-closed"
		| "empty-home-open"
		| "single-closed"
		| "single-open"
		| "single-narrow"
		| "right-panel-split"
		| "split-2-closed"
		| "split-2-open"
		| "settings";
}): React.ReactNode {
	const isSettings = mode === "settings";
	const isSplit = mode === "split-2-closed" || mode === "split-2-open";
	const panelOpen =
		mode === "empty-home-open" ||
		mode === "single-open" ||
		mode === "single-narrow" ||
		mode === "right-panel-split" ||
		mode === "split-2-open";
	const panelWidth = mode === "right-panel-split" ? 360 : mode === "single-narrow" ? 220 : 288;
	const isLifted = panelOpen && !isSettings;
	const dockW = panelOpen ? panelWidth + 44 : 44;
	return (
		<div
			data-probe-shell="matrix"
			data-matrix-mode={mode}
			style={
				{
					position: "fixed",
					inset: 0,
					display: "flex",
					flexDirection: "column",
					width: "100vw",
					height: "100vh",
					background: "var(--bg)",
					...SHARED_PROBE_VARS,
					"--gui-right-dock-w": `${dockW}px`,
				} as React.CSSProperties
			}
		>
			<div
				className={`gui-workbench-topbar${isSplit ? " gui-workbench-topbar--split" : ""}`}
				data-right-dock-lifted={isLifted ? "true" : undefined}
			>
				<header
					className={`gui-header flex flex-shrink-0 items-center gap-2 px-4${
						mode === "empty-home-closed" || mode === "empty-home-open"
							? " gui-header--welcome"
							: " gui-header--session"
					}${isSplit ? " gui-header--split" : ""}${isLifted ? " gui-header--dock-lifted" : ""}`}
					data-split-active={isSplit ? "true" : undefined}
					data-right-dock-lifted={isLifted ? "true" : undefined}
					style={{ height: 40 }}
				>
					<div
						className="gui-header-menu"
						style={{
							position: "fixed",
							left: 16,
							top: 6,
							height: 28,
							display: "flex",
							alignItems: "center",
							gap: 4,
						}}
					>
						<button type="button" data-header-trigger="command" className="gui-header-command">
							<Icon name="search" className="h-3.5 w-3.5" />
							<span className="gui-header-command-label">运行命令</span>
						</button>
					</div>
					{!isSplit && mode !== "empty-home-closed" && mode !== "empty-home-open" ? (
						<span className="gui-breadcrumb-title" style={{ marginLeft: 140 }}>
							{mode === "settings" ? "设置" : "MusePi / 运行环境与模型"}
						</span>
					) : null}
					<div className="ml-auto flex shrink-0 items-center gap-1">
						{!isSplit &&
						(mode === "single-closed" ||
							mode === "single-open" ||
							mode === "single-narrow" ||
							mode === "right-panel-split") ? (
							<div className="gui-header-session-controls flex shrink-0 items-center gap-1">
								<span className="gui-tool-btn inline-flex h-7 w-7 items-center justify-center">⋯</span>
								<span className="gui-pause-btn inline-flex h-7 w-7 items-center justify-center">i</span>
								<span className="gui-pause-btn inline-flex h-7 w-7 items-center justify-center">⏸</span>
							</div>
						) : null}
						<div
							className="gui-header-global-controls flex shrink-0 items-center gap-1"
							style={{ width: 28, justifyContent: "flex-end" }}
						>
							<span className="gui-tool-btn gui-tool-btn--p2 inline-flex h-7 w-7 items-center justify-center">
								♢
							</span>
						</div>
					</div>
				</header>
				{isLifted && !isSplit ? (
					<div className="gui-right-panel-head-slot">
						{mode !== "right-panel-split" ? (
							<div className="gui-pane-head">
								<div className="gui-pane-head-strip">
									<span>改动</span>
								</div>
								<div className="gui-pane-head-tools">
									<ProbePanelTools />
								</div>
							</div>
						) : null}
					</div>
				) : null}
			</div>
			{mode !== "settings" ? (
				<div
					className="gui-workbench-frame"
					data-split-active={isSplit ? "true" : "false"}
					data-right-dock-lifted={panelOpen ? "true" : "false"}
					data-empty-home={mode === "empty-home-closed" || mode === "empty-home-open" ? "true" : "false"}
					style={{
						display: "flex",
						flexDirection: "row",
						flex: "1 1 0%",
						minHeight: 0,
						minWidth: 0,
						marginRight: "var(--gui-card-gutter)",
					}}
				>
					{isSplit ? (
						<div
							className="gui-split-tree"
							style={{
								display: "grid",
								gridTemplateColumns: "1fr 1fr",
								gap: 0,
								flex: "1 1 0",
								minWidth: 0,
								minHeight: 0,
							}}
						>
							<div className="gui-split-leaf">
								<div className="gui-split-pane-shell gui-split-pane-shell--top-row flex min-h-0 flex-1 flex-col">
									<div className="gui-split-pane-header gui-split-pane-header--top-row">
										<span className="gui-split-pane-title">Pane A</span>
										<div className="gui-split-pane-actions">
											<span className="gui-split-pane-btn">i</span>
										</div>
									</div>
									<div className="gui-split-pane-card flex-1" />
								</div>
							</div>
							<div className="gui-split-leaf">
								<div className="gui-split-pane-shell gui-split-pane-shell--top-row flex min-h-0 flex-1 flex-col">
									<div className="gui-split-pane-header gui-split-pane-header--top-row gui-split-pane-header--top-right">
										<span className="gui-split-pane-title">Pane B</span>
										<div className="gui-split-pane-actions">
											<span className="gui-split-pane-btn">i</span>
											<span className="gui-split-pane-btn">×</span>
										</div>
									</div>
									<div className="gui-split-pane-card flex-1" />
								</div>
							</div>
						</div>
					) : (
						<div className="gui-scenes relative min-h-0 min-w-0 flex-1" />
					)}
					{panelOpen ? (
						<aside
							className="gui-pane-right--inner flex min-h-0 flex-none flex-col"
							style={{ width: panelWidth }}
						>
							<div className="gui-pane-inner flex h-full min-h-0 w-full flex-col">
								{mode === "right-panel-split" ? (
									<div className="gui-pane-columns">
										<div className="gui-pane-col" style={{ flexGrow: 0.5 }}>
											<div className="gui-pane-head">
												<div className="gui-pane-head-strip">
													<span>概览</span>
												</div>
												<div className="gui-pane-head-tools">
													<button type="button" className="gui-pane-tool">
														+
													</button>
												</div>
											</div>
											<div className="gui-pane-col-body" />
										</div>
										<div className="gui-pane-split-divider" />
										<div className="gui-pane-col gui-pane-col--second" style={{ flexGrow: 0.5 }}>
											<div className="gui-pane-head">
												<div className="gui-pane-head-strip">
													<span>概览</span>
												</div>
												<div className="gui-pane-head-tools">
													<ProbePanelTools />
												</div>
											</div>
											<div className="gui-pane-col-body" />
										</div>
									</div>
								) : isSplit ? (
									<>
										<div className="gui-pane-head">
											<div className="gui-pane-head-strip">
												<span>改动</span>
											</div>
											<div className="gui-pane-head-tools">
												<ProbePanelTools />
											</div>
										</div>
										<div className="gui-pane-body-wrap" />
									</>
								) : (
									<div className="gui-pane-body-wrap" />
								)}
							</div>
						</aside>
					) : null}
					<div className="gui-right-rail flex flex-col items-center py-2" style={{ width: 44, flex: "none" }} />
				</div>
			) : (
				<div className="flex-1" style={{ padding: 20 }}>
					Settings content
				</div>
			)}
			<ProbeWinOverlay />
		</div>
	);
}

export default {
	"split-peer-parity": {
		preset: "desktop",
		width: 1520,
		height: 720,
		capture: '[data-probe-shell="split"]',
		async render(root) {
			await mount(<SplitParityScene />, root);
			await sleep(300);
		},
		async measure(body) {
			const lCard = rectOf(body, '[data-pane="left"] .gui-split-pane-card');
			const rCard = rectOf(body, '[data-pane="right"] .gui-split-pane-card');
			const li = rectOf(body, '[data-pane="left"] .gui-agent-island-body');
			const ri = rectOf(body, '[data-pane="right"] .gui-agent-island-body');
			const lr = rectOf(body, '[data-pane="left"] .gui-chat-head-right');
			const rr = rectOf(body, '[data-pane="right"] .gui-chat-head-right');
			const lHead = rectOf(body, '[data-pane="left"] .gui-split-pane-header');
			const rActions = rectOf(body, '[data-pane="right"] .gui-split-pane-actions');
			const globalCtrl = rectOf(body, ".gui-header-global-controls");
			const pHead = rectOf(body, ".gui-workbench-right-dock .gui-pane-head");
			const pTools = rectOf(body, ".gui-workbench-right-dock .gui-pane-head-tools");
			const overlay = rectOf(body, '[data-probe-win-overlay="true"]');
			const lc = rectOf(body, '[data-pane="left"] .gui-composer-shell');
			const rc = rectOf(body, '[data-pane="right"] .gui-composer-shell');
			const ld = rectOf(body, '[data-pane="left"] .gui-composer-below-dock');
			const rd = rectOf(body, '[data-pane="right"] .gui-composer-below-dock');
			const pBody = rectOf(body, ".gui-workbench-right-dock .gui-pane-body-wrap");
			const rail = rectOf(body, ".gui-workbench-right-dock .gui-right-rail");
			return {
				elements: {
					leftIsland: { present: li !== null, ...(li ?? {}) },
					rightIsland: { present: ri !== null, ...(ri ?? {}) },
					splitHeader: { present: lHead !== null, ...(lHead ?? {}) },
					panelHead: { present: pHead !== null, ...(pHead ?? {}) },
					panelTools: { present: pTools !== null, ...(pTools ?? {}) },
					globalControls: { present: globalCtrl !== null, ...(globalCtrl ?? {}) },
					overlay: { present: overlay !== null, ...(overlay ?? {}) },
					panelBody: { present: pBody !== null, ...(pBody ?? {}) },
					rightRail: { present: rail !== null, ...(rail ?? {}) },
					islandTopDelta: { value: li && ri ? Math.abs(li.top - ri.top) : 999 },
					islandHeightDelta: { value: li && ri ? Math.abs(li.height - ri.height) : 999 },
					leftIslandCenterDelta: { value: li && lCard ? Math.abs(li.centerX - lCard.centerX) : 999 },
					rightIslandCenterDelta: { value: ri && rCard ? Math.abs(ri.centerX - rCard.centerX) : 999 },
					splitToPanelGap: { value: rCard && pBody ? pBody.left - rCard.right : 999 },
					paneToPaneGap: { value: lCard && rCard ? rCard.left - lCard.right : 999 },
					paneHeadTopDelta: { value: lHead && pHead ? Math.abs(lHead.top - pHead.top) : 999 },
					paneHeadHeightDelta: { value: lHead && pHead ? Math.abs(lHead.height - pHead.height) : 999 },
					panelCardTopDelta: { value: rCard && pBody ? Math.abs(rCard.top - pBody.top) : 999 },
					railTopDelta: { value: rCard && rail ? Math.abs(rCard.top - rail.top) : 999 },
					composerTopDelta: { value: lc && rc ? Math.abs(lc.top - rc.top) : 999 },
					composerBottomDelta: { value: lc && rc ? Math.abs(lc.bottom - rc.bottom) : 999 },
					composerHeightDelta: { value: lc && rc ? Math.abs(lc.height - rc.height) : 999 },
					dockHeightDelta: { value: ld && rd ? Math.abs(ld.height - rd.height) : 999 },
					leftNoOverlap: { value: li && lr ? lr.left - li.right : -999 },
					rightNoOverlap: { value: ri && rr ? rr.left - ri.right : -999 },
					actionsClearGlobalGap: { value: rActions && globalCtrl ? globalCtrl.left - rActions.right : -999 },
					globalClearOverlayGap: { value: globalCtrl && overlay ? overlay.left - globalCtrl.right : -999 },
					toolsClearGlobalGap: { value: pTools && globalCtrl ? globalCtrl.left - pTools.right : -999 },
					titleInfoButtonCount: { value: body.querySelectorAll('[data-split-pane-session-info="true"]').length },
				},
			};
		},
		expect: {
			leftIsland: { present: true },
			rightIsland: { present: true },
			islandTopDelta: { value: { max: 1 } },
			islandHeightDelta: { value: { max: 1 } },
			leftIslandCenterDelta: { value: { max: 40 } },
			rightIslandCenterDelta: { value: { max: 40 } },
			splitToPanelGap: { value: { max: 1 } },
			paneToPaneGap: { value: { max: 1 } },
			paneHeadTopDelta: { value: { max: 1 } },
			paneHeadHeightDelta: { value: { max: 1 } },
			panelCardTopDelta: { value: { max: 1 } },
			railTopDelta: { value: { max: 1 } },
			composerTopDelta: { value: { max: 1 } },
			composerBottomDelta: { value: { max: 1 } },
			composerHeightDelta: { value: { max: 1 } },
			dockHeightDelta: { value: { max: 1 } },
			leftNoOverlap: { value: { min: 4 } },
			rightNoOverlap: { value: { min: 4 } },
			actionsClearGlobalGap: { value: { min: 4 } },
			globalClearOverlayGap: { value: { min: 0, max: 20 } },
			toolsClearGlobalGap: { value: { min: 4 } },
			titleInfoButtonCount: { value: 2 },
		},
	},
	"single-dock-lifted": {
		preset: "desktop",
		width: 1200,
		height: 640,
		capture: '[data-probe-shell="single"]',
		async render(root) {
			await mount(<SingleDockLiftedScene />, root);
			await sleep(150);
		},
		async measure(body) {
			const header = rectOf(body, ".gui-header");
			const sessionCtrl = rectOf(body, ".gui-header-session-controls");
			const scenes = rectOf(body, ".gui-scenes");
			const pHead = rectOf(body, ".gui-pane-head");
			const pTools = rectOf(body, ".gui-pane-head-tools");
			const pBody = rectOf(body, ".gui-pane-body-wrap");
			const rail = rectOf(body, ".gui-right-rail");
			const overlay = rectOf(body, '[data-probe-win-overlay="true"]');
			const globalCtrl = rectOf(body, ".gui-header-global-controls");
			return {
				elements: {
					header: { present: header !== null, ...(header ?? {}) },
					panelHead: { present: pHead !== null, ...(pHead ?? {}) },
					panelTools: { present: pTools !== null, ...(pTools ?? {}) },
					scenes: { present: scenes !== null, ...(scenes ?? {}) },
					panelBody: { present: pBody !== null, ...(pBody ?? {}) },
					rightRail: { present: rail !== null, ...(rail ?? {}) },
					paneHeadTopDelta: { value: header && pHead ? Math.abs(header.top - pHead.top) : 999 },
					paneHeadHeightDelta: { value: header && pHead ? Math.abs(header.height - pHead.height) : 999 },
					panelCardTopDelta: { value: scenes && pBody ? Math.abs(scenes.top - pBody.top) : 999 },
					railTopDelta: { value: scenes && rail ? Math.abs(scenes.top - rail.top) : 999 },
					headerFlushWithSlot: { value: header && pHead ? Math.abs(pHead.left - header.right) : 999 },
					headerClearPanelGap: { value: sessionCtrl && pHead ? pHead.left - sessionCtrl.right : -999 },
					globalClearOverlayGap: { value: globalCtrl && overlay ? overlay.left - globalCtrl.right : -999 },
					toolsClearGlobalGap: { value: pTools && globalCtrl ? globalCtrl.left - pTools.right : -999 },
				},
			};
		},
		expect: {
			header: { present: true },
			panelHead: { present: true },
			paneHeadTopDelta: { value: { max: 1 } },
			paneHeadHeightDelta: { value: { max: 1 } },
			panelCardTopDelta: { value: { max: 1 } },
			railTopDelta: { value: { max: 1 } },
			headerFlushWithSlot: { value: { max: 1 } },
			headerClearPanelGap: { value: { min: 4 } },
			globalClearOverlayGap: { value: { min: 0, max: 20 } },
			toolsClearGlobalGap: { value: { min: 4 } },
		},
	},
	"empty-home-lifted": {
		preset: "desktop",
		width: 1280,
		height: 680,
		capture: '[data-probe-shell="empty-home"]',
		async render(root) {
			await mount(<EmptyHomeLiftedScene />, root);
			await sleep(150);
		},
		async measure(body) {
			const scenes = body.querySelector<HTMLElement>(".gui-scenes");
			const rail = body.querySelector<HTMLElement>(".gui-right-rail");
			const leftRail = body.querySelector<HTMLElement>(".gui-rail");
			const sidePane = body.querySelector<HTMLElement>(".gui-pane-side");
			const frame = body.querySelector<HTMLElement>(".gui-workbench-frame");
			const sc = scenes ? getComputedStyle(scenes) : null;
			const rc = rail ? getComputedStyle(rail) : null;
			const lrc = leftRail ? getComputedStyle(leftRail) : null;
			const spc = sidePane ? getComputedStyle(sidePane) : null;
			const fc = frame ? getComputedStyle(frame) : null;
			const fac = frame ? getComputedStyle(frame, "::after") : null;
			return {
				elements: {
					scenesClip: { overflow: sc?.overflow ?? "", clipMargin: sc?.overflowClipMargin ?? "" },
					frameRadius: {
						topLeft: fc?.borderTopLeftRadius ?? "",
						bottomLeft: fc?.borderBottomLeftRadius ?? "",
						topRight: fc?.borderTopRightRadius ?? "",
						bottomRight: fc?.borderBottomRightRadius ?? "",
					},
					frameAfterContent: { value: fac?.content ?? "" },
					rightRailRadius: {
						topRight: rc?.borderTopRightRadius ?? "",
						bottomRight: rc?.borderBottomRightRadius ?? "",
					},
					bordersMatch: {
						value:
							Boolean(lrc && spc && fc) &&
							lrc?.borderTopColor === spc?.borderTopColor &&
							spc?.borderTopColor === fc?.borderTopColor
								? 1
								: 0,
					},
				},
			};
		},
		expect: {
			scenesClip: { overflow: "hidden", clipMargin: "0px" },
			frameRadius: { topRight: "0px", bottomRight: "0px" },
			frameAfterContent: { value: "none" },
			rightRailRadius: { topRight: "0px", bottomRight: "0px" },
			bordersMatch: { value: 1 },
		},
	},
	"right-panel-split-lifted": {
		preset: "desktop",
		width: 1200,
		height: 640,
		capture: '[data-probe-shell="right-panel-split"]',
		async render(root) {
			await mount(<RightPanelSplitLiftedScene panelWidth={360} />, root);
			await sleep(150);
		},
		async measure(body) {
			const header = rectOf(body, ".gui-header");
			const cols = rectOf(body, ".gui-pane-columns");
			const scenes = rectOf(body, ".gui-scenes");
			const col1Tools = rectOf(body, ".gui-pane-col:first-child .gui-pane-head-tools");
			const col2Tools = rectOf(body, ".gui-pane-col--second .gui-pane-head-tools");
			const globalCtrl = rectOf(body, ".gui-header-global-controls");
			const overlay = rectOf(body, '[data-probe-win-overlay="true"]');
			const col1TopGap = col1Tools && globalCtrl ? col1Tools.top - globalCtrl.bottom : -999;
			const col2TopGap = col2Tools && globalCtrl ? col2Tools.top - globalCtrl.bottom : -999;
			const col2OverlayGap = col2Tools && overlay ? col2Tools.top - overlay.bottom : -999;
			return {
				elements: {
					cols: { present: cols !== null, ...(cols ?? {}) },
					scenes: { present: scenes !== null, ...(scenes ?? {}) },
					colsTopDelta: { value: cols && scenes ? Math.abs(cols.top - scenes.top) : 999 },
					colsBelowHeader: { value: cols && header ? cols.top - header.bottom : -999 },
					col1ToolsBelowBell: { value: col1TopGap },
					col2ToolsBelowBell: { value: col2TopGap },
					col2ToolsBelowOverlay: { value: col2OverlayGap },
				},
			};
		},
		expect: {
			cols: { present: true },
			colsTopDelta: { value: { max: 1 } },
			colsBelowHeader: { value: { min: 0 } },
			col1ToolsBelowBell: { value: { min: 0 } },
			col2ToolsBelowBell: { value: { min: 0 } },
			col2ToolsBelowOverlay: { value: { min: 0 } },
		},
	},
	"right-panel-narrow-lifted": {
		preset: "desktop",
		width: 1200,
		height: 640,
		capture: '[data-probe-shell="right-panel-narrow"]',
		async render(root) {
			await mount(<RightPanelSplitLiftedScene panelWidth={220} />, root);
			await sleep(150);
		},
		async measure(body) {
			const head = rectOf(body, ".gui-right-panel-head-slot > .gui-pane-head");
			const globalCtrl = rectOf(body, ".gui-header-global-controls");
			return {
				elements: {
					head: { present: head !== null, ...(head ?? {}) },
					globalCtrl: { present: globalCtrl !== null, ...(globalCtrl ?? {}) },
					// The padding-box right edge MUST stop left of the bell even on a very narrow panel.
					headClearBellGap: { value: head && globalCtrl ? globalCtrl.left - head.right : -999 },
				},
			};
		},
		expect: {
			head: { present: true },
			globalCtrl: { present: true },
			headClearBellGap: { value: { min: -1 } },
		},
	},
	"chrome-invariants-matrix": {
		preset: "desktop",
		width: 1280,
		height: 640,
		capture: '[data-probe-shell="matrix"]',
		async render(root) {
			const modes = [
				"empty-home-closed",
				"empty-home-open",
				"single-closed",
				"single-open",
				"single-narrow",
				"right-panel-split",
				"split-2-closed",
				"split-2-open",
				"settings",
			] as const;
			const rows: Array<{
				mode: string;
				bellLeft: number;
				bellRight: number;
				overlayLeft: number;
				leftClusterLeft: number;
				maxOverlap: number;
				fakeAfterCount: number;
				negativeMarginCount: number;
			}> = [];
			const overlaps = (a: ReturnType<typeof rectOf>, b: ReturnType<typeof rectOf>) => {
				if (!a || !b) return 0;
				const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
				const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
				return ix > 0 && iy > 0 ? ix : 0;
			};
			for (const mode of modes) {
				const open =
					mode === "empty-home-open" ||
					mode === "single-open" ||
					mode === "single-narrow" ||
					mode === "right-panel-split" ||
					mode === "split-2-open";
				document.documentElement.dataset.rightPanelDocked = open ? "true" : "false";
				await mount(<MatrixStateScene mode={mode} />, root);
				await sleep(60);
				const bell = rectOf(document, ".gui-header-global-controls");
				const overlay = rectOf(document, '[data-probe-win-overlay="true"]');
				const leftCluster = rectOf(document, ".gui-header-menu");
				const candidates = [
					rectOf(document, ".gui-header-session-controls"),
					rectOf(document, ".gui-split-pane-header--top-right .gui-split-pane-actions"),
					...Array.from(document.querySelectorAll<HTMLElement>(".gui-pane-head-tools")).map(el => {
						const r = el.getBoundingClientRect();
						const clipHost = el.closest<HTMLElement>(".gui-pane-head");
						const cr =
							clipHost && getComputedStyle(clipHost).overflow !== "visible"
								? clipHost.getBoundingClientRect()
								: null;
						const right = cr ? Math.min(r.right, cr.right) : r.right;
						const left = cr ? Math.max(r.left, cr.left) : r.left;
						return {
							top: Math.round(r.top),
							bottom: Math.round(r.bottom),
							left: Math.round(left),
							right: Math.round(right),
							height: Math.round(r.height),
							width: Math.max(0, Math.round(right - left)),
							centerX: Math.round((left + right) / 2),
						};
					}),
				];
				let maxOverlap = 0;
				for (const box of candidates) {
					maxOverlap = Math.max(maxOverlap, overlaps(box, bell), overlaps(box, overlay));
				}
				const frameEl = document.querySelector<HTMLElement>(".gui-workbench-frame");
				const panelEl = document.querySelector<HTMLElement>(".gui-pane-right--inner");
				const fakeAfterCount = frameEl && getComputedStyle(frameEl, "::after").content !== "none" ? 1 : 0;
				const negativeMarginCount =
					(frameEl && Number.parseFloat(getComputedStyle(frameEl).marginTop) < 0 ? 1 : 0) +
					(panelEl && Number.parseFloat(getComputedStyle(panelEl).marginTop) < 0 ? 1 : 0);
				rows.push({
					mode,
					bellLeft: bell?.left ?? -1,
					bellRight: bell?.right ?? -1,
					overlayLeft: overlay?.left ?? -1,
					leftClusterLeft: leftCluster?.left ?? -1,
					maxOverlap,
					fakeAfterCount,
					negativeMarginCount,
				});
			}
			// Keep final screenshot in single-open state.
			document.documentElement.dataset.rightPanelDocked = "true";
			await mount(<MatrixStateScene mode="single-open" />, root);
			await sleep(80);
			(root as HTMLElement & { __matrixRows?: typeof rows }).__matrixRows = rows;
		},
		async measure(body) {
			const matrixRoot = body.querySelector<HTMLElement>("[data-probe-shell='matrix']")?.parentElement as
				| (HTMLElement & {
						__matrixRows?: Array<{
							mode: string;
							bellLeft: number;
							bellRight: number;
							overlayLeft: number;
							leftClusterLeft: number;
							maxOverlap: number;
							fakeAfterCount: number;
							negativeMarginCount: number;
						}>;
				  })
				| null;
			const rows = matrixRoot?.__matrixRows ?? [];
			const bellLefts = rows.map(r => r.bellLeft);
			const bellRights = rows.map(r => r.bellRight);
			const leftClusters = rows.map(r => r.leftClusterLeft);
			const first = rows[0];
			return {
				elements: {
					stateCount: { value: rows.length },
					bellLeftDrift: { value: rows.length ? Math.max(...bellLefts) - Math.min(...bellLefts) : 999 },
					bellRightDrift: { value: rows.length ? Math.max(...bellRights) - Math.min(...bellRights) : 999 },
					leftClusterDrift: { value: rows.length ? Math.max(...leftClusters) - Math.min(...leftClusters) : 999 },
					bellClearOverlayGap: { value: first ? first.overlayLeft - first.bellRight : -999 },
					maxOverlapPx: { value: rows.length ? Math.max(...rows.map(r => r.maxOverlap)) : 999 },
					fakeAfterCount: { value: rows.reduce((s, r) => s + r.fakeAfterCount, 0) },
					negativeMarginCount: { value: rows.reduce((s, r) => s + r.negativeMarginCount, 0) },
				},
				rows,
			};
		},
		expect: {
			stateCount: { value: 9 },
			bellLeftDrift: { value: 0 },
			bellRightDrift: { value: 0 },
			leftClusterDrift: { value: 0 },
			bellClearOverlayGap: { value: 8 },
			maxOverlapPx: { value: 0 },
			fakeAfterCount: { value: 0 },
			negativeMarginCount: { value: 0 },
		},
	},
} satisfies Record<string, GuiScenario>;
