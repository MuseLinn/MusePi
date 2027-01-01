/**
 * @musepi/client-core — shared UI surface for the collab peer app and the
 * MusePi GUI.
 *
 * Re-export the components and utilities that are host-agnostic (pure data
 * props, no PeerClient coupling): the transcript renderer, the full per-tool
 * renderer registry, i18n, theme/language toggles and formatting helpers. The
 * GUI imports from here instead of reimplementing tool cards and transcript
 * chrome.
 */

export {
	publishTableRegionEvent,
	TABLE_REGION_EVENT,
	type TableRegionEvent,
	type TableRegionQuote,
} from "@musepi/client-markdown";
export {
	attachInvisibleInk,
	attachMagneticSheen,
	type InvisibleInkController,
	motionDisabled,
	playAttentionBounce,
	playComicPuff,
	playConfetti,
	playDisintegrate,
	playGenie,
	playGooeyMorph,
	playPoof,
	playRipple,
	playSpark,
	playSpeedline,
	playStampThud,
} from "@musepi/client-motion/client";
export type {
	MarketplaceCardAction,
	MarketplaceCardEntry,
	MarketplaceCategoryOption,
	MarketplaceCollection,
	ResolvedCollection,
} from "@musepi/client-ui-plugin-market/client";
/** Marketplace plugin store (GUI ↔ peer-client shared). The Marketplace
 *  panel itself stays in-app (it binds to SessionClient); the market
 *  surfaces live in `@musepi/client-ui-plugin-market`. */
export {
	hasDesignSystemContent,
	loadMarketplaceDetailPreference,
	MarketplaceCard,
	MarketplaceGrid,
	resolveCardIcon,
	resolveCollections,
	saveMarketplaceDetailPreference,
} from "@musepi/client-ui-plugin-market/client";
/** One search field for every list filter (docs/gui/design.md § capability
 *  controls; geometry from the `--control-*` tokens). */
export {
	attachScrollShadow,
	SearchField,
	type SearchFieldProps,
	useDeepScrollShadow,
	useScrollShadow,
} from "@musepi/client-ui-primitives/client";
export { AgentsPanel } from "./components/agents/AgentsPanel";
/** The one GUI error-boundary primitive (page/region/inline scopes) plus the
 *  renderer diagnostic-ring writer every shell's uncaught-error path shares. */
export {
	CrashScreen,
	type CrashScreenProps,
	ErrorBoundary,
	type ErrorBoundaryProps,
	formatGuiErrorDetails,
	GUI_ERROR_LOG_KEY,
	type GuiErrorFallback,
	type GuiErrorFallbackInfo,
	InlineError,
	type InlineErrorProps,
	reportGuiError,
} from "./components/common/error-boundary";
export { ComposerEditor, type ComposerEditorProps } from "./components/composer/ComposerEditor";
export type {
	ComposerEditorHandle,
	ComposerSelection,
	EditorMark,
	MentionPreview,
} from "./components/composer/composer-editor-types";
export { dictationSplice } from "./components/composer/dictation-splice";
export { ImageLightbox } from "./components/image-lightbox";
export {
	clampImageScale,
	fitImageScale,
	type GestureEventLike,
	IMAGE_VIEWPORT_PADDING,
	type Size as ImageSize,
	stepImageScale,
	wheelZoomFactor,
} from "./components/image-zoom";
export {
	ProgressMeter,
	type ProgressMeterProps,
	type ProgressSegment,
	ProgressSegments,
	type ProgressTone,
} from "./components/progress/ProgressMeter";
/** One progress language for every GUI surface: floored determinate fills,
 *  capped running fractions, multi-phase segments and a themed track. */
export {
	capRunningFraction,
	clampFraction,
	clampProgress,
	fractionPercent,
	UNFINISHED_PROGRESS_CAP,
} from "./components/progress/progress";
/** reactbits-parity brand chrome (zero-dependency, shared GUI ↔ peer): the
 *  blur-in wordmark reveal, shiny text sweep, cursor spotlight card and the
 *  interactive dot-matrix brand mark. The desktop app imports these from
 *  here instead of keeping local copies. */
export { AsyncJobBar } from "./components/shell/AsyncJobBar";
export { BlurText } from "./components/shell/BlurText";
export {
	ComputerViewerPip,
	type ComputerViewerPipSource,
	ComputerViewerPipView,
	type ViewerToolState,
} from "./components/shell/ComputerViewerPip";
export { ConnectScreen, type ConnectScreenProps } from "./components/shell/ConnectScreen";
export { DotMatrixMark } from "./components/shell/DotMatrixMark";
export { LanguageToggle } from "./components/shell/LanguageToggle";
/** Sliding-thumb segmented control (shared by the header theme switch and
 *  the settings rows) — see styles/tokens.css § Segmented control. */
export { Segmented, type SegmentedOption } from "./components/shell/Segmented";
export { ShinyText } from "./components/shell/ShinyText";
export { SpotlightCard } from "./components/shell/SpotlightCard";
/** Shared in-place cross-fade for state copy (docs/gui/design.md "Status transitions"). */
export { ThemeToggle } from "./components/shell/ThemeToggle";
export { ThemeWallpaperLayer, type ThemeWallpaperLayerProps } from "./components/shell/ThemeWallpaperLayer";
export {
	type ExtensionMarkdownBlockArtifact,
	loadExtensionMarkdownBlocks,
} from "./components/transcript/extension-markdown-blocks";
export { type CodeHighlightFn, highlightToCodeHtml } from "./components/transcript/highlight";
export { CodeHighlightProvider, useCodeHighlight } from "./components/transcript/highlight-context";
export { Markdown } from "./components/transcript/Markdown";
export {
	type MermaidMode,
	mermaidFallbackHtml,
	mermaidMode,
	renderDiagramAscii,
	renderDiagramAsync,
	renderDiagramSync,
} from "./components/transcript/mermaid";
export {
	BlockUnitCounter,
	BURST_WINDOW,
	burstStyleFor,
	CATCHUP_FRAMES,
	countGraphemes,
	FLIP_WINDOW,
	flipStyleFor,
	GLITCH_CHARS,
	GLITCH_WINDOW,
	glitchGlyph,
	glitchScrambled,
	glitchStyleFor,
	graphemeSpans,
	INK_WINDOW,
	inkStyleFor,
	MIN_STEP,
	nextStep,
	RAINBOW_HUE_STEP,
	STREAMING_REVEAL_FRAME_MS,
	sliceGraphemes,
	TAIL_RENDERERS,
	TYPING_FADE_WINDOW,
	typingFadeOpacity,
} from "./components/transcript/reveal";
export { isTurnStart } from "./components/transcript/round-collapse";
export { nearBottomTolerancePx } from "./components/transcript/scroll-anchor";
export * from "./components/transcript/session-error-dock";
export { ToolCard, type ToolCardProps } from "./components/transcript/ToolCard";
export {
	isBranchFormingEntry,
	type ReactionEntryView,
	Transcript,
	type TranscriptAnchor,
	type TranscriptAnchorCtl,
	type TranscriptNodeInjection,
	type TranscriptProps,
	transcriptNodeKind,
} from "./components/transcript/Transcript";
export { buildTurnIndex, TURN_SUMMARY_MAX, type TurnIndexItem } from "./components/transcript/turn-index";
export {
	latestWidgetFromEntries,
	WIDGET_STANDALONE_KEY,
	WidgetCard,
	WidgetFullscreen,
	type WidgetPayload,
	widgetPayloadFromResult,
	widgetStandaloneEnabled,
} from "./components/transcript/widget-standalone";
export {
	bindTranslationNamespace,
	getLocaleSnapshot,
	hasTranslation,
	type NamespacedTranslator,
	type ParamsOf,
	registerTranslationNamespace,
	registerTranslations,
	SESSION_OUTCOME_LABEL_KEYS,
	setLocale,
	subscribeLocale,
	type TranslationKey,
	type TranslationMap,
	t,
	tLoose,
	unregisterTranslationNamespace,
} from "./i18n/index.js";
export { useLocale } from "./i18n/use-locale.js";
export {
	ACTION_TOAST_TTL_MS,
	type ActionToast,
	type ActionToastInput,
	type ActionToastKind,
	dismissActionToast,
	dismissActionToastSource,
	getToasts,
	MAX_ACTION_TOASTS,
	pauseActionToast,
	pushActionToast,
	resumeActionToast,
	subscribeActionToasts,
	ttlFor,
	WARNING_TOAST_TTL_MS,
} from "./lib/action-toast";
export {
	bustArtifactUrl,
	type ImportCompiledModuleOptions,
	importCompiledModule,
	invalidateCompiledModule,
} from "./lib/artifact-module";
export {
	type ClientExtensionApply,
	type ClientExtensionDescriptor,
	type ClientExtensionKind,
	type ClientExtensionLoadContext,
	type ClientExtensionLoadedModule,
	type ClientExtensionLoader,
	type ClientExtensionLoaderOptions,
	type ClientExtensionLoaderSnapshot,
	type ClientExtensionSnapshot,
	type ClientExtensionStatus,
	type ClientExtensionSyncOptions,
	clientExtensionLoader,
	createClientExtensionLoader,
	enterClientPluginPage,
	retryClientExtension,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
} from "./lib/client-extension-loader";
export {
	type AsyncJobItem,
	type AsyncJobsSnapshot,
	type JobsRpc,
	jobStartMs,
	jobTypeLabel,
	useAsyncJobs,
} from "./lib/async-jobs";
export { getBuiltinThemeProfile, getBuiltinThemeSyntax } from "./lib/builtin-themes";
export { type ComposerPlaceholderInput, composerPlaceholder } from "./lib/composer-placeholder";
export { type BotMigrateOptions, type BotMigrationResult, migrateBotBetweenNodes } from "./lib/connection/bot-migrate";
export {
	NodeConnectionPool,
	type NodeConnectionPoolOptions,
	type NodeConnectionState,
	type NodePoolEntry,
	type NodeRpcLike,
} from "./lib/connection/node-pool";
export {
	classifyRoute,
	encodePairLink,
	type PairLinkPayload,
	type PairRouteTag,
	type ParsedPairLink,
	parsePairLink,
	targetFromPairLink,
} from "./lib/connection/pair-link";
export * from "./lib/download";
export {
	compactAge,
	fmtCost,
	fmtDuration,
	fmtPercent,
	fmtTokens,
	messageText,
	relTime,
	shortenPath,
} from "./lib/format";
export { markImageOrigin, unmarkImageOrigin, veilImageOrigin } from "./lib/image-origin";
export { ensureLiquidGlass } from "./lib/liquid-glass";
export * from "./lib/modal-focus";
export {
	clearNotificationHistory,
	listNotificationHistory,
	MAX_NOTIFICATION_HISTORY,
	markAllNotificationHistoryRead,
	markNotificationHistoryRead,
	markNotificationHistoryUnread,
	type NotificationHistoryEntry,
	nextNotificationHistoryId,
	recordNotificationHistory,
	removeNotificationHistoryEntry,
	subscribeNotificationHistory,
	unreadNotificationHistoryCount,
} from "./lib/notification-history";
export {
	type ActivePanelChipInfo,
	type ActivePanelContextSnapshot,
	type ActivePanelFocus,
	dismissActivePanelContext,
	formatActivePanelContextHint,
	getActivePanelChipInfo,
	getActivePanelContextSnapshot,
	getActivePanelFocus,
	isActivePanelContextDismissed,
	resolvePanelContextHintForPrompt,
	resolvePanelContextHintForSend,
	restoreActivePanelContext,
	setActivePanelFocus,
	subscribeActivePanelFocus,
} from "./lib/panel-focus-context";
export {
	clearPromptSuggestion,
	getPromptSuggestion,
	type PromptSuggestionSlot,
	setPromptSuggestion,
	subscribePromptSuggestions,
	visiblePromptSuggestion,
} from "./lib/prompt-suggestion";
export { hashSeed, punkAvatarUri } from "./lib/punk-gen";
export type { RpcError, RpcRequestOptions, StreamEvent } from "./lib/rpc";
export { ExpectedDisconnects, PROVIDER_LOGIN_TIMEOUT_MS, RpcClient } from "./lib/rpc";
export { type RpcProgressTick, withSlowHint } from "./lib/rpc-slow-hint";
export {
	type ArchivedSession,
	archivedSessionIds,
	archiveSession,
	clearArchivedSessions,
	isSessionArchived,
	onArchivedSessionsChanged,
	readArchivedSessions,
	SESSION_ARCHIVE_EVENT,
	toggleArchivedSession,
	unarchiveSession,
	useArchivedSessions,
	writeArchivedSessions,
} from "./lib/session-archive";
export { SLIDING_TRACK_LENGTH, SlidingNumber, type SlidingNumberProps, spinDelta } from "./lib/sliding-number";
export {
	animateSpring,
	COMPACT_MORPH_SPRING,
	MORPH_SPRING,
	type SpringConfig,
	type SpringOptions,
	sampleSpring,
	springEasing,
	springPhysics,
	springProgress,
} from "./lib/spring-motion";
export * from "./lib/sync-client";
export {
	ACCENT_PRESETS,
	type AccentPreference,
	type ActiveThemeSurfacePalette,
	type ActiveThemeWallpapersState,
	type ActiveUiThemeId,
	accentInkContrast,
	applyPairedPluginTheme,
	applySyncedThemePreference,
	DARK_THEME_PRESETS,
	FOLLOW_DESKTOP_THEME_KEY,
	getActiveThemeSurfacePalette,
	getPluginThemeErrors,
	getPluginThemes,
	getWallpaperVeilMode,
	isFollowDesktopThemeEnabled,
	isStrongContrastEnabled,
	isWallpapersEnabled,
	LIGHT_THEME_PRESETS,
	resolveActivePluginTheme,
	resolveActiveThemeId,
	type SyncedThemePreference,
	type SystemTheme,
	setAccentPreference,
	setFollowDesktopTheme,
	setPluginThemes,
	setStrongContrast,
	setThemePreference,
	setWallpapersEnabled,
	setWallpaperVeilMode,
	type ThemeCatalogItem,
	type ThemePreference,
	type UiThemeId,
	UNIFIED_THEME_PRESETS,
	useAccentPreference,
	useActiveThemeWallpapers,
	useFollowDesktopTheme,
	useStrongContrast,
	useSystemTheme,
	useThemeCatalog,
	useThemePreference,
	useUiThemePreferences,
	useWallpapersEnabled,
	useWallpaperVeil,
	type WallpaperVeilMode,
} from "./lib/theme";
export {
	buildExportableThemeJson,
	computeThemeSwatches,
	countThemeWallpapers,
	deriveThemeTokensFromSeeds,
	hasThemeWallpapers,
	type ResolvedPluginTheme,
	type ResolvedThemeWallpapers,
	type ResolvedWallpaperSurface,
	type ThemeLoadError,
	type ThemeMode,
	type ThemeSeeds,
	type ThemeSwatches,
	type ThemeSyntaxTokens,
} from "./lib/theme-plugin";
export * from "./lib/tooltips";
export { McpAppFrame, type McpAppFrameProps } from "./mcp-apps/McpAppFrame";
export {
	buildMCPAppHostCapabilities,
	DEFAULT_MCP_APP_CSP,
	handleMCPAppNotification,
	handleMCPAppRequest,
	injectMCPAppCspMeta,
	isMCPAppNotification,
	isMCPAppRequest,
	MCP_APP_INLINE_FALLBACK_HEIGHT_PX,
	MCP_APP_INLINE_MAX_HEIGHT_PX,
	MCP_APP_PROTOCOL_VERSION,
	type MCPAppBridgeCallbacks,
	type MCPAppDisplayMode,
	type MCPAppHostCapabilities,
	type MCPAppHostContext,
	type MCPAppJsonRpcNotification,
	type MCPAppJsonRpcRequest,
	type MCPAppJsonRpcResponse,
	type MCPAppSurface,
	readMCPAppHostContext,
	sanitizeExternalLinkUrl,
} from "./mcp-apps/protocol";
export { type McpAppToolCardMeta, mcpAppMetaFromResult, parseMcpToolIdentity } from "./mcp-apps/tool-card-meta";
export * from "./tool-render";
export { DiffBlock, type DiffLayout } from "./tool-render/parts";
export { UI_BLOCK_ANSWER_EVENT, type UiBlockAnswerDetail, type UiBlockRepairMeta } from "./ui-blocks/answers";
export { type ExtensionWidgetArtifact, loadExtensionWidgets } from "./widgets/extension-widgets";
export type { BoardWidget, WidgetDef, WidgetField, WidgetTone } from "./widgets/registry";
export {
	registerExternalWidgets,
	subscribeWidgets,
	useWidgetRegistryVersion,
	widgetDef,
	widgetDefs,
} from "./widgets/registry";
