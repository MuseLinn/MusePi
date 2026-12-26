import { deviceInfo } from '@kit.BasicServicesKit';
import { accessibility } from '@kit.AccessibilityKit';
import {
	CapsuleSegmentButtonV2,
	ColorMetrics,
	LengthMetrics,
	SegmentButtonV2ItemOptions,
	SegmentButtonV2Items,
	uiMaterial,
} from '@kit.ArkUI';
import { inkOn } from '../common/contrast';
import {
	HarmonyThemeSurfacePalette,
	activeThemePalette,
	shiftThemeHex,
	themeHexWithAlpha,
} from '../common/theme-palette';
import {
	CORE_MODEL_ROLES,
	DaemonConnectionTarget,
	DaemonModelOption,
	DaemonProviderItem,
	DaemonQuotaLimitItem,
	DaemonQuotaReportItem,
	DaemonRoleSummary,
	DaemonUsageModelRow,
	DaemonUsageSnapshot,
	HarmonyDaemonRpcClient,
	computeCacheHitPct,
	formatCompactTokens,
	formatUsageCost,
	isValidProviderModelId,
	joinRoleModelValue,
	maskApiKey,
	normalizeCustomEndpointUrl,
	redactSecretForLog,
	resolveActiveDaemonTarget,
} from '../common/daemon-client';
import { effectiveFontScaleStep, scaledFontSize } from '../common/font-scale';
import { triggerHaptic } from '../common/haptics';

const USAGE_RANGES: string[] = ['7d', '30d', 'all'];
const DEFAULT_EFFORT_OPTIONS: string[] = ['inherit', 'auto', 'off', 'low', 'medium', 'high'];

function buildCapsuleItems(labels: Resource[]): SegmentButtonV2Items {
	const out: SegmentButtonV2ItemOptions[] = [];
	for (const label of labels) {
		out.push({ text: label });
	}
	return new SegmentButtonV2Items(out);
}

/**
 * Modular HarmonyOS ArkUI V2 surface for Wave-15 「模型与用量」:
 *  - `providers`: 服务商管理 (Providers, masked API key / custom endpoint editor, 1-tap 更新模型库)
 *  - `models`:    默认模型 (default / smol / slow role models in `provider/id` + thinking effort)
 *  - `usage`:     使用统计 (Animated Hero Showcase, KPI cards, 7天/30天/全部 toggle, model & quota bars)
 */
@ComponentV2
export struct MuseModelsUsage {
	@Param mode: string = 'providers';
	@Param themeDark: boolean = true;
	@Param themePalette: HarmonyThemeSurfacePalette | null = null;
	@Param accentHex: string = '#D9A441';
	@Param fontScale: string = '15';
	@Param fontFollowSystem: boolean = false;
	@Param systemFontScale: number = 1.0;
	@Param locale: string = 'zh-CN';
	@Param materialTier: string = '0';
	@Param wide: boolean = false;
	@Param topReserve: number = 8;
	@Param bottomReserve: number = 24;
	@Param localRunning: boolean = false;
	@Param localWsUrl: string = '';
	@Param currentHostLabel: string = '';
	@Param savedHostsJson: string = '[]';
	@Param sessionCount: number = 0;

	@Event onGoWorkbench: () => void = () => {};
	@Event onGoConnect: () => void = () => {};
	@Event onSummaryChange: (providerBadge: string, modelBadge: string, usageBadge: string) => void = () => {};

	@Local connState: string = 'idle';
	@Local connLabel: string = '';
	@Local connKind: string = '';
	@Local lastError: string = '';

	/** Providers tab state */
	@Local providers: DaemonProviderItem[] = [];
	@Local providerFilter: string = '';
	@Local refreshingCatalog: boolean = false;
	@Local editorOpen: boolean = false;
	@Local editorProviderId: string = '';
	@Local editorApiKeyDraft: string = '';
	@Local editorBaseUrlDraft: string = '';
	@Local editorModelIdDraft: string = '';
	@Local editorBusy: boolean = false;
	@Local editorError: string = '';

	/** Default & Role Models tab state */
	@Local roles: DaemonRoleSummary[] = [];
	@Local rawRoleMap: Record<string, string> = {};
	@Local availableModels: DaemonModelOption[] = [];
	@Local draftDefaultModel: string = '';
	@Local draftSmolModel: string = '';
	@Local draftSlowModel: string = '';
	@Local draftDefaultEffort: string = 'inherit';
	@Local draftSmolEffort: string = 'inherit';
	@Local draftSlowEffort: string = 'inherit';
	@Local savingRole: string = '';
	@Local roleValidationError: string = '';
	@Local activePickerRole: string = '';

	/** Usage & Quota tab state */
	@Local usageRange: string = '30d';
	@Local usageLoading: boolean = false;
	@Local usageSnapshot: DaemonUsageSnapshot | null = null;

	/** GPU-compositor breathing showcase motion */
	@Local stagePulse: boolean = false;
	private stagePulseGen: number = 0;
	private loadGen: number = 0;
	private rpcClient: HarmonyDaemonRpcClient = new HarmonyDaemonRpcClient();

	aboutToAppear(): void {
		this.seedEmptyRoles();
		this.startStageMotion();
		void this.connectAndLoad(false);
	}

	aboutToDisappear(): void {
		this.stopStageMotion();
		this.rpcClient.close();
	}

	@Monitor('mode')
	onModeChanged(): void {
		this.lastError = '';
		this.startStageMotion();
		if (this.connState === 'connected' && this.rpcClient.isConnected()) {
			void this.loadActiveModeData(false);
		} else {
			void this.connectAndLoad(false);
		}
	}

	@Monitor('localRunning', 'localWsUrl', 'savedHostsJson')
	onDaemonSourceChanged(): void {
		if (this.localRunning && this.connState !== 'connected') {
			void this.connectAndLoad(false);
		}
	}

	private seedEmptyRoles(): void {
		if (this.roles.length > 0) {
			return;
		}
		const seeded: DaemonRoleSummary[] = [];
		for (const role of CORE_MODEL_ROLES) {
			seeded.push({
				role: role,
				rawValue: '',
				modelSelector: '',
				thinkingLevel: 'inherit',
				resolvedModelId: '',
				resolvedModelName: '',
				efforts: [],
				source: '',
			});
		}
		this.roles = seeded;
	}

	private isReducedMotionEnabled(): boolean {
		try {
			if (deviceInfo.sdkApiVersion >= 23) {
				return accessibility.isAnimationReduceEnabledSync();
			}
		} catch (_e) {
			// Default to normal motion on older APIs
		}
		return false;
	}

	private stopStageMotion(): void {
		this.stagePulseGen++;
		try {
			this.getUIContext().animateTo({ duration: 0 }, (): void => {
				this.stagePulse = false;
			});
		} catch (_e) {
			this.stagePulse = false;
		}
	}

	private startStageMotion(): void {
		this.stopStageMotion();
		if (this.isReducedMotionEnabled()) {
			return;
		}
		const gen = this.stagePulseGen;
		setTimeout((): void => {
			if (gen !== this.stagePulseGen) {
				return;
			}
			try {
				this.getUIContext().animateTo({
					duration: 1850,
					curve: Curve.EaseInOut,
					iterations: -1,
					playMode: PlayMode.Alternate,
				}, (): void => {
					this.stagePulse = true;
				});
			} catch (_e) {
				// Ignore detached view
			}
		}, 48);
	}

	/* ---- daemon RPC lifecycle ------------------------------------------ */

	private async connectAndLoad(forceSync: boolean): Promise<void> {
		const gen = ++this.loadGen;
		this.connState = 'connecting';
		this.lastError = '';

		const target: DaemonConnectionTarget | null = await resolveActiveDaemonTarget(
			this.localRunning,
			this.localWsUrl,
			this.savedHostsJson,
			this.currentHostLabel,
		);
		if (gen !== this.loadGen) {
			return;
		}
		if (target === null) {
			this.connState = 'disconnected';
			this.connLabel = '';
			this.connKind = '';
			this.rpcClient.close();
			this.emitSummaries();
			return;
		}

		const ok = await this.rpcClient.connect(target, 4000);
		if (gen !== this.loadGen) {
			return;
		}
		if (!ok) {
			this.connState = 'disconnected';
			this.connLabel = target.label;
			this.connKind = target.kind;
			this.emitSummaries();
			return;
		}

		this.connState = 'connected';
		this.connLabel = target.label;
		this.connKind = target.kind;
		await this.loadActiveModeData(forceSync);
	}

	private async loadActiveModeData(forceSync: boolean): Promise<void> {
		if (!this.rpcClient.isConnected()) {
			this.connState = 'disconnected';
			this.emitSummaries();
			return;
		}
		this.lastError = '';
		try {
			if (this.mode === 'providers') {
				const list = await this.rpcClient.fetchProviders();
				this.providers = list;
			} else if (this.mode === 'models') {
				const bundle = await this.rpcClient.fetchRolesAndModels();
				this.roles = bundle.roles;
				this.rawRoleMap = bundle.rawRoles;
				this.availableModels = bundle.models;
				this.syncDraftsFromRoles(bundle.roles);
			} else {
				this.usageLoading = true;
				const snap = await this.rpcClient.fetchUsage(this.usageRange, forceSync);
				this.usageSnapshot = snap;
				this.usageLoading = false;
			}
			this.emitSummaries();
		} catch (e) {
			this.usageLoading = false;
			const rawMsg = e instanceof Error ? e.message : 'RPC error';
			this.lastError = redactSecretForLog(rawMsg);
			if (!this.rpcClient.isConnected()) {
				this.connState = 'disconnected';
			}
		}
	}

	private syncDraftsFromRoles(list: DaemonRoleSummary[]): void {
		for (const item of list) {
			if (item.role === 'default') {
				this.draftDefaultModel = item.modelSelector !== '' ? item.modelSelector : item.resolvedModelId;
				this.draftDefaultEffort = item.thinkingLevel;
			} else if (item.role === 'smol') {
				this.draftSmolModel = item.modelSelector !== '' ? item.modelSelector : item.resolvedModelId;
				this.draftSmolEffort = item.thinkingLevel;
			} else if (item.role === 'slow') {
				this.draftSlowModel = item.modelSelector !== '' ? item.modelSelector : item.resolvedModelId;
				this.draftSlowEffort = item.thinkingLevel;
			}
		}
	}

	private emitSummaries(): void {
		const configuredCount = this.providers.filter(
			(p: DaemonProviderItem): boolean => p.configured || p.loggedIn,
		).length;
		const providerBadge = this.connState === 'connected' && this.providers.length > 0
			? `${configuredCount}/${this.providers.length}`
			: '';
		let modelBadge = '';
		for (const r of this.roles) {
			if (r.role === 'default') {
				const chosen = r.modelSelector !== '' ? r.modelSelector : r.resolvedModelId;
				if (chosen !== '') {
					const slash = chosen.indexOf('/');
					modelBadge = slash >= 0 ? chosen.slice(slash + 1) : chosen;
				}
			}
		}
		const usageBadge = this.usageSnapshot !== null && this.usageSnapshot.totalTokens > 0
			? formatCompactTokens(this.usageSnapshot.totalTokens)
			: '';
		this.onSummaryChange(providerBadge, modelBadge, usageBadge);
	}

	private async handleRefreshCatalog(): Promise<void> {
		if (this.refreshingCatalog) {
			return;
		}
		triggerHaptic('confirm');
		if (!this.rpcClient.isConnected()) {
			await this.connectAndLoad(false);
			if (!this.rpcClient.isConnected()) {
				return;
			}
		}
		this.refreshingCatalog = true;
		this.lastError = '';
		try {
			const res = await this.rpcClient.refreshModelCatalog();
			this.providers = await this.rpcClient.fetchProviders();
			this.emitSummaries();
			try {
				const rm = this.getUIContext().getHostContext()?.resourceManager;
				const msg = rm
					? rm.getStringSync($r('app.string.providers_refresh_done').id, res.providerCount, res.modelCount)
					: `${res.providerCount} / ${res.modelCount}`;
				this.getUIContext().getPromptAction().showToast({ message: msg, duration: 1800 });
			} catch (_e) {
				// ignore toast error
			}
		} catch (e) {
			this.lastError = redactSecretForLog(e instanceof Error ? e.message : 'Refresh failed');
		} finally {
			this.refreshingCatalog = false;
		}
	}

	private openProviderEditor(providerId: string, baseUrl: string = '', firstModel: string = ''): void {
		triggerHaptic('select');
		this.editorProviderId = providerId;
		this.editorApiKeyDraft = '';
		this.editorBaseUrlDraft = baseUrl;
		this.editorModelIdDraft = firstModel;
		this.editorError = '';
		this.editorOpen = true;
	}

	private async submitProviderEditor(): Promise<void> {
		if (this.editorBusy) {
			return;
		}
		const providerId = this.editorProviderId.trim();
		const apiKey = this.editorApiKeyDraft.trim();
		const baseUrl = this.editorBaseUrlDraft.trim();
		const modelId = this.editorModelIdDraft.trim();

		if (providerId === '') {
			this.editorError = this.resolveString($r('app.string.providers_editor_invalid_fields'));
			return;
		}
		if (baseUrl !== '') {
			const normalized = normalizeCustomEndpointUrl(baseUrl);
			if (normalized === null) {
				this.editorError = this.resolveString($r('app.string.providers_editor_invalid_url'));
				return;
			}
			if (modelId === '') {
				this.editorError = this.resolveString($r('app.string.providers_editor_invalid_fields'));
				return;
			}
		} else if (apiKey === '') {
			this.editorError = this.resolveString($r('app.string.providers_editor_invalid_fields'));
			return;
		}

		if (!this.rpcClient.isConnected()) {
			this.editorError = this.resolveString($r('app.string.models_usage_disconnected_title'));
			return;
		}

		triggerHaptic('confirm');
		this.editorBusy = true;
		this.editorError = '';
		try {
			if (baseUrl !== '') {
				await this.rpcClient.saveCustomProviderEndpoint(providerId, baseUrl, apiKey, modelId);
			}
			if (apiKey !== '' && baseUrl === '') {
				await this.rpcClient.importProviderApiKey(providerId, apiKey);
			}
			this.editorApiKeyDraft = '';
			this.editorOpen = false;
			this.providers = await this.rpcClient.fetchProviders();
			this.emitSummaries();
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.providers_editor_saved'),
					duration: 1800,
				});
			} catch (_e) {
				// ignore toast
			}
		} catch (e) {
			this.editorError = redactSecretForLog(e instanceof Error ? e.message : 'Save failed');
		} finally {
			this.editorBusy = false;
		}
	}

	private roleDraftModel(role: string): string {
		if (role === 'smol') {
			return this.draftSmolModel;
		}
		if (role === 'slow') {
			return this.draftSlowModel;
		}
		return this.draftDefaultModel;
	}

	private setRoleDraftModel(role: string, val: string): void {
		if (role === 'smol') {
			this.draftSmolModel = val;
		} else if (role === 'slow') {
			this.draftSlowModel = val;
		} else {
			this.draftDefaultModel = val;
		}
	}

	private roleDraftEffort(role: string): string {
		if (role === 'smol') {
			return this.draftSmolEffort;
		}
		if (role === 'slow') {
			return this.draftSlowEffort;
		}
		return this.draftDefaultEffort;
	}

	private setRoleDraftEffort(role: string, effort: string): void {
		triggerHaptic('tick');
		if (role === 'smol') {
			this.draftSmolEffort = effort;
		} else if (role === 'slow') {
			this.draftSlowEffort = effort;
		} else {
			this.draftDefaultEffort = effort;
		}
	}

	private effortOptionsForRole(role: string): string[] {
		const found = this.roles.find((r: DaemonRoleSummary): boolean => r.role === role);
		const modelEfforts = found !== undefined ? found.efforts : [];
		const currentSel = this.roleDraftModel(role).trim();
		const optMatch = this.availableModels.find((m: DaemonModelOption): boolean => m.selector === currentSel);
		const rungs = optMatch !== undefined && optMatch.efforts.length > 0 ? optMatch.efforts : modelEfforts;
		if (rungs.length === 0) {
			return DEFAULT_EFFORT_OPTIONS;
		}
		const out: string[] = ['inherit', 'auto', 'off'];
		for (const lv of rungs) {
			if (out.indexOf(lv) < 0) {
				out.push(lv);
			}
		}
		return out;
	}

	private async saveRole(role: string): Promise<void> {
		if (this.savingRole !== '') {
			return;
		}
		const modelSel = this.roleDraftModel(role).trim();
		const effort = this.roleDraftEffort(role);
		if (modelSel !== '' && !isValidProviderModelId(modelSel)) {
			this.roleValidationError = this.resolveString($r('app.string.models_selector_invalid'));
			triggerHaptic('warning');
			return;
		}
		if (!this.rpcClient.isConnected()) {
			this.roleValidationError = this.resolveString($r('app.string.models_usage_disconnected_title'));
			return;
		}
		this.roleValidationError = '';
		this.savingRole = role;
		triggerHaptic('confirm');
		try {
			const combined = joinRoleModelValue(modelSel, effort);
			const nextMap: Record<string, string> = {};
			for (const key of Object.keys(this.rawRoleMap)) {
				if (key === role && combined === '') {
					continue;
				}
				nextMap[key] = this.rawRoleMap[key];
			}
			if (combined !== '') {
				nextMap[role] = combined;
			}
			const refreshed = await this.rpcClient.saveRoleModels(nextMap);
			this.rawRoleMap = nextMap;
			this.roles = refreshed;
			this.syncDraftsFromRoles(refreshed);
			this.emitSummaries();
			try {
				this.getUIContext().getPromptAction().showToast({
					message: $r('app.string.models_saved_toast'),
					duration: 1600,
				});
			} catch (_e) {
				// ignore toast
			}
		} catch (e) {
			this.roleValidationError = redactSecretForLog(e instanceof Error ? e.message : 'Save failed');
		} finally {
			this.savingRole = '';
		}
	}

	private selectUsageRangeIndex(index: number): void {
		const next = USAGE_RANGES[index] ?? '30d';
		if (next === this.usageRange) {
			return;
		}
		triggerHaptic('select');
		this.usageRange = next;
		if (this.connState === 'connected' && this.rpcClient.isConnected()) {
			void this.loadActiveModeData(false);
		}
	}

	/* ---- visual tokens & helpers --------------------------------------- */

	private resolveString(res: Resource): string {
		try {
			const rm = this.getUIContext().getHostContext()?.resourceManager;
			return rm ? rm.getStringSync(res.id) : '';
		} catch (_e) {
			return '';
		}
	}

	private fs(base: number): number {
		return scaledFontSize(base, effectiveFontScaleStep(this.fontScale, this.fontFollowSystem, this.systemFontScale));
	}

	private activePalette(): HarmonyThemeSurfacePalette | null {
		return activeThemePalette(this.themePalette, this.themeDark);
	}

	private textPrimary(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.fg : (this.themeDark ? '#F2F1F3' : '#1B1A1D');
	}

	private textSecondary(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.muted : (this.themeDark ? '#9C9AA1' : '#6E6B73');
	}

	private cardBg(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.card : (this.themeDark ? '#17181C' : '#FFFFFF');
	}

	private subtlePanelBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return shiftThemeHex(palette.card, palette.bg, 0.55);
		}
		return this.themeDark ? '#FF101319' : '#FFF4F2ED';
	}

	private chipBg(): ResourceColor {
		const palette = this.activePalette();
		if (palette !== null) {
			return themeHexWithAlpha(palette.fg, this.themeDark ? 0.12 : 0.06);
		}
		return this.themeDark ? '#20FFFFFF' : '#10000000';
	}

	private hairline(): ResourceColor {
		const palette = this.activePalette();
		return palette !== null ? palette.border : (this.themeDark ? '#26FFFFFF' : '#14000000');
	}

	private inkOn(hex: string): string {
		return inkOn(hex);
	}

	private colorMetric(color: ResourceColor): ColorMetrics {
		try {
			return ColorMetrics.resourceColor(color);
		} catch (_e) {
			return ColorMetrics.rgba(128, 128, 128);
		}
	}

	private tintColor(hex: string, alpha: number): string {
		const rgb = hex.replace('#', '');
		const val = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${val.toString(16).padStart(2, '0')}${rgb}`;
	}

	private surfaceMaterial(): SystemUiMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.ULTRA_THICK,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		const index = Number(this.materialTier);
		const style = styles[index >= 0 && index < styles.length ? index : 0];
		return new uiMaterial.ImmersiveMaterial({
			style: style,
			interactive: true,
			lightEffect: {},
			applyShadow: true,
			colorInvert: false,
		});
	}

	private modeHue(): string {
		if (this.mode === 'providers') {
			return '#4F46E5';
		}
		if (this.mode === 'models') {
			return '#D97706';
		}
		return '#0891B2';
	}

	private modeHeroGradient(): Array<[ResourceColor, number]> {
		const hue = this.modeHue();
		if (this.themeDark) {
			return [
				[this.tintColor(hue, 0.28), 0],
				[this.tintColor(hue, 0.10), 0.52],
				['#FF15171D', 1],
			];
		}
		return [
			[this.tintColor(hue, 0.18), 0],
			[this.tintColor(hue, 0.06), 0.52],
			['#FFFFFFFF', 1],
		];
	}

	private modeHeroBorder(): ResourceColor {
		return this.tintColor(this.modeHue(), this.themeDark ? 0.44 : 0.28);
	}

	private heroBarHeight(idx: number): number {
		const rest: number[] = [18, 32, 46, 26, 38];
		const peak: number[] = [34, 22, 52, 44, 24];
		const arr = this.stagePulse ? peak : rest;
		return arr[idx] ?? 24;
	}

	private filteredProviders(): DaemonProviderItem[] {
		const q = this.providerFilter.trim().toLowerCase();
		if (q === '') {
			return this.providers;
		}
		return this.providers.filter((item: DaemonProviderItem): boolean =>
			item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q));
	}

	private effortLabel(effort: string): Resource {
		switch (effort) {
			case 'auto':
				return $r('app.string.models_effort_auto');
			case 'off':
				return $r('app.string.models_effort_off');
			case 'minimal':
				return $r('app.string.models_effort_minimal');
			case 'low':
				return $r('app.string.models_effort_low');
			case 'medium':
				return $r('app.string.models_effort_medium');
			case 'high':
				return $r('app.string.models_effort_high');
			case 'xhigh':
				return $r('app.string.models_effort_xhigh');
			case 'max':
				return $r('app.string.models_effort_max');
			default:
				return $r('app.string.models_effort_inherit');
		}
	}

	private roleTitle(role: string): Resource {
		if (role === 'smol') {
			return $r('app.string.models_role_smol_title');
		}
		if (role === 'slow') {
			return $r('app.string.models_role_slow_title');
		}
		return $r('app.string.models_role_default_title');
	}

	private roleSub(role: string): Resource {
		if (role === 'smol') {
			return $r('app.string.models_role_smol_sub');
		}
		if (role === 'slow') {
			return $r('app.string.models_role_slow_sub');
		}
		return $r('app.string.models_role_default_sub');
	}

	private roleAccent(role: string): string {
		if (role === 'smol') {
			return '#10B981';
		}
		if (role === 'slow') {
			return '#8B5CF6';
		}
		return '#D97706';
	}

	private usageRangeIndex(): number {
		const idx = USAGE_RANGES.indexOf(this.usageRange);
		return idx >= 0 ? idx : 1;
	}

	private usageRangeItems(): SegmentButtonV2Items {
		return buildCapsuleItems([
			$r('app.string.usage_range_7d'),
			$r('app.string.usage_range_30d'),
			$r('app.string.usage_range_all'),
		]);
	}

	private quotaBarColor(usedPct: number): string {
		if (usedPct >= 85) {
			return '#EF4444';
		}
		if (usedPct >= 65) {
			return '#F59E0B';
		}
		return '#10B981';
	}

	private modelBarColor(index: number): string {
		const palette: string[] = ['#0891B2', '#4F46E5', '#D97706', '#10B981', '#8B5CF6', '#EC4899'];
		return palette[index % palette.length] ?? '#0891B2';
	}

	private connectionStatusColor(): ResourceColor {
		if (this.connState === 'connected') {
			return '#10B981';
		}
		if (this.connState === 'connecting') {
			return '#F59E0B';
		}
		return this.textSecondary();
	}

	private connectionStatusText(): ResourceStr {
		if (this.connState === 'connecting') {
			return $r('app.string.models_usage_connecting');
		}
		if (this.connState === 'connected') {
			if (this.connKind === 'local') {
				return $r('app.string.models_usage_connected_local');
			}
			return this.connLabel !== '' ? this.connLabel : $r('app.string.models_usage_connected_remote');
		}
		return $r('app.string.models_usage_offline_pill');
	}

	/* ---- shared disconnected CTA card ---------------------------------- */

	@Builder
	disconnectedCard() {
		Column({ space: 14 }) {
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.wifi_router_fill'))
						.fontSize(this.fs(20))
						.fontColor([this.accentHex])
				}
				.width(42)
				.height(42)
				.borderRadius(13)
				.backgroundColor(this.tintColor(this.accentHex, this.themeDark ? 0.22 : 0.14))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text($r('app.string.models_usage_disconnected_title'))
						.fontSize(this.fs(15.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
					Text($r('app.string.models_usage_disconnected_desc'))
						.fontSize(this.fs(12.5))
						.lineHeight(18)
						.fontColor(this.textSecondary())
						.maxLines(3)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)
			}
			.width('100%')
			.alignItems(VerticalAlign.Top)

			Flex({ wrap: FlexWrap.Wrap }) {
				Button({ type: ButtonType.Normal }) {
					Row({ space: 6 }) {
						SymbolGlyph($r('sys.symbol.pc_fill'))
							.fontSize(this.fs(14))
							.fontColor([this.inkOn(this.accentHex)])
						Text($r('app.string.models_usage_go_workbench'))
							.fontSize(this.fs(13))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.inkOn(this.accentHex))
					}
					.alignItems(VerticalAlign.Center)
				}
				.height(38)
				.padding({ left: 14, right: 14 })
				.margin({ right: 8, bottom: 8 })
				.borderRadius(19)
				.backgroundColor(this.accentHex)
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => {
					triggerHaptic('confirm');
					this.onGoWorkbench();
				})

				Button({ type: ButtonType.Normal }) {
					Row({ space: 6 }) {
						SymbolGlyph($r('sys.symbol.desktop_fill'))
							.fontSize(this.fs(14))
							.fontColor([this.textPrimary()])
						Text($r('app.string.models_usage_go_connect'))
							.fontSize(this.fs(13))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
					}
					.alignItems(VerticalAlign.Center)
				}
				.height(38)
				.padding({ left: 14, right: 14 })
				.margin({ right: 8, bottom: 8 })
				.borderRadius(19)
				.backgroundColor(this.chipBg())
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => {
					triggerHaptic('select');
					this.onGoConnect();
				})

				Button({ type: ButtonType.Normal }) {
					Row({ space: 5 }) {
						SymbolGlyph($r('sys.symbol.arrow_clockwise'))
							.fontSize(this.fs(13))
							.fontColor([this.textSecondary()])
						Text($r('app.string.models_usage_retry'))
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textSecondary())
					}
					.alignItems(VerticalAlign.Center)
				}
				.height(38)
				.padding({ left: 12, right: 12 })
				.margin({ bottom: 8 })
				.borderRadius(19)
				.backgroundColor(Color.Transparent)
				.border({ width: 0.75, color: this.hairline() })
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => {
					triggerHaptic('tick');
					void this.connectAndLoad(false);
				})
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({ width: 0.75, color: this.tintColor(this.accentHex, 0.35) })
		.systemMaterial(this.surfaceMaterial())
	}

	/* ---- Hero Showcase Stage per subpage ------------------------------- */

	@Builder
	heroMotif() {
		Stack({ alignContent: Alignment.Center }) {
			if (this.mode === 'providers') {
				Row()
					.width(84)
					.height(84)
					.borderRadius(42)
					.border({ width: 1.2, color: this.tintColor('#4F46E5', 0.48), style: BorderStyle.Dashed })
					.rotate({ angle: this.stagePulse ? 18 : -12 })

				Row() {
					SymbolGlyph($r('sys.symbol.network_acceleration'))
						.fontSize(this.fs(24))
						.fontColor([Color.White])
				}
				.width(48)
				.height(48)
				.borderRadius(15)
				.backgroundColor('#4F46E5')
				.shadow({ radius: 14, color: '#664F46E5', offsetX: 0, offsetY: 2 })
				.scale(this.stagePulse ? { x: 1.07, y: 1.07 } : { x: 0.96, y: 0.96 })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
			} else if (this.mode === 'models') {
				Row()
					.width(78)
					.height(78)
					.borderRadius(39)
					.backgroundColor(this.tintColor('#D97706', this.themeDark ? 0.18 : 0.12))
					.scale(this.stagePulse ? { x: 1.14, y: 1.14 } : { x: 0.92, y: 0.92 })
					.opacity(this.stagePulse ? 0.85 : 0.45)

				Row() {
					SymbolGlyph($r('sys.symbol.wand_and_stars'))
						.fontSize(this.fs(24))
						.fontColor([Color.White])
				}
				.width(48)
				.height(48)
				.borderRadius(15)
				.backgroundColor('#D97706')
				.shadow({ radius: 14, color: '#66D97706', offsetX: 0, offsetY: 2 })
				.rotate({ angle: this.stagePulse ? 6 : -4 })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
			} else {
				Row()
					.width(88)
					.height(88)
					.borderRadius(44)
					.backgroundColor(this.tintColor('#0891B2', this.themeDark ? 0.18 : 0.12))
					.scale(this.stagePulse ? { x: 1.12, y: 1.12 } : { x: 0.92, y: 0.92 })
					.opacity(this.stagePulse ? 0.82 : 0.42)

				Column({ space: 6 }) {
					Row({ space: 6 }) {
						ForEach([0, 1, 2, 3, 4], (idx: number) => {
							Row()
								.width(8)
								.height(this.heroBarHeight(idx))
								.borderRadius(4)
								.backgroundColor(idx === 2 ? '#06B6D4' : this.tintColor('#0891B2', 0.80))
						}, (idx: number): string => `usage_bar_${idx}`)
					}
					.height(54)
					.alignItems(VerticalAlign.Bottom)
					.justifyContent(FlexAlign.Center)

					Text(this.usageSnapshot !== null
						? formatCompactTokens(this.usageSnapshot.totalTokens)
						: '0')
						.fontSize(this.fs(10))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor('#06B6D4')
						.padding({ left: 8, right: 8, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.tintColor('#0891B2', this.themeDark ? 0.24 : 0.14))
				}
				.alignItems(HorizontalAlign.Center)
			}
		}
		.width(104)
		.height(98)
		.flexShrink(0)
	}

	@Builder
	modeHeroCard(title: Resource, desc: Resource) {
		Row({ space: 14 }) {
			Column({ space: 9 }) {
				Column({ space: 4 }) {
					Text(title)
						.fontSize(this.fs(19))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.maxLines(1)

					Row({ space: 6 }) {
						Row()
							.width(7)
							.height(7)
							.borderRadius(4)
							.backgroundColor(this.connectionStatusColor())
						Text(this.connectionStatusText())
							.fontSize(this.fs(12))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.connectionStatusColor())
							.maxLines(1)
							.textOverflow({ overflow: TextOverflow.Ellipsis })
					}
					.alignItems(VerticalAlign.Center)
				}
				.alignItems(HorizontalAlign.Start)
				.width('100%')

				Text(desc)
					.fontSize(this.fs(12.5))
					.lineHeight(18)
					.fontColor(this.textSecondary())
					.maxLines(3)
					.width('100%')

				if (this.mode === 'providers') {
					Row({ space: 8 }) {
						Button({ type: ButtonType.Normal }) {
							Row({ space: 6 }) {
								if (this.refreshingCatalog) {
									LoadingProgress()
										.width(13)
										.height(13)
										.color(Color.White)
								} else {
									SymbolGlyph($r('sys.symbol.arrow_clockwise'))
										.fontSize(this.fs(13))
										.fontColor([Color.White])
								}
								Text(this.refreshingCatalog
									? $r('app.string.providers_refreshing')
									: $r('app.string.providers_refresh_catalog'))
									.fontSize(this.fs(12))
									.fontWeight(FontWeight.Medium)
									.fontColor(Color.White)
							}
							.alignItems(VerticalAlign.Center)
						}
						.height(34)
						.padding({ left: 12, right: 12 })
						.borderRadius(17)
						.backgroundColor('#4F46E5')
						.hoverEffect(HoverEffect.Highlight)
						.enabled(!this.refreshingCatalog)
						.onClick(() => {
							void this.handleRefreshCatalog();
						})

						Button({ type: ButtonType.Normal }) {
							Text($r('app.string.providers_add_custom_btn'))
								.fontSize(this.fs(12))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
						}
						.height(34)
						.padding({ left: 12, right: 12 })
						.borderRadius(17)
						.backgroundColor(this.chipBg())
						.hoverEffect(HoverEffect.Highlight)
						.onClick(() => this.openProviderEditor('', '', ''))
					}
				} else if (this.mode === 'usage') {
					Button({ type: ButtonType.Normal }) {
						Row({ space: 6 }) {
							if (this.usageLoading) {
								LoadingProgress()
									.width(13)
									.height(13)
									.color(this.textPrimary())
							} else {
								SymbolGlyph($r('sys.symbol.arrow_clockwise'))
									.fontSize(this.fs(13))
									.fontColor([this.textPrimary()])
							}
							Text($r('app.string.usage_sync_btn'))
								.fontSize(this.fs(12))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.textPrimary())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(32)
					.padding({ left: 12, right: 12 })
					.borderRadius(16)
					.backgroundColor(this.chipBg())
					.hoverEffect(HoverEffect.Highlight)
					.enabled(!this.usageLoading)
					.onClick(() => {
						triggerHaptic('confirm');
						void this.connectAndLoad(true);
					})
				}
			}
			.layoutWeight(1)
			.alignItems(HorizontalAlign.Start)

			this.heroMotif()
		}
		.width('100%')
		.constraintSize({ minHeight: 146 })
		.padding(18)
		.borderRadius(24)
		.clip(true)
		.linearGradient({ angle: 135, colors: this.modeHeroGradient() })
		.border({ width: 0.75, color: this.modeHeroBorder() })
		.systemMaterial(this.surfaceMaterial())
		.alignItems(VerticalAlign.Center)
	}

	/* ---- 1. Providers subpage (服务商管理) ------------------------------- */

	@Builder
	providerEditorCard() {
		Column({ space: 10 }) {
			Row({ space: 8 }) {
				Text($r('app.string.providers_editor_title'))
					.fontSize(this.fs(15))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.textPrimary())
					.layoutWeight(1)

				Button({ type: ButtonType.Circle }) {
					SymbolGlyph($r('sys.symbol.xmark'))
						.fontSize(this.fs(13))
						.fontColor([this.textSecondary()])
				}
				.width(28)
				.height(28)
				.backgroundColor(this.chipBg())
				.onClick(() => {
					this.editorApiKeyDraft = '';
					this.editorOpen = false;
				})
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			TextInput({
				text: this.editorProviderId,
				placeholder: $r('app.string.providers_editor_id_hint'),
			})
				.height(42)
				.width('100%')
				.fontSize(this.fs(13.5))
				.fontColor(this.textPrimary())
				.placeholderColor(this.textSecondary())
				.backgroundColor(this.subtlePanelBg())
				.borderRadius(12)
				.padding({ left: 12, right: 12 })
				.onChange((val: string): void => {
					this.editorProviderId = val;
				})

			TextInput({
				text: this.editorApiKeyDraft,
				placeholder: $r('app.string.providers_editor_key_hint'),
			})
				.type(InputType.Password)
				.height(42)
				.width('100%')
				.fontSize(this.fs(13.5))
				.fontColor(this.textPrimary())
				.placeholderColor(this.textSecondary())
				.backgroundColor(this.subtlePanelBg())
				.borderRadius(12)
				.padding({ left: 12, right: 12 })
				.onChange((val: string): void => {
					this.editorApiKeyDraft = val;
				})

			if (this.editorApiKeyDraft.trim() !== '') {
				Text(maskApiKey(this.editorApiKeyDraft))
					.fontSize(this.fs(11))
					.fontFamily('monospace')
					.fontColor(this.textSecondary())
					.width('100%')
			}

			TextInput({
				text: this.editorBaseUrlDraft,
				placeholder: $r('app.string.providers_editor_url_hint'),
			})
				.height(42)
				.width('100%')
				.fontSize(this.fs(13))
				.fontColor(this.textPrimary())
				.placeholderColor(this.textSecondary())
				.backgroundColor(this.subtlePanelBg())
				.borderRadius(12)
				.padding({ left: 12, right: 12 })
				.onChange((val: string): void => {
					this.editorBaseUrlDraft = val;
				})

			if (this.editorBaseUrlDraft.trim() !== '') {
				TextInput({
					text: this.editorModelIdDraft,
					placeholder: $r('app.string.providers_editor_model_hint'),
				})
					.height(42)
					.width('100%')
					.fontSize(this.fs(13))
					.fontColor(this.textPrimary())
					.placeholderColor(this.textSecondary())
					.backgroundColor(this.subtlePanelBg())
					.borderRadius(12)
					.padding({ left: 12, right: 12 })
					.onChange((val: string): void => {
						this.editorModelIdDraft = val;
					})
			}

			if (this.editorError !== '') {
				Text(this.editorError)
					.fontSize(this.fs(12))
					.fontColor('#EF4444')
					.width('100%')
			}

			Row({ space: 10 }) {
				Button({ type: ButtonType.Normal }) {
					Text($r('app.string.providers_editor_save'))
						.fontSize(this.fs(13))
						.fontWeight(FontWeight.Medium)
						.fontColor(Color.White)
				}
				.height(40)
				.layoutWeight(1)
				.borderRadius(12)
				.backgroundColor('#4F46E5')
				.enabled(!this.editorBusy)
				.onClick(() => {
					void this.submitProviderEditor();
				})
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({ width: 0.75, color: this.tintColor('#4F46E5', 0.45) })
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	providersBody() {
		Column({ space: 14 }) {
			this.modeHeroCard($r('app.string.settings_providers'), $r('app.string.providers_hero_desc'))

			if (this.connState === 'disconnected') {
				this.disconnectedCard()
			}

			if (this.editorOpen) {
				this.providerEditorCard()
			}

			if (this.connState === 'connected') {
				Search({
					value: this.providerFilter,
					placeholder: $r('app.string.providers_filter_placeholder'),
				})
					.width('100%')
					.height(42)
					.fontColor(this.textPrimary())
					.placeholderColor(this.textSecondary())
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.borderRadius(21)
					.onChange((val: string): void => {
						this.providerFilter = val;
					})

				if (this.filteredProviders().length === 0) {
					Text($r('app.string.providers_empty_hint'))
						.fontSize(this.fs(13))
						.fontColor(this.textSecondary())
						.textAlign(TextAlign.Center)
						.width('100%')
						.padding(20)
						.borderRadius(20)
						.backgroundColor(this.cardBg())
						.border({ width: 0.5, color: this.hairline() })
				} else {
					Column({ space: 0 }) {
						ForEach(this.filteredProviders(), (item: DaemonProviderItem, idx: number) => {
							Column() {
								if (idx > 0) {
									Divider().color(this.hairline()).margin({ left: 16, right: 16 })
								}
								Row({ space: 12 }) {
									Row() {
										SymbolGlyph(item.configured || item.loggedIn
											? $r('sys.symbol.checkmark_circle_fill')
											: $r('sys.symbol.network_acceleration'))
											.fontSize(this.fs(18))
											.fontColor([item.configured || item.loggedIn ? '#10B981' : '#4F46E5'])
									}
									.width(38)
									.height(38)
									.borderRadius(11)
									.backgroundColor(item.configured || item.loggedIn
										? this.tintColor('#10B981', this.themeDark ? 0.22 : 0.14)
										: this.tintColor('#4F46E5', this.themeDark ? 0.22 : 0.12))
									.justifyContent(FlexAlign.Center)
									.alignItems(VerticalAlign.Center)

									Column({ space: 3 }) {
										Row({ space: 6 }) {
											Text(item.name)
												.fontSize(this.fs(15))
												.fontWeight(FontWeight.Medium)
												.fontColor(this.textPrimary())
												.maxLines(1)
												.textOverflow({ overflow: TextOverflow.Ellipsis })
											Text(item.isCustom
												? $r('app.string.providers_badge_custom')
												: (item.configured || item.loggedIn
													? $r('app.string.providers_badge_configured')
													: $r('app.string.providers_badge_available')))
												.fontSize(this.fs(10.5))
												.fontWeight(FontWeight.Medium)
												.fontColor(item.configured || item.loggedIn ? '#10B981' : this.textSecondary())
												.padding({ left: 7, right: 7, top: 2, bottom: 2 })
												.borderRadius(999)
												.backgroundColor(item.configured || item.loggedIn
													? this.tintColor('#10B981', this.themeDark ? 0.22 : 0.14)
													: this.chipBg())
										}
										.alignItems(VerticalAlign.Center)

										Text(item.baseUrl !== ''
											? `${item.id} · ${item.baseUrl}`
											: `${item.id}${item.modelCount > 0 ? ` · ${item.modelCount}` : ''}`)
											.fontSize(this.fs(12))
											.fontFamily('monospace')
											.fontColor(this.textSecondary())
											.maxLines(1)
											.textOverflow({ overflow: TextOverflow.Ellipsis })
									}
									.alignItems(HorizontalAlign.Start)
									.layoutWeight(1)

									Button({ type: ButtonType.Normal }) {
										Text($r('app.string.providers_configure_btn'))
											.fontSize(this.fs(12))
											.fontWeight(FontWeight.Medium)
											.fontColor(this.textPrimary())
									}
									.height(32)
									.padding({ left: 10, right: 10 })
									.borderRadius(16)
									.backgroundColor(this.chipBg())
									.onClick(() => this.openProviderEditor(
										item.id,
										item.baseUrl,
										item.sampleModels.length > 0 ? item.sampleModels[0] : '',
									))
								}
								.width('100%')
								.padding({ left: 14, right: 14, top: 12, bottom: 12 })
								.alignItems(VerticalAlign.Center)
							}
							.width('100%')
						}, (item: DaemonProviderItem): string => `prov_${item.id}_${item.configured ? '1' : '0'}`)
					}
					.width('100%')
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
				}
			}

			if (this.lastError !== '') {
				Text(this.lastError)
					.fontSize(this.fs(12))
					.fontColor('#EF4444')
					.width('100%')
					.padding({ left: 6, right: 6 })
			}
		}
		.width('100%')
	}

	/* ---- 2. Default & Role Models subpage (默认模型) --------------------- */

	@Builder
	roleCard(roleItem: DaemonRoleSummary) {
		Column({ space: 12 }) {
			Row({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.wand_and_stars'))
						.fontSize(this.fs(17))
						.fontColor([Color.White])
				}
				.width(36)
				.height(36)
				.borderRadius(10)
				.backgroundColor(this.roleAccent(roleItem.role))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 2 }) {
					Text(this.roleTitle(roleItem.role))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
					Text(this.roleSub(roleItem.role))
						.fontSize(this.fs(12))
						.fontColor(this.textSecondary())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				if (roleItem.source !== '') {
					Text(roleItem.source)
						.fontSize(this.fs(10.5))
						.fontFamily('monospace')
						.fontColor(this.roleAccent(roleItem.role))
						.padding({ left: 7, right: 7, top: 2, bottom: 2 })
						.borderRadius(999)
						.backgroundColor(this.tintColor(this.roleAccent(roleItem.role), this.themeDark ? 0.22 : 0.14))
				}
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			// Strict provider/id input + quick picker toggle
			Row({ space: 8 }) {
				TextInput({
					text: this.roleDraftModel(roleItem.role),
					placeholder: $r('app.string.models_selector_placeholder'),
				})
					.height(40)
					.layoutWeight(1)
					.fontSize(this.fs(13))
					.fontFamily('monospace')
					.fontColor(this.textPrimary())
					.placeholderColor(this.textSecondary())
					.backgroundColor(this.subtlePanelBg())
					.borderRadius(12)
					.padding({ left: 12, right: 12 })
					.enabled(this.connState === 'connected')
					.onChange((val: string): void => {
						this.setRoleDraftModel(roleItem.role, val);
					})

				if (this.availableModels.length > 0) {
					Button({ type: ButtonType.Normal }) {
						SymbolGlyph(this.activePickerRole === roleItem.role
							? $r('sys.symbol.chevron_up')
							: $r('sys.symbol.chevron_down'))
							.fontSize(this.fs(14))
							.fontColor([this.textPrimary()])
					}
					.width(40)
					.height(40)
					.borderRadius(12)
					.backgroundColor(this.chipBg())
					.onClick(() => {
						triggerHaptic('tick');
						this.activePickerRole = this.activePickerRole === roleItem.role ? '' : roleItem.role;
					})
				}
			}
			.width('100%')

			if (roleItem.resolvedModelId !== '') {
				Row({ space: 6 }) {
					Text($r('app.string.models_resolved_label'))
						.fontSize(this.fs(11.5))
						.fontColor(this.textSecondary())
					Text(roleItem.resolvedModelId)
						.fontSize(this.fs(11.5))
						.fontFamily('monospace')
						.fontColor(this.textPrimary())
						.maxLines(1)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
						.layoutWeight(1)
				}
				.width('100%')
			}

			if (this.activePickerRole === roleItem.role && this.availableModels.length > 0) {
				Column({ space: 6 }) {
					Text($r('app.string.models_quick_pick_label'))
						.fontSize(this.fs(11.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textSecondary())
						.width('100%')

					Flex({ wrap: FlexWrap.Wrap }) {
						ForEach(this.availableModels.slice(0, 12), (opt: DaemonModelOption) => {
							Text(opt.selector)
								.fontSize(this.fs(11.5))
								.fontFamily('monospace')
								.fontColor(this.roleDraftModel(roleItem.role) === opt.selector
									? Color.White : this.textPrimary())
								.padding({ left: 9, right: 9, top: 5, bottom: 5 })
								.margin({ right: 6, bottom: 6 })
								.borderRadius(999)
								.backgroundColor(this.roleDraftModel(roleItem.role) === opt.selector
									? this.roleAccent(roleItem.role) : this.chipBg())
								.onClick(() => {
									triggerHaptic('select');
									this.setRoleDraftModel(roleItem.role, opt.selector);
									this.activePickerRole = '';
								})
						}, (opt: DaemonModelOption): string => `pick_${roleItem.role}_${opt.selector}`)
					}
					.width('100%')
				}
				.width('100%')
				.padding(10)
				.borderRadius(12)
				.backgroundColor(this.subtlePanelBg())
			}

			// Thinking effort ladder
			Column({ space: 6 }) {
				Text($r('app.string.models_effort_title'))
					.fontSize(this.fs(12))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textSecondary())
					.width('100%')

				Flex({ wrap: FlexWrap.Wrap }) {
					ForEach(this.effortOptionsForRole(roleItem.role), (lv: string) => {
						Text(this.effortLabel(lv))
							.fontSize(this.fs(11.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.roleDraftEffort(roleItem.role) === lv
								? Color.White : this.textPrimary())
							.padding({ left: 10, right: 10, top: 5, bottom: 5 })
							.margin({ right: 6, bottom: 6 })
							.borderRadius(999)
							.backgroundColor(this.roleDraftEffort(roleItem.role) === lv
								? this.roleAccent(roleItem.role) : this.chipBg())
							.onClick(() => this.setRoleDraftEffort(roleItem.role, lv))
					}, (lv: string): string => `eff_${roleItem.role}_${lv}`)
				}
				.width('100%')
			}
			.width('100%')

			if (this.connState === 'connected') {
				Row() {
					Button({ type: ButtonType.Normal }) {
						Text($r('app.string.models_apply_btn'))
							.fontSize(this.fs(12.5))
							.fontWeight(FontWeight.Medium)
							.fontColor(Color.White)
					}
					.height(34)
					.padding({ left: 14, right: 14 })
					.borderRadius(17)
					.backgroundColor(this.roleAccent(roleItem.role))
					.enabled(this.savingRole === '')
					.onClick(() => {
						void this.saveRole(roleItem.role);
					})
				}
				.width('100%')
				.justifyContent(FlexAlign.End)
			}
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.clip(true)
		.backgroundColor(this.cardBg())
		.border({ width: 0.5, color: this.hairline() })
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	modelsBody() {
		Column({ space: 14 }) {
			this.modeHeroCard($r('app.string.settings_models'), $r('app.string.models_hero_desc'))

			if (this.connState === 'disconnected') {
				this.disconnectedCard()
			}

			if (this.roleValidationError !== '') {
				Text(this.roleValidationError)
					.fontSize(this.fs(12))
					.fontColor('#EF4444')
					.width('100%')
					.padding({ left: 6, right: 6 })
			}

			ForEach(this.roles, (roleItem: DaemonRoleSummary) => {
				this.roleCard(roleItem)
			}, (roleItem: DaemonRoleSummary): string => `role_${roleItem.role}_${roleItem.rawValue}`)
		}
		.width('100%')
	}

	/* ---- 3. Usage & Quota subpage (使用统计) ----------------------------- */

	@Builder
	kpiTile(label: Resource, metricText: string, accent: string) {
		Column({ space: 6 }) {
			Text(label)
				.fontSize(this.fs(11.5))
				.fontWeight(FontWeight.Medium)
				.fontColor(this.textSecondary())
				.maxLines(1)
			Text(metricText)
				.fontSize(this.fs(19))
				.fontFamily('monospace')
				.fontWeight(FontWeight.Bold)
				.fontColor(accent)
				.maxLines(1)
		}
		.layoutWeight(1)
		.alignItems(HorizontalAlign.Start)
		.padding(14)
		.borderRadius(18)
		.backgroundColor(this.cardBg())
		.border({ width: 0.5, color: this.hairline() })
		.systemMaterial(this.surfaceMaterial())
	}

	private usageTokensDisplay(): string {
		if (this.usageSnapshot === null) {
			return '—';
		}
		return formatCompactTokens(this.usageSnapshot.totalTokens);
	}

	private usageCacheDisplay(): string {
		if (this.usageSnapshot === null) {
			return '—';
		}
		const pct = this.usageSnapshot.cacheHitPct !== null
			? this.usageSnapshot.cacheHitPct
			: computeCacheHitPct(this.usageSnapshot.inputTokens, this.usageSnapshot.cacheReadTokens);
		return pct !== null ? `${pct.toFixed(1)}%` : '—';
	}

	private usageCostDisplay(): string {
		if (this.usageSnapshot === null) {
			return '—';
		}
		return formatUsageCost(this.usageSnapshot.totalCost);
	}

	@Builder
	usageBody() {
		Column({ space: 14 }) {
			this.modeHeroCard($r('app.string.settings_usage'), $r('app.string.usage_hero_desc'))

			// Range segmented toggle: 7天 / 30天 / 全部
			CapsuleSegmentButtonV2({
				items: this.usageRangeItems(),
				selectedIndex: this.usageRangeIndex(),
				onItemClicked: (index: number): void => this.selectUsageRangeIndex(index),
				itemSelectedBackgroundColor: this.colorMetric('#0891B2'),
				itemSelectedFontColor: this.colorMetric(Color.White),
				itemFontColor: this.colorMetric(this.textSecondary()),
				buttonBackgroundColor: this.colorMetric(this.chipBg()),
			})
				.width('100%')

			// 3 KPI summary cards (Tokens / Cache Hit % / Cost)
			Row({ space: 10 }) {
				this.kpiTile($r('app.string.usage_kpi_tokens'), this.usageTokensDisplay(), '#0891B2')
				this.kpiTile($r('app.string.usage_kpi_cache'), this.usageCacheDisplay(), '#10B981')
				this.kpiTile($r('app.string.usage_kpi_cost'), this.usageCostDisplay(), '#D97706')
			}
			.width('100%')

			if (this.connState === 'disconnected') {
				this.disconnectedCard()
			} else {
				// Per-model proportion bars card
				Column({ space: 12 }) {
					Row() {
						Text($r('app.string.usage_section_models'))
							.fontSize(this.fs(15))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
							.layoutWeight(1)
						if (this.usageSnapshot !== null) {
							Text($r(
								'app.string.usage_requests_sessions',
								this.usageSnapshot.totalRequests,
								this.usageSnapshot.sessionCount,
							))
								.fontSize(this.fs(11.5))
								.fontColor(this.textSecondary())
						}
					}
					.width('100%')
					.alignItems(VerticalAlign.Center)

					if (this.usageSnapshot === null || this.usageSnapshot.models.length === 0) {
						Text($r('app.string.usage_no_data'))
							.fontSize(this.fs(13))
							.fontColor(this.textSecondary())
							.width('100%')
							.padding({ top: 10, bottom: 10 })
					} else {
						ForEach(this.usageSnapshot.models, (row: DaemonUsageModelRow, idx: number) => {
							Column({ space: 5 }) {
								Row({ space: 8 }) {
									Text(row.key)
										.fontSize(this.fs(12.5))
										.fontFamily('monospace')
										.fontWeight(FontWeight.Medium)
										.fontColor(this.textPrimary())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
										.layoutWeight(1)
									Text(`${formatCompactTokens(row.totalTokens)} · ${row.sharePct.toFixed(1)}%`)
										.fontSize(this.fs(11.5))
										.fontFamily('monospace')
										.fontColor(this.textSecondary())
								}
								.width('100%')

								Progress({ value: Math.max(2, row.sharePct), total: 100, type: ProgressType.Linear })
									.width('100%')
									.height(7)
									.color(this.modelBarColor(idx))
									.backgroundColor(this.chipBg())
									.style({ strokeWidth: 7, enableSmoothEffect: true })
							}
							.width('100%')
						}, (row: DaemonUsageModelRow): string => `um_${row.key}_${this.usageRange}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.clip(true)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Subscription quota bars card (rendered whenever daemon reports subscription quotas)
				if (this.usageSnapshot !== null && this.usageSnapshot.quotas.length > 0) {
					Column({ space: 12 }) {
						Text($r('app.string.usage_section_quotas'))
							.fontSize(this.fs(15))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
							.width('100%')

						ForEach(this.usageSnapshot.quotas, (rep: DaemonQuotaReportItem) => {
							Column({ space: 8 }) {
								Row({ space: 6 }) {
									Text(rep.provider)
										.fontSize(this.fs(13.5))
										.fontWeight(FontWeight.Bold)
										.fontColor(this.textPrimary())
									Text(rep.accountLabel)
										.fontSize(this.fs(11.5))
										.fontColor(this.textSecondary())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
										.layoutWeight(1)
									if (rep.planLabel !== '') {
										Text(rep.planLabel)
											.fontSize(this.fs(10.5))
											.fontWeight(FontWeight.Medium)
											.fontColor('#0891B2')
											.padding({ left: 7, right: 7, top: 2, bottom: 2 })
											.borderRadius(999)
											.backgroundColor(this.tintColor('#0891B2', this.themeDark ? 0.22 : 0.14))
									}
								}
								.width('100%')

								ForEach(rep.limits, (lim: DaemonQuotaLimitItem) => {
									Column({ space: 4 }) {
										Row({ space: 6 }) {
											Text(lim.label)
												.fontSize(this.fs(12))
												.fontColor(this.textSecondary())
												.layoutWeight(1)
											Text(`${lim.usedPct.toFixed(0)}%`)
												.fontSize(this.fs(12))
												.fontFamily('monospace')
												.fontWeight(FontWeight.Bold)
												.fontColor(this.quotaBarColor(lim.usedPct))
										}
										.width('100%')

										Progress({ value: lim.usedPct, total: 100, type: ProgressType.Linear })
											.width('100%')
											.height(6)
											.color(this.quotaBarColor(lim.usedPct))
											.backgroundColor(this.chipBg())
											.style({ strokeWidth: 6, enableSmoothEffect: true })
									}
									.width('100%')
								}, (lim: DaemonQuotaLimitItem): string => `ql_${rep.provider}_${lim.id}`)
							}
							.width('100%')
							.padding(12)
							.borderRadius(14)
							.backgroundColor(this.subtlePanelBg())
						}, (rep: DaemonQuotaReportItem): string => `qr_${rep.provider}_${rep.accountLabel}`)
					}
					.width('100%')
					.padding(16)
					.borderRadius(22)
					.clip(true)
					.backgroundColor(this.cardBg())
					.border({ width: 0.5, color: this.hairline() })
					.systemMaterial(this.surfaceMaterial())
				}
			}
		}
		.width('100%')
	}

	build() {
		Scroll() {
			Column({ space: 16 }) {
				if (this.mode === 'providers') {
					this.providersBody()
				} else if (this.mode === 'models') {
					this.modelsBody()
				} else {
					this.usageBody()
				}
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.topReserve, bottom: this.bottomReserve })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(72) })
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
		.transition(TransitionEffect.OPACITY
			.combine(TransitionEffect.translate({ x: 24 }))
			.animation({ duration: 220, curve: Curve.FastOutSlowIn }))
	}
}
