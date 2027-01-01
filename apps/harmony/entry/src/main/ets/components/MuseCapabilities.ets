import { deviceInfo } from '@kit.BasicServicesKit';
import { accessibility } from '@kit.AccessibilityKit';
import { LengthMetrics, uiMaterial } from '@kit.ArkUI';
import {
	DaemonApprovalRuleItem,
	DaemonConnectorItem,
	DaemonMcpServerItem,
	DaemonMemoryEntryItem,
	DaemonPluginPackageItem,
	DaemonPresetItem,
	DaemonSyncPartPlan,
	DaemonSyncPlan,
	DaemonSyncStatus,
	DaemonConnectionTarget,
	HarmonyDaemonRpcClient,
	resolveActiveDaemonTarget,
} from '../common/daemon-client';
import { HarmonyThemeSurfacePalette } from '../common/theme-palette';
import { effectiveFontScaleStep, scaledFontSize } from '../common/font-scale';
import { triggerHaptic } from '../common/haptics';

interface CapModeOption {
	id: string;
	labelRes: Resource;
	warn: boolean;
}

const APPROVAL_MODE_OPTIONS: CapModeOption[] = [
	{ id: 'always-ask', labelRes: $r('app.string.cap_mode_always_ask'), warn: false },
	{ id: 'write', labelRes: $r('app.string.cap_mode_write'), warn: false },
	{ id: 'review', labelRes: $r('app.string.cap_mode_review'), warn: false },
	{ id: 'yolo', labelRes: $r('app.string.cap_mode_yolo'), warn: true },
];

const POLICY_OPTIONS: string[] = ['allow', 'prompt', 'deny'];

/**
 * Native HarmonyOS 7 API 26 Agent Capabilities & Encrypted Sync Hub (ArkUI V2).
 *
 * Drives four real daemon-backed views against either the local Linux runtime
 * (`127.0.0.1`) or the currently paired remote host:
 *  - `permissions`: default `tools.approvalMode` + per-tool allow/prompt/deny rules
 *  - `presets`:     default Agent preset + editable/pinnable saved memory entries
 *  - `extensions`:  plugin packages, connector catalog toggles, and MCP probes
 *  - `sync`:        first-class E2E encrypted sync (`sync.*` RPCs) with offline hint
 */
@ComponentV2
export struct MuseCapabilities {
	@Param mode: string = 'permissions';
	@Param themeDark: boolean = true;
	@Param themePalette: HarmonyThemeSurfacePalette | null = null;
	@Param accentHex: string = '#4F46E5';
	@Param fontScale: string = '15';
	@Param fontFollowSystem: boolean = false;
	@Param systemFontScale: number = 1.0;
	@Param locale: string = 'system';
	@Param materialTier: string = '0';
	@Param wide: boolean = false;
	@Param topReserve: number = 56;
	@Param bottomReserve: number = 48;
	@Param localRunning: boolean = false;
	@Param localWsUrl: string = '';
	@Param currentHostLabel: string = '';
	@Param savedHostsJson: string = '[]';
	@Event onGoWorkbench: () => void = () => {};
	@Event onGoConnect: () => void = () => {};
	@Event onCapSummaryChange: (permBadge: string, presetBadge: string, extBadge: string, syncBadge: string) => void = () => {};

	@Local connState: string = 'connecting';
	@Local activeHostName: string = '';
	@Local lastError: string = '';
	@Local statusBanner: string = '';
	@Local busy: boolean = false;

	/** Permissions state */
	@Local approvalMode: string = 'write';
	@Local approvalRules: DaemonApprovalRuleItem[] = [];
	@Local newRuleTool: string = '';
	@Local newRulePolicy: string = 'allow';

	/** Presets & Memory state */
	@Local presets: DaemonPresetItem[] = [];
	@Local defaultPresetId: string = '';
	@Local memorySupported: boolean = false;
	@Local memoryBackend: string = '';
	@Local memoryEntries: DaemonMemoryEntryItem[] = [];

	/** Extensions / Connectors / MCP state */
	@Local plugins: DaemonPluginPackageItem[] = [];
	@Local connectors: DaemonConnectorItem[] = [];
	@Local mcpServers: DaemonMcpServerItem[] = [];
	@Local mcpProbeResults: Record<string, string> = {};

	/** Dedicated Sync state */
	@Local syncStatus: DaemonSyncStatus | null = null;
	@Local syncBackend: string = 'github';
	@Local syncTarget: string = '';
	@Local syncBranch: string = 'main';
	@Local syncPrefix: string = 'musepi-sync';
	@Local syncToken: string = '';
	@Local syncUsername: string = '';
	@Local syncPassphrase: string = '';
	@Local syncIncludeProviders: boolean = true;
	@Local syncIncludeApiKeys: boolean = true;
	@Local syncIncludeOAuth: boolean = true;
	@Local syncIncludeSettings: boolean = false;
	@Local syncPlan: DaemonSyncPlan | null = null;
	@Local syncNeedsForceUndo: boolean = false;

	private loadGen: number = 0;
	private bodyScroller: Scroller = new Scroller();
	private rpcClient: HarmonyDaemonRpcClient = new HarmonyDaemonRpcClient();

	aboutToAppear(): void {
		void this.connectAndLoad();
	}

	aboutToDisappear(): void {
		this.rpcClient.close();
	}

	@Monitor('mode')
	onModeChanged(): void {
		this.lastError = '';
		this.statusBanner = '';
		try {
			this.bodyScroller.scrollTo({ xOffset: 0, yOffset: 0, animation: false });
		} catch (_e) {
			// Ignore detached scroller
		}
		if (this.connState === 'connected' && this.rpcClient.isConnected()) {
			void this.loadActiveMode();
		} else {
			void this.connectAndLoad();
		}
	}

	@Monitor('localRunning', 'localWsUrl', 'savedHostsJson')
	onDaemonSourceChanged(): void {
		if (this.localRunning && this.connState !== 'connected') {
			void this.connectAndLoad();
		}
	}

	private isReducedMotionEnabled(): boolean {
		try {
			if (deviceInfo.sdkApiVersion >= 23) {
				return accessibility.isAnimationReduceEnabledSync();
			}
		} catch (_e) {
			// Ignore
		}
		return false;
	}

	private modePaneTransition(): TransitionEffect {
		if (this.isReducedMotionEnabled()) {
			return TransitionEffect.IDENTITY;
		}
		return TransitionEffect.asymmetric(
			TransitionEffect.OPACITY
				.combine(TransitionEffect.translate({ x: 24 }))
				.animation({ duration: 240, curve: Curve.FastOutSlowIn }),
			TransitionEffect.OPACITY
				.animation({ duration: 120, curve: Curve.EaseOut }),
		);
	}

	private isZhLocale(): boolean {
		return this.locale !== 'en-US';
	}

	private fs(base: number): number {
		const step = effectiveFontScaleStep(this.fontScale, this.fontFollowSystem, this.systemFontScale);
		return scaledFontSize(base, step);
	}

	private textPrimary(): string {
		if (this.themePalette !== null) {
			return this.themePalette.fg;
		}
		return this.themeDark ? '#F5F5F7' : '#18181C';
	}

	private textSecondary(): string {
		if (this.themePalette !== null) {
			return this.themePalette.muted;
		}
		return this.themeDark ? '#A0A0AB' : '#6B6B76';
	}

	private cardBg(): string {
		return this.themeDark ? '#B81C1C22' : '#D9FFFFFF';
	}

	private subtlePanelBg(): string {
		return this.themeDark ? '#1AFFFFFF' : '#0A000000';
	}

	private chipBg(): string {
		return this.themeDark ? '#24FFFFFF' : '#12000000';
	}

	private hairline(): string {
		return this.themeDark ? '#22FFFFFF' : '#14000000';
	}

	private tintColor(hex: string, alpha: number): string {
		const rgb = hex.replace('#', '');
		const val = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${val.toString(16).padStart(2, '0')}${rgb}`;
	}

	private modeHue(): string {
		if (this.mode === 'permissions') {
			return '#EA580C';
		}
		if (this.mode === 'presets') {
			return '#9333EA';
		}
		if (this.mode === 'extensions') {
			return '#0D9488';
		}
		return '#2563EB';
	}

	private immersiveStyleForTier(): uiMaterial.ImmersiveStyle {
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.THIN,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		const idx = Number(this.materialTier);
		return styles[idx >= 0 && idx < styles.length ? idx : 0];
	}

	private surfaceMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		const tintsDark: string[] = ['#22FFFFFF', '#36FFFFFF', '#14FFFFFF', '#0AFFFFFF'];
		const tintsLight: string[] = ['#24FFFFFF', '#46FFFFFF', '#12FFFFFF', '#08FFFFFF'];
		const idx = Number(this.materialTier);
		const safeIdx = idx >= 0 && idx < 4 ? idx : 0;
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.themeDark ? tintsDark[safeIdx] : tintsLight[safeIdx],
			interactive: true,
			lightEffect: { color: this.accentHex },
			applyShadow: true,
			colorInvert: safeIdx >= 2,
		});
	}

	private chipButtonMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.themeDark ? '#24FFFFFF' : '#14000000',
			interactive: true,
			lightEffect: { color: this.accentHex },
			applyShadow: false,
		});
	}

	private accentButtonMaterial(hex: string): uiMaterial.ImmersiveMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: hex,
			interactive: true,
			lightEffect: { color: '#FFFFFF' },
			applyShadow: true,
		});
	}

	private pushSummaryBadges(): void {
		let permBadge = '';
		if (this.approvalMode === 'yolo') {
			permBadge = this.isZhLocale() ? '完全权限' : 'Full';
		} else if (this.approvalMode === 'review') {
			permBadge = this.isZhLocale() ? '审查' : 'Review';
		} else if (this.approvalMode === 'always-ask') {
			permBadge = this.isZhLocale() ? '询问' : 'Ask';
		} else if (this.connState === 'connected') {
			permBadge = this.isZhLocale() ? '写入确认' : 'Write';
		}
		const presetBadge = this.defaultPresetId;
		const totalExt = this.plugins.length + this.connectors.length + this.mcpServers.length;
		const extBadge = totalExt > 0 ? `${totalExt}` : '';
		const syncBadge = this.syncStatus !== null && this.syncStatus.configured
			? (this.isZhLocale() ? '已配置' : 'Ready')
			: '';
		this.onCapSummaryChange(permBadge, presetBadge, extBadge, syncBadge);
	}

	private async connectAndLoad(): Promise<void> {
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
			this.activeHostName = '';
			this.pushSummaryBadges();
			return;
		}
		try {
			const connected = await this.rpcClient.connect(target);
			if (gen !== this.loadGen) {
				return;
			}
			if (!connected) {
				this.connState = 'disconnected';
				this.pushSummaryBadges();
				return;
			}
			this.connState = 'connected';
			this.activeHostName = target.label;
			await this.loadActiveMode();
		} catch (e) {
			if (gen !== this.loadGen) {
				return;
			}
			this.connState = 'disconnected';
			this.lastError = e instanceof Error ? e.message : String(e);
			this.pushSummaryBadges();
		}
	}

	private async loadActiveMode(): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			if (this.mode === 'permissions') {
				const snap = await this.rpcClient.fetchApprovalRules();
				this.approvalMode = snap.mode;
				this.approvalRules = snap.entries;
			} else if (this.mode === 'presets') {
				const presetRes = await this.rpcClient.fetchPresets();
				this.presets = presetRes.presets;
				this.defaultPresetId = presetRes.defaultId;
				try {
					const memRes = await this.rpcClient.fetchMemory();
					this.memorySupported = memRes.supported;
					this.memoryBackend = memRes.backend;
					this.memoryEntries = memRes.entries;
				} catch (_e) {
					this.memorySupported = false;
					this.memoryEntries = [];
				}
			} else if (this.mode === 'extensions') {
				try {
					this.plugins = await this.rpcClient.fetchPluginPackages();
				} catch (_e) {
					this.plugins = [];
				}
				try {
					this.connectors = await this.rpcClient.fetchConnectors();
				} catch (_e) {
					this.connectors = [];
				}
				try {
					this.mcpServers = await this.rpcClient.fetchMcpServers();
				} catch (_e) {
					this.mcpServers = [];
				}
			} else if (this.mode === 'sync') {
				const st = await this.rpcClient.syncStatus();
				this.applySyncStatus(st);
			}
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private applySyncStatus(st: DaemonSyncStatus): void {
		this.syncStatus = st;
		this.syncBackend = st.backend !== '' ? st.backend : 'github';
		this.syncTarget = st.target;
		this.syncBranch = st.branch !== '' ? st.branch : 'main';
		this.syncPrefix = st.prefix !== '' ? st.prefix : 'musepi-sync';
		this.syncUsername = st.username;
		this.syncIncludeProviders = st.includeProviders;
		this.syncIncludeApiKeys = st.includeApiKeys;
		this.syncIncludeOAuth = st.includeOAuth;
		this.syncIncludeSettings = st.includeSettings;
	}

	private selectApprovalMode(nextMode: string): void {
		if (nextMode === this.approvalMode || this.busy) {
			return;
		}
		if (nextMode === 'yolo') {
			this.getUIContext().getPromptAction().showDialog({
				title: $r('app.string.cap_mode_yolo'),
				message: $r('app.string.cap_mode_yolo_confirm'),
				buttons: [
					{ text: $r('app.string.action_cancel'), color: '#666666' },
					{ text: $r('app.string.cap_mode_yolo'), color: '#DC2626' },
				],
			}).then((res) => {
				if (res.index === 1) {
					void this.applyApprovalMode('yolo');
				}
			}).catch(() => {});
			return;
		}
		void this.applyApprovalMode(nextMode);
	}

	private async applyApprovalMode(mode: string): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			const snap = await this.rpcClient.setApprovalMode(mode);
			this.approvalMode = snap.mode;
			this.approvalRules = snap.entries;
			triggerHaptic('confirm');
			this.statusBanner = this.isZhLocale() ? '默认审批模式已更新' : 'Approval mode updated';
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleSaveRule(): Promise<void> {
		const tool = this.newRuleTool.trim();
		if (tool === '') {
			return;
		}
		this.busy = true;
		this.lastError = '';
		try {
			const snap = await this.rpcClient.setApprovalRule(tool, this.newRulePolicy);
			this.approvalMode = snap.mode;
			this.approvalRules = snap.entries;
			this.newRuleTool = '';
			triggerHaptic('confirm');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private async handleRemoveRule(tool: string): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			const snap = await this.rpcClient.removeApprovalRule(tool);
			this.approvalMode = snap.mode;
			this.approvalRules = snap.entries;
			triggerHaptic('tick');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private async handleSelectPreset(id: string): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			const saved = await this.rpcClient.setDefaultPreset(id);
			this.defaultPresetId = saved;
			triggerHaptic('confirm');
			this.statusBanner = this.isZhLocale() ? `默认预设已切换为 ${saved}` : `Default preset set to ${saved}`;
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleToggleMemoryPin(item: DaemonMemoryEntryItem): Promise<void> {
		try {
			await this.rpcClient.editMemoryEntry(item.pinned ? 'unpin' : 'pin', item.id);
			const res = await this.rpcClient.fetchMemory();
			this.memoryEntries = res.entries;
			triggerHaptic('tick');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleForgetMemory(id: string): Promise<void> {
		try {
			await this.rpcClient.editMemoryEntry('forget', id);
			const res = await this.rpcClient.fetchMemory();
			this.memoryEntries = res.entries;
			triggerHaptic('warning');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private confirmClearMemory(): void {
		this.getUIContext().getPromptAction().showDialog({
			title: $r('app.string.cap_memory_clear'),
			message: $r('app.string.cap_memory_clear_confirm'),
			buttons: [
				{ text: $r('app.string.action_cancel'), color: '#666666' },
				{ text: $r('app.string.cap_memory_clear'), color: '#DC2626' },
			],
		}).then((res) => {
			if (res.index === 1) {
				void this.runClearMemory();
			}
		}).catch(() => {});
	}

	private async runClearMemory(): Promise<void> {
		this.busy = true;
		try {
			await this.rpcClient.clearMemory(false);
			this.memoryEntries = [];
			triggerHaptic('warning');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private async handleTogglePlugin(item: DaemonPluginPackageItem, next: boolean): Promise<void> {
		try {
			await this.rpcClient.setPluginEnabled(item.name, next);
			this.plugins = await this.rpcClient.fetchPluginPackages();
			triggerHaptic('tick');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleToggleConnector(item: DaemonConnectorItem, next: boolean): Promise<void> {
		try {
			const res = await this.rpcClient.setConnectorEnabled(item.id, next);
			this.connectors = await this.rpcClient.fetchConnectors();
			if (res.needsTokenConfig) {
				this.lastError = `${item.name}: requires token configuration on desktop`;
				triggerHaptic('warning');
			} else if (res.needsAuth) {
				this.lastError = `${item.name}: requires OAuth sign-in on desktop`;
				triggerHaptic('warning');
			} else if (res.needsApproval) {
				this.lastError = `${item.name}: requires command approval on desktop`;
				triggerHaptic('warning');
			} else {
				this.lastError = '';
				triggerHaptic('tick');
			}
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleToggleConnectorReadOnly(item: DaemonConnectorItem, next: boolean): Promise<void> {
		try {
			await this.rpcClient.setConnectorReadOnly(item.id, next);
			this.connectors = await this.rpcClient.fetchConnectors();
			triggerHaptic('tick');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleProbeMcp(name: string): Promise<void> {
		try {
			const res = await this.rpcClient.probeMcpServer(name);
			const next: Record<string, string> = {};
			for (const k of Object.keys(this.mcpProbeResults)) {
				next[k] = this.mcpProbeResults[k]!;
			}
			next[name] = res.ok ? `OK · ${res.message}` : `ERR · ${res.message}`;
			this.mcpProbeResults = next;
			triggerHaptic(res.ok ? 'confirm' : 'warning');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleRemoveMcp(name: string): Promise<void> {
		try {
			await this.rpcClient.removeMcpServer(name);
			this.mcpServers = await this.rpcClient.fetchMcpServers();
			triggerHaptic('warning');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		}
	}

	private async handleSyncSave(): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			const st = await this.rpcClient.syncConfigure({
				backend: this.syncBackend,
				target: this.syncTarget.trim(),
				branch: this.syncBranch.trim() || 'main',
				prefix: this.syncPrefix.trim() || 'musepi-sync',
				username: this.syncUsername.trim(),
				token: this.syncToken.trim() !== '' ? this.syncToken.trim() : undefined,
				passphrase: this.syncPassphrase.trim() !== '' ? this.syncPassphrase.trim() : undefined,
				includeProviders: this.syncIncludeProviders,
				includeApiKeys: this.syncIncludeApiKeys,
				includeOAuth: this.syncIncludeOAuth,
				includeSettings: this.syncIncludeSettings,
				providerSettingsHere: this.syncStatus !== null ? this.syncStatus.providerSettingsHere : true,
				localOnlyProviders: this.syncStatus !== null ? this.syncStatus.localOnlyProviders : [],
				followServer: this.syncStatus !== null ? this.syncStatus.followServer : false,
				rememberPassphrase: true,
			});
			this.applySyncStatus(st);
			this.syncToken = '';
			this.syncPassphrase = '';
			this.statusBanner = this.isZhLocale() ? '同步配置已保存（密钥已密封）' : 'Sync config saved';
			triggerHaptic('confirm');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleSyncTest(): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			const res = await this.rpcClient.syncTestRemote(
				this.syncBackend,
				this.syncTarget.trim(),
				this.syncBranch.trim() || 'main',
				this.syncPrefix.trim() || 'musepi-sync',
				this.syncUsername.trim(),
				this.syncToken.trim(),
			);
			this.statusBanner = res.ok
				? (this.isZhLocale() ? `远端可用${res.exists ? '（已有加密快照）' : '（空仓库）'}` : res.message)
				: res.message;
			triggerHaptic(res.ok ? 'confirm' : 'warning');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private async handleSyncPreview(): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			this.syncPlan = await this.rpcClient.syncPreview();
			this.statusBanner = this.isZhLocale() ? '已生成同步预览，请确认后应用' : 'Sync preview ready';
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private async handleSyncApply(): Promise<void> {
		if (this.syncPlan === null) {
			return;
		}
		this.busy = true;
		this.lastError = '';
		try {
			await this.rpcClient.syncApply(this.syncPlan.token, this.syncToken.trim(), this.syncPassphrase.trim());
			const st = await this.rpcClient.syncStatus();
			this.applySyncStatus(st);
			this.syncPlan = null;
			this.syncNeedsForceUndo = false;
			this.statusBanner = this.isZhLocale() ? '跨端加密同步已完成' : 'Sync applied';
			triggerHaptic('confirm');
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleSyncUndo(force: boolean): Promise<void> {
		this.busy = true;
		this.lastError = '';
		try {
			await this.rpcClient.syncUndo(force, this.syncPassphrase.trim());
			const st = await this.rpcClient.syncStatus();
			this.applySyncStatus(st);
			this.syncNeedsForceUndo = false;
			this.statusBanner = this.isZhLocale() ? '已撤销上次同步' : 'Last sync undone';
			triggerHaptic('confirm');
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			this.lastError = msg;
			if (msg.toLowerCase().includes('force')) {
				this.syncNeedsForceUndo = true;
			}
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleSyncDisconnect(): Promise<void> {
		this.busy = true;
		try {
			const st = await this.rpcClient.syncDisconnect();
			this.applySyncStatus(st);
			this.syncPlan = null;
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
			this.pushSummaryBadges();
		}
	}

	private async handleSyncClearSecrets(): Promise<void> {
		this.busy = true;
		try {
			const st = await this.rpcClient.syncClearSecrets();
			this.applySyncStatus(st);
			this.syncPlan = null;
		} catch (e) {
			this.lastError = e instanceof Error ? e.message : String(e);
		} finally {
			this.busy = false;
		}
	}

	private policyLabel(policy: string): Resource {
		if (policy === 'allow') {
			return $r('app.string.cap_policy_allow');
		}
		if (policy === 'deny') {
			return $r('app.string.cap_policy_deny');
		}
		return $r('app.string.cap_policy_prompt');
	}

	private policyColor(policy: string): string {
		if (policy === 'allow') {
			return '#10B981';
		}
		if (policy === 'deny') {
			return '#EF4444';
		}
		return '#D97706';
	}

	@Builder
	heroCard(title: Resource, desc: Resource, symbol: Resource) {
		Row({ space: 14 }) {
			Column({ space: 6 }) {
				Text(title)
					.fontSize(this.fs(19))
					.fontWeight(FontWeight.Bold)
					.fontColor(this.textPrimary())
				Row({ space: 6 }) {
					Row()
						.width(7)
						.height(7)
						.borderRadius(4)
						.backgroundColor(this.connState === 'connected' ? '#10B981' : '#9CA3AF')
					Text(this.connState === 'connected'
						? (this.activeHostName !== '' ? this.activeHostName : '127.0.0.1')
						: (this.isZhLocale() ? '未连接' : 'Disconnected'))
						.fontSize(this.fs(11.5))
						.fontColor(this.textSecondary())
				}
				.alignItems(VerticalAlign.Center)
				Text(desc)
					.fontSize(this.fs(12.5))
					.lineHeight(18)
					.fontColor(this.textSecondary())
				if (this.connState === 'connected') {
					Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
						Row({ space: 5 }) {
							if (this.busy) {
								LoadingProgress().width(12).height(12).color(this.textPrimary())
							} else {
								SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(this.fs(12)).fontColor([this.textPrimary()])
							}
							Text($r('app.string.cap_refresh_btn')).fontSize(this.fs(12)).fontColor(this.textPrimary())
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(30)
					.padding({ left: 12, right: 12 })
					.backgroundColor(this.chipBg())
					.systemMaterial(this.chipButtonMaterial())
					.onClick(() => {
						void this.loadActiveMode();
					})
				}
			}
			.layoutWeight(1)
			.alignItems(HorizontalAlign.Start)

			Row() {
				SymbolGlyph(symbol)
					.fontSize(this.fs(24))
					.fontColor([Color.White])
			}
			.width(52)
			.height(52)
			.borderRadius(16)
			.backgroundColor(this.modeHue())
			.justifyContent(FlexAlign.Center)
			.alignItems(VerticalAlign.Center)
		}
		.width('100%')
		.padding(18)
		.borderRadius(24)
		.clip(true)
		.linearGradient({
			angle: 135,
			colors: this.themeDark
				? [[this.tintColor(this.modeHue(), 0.28), 0], ['#B816171C', 1]]
				: [[this.tintColor(this.modeHue(), 0.16), 0], ['#EBFFFFFF', 1]],
		})
		.border({ width: 0.5, color: this.tintColor(this.modeHue(), this.themeDark ? 0.36 : 0.22) })
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	disconnectedCard(message: Resource) {
		Column({ space: 12 }) {
			Row({ space: 10 }) {
				SymbolGlyph($r('sys.symbol.wifi_router_fill'))
					.fontSize(this.fs(20))
					.fontColor([this.modeHue()])
				Text(message)
					.fontSize(this.fs(13))
					.lineHeight(19)
					.fontColor(this.textSecondary())
					.layoutWeight(1)
			}
			.width('100%')
			.alignItems(VerticalAlign.Top)

			Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
					Text($r('app.string.models_usage_go_workbench'))
						.fontSize(this.fs(12.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(Color.White)
				}
				.height(36)
				.padding({ left: 14, right: 14 })
				.backgroundColor(this.modeHue())
				.systemMaterial(this.accentButtonMaterial(this.modeHue()))
				.onClick(() => this.onGoWorkbench())

				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
					Text($r('app.string.models_usage_go_connect'))
						.fontSize(this.fs(12.5))
						.fontColor(this.textPrimary())
				}
				.height(36)
				.padding({ left: 14, right: 14 })
				.backgroundColor(this.chipBg())
				.systemMaterial(this.chipButtonMaterial())
				.onClick(() => this.onGoConnect())

				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.TEXTUAL }) {
					Text($r('app.string.models_usage_retry'))
						.fontSize(this.fs(12.5))
						.fontColor(this.textSecondary())
				}
				.height(36)
				.padding({ left: 12, right: 12 })
				.backgroundColor(Color.Transparent)
				.onClick(() => {
					void this.connectAndLoad();
				})
			}
			.width('100%')
		}
		.width('100%')
		.padding(16)
		.borderRadius(22)
		.backgroundColor(this.cardBg())
		.border({ width: 0.5, color: this.hairline() })
		.systemMaterial(this.surfaceMaterial())
	}

	@Builder
	statusBanners() {
		if (this.statusBanner !== '') {
			Text(this.statusBanner)
				.fontSize(this.fs(12.5))
				.fontColor('#10B981')
				.width('100%')
				.padding({ left: 12, right: 12, top: 8, bottom: 8 })
				.borderRadius(12)
				.backgroundColor(this.tintColor('#10B981', this.themeDark ? 0.20 : 0.12))
		}
		if (this.lastError !== '') {
			Text(this.lastError)
				.fontSize(this.fs(12.5))
				.fontColor('#EF4444')
				.width('100%')
				.padding({ left: 12, right: 12, top: 8, bottom: 8 })
				.borderRadius(12)
				.backgroundColor(this.tintColor('#EF4444', this.themeDark ? 0.20 : 0.12))
		}
	}

	@Builder
	permissionsBody() {
		Column({ space: 14 }) {
			this.heroCard(
				$r('app.string.settings_permissions'),
				$r('app.string.cap_hero_permissions_desc'),
				$r('sys.symbol.lock_shield_fill'),
			)
			this.statusBanners()

			if (this.connState !== 'connected') {
				this.disconnectedCard($r('app.string.cap_disconnected_hint'))
			} else {
				Column({ space: 10 }) {
					Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
						ForEach(APPROVAL_MODE_OPTIONS, (opt: CapModeOption) => {
							Button({
								type: ButtonType.Capsule,
								buttonStyle: this.approvalMode === opt.id ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL,
							}) {
								Text(opt.labelRes)
									.fontSize(this.fs(13))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.approvalMode === opt.id ? Color.White : this.textPrimary())
							}
							.height(36)
							.padding({ left: 14, right: 14 })
							.backgroundColor(this.approvalMode === opt.id
								? (opt.warn ? '#DC2626' : this.modeHue())
								: this.chipBg())
							.systemMaterial(this.approvalMode === opt.id
								? this.accentButtonMaterial(opt.warn ? '#DC2626' : this.modeHue())
								: this.chipButtonMaterial())
							.onClick(() => this.selectApprovalMode(opt.id))
						}, (opt: CapModeOption): string => `am_${opt.id}`)
					}
					.width('100%')
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				Column({ space: 10 }) {
					Text($r('app.string.cap_rules_title'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.width('100%')

					Row({ space: 8 }) {
						TextInput({ text: this.newRuleTool, placeholder: $r('app.string.cap_rules_tool_hint') })
							.layoutWeight(1)
							.height(38)
							.fontSize(this.fs(13))
							.onChange((val: string) => {
								this.newRuleTool = val;
							})
						Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
							Text($r('app.string.cap_rules_add')).fontSize(this.fs(12.5)).fontColor(Color.White)
						}
						.height(36)
						.padding({ left: 14, right: 14 })
						.backgroundColor(this.modeHue())
						.systemMaterial(this.accentButtonMaterial(this.modeHue()))
						.enabled(!this.busy && this.newRuleTool.trim() !== '')
						.onClick(() => {
							void this.handleSaveRule();
						})
					}
					.width('100%')

					Row({ space: 8 }) {
						ForEach(POLICY_OPTIONS, (pol: string) => {
							Button({
								type: ButtonType.Capsule,
								buttonStyle: this.newRulePolicy === pol ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL,
							}) {
								Text(this.policyLabel(pol))
									.fontSize(this.fs(12))
									.fontColor(this.newRulePolicy === pol ? Color.White : this.textPrimary())
							}
							.height(30)
							.padding({ left: 12, right: 12 })
							.backgroundColor(this.newRulePolicy === pol ? this.policyColor(pol) : this.chipBg())
							.onClick(() => {
								this.newRulePolicy = pol;
							})
						}, (pol: string): string => `np_${pol}`)
					}
					.width('100%')

					if (this.approvalRules.length === 0) {
						Text($r('app.string.cap_rules_empty'))
							.fontSize(this.fs(12.5))
							.fontColor(this.textSecondary())
							.width('100%')
					} else {
						ForEach(this.approvalRules, (rule: DaemonApprovalRuleItem) => {
							Row({ space: 8 }) {
								Text(rule.tool)
									.fontSize(this.fs(13))
									.fontFamily('monospace')
									.fontColor(this.textPrimary())
									.layoutWeight(1)
								Text(this.policyLabel(rule.policy))
									.fontSize(this.fs(11.5))
									.fontWeight(FontWeight.Medium)
									.fontColor(this.policyColor(rule.policy))
									.padding({ left: 8, right: 8, top: 3, bottom: 3 })
									.borderRadius(999)
									.backgroundColor(this.tintColor(this.policyColor(rule.policy), this.themeDark ? 0.22 : 0.14))
								Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.NORMAL }) {
									SymbolGlyph($r('sys.symbol.trash')).fontSize(this.fs(13)).fontColor(['#EF4444'])
								}
								.width(32)
								.height(32)
								.responseRegion({ x: -6, y: -6, width: 44, height: 44 })
								.backgroundColor(this.chipBg())
								.onClick(() => {
									void this.handleRemoveRule(rule.tool);
								})
							}
							.width('100%')
							.padding({ left: 10, right: 8, top: 6, bottom: 6 })
							.borderRadius(12)
							.backgroundColor(this.subtlePanelBg())
						}, (rule: DaemonApprovalRuleItem): string => `ar_${rule.tool}_${rule.policy}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
		}
		.width('100%')
	}

	@Builder
	presetsBody() {
		Column({ space: 14 }) {
			this.heroCard(
				$r('app.string.settings_presets'),
				$r('app.string.cap_hero_presets_desc'),
				$r('sys.symbol.wand_and_stars'),
			)
			this.statusBanners()

			if (this.connState !== 'connected') {
				this.disconnectedCard($r('app.string.cap_disconnected_hint'))
			} else {
				Column({ space: 10 }) {
					Text($r('app.string.cap_presets_default'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.width('100%')
					if (this.presets.length === 0) {
						Text($r('app.string.cap_presets_empty'))
							.fontSize(this.fs(12.5))
							.fontColor(this.textSecondary())
							.width('100%')
					} else {
						ForEach(this.presets, (preset: DaemonPresetItem) => {
							Row({ space: 10 }) {
								Column({ space: 2 }) {
									Text(preset.label)
										.fontSize(this.fs(13.5))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.textPrimary())
									if (preset.description !== '') {
										Text(preset.description)
											.fontSize(this.fs(11.5))
											.fontColor(this.textSecondary())
											.maxLines(2)
											.textOverflow({ overflow: TextOverflow.Ellipsis })
									}
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)

								if (preset.id === this.defaultPresetId) {
									SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
										.fontSize(this.fs(18))
										.fontColor([this.modeHue()])
								}
							}
							.width('100%')
							.padding(12)
							.borderRadius(14)
							.backgroundColor(preset.id === this.defaultPresetId
								? this.tintColor(this.modeHue(), this.themeDark ? 0.22 : 0.12)
								: this.subtlePanelBg())
							.onClick(() => {
								void this.handleSelectPreset(preset.id);
							})
						}, (preset: DaemonPresetItem): string => `pr_${preset.id}_${preset.id === this.defaultPresetId ? '1' : '0'}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				Column({ space: 10 }) {
					Row() {
						Text($r('app.string.cap_memory_title'))
							.fontSize(this.fs(15))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
							.layoutWeight(1)
						if (this.memoryEntries.length > 0) {
							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.TEXTUAL }) {
								Text($r('app.string.cap_memory_clear')).fontSize(this.fs(12)).fontColor('#EF4444')
							}
							.height(28)
							.padding({ left: 8, right: 8 })
							.responseRegion({ x: -4, y: -8, width: '100%', height: 44 })
							.backgroundColor(Color.Transparent)
							.onClick(() => this.confirmClearMemory())
						}
					}
					.width('100%')

					if (this.memoryEntries.length === 0) {
						Text($r('app.string.cap_memory_empty'))
							.fontSize(this.fs(12.5))
							.fontColor(this.textSecondary())
							.width('100%')
					} else {
						ForEach(this.memoryEntries, (entry: DaemonMemoryEntryItem) => {
							Row({ space: 8 }) {
								Text(entry.text)
									.fontSize(this.fs(12.5))
									.lineHeight(18)
									.fontColor(this.textPrimary())
									.layoutWeight(1)
								Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.NORMAL }) {
									SymbolGlyph(entry.pinned ? $r('sys.symbol.pin_slash') : $r('sys.symbol.pin_fill'))
										.fontSize(this.fs(12))
										.fontColor([entry.pinned ? '#D9A441' : this.textSecondary()])
								}
								.width(30)
								.height(30)
								.responseRegion({ x: -4, y: -7, width: 38, height: 44 })
								.backgroundColor(this.chipBg())
								.onClick(() => {
									void this.handleToggleMemoryPin(entry);
								})
								Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.NORMAL }) {
									SymbolGlyph($r('sys.symbol.trash')).fontSize(this.fs(12)).fontColor(['#EF4444'])
								}
								.width(30)
								.height(30)
								.responseRegion({ x: -4, y: -7, width: 38, height: 44 })
								.backgroundColor(this.chipBg())
								.onClick(() => {
									void this.handleForgetMemory(entry.id);
								})
							}
							.width('100%')
							.padding(10)
							.borderRadius(12)
							.backgroundColor(this.subtlePanelBg())
						}, (entry: DaemonMemoryEntryItem): string => `me_${entry.id}_${entry.pinned ? '1' : '0'}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
		}
		.width('100%')
	}

	@Builder
	extensionsBody() {
		Column({ space: 14 }) {
			this.heroCard(
				$r('app.string.settings_extensions'),
				$r('app.string.cap_hero_extensions_desc'),
				$r('sys.symbol.square_stack_3d_fill'),
			)
			this.statusBanners()

			if (this.connState !== 'connected') {
				this.disconnectedCard($r('app.string.cap_disconnected_hint'))
			} else {
				// Plugins
				Column({ space: 10 }) {
					Text($r('app.string.cap_plugins_title'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.width('100%')
					if (this.plugins.length === 0) {
						Text($r('app.string.cap_plugins_empty')).fontSize(this.fs(12.5)).fontColor(this.textSecondary()).width('100%')
					} else {
						ForEach(this.plugins, (plug: DaemonPluginPackageItem) => {
							Row({ space: 10 }) {
								Column({ space: 2 }) {
									Text(`${plug.name}${plug.version !== '' ? ` · ${plug.version}` : ''}`)
										.fontSize(this.fs(13))
										.fontWeight(FontWeight.Medium)
										.fontColor(this.textPrimary())
										.maxLines(1)
										.textOverflow({ overflow: TextOverflow.Ellipsis })
									if (plug.description !== '') {
										Text(plug.description).fontSize(this.fs(11.5)).fontColor(this.textSecondary()).maxLines(2)
									}
								}
								.alignItems(HorizontalAlign.Start)
								.layoutWeight(1)
								Toggle({ type: ToggleType.Switch, isOn: plug.enabled })
									.selectedColor(this.modeHue())
									.onChange((isOn: boolean) => {
										void this.handleTogglePlugin(plug, isOn);
									})
							}
							.width('100%')
							.padding(10)
							.borderRadius(12)
							.backgroundColor(this.subtlePanelBg())
						}, (plug: DaemonPluginPackageItem): string => `pl_${plug.name}_${plug.enabled ? '1' : '0'}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// Connectors
				Column({ space: 10 }) {
					Text($r('app.string.cap_connectors_title'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.width('100%')
					if (this.connectors.length === 0) {
						Text($r('app.string.cap_connectors_empty')).fontSize(this.fs(12.5)).fontColor(this.textSecondary()).width('100%')
					} else {
						ForEach(this.connectors, (conn: DaemonConnectorItem) => {
							Column({ space: 6 }) {
								Row({ space: 8 }) {
									Column({ space: 2 }) {
										Text(conn.name).fontSize(this.fs(13)).fontWeight(FontWeight.Medium).fontColor(this.textPrimary())
										Text(`${conn.kind} · ${conn.status}`)
											.fontSize(this.fs(11))
											.fontColor(conn.status === 'connected' ? '#10B981' : this.textSecondary())
									}
									.alignItems(HorizontalAlign.Start)
									.layoutWeight(1)
									Button({
										type: ButtonType.Capsule,
										buttonStyle: conn.readOnly ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL,
									}) {
										Text($r('app.string.cap_readonly_badge'))
											.fontSize(this.fs(11))
											.fontColor(conn.readOnly ? Color.White : this.textSecondary())
									}
									.height(26)
									.padding({ left: 9, right: 9 })
									.responseRegion({ x: -2, y: -9, width: '100%', height: 44 })
									.backgroundColor(conn.readOnly ? '#D97706' : this.chipBg())
									.onClick(() => {
										void this.handleToggleConnectorReadOnly(conn, !conn.readOnly);
									})
									Toggle({ type: ToggleType.Switch, isOn: conn.enabled })
										.selectedColor(this.modeHue())
										.onChange((isOn: boolean) => {
											void this.handleToggleConnector(conn, isOn);
										})
								}
								.width('100%')
								if (conn.description !== '') {
									Text(conn.description).fontSize(this.fs(11.5)).fontColor(this.textSecondary()).maxLines(2).width('100%')
								}
							}
							.width('100%')
							.padding(10)
							.borderRadius(12)
							.backgroundColor(this.subtlePanelBg())
						}, (conn: DaemonConnectorItem): string => `cn_${conn.id}_${conn.enabled ? '1' : '0'}_${conn.readOnly ? 'r' : ''}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())

				// MCP servers
				Column({ space: 10 }) {
					Text($r('app.string.cap_mcp_title'))
						.fontSize(this.fs(15))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
						.width('100%')
					if (this.mcpServers.length === 0) {
						Text($r('app.string.cap_mcp_empty')).fontSize(this.fs(12.5)).fontColor(this.textSecondary()).width('100%')
					} else {
						ForEach(this.mcpServers, (srv: DaemonMcpServerItem) => {
							Column({ space: 4 }) {
								Row({ space: 8 }) {
									Column({ space: 2 }) {
										Text(srv.name).fontSize(this.fs(13)).fontWeight(FontWeight.Medium).fontColor(this.textPrimary())
										Text(`${srv.transport} · ${srv.source}`)
											.fontSize(this.fs(11))
											.fontFamily('monospace')
											.fontColor(this.textSecondary())
											.maxLines(1)
									}
									.alignItems(HorizontalAlign.Start)
									.layoutWeight(1)
									Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
										Text($r('app.string.cap_probe_btn')).fontSize(this.fs(11.5)).fontColor(this.textPrimary())
									}
									.height(28)
									.padding({ left: 10, right: 10 })
									.responseRegion({ x: -2, y: -8, width: '100%', height: 44 })
									.backgroundColor(this.chipBg())
									.systemMaterial(this.chipButtonMaterial())
									.onClick(() => {
										void this.handleProbeMcp(srv.name);
									})
									if (srv.source === 'mcp.json') {
										Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.NORMAL }) {
											SymbolGlyph($r('sys.symbol.trash')).fontSize(this.fs(12)).fontColor(['#EF4444'])
										}
										.width(28)
										.height(28)
										.responseRegion({ x: -4, y: -8, width: 36, height: 44 })
										.backgroundColor(this.chipBg())
										.onClick(() => {
											void this.handleRemoveMcp(srv.name);
										})
									}
								}
								.width('100%')
								if (this.mcpProbeResults[srv.name] !== undefined) {
									Text(this.mcpProbeResults[srv.name]!)
										.fontSize(this.fs(11))
										.fontFamily('monospace')
										.fontColor(this.mcpProbeResults[srv.name]!.startsWith('OK') ? '#10B981' : '#EF4444')
										.width('100%')
								}
							}
							.width('100%')
							.padding(10)
							.borderRadius(12)
							.backgroundColor(this.subtlePanelBg())
						}, (srv: DaemonMcpServerItem): string => `mc_${srv.name}_${this.mcpProbeResults[srv.name] ?? ''}`)
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
		}
		.width('100%')
	}

	@Builder
	syncBody() {
		Column({ space: 14 }) {
			this.heroCard(
				$r('app.string.settings_sync'),
				$r('app.string.cap_hero_sync_desc'),
				$r('sys.symbol.arrow_clockwise'),
			)
			this.statusBanners()

			if (this.connState !== 'connected') {
				this.disconnectedCard($r('app.string.cap_sync_offline_hint'))
			} else {
				Column({ space: 10 }) {
					Row({ space: 8 }) {
						ForEach(['github', 'webdav', 'gdrive'], (backend: string) => {
							Button({
								type: ButtonType.Capsule,
								buttonStyle: this.syncBackend === backend ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL,
							}) {
								Text(backend === 'github' ? 'GitHub' : (backend === 'webdav' ? 'WebDAV' : 'Drive'))
									.fontSize(this.fs(12.5))
									.fontColor(this.syncBackend === backend ? Color.White : this.textPrimary())
							}
							.height(34)
							.layoutWeight(1)
							.backgroundColor(this.syncBackend === backend ? this.modeHue() : this.chipBg())
							.systemMaterial(this.syncBackend === backend
								? this.accentButtonMaterial(this.modeHue())
								: this.chipButtonMaterial())
							.onClick(() => {
								this.syncBackend = backend;
								this.syncPlan = null;
							})
						}, (backend: string): string => `sb_${backend}`)
					}
					.width('100%')

					if (this.syncBackend === 'gdrive') {
						Text(this.isZhLocale()
							? 'Google Drive appDataFolder 适配器已预留，当前请使用 GitHub 私有仓库或 WebDAV。'
							: 'Google Drive appDataFolder adapter is reserved. Use GitHub private repo or WebDAV.')
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
							.width('100%')
					}

					TextInput({
						text: this.syncTarget,
						placeholder: this.syncBackend === 'github' ? 'owner/private-repo' : 'https://dav.example.com/musepi',
					})
						.height(40)
						.fontSize(this.fs(13))
						.onChange((val: string) => {
							this.syncTarget = val;
						})

					if (this.syncBackend === 'github') {
						Row({ space: 8 }) {
							TextInput({ text: this.syncBranch, placeholder: 'branch (main)' })
								.layoutWeight(1)
								.height(38)
								.fontSize(this.fs(12.5))
								.onChange((val: string) => {
									this.syncBranch = val;
								})
							TextInput({ text: this.syncPrefix, placeholder: 'prefix' })
								.layoutWeight(1)
								.height(38)
								.fontSize(this.fs(12.5))
								.onChange((val: string) => {
									this.syncPrefix = val;
								})
						}
						.width('100%')
					} else if (this.syncBackend === 'webdav') {
						TextInput({ text: this.syncUsername, placeholder: this.isZhLocale() ? '用户名' : 'Username' })
							.height(38)
							.fontSize(this.fs(12.5))
							.onChange((val: string) => {
								this.syncUsername = val;
							})
					}

					TextInput({
						text: this.syncToken,
						placeholder: this.syncStatus !== null && this.syncStatus.hasToken
							? (this.isZhLocale() ? '访问令牌已密封（留空保持）' : 'Token saved (leave blank to keep)')
							: (this.isZhLocale() ? 'GitHub PAT / WebDAV 密码' : 'Access Token / Password'),
					})
						.type(InputType.Password)
						.height(40)
						.fontSize(this.fs(13))
						.onChange((val: string) => {
							this.syncToken = val;
						})

					TextInput({
						text: this.syncPassphrase,
						placeholder: this.syncStatus !== null && this.syncStatus.hasPassphrase
							? (this.isZhLocale() ? '同步口令已密封（留空保持）' : 'Passphrase saved (leave blank to keep)')
							: (this.isZhLocale() ? '独立同步口令（AES-256-GCM 端到端加密）' : 'Sync Passphrase (AES-256-GCM)'),
					})
						.type(InputType.Password)
						.height(40)
						.fontSize(this.fs(13))
						.onChange((val: string) => {
							this.syncPassphrase = val;
						})

					Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(12), cross: LengthMetrics.vp(6) } }) {
						Row({ space: 6 }) {
							Toggle({ type: ToggleType.Checkbox, isOn: this.syncIncludeProviders })
								.onChange((v: boolean) => { this.syncIncludeProviders = v; })
							Text(this.isZhLocale() ? '供应商' : 'Providers').fontSize(this.fs(12)).fontColor(this.textPrimary())
						}
						Row({ space: 6 }) {
							Toggle({ type: ToggleType.Checkbox, isOn: this.syncIncludeApiKeys })
								.onChange((v: boolean) => { this.syncIncludeApiKeys = v; })
							Text('API Key').fontSize(this.fs(12)).fontColor(this.textPrimary())
						}
						Row({ space: 6 }) {
							Toggle({ type: ToggleType.Checkbox, isOn: this.syncIncludeOAuth })
								.onChange((v: boolean) => { this.syncIncludeOAuth = v; })
							Text('OAuth').fontSize(this.fs(12)).fontColor(this.textPrimary())
						}
						Row({ space: 6 }) {
							Toggle({ type: ToggleType.Checkbox, isOn: this.syncIncludeSettings })
								.onChange((v: boolean) => { this.syncIncludeSettings = v; })
							Text(this.isZhLocale() ? '默认模型与设置' : 'Settings').fontSize(this.fs(12)).fontColor(this.textPrimary())
						}
					}
					.width('100%')

					Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
						Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
							Text(this.isZhLocale() ? '保存配置' : 'Save').fontSize(this.fs(12.5)).fontColor(Color.White)
						}
						.height(36)
						.padding({ left: 16, right: 16 })
						.backgroundColor(this.modeHue())
						.systemMaterial(this.accentButtonMaterial(this.modeHue()))
						.enabled(!this.busy && this.syncTarget.trim() !== '')
						.onClick(() => { void this.handleSyncSave(); })

						Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
							Text(this.isZhLocale() ? '测试远端' : 'Test').fontSize(this.fs(12.5)).fontColor(this.textPrimary())
						}
						.height(36)
						.padding({ left: 14, right: 14 })
						.backgroundColor(this.chipBg())
						.systemMaterial(this.chipButtonMaterial())
						.enabled(!this.busy && this.syncTarget.trim() !== '')
						.onClick(() => { void this.handleSyncTest(); })

						Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
							Text(this.isZhLocale() ? '预览同步' : 'Preview').fontSize(this.fs(12.5)).fontColor(this.textPrimary())
						}
						.height(36)
						.padding({ left: 14, right: 14 })
						.backgroundColor(this.chipBg())
						.systemMaterial(this.chipButtonMaterial())
						.enabled(!this.busy && this.syncStatus !== null && this.syncStatus.configured)
						.onClick(() => { void this.handleSyncPreview(); })

						if (this.syncStatus !== null && this.syncStatus.hasUndo) {
							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
								Text(this.syncNeedsForceUndo
									? (this.isZhLocale() ? '强制撤销' : 'Force Undo')
									: (this.isZhLocale() ? '撤销' : 'Undo'))
									.fontSize(this.fs(12.5))
									.fontColor(this.textPrimary())
							}
							.height(36)
							.padding({ left: 14, right: 14 })
							.backgroundColor(this.chipBg())
							.systemMaterial(this.chipButtonMaterial())
							.onClick(() => { void this.handleSyncUndo(this.syncNeedsForceUndo); })
						}
						if (this.syncStatus !== null && this.syncStatus.configured) {
							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.TEXTUAL }) {
								Text(this.isZhLocale() ? '断开' : 'Disconnect').fontSize(this.fs(12)).fontColor(this.textSecondary())
							}
							.height(34)
							.padding({ left: 10, right: 10 })
							.backgroundColor(Color.Transparent)
							.onClick(() => { void this.handleSyncDisconnect(); })
						}
						if (this.syncStatus !== null && (this.syncStatus.hasToken || this.syncStatus.hasPassphrase)) {
							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.TEXTUAL }) {
								Text(this.isZhLocale() ? '清除凭据' : 'Clear secrets').fontSize(this.fs(12)).fontColor('#EF4444')
							}
							.height(34)
							.padding({ left: 10, right: 10 })
							.backgroundColor(Color.Transparent)
							.onClick(() => { void this.handleSyncClearSecrets(); })
						}
					}
					.width('100%')

					if (this.syncPlan !== null) {
						Column({ space: 6 }) {
							ForEach(this.syncPlan.parts, (part: DaemonSyncPartPlan) => {
								Text(`${part.part}: ${part.action} (+${part.added} / ~${part.updated} / -${part.removed})`)
									.fontSize(this.fs(11.5))
									.fontFamily('monospace')
									.fontColor(this.textPrimary())
									.width('100%')
							}, (part: DaemonSyncPartPlan): string => `sp_${part.part}`)

							Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
								Text(this.isZhLocale() ? '应用同步' : 'Apply Sync').fontSize(this.fs(12.5)).fontColor(Color.White)
							}
							.height(36)
							.padding({ left: 16, right: 16 })
							.backgroundColor('#10B981')
							.systemMaterial(this.accentButtonMaterial('#10B981'))
							.enabled(!this.busy)
							.onClick(() => { void this.handleSyncApply(); })
						}
						.width('100%')
						.padding(12)
						.borderRadius(14)
						.backgroundColor(this.subtlePanelBg())
					}
				}
				.width('100%')
				.padding(16)
				.borderRadius(22)
				.backgroundColor(this.cardBg())
				.border({ width: 0.5, color: this.hairline() })
				.systemMaterial(this.surfaceMaterial())
			}
		}
		.width('100%')
	}

	build() {
		Scroll(this.bodyScroller) {
			Stack({ alignContent: Alignment.Top }) {
				if (this.mode === 'permissions') {
					Column() {
						this.permissionsBody()
					}
					.width('100%')
					.key('mc_mode_permissions')
					.transition(this.modePaneTransition())
				} else if (this.mode === 'presets') {
					Column() {
						this.presetsBody()
					}
					.width('100%')
					.key('mc_mode_presets')
					.transition(this.modePaneTransition())
				} else if (this.mode === 'extensions') {
					Column() {
						this.extensionsBody()
					}
					.width('100%')
					.key('mc_mode_extensions')
					.transition(this.modePaneTransition())
				} else {
					Column() {
						this.syncBody()
					}
					.width('100%')
					.key('mc_mode_sync')
					.transition(this.modePaneTransition())
				}
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 680 : 1200 })
			.padding({ left: 16, right: 16, top: this.topReserve, bottom: this.bottomReserve })
		}
		.height('100%')
		.scrollBar(BarState.Off)
		.edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
		.align(Alignment.TopStart)
	}
}
