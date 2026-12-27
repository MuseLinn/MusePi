import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseLocale';
const DOMAIN: number = 0x0000;

/**
 * Normalize MusePi's locale preference (`zh-CN` | `en-US`) to the BCP-47 tag
 * expected by HarmonyOS `ApplicationContext.setLanguage` and
 * `i18n.System.setAppPreferredLanguage`.
 */
export function normalizeHarmonyLanguage(code: string): string {
	const trimmed = typeof code === 'string' ? code.trim() : '';
	if (trimmed.toLowerCase().startsWith('en')) {
		return 'en-US';
	}
	return 'zh-Hans';
}

/**
 * Apply an app-scoped language immediately without restarting the ability.
 *
 * Calls `ApplicationContext.setLanguage` (triggers live `$r('app.string.*')`
 * resource re-resolution across all mounted ArkUI components) and mirrors to
 * `i18n.System.setAppPreferredLanguage` so i18n formatters and cold starts
 * agree.
 */
export function applyAppLanguage(ctx: common.Context | undefined, localeCode: string): boolean {
	if (ctx === undefined) {
		return false;
	}
	const lang = normalizeHarmonyLanguage(localeCode);
	let applied = false;
	try {
		ctx.getApplicationContext().setLanguage(lang);
		applied = true;
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'setLanguage(%{public}s) failed: %{public}s', lang, JSON.stringify(e));
	}
	try {
		i18n.System.setAppPreferredLanguage(lang);
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'setAppPreferredLanguage(%{public}s) failed: %{public}s', lang, JSON.stringify(e));
	}
	return applied;
}

/**
 * Restore any user-selected language on cold start once the window content has
 * loaded (`ApplicationContext.setLanguage` requires `loadContent` first).
 */
export function restorePersistedAppLanguage(ctx: common.Context): void {
	PrefsStore.init(ctx);
	const saved = PrefsStore.get('locale', '');
	if (saved === '') {
		return;
	}
	applyAppLanguage(ctx, saved);
}

/**
 * Bilingual UI copy contract for the built-in ARM64 UML 6.18 Linux runtime card
 * on the HarmonyOS Code Workbench settings page (`zh-CN` / `en-US` 1:1 parity).
 */
export interface BuiltinVmUiStrings {
	overlinePc: string;
	overlineMobile: string;
	title: string;
	badgeReady: string;
	badgeUnavailable: string;
	badgeEngine: string;
	badgePrimary: string;
	badgeSecondary: string;
	desc: string;
	factSandboxPath: string;
	factDistro: string;
	factSha256: string;
	factLoopback: string;
	shaVerified: string;
	loopbackOnline: string;
	loopbackAwaitingService: string;
	loopbackBooting: string;
	loopbackOffline: string;
	btnStart: string;
	btnStop: string;
	btnStarting: string;
	btnStopping: string;
	btnInstallNode: string;
	btnInstallingNode: string;
	daemonUrlPlaceholder: string;
	btnSelfCheck: string;
	btnChecking: string;
	btnResetDisk: string;
	toastStarted: string;
	toastStopped: string;
	toastReset: string;
	toastNodeOk: string;
	toastNodeFail: string;
	toastCheckOk: string;
	toastCheckFail: string;
	toastHishellFail: string;
	resetTitle: string;
	resetMsg: string;
	logsTitle: string;
	logsEmpty: string;
	logsLinesSuffix: string;
	engineOfflineHint: string;
	selfCheckLabel: string;
	statusRunning: string;
	statusBootedIdle: string;
	statusBooting: string;
	statusReady: string;
	statusUninitialized: string;
	pcEngineNote: string;
	btnOpenHishell: string;
	gplTitle: string;
	gplSub: string;
	gplBadge: string;
	gplBody: string;
}

export const BUILTIN_VM_STRINGS_ZH: BuiltinVmUiStrings = {
	overlinePc: '模式 2 · 内置 ARM64 Linux 沙箱',
	overlineMobile: '模式 1 · 鸿蒙手机 / 平板首选',
	title: '内置 ARM64 Linux · Linux 6.18 UML',
	badgeReady: '内置引擎已就绪 · ARM64 JIT',
	badgeUnavailable: '原生引擎未加载',
	badgeEngine: 'Alpine 3.24.4 ARM64 · GPL-2.0',
	badgePrimary: '手机 / 平板推荐 · 零外部软件',
	badgeSecondary: '电脑模式备选 · 随包内置',
	desc: '随包内置 User-Mode Linux 6.18（ARM64 A64 JIT + Gadget 自动回退）与 Alpine 3.24.4 ARM64 稀疏磁盘（128 GiB 逻辑容量），无需安装外部容器软件，一键启停并支持安装 Node.js 与 Git。',
	factSandboxPath: '磁盘路径',
	factDistro: '系统与内核',
	factSha256: '内置种子校验',
	factLoopback: '回环端口',
	shaVerified: '已验证',
	loopbackOnline: '127.0.0.1:3113 · OK',
	loopbackAwaitingService: '已启动 · 待启动服务',
	loopbackBooting: '引导中',
	loopbackOffline: '未启动',
	btnStart: '一键启动',
	btnStop: '一键停止',
	btnStarting: '正在启动…',
	btnStopping: '正在停止…',
	btnInstallNode: '安装并启动 MusePi 服务',
	btnInstallingNode: '正在部署 MusePi 服务…',
	daemonUrlPlaceholder: '可选：自定义 Daemon 下载地址 / 镜像（留空默认 GitHub 最新版）',
	btnSelfCheck: '环境自检 (uname -a && id && node -v)',
	btnChecking: '自检中…',
	btnResetDisk: '重置磁盘',
	toastStarted: '内置 ARM64 Linux 已启动',
	toastStopped: '内置 ARM64 Linux 已安全停止',
	toastReset: '磁盘已重置，下次启动将自动重建',
	toastNodeOk: 'MusePi 守护进程已就绪 (127.0.0.1)',
	toastNodeFail: 'MusePi 守护进程启动失败，请查看控制台日志',
	toastCheckOk: '环境自检通过',
	toastCheckFail: '环境自检失败，请确认已完成引导',
	toastHishellFail: '无法打开 HiShell 终端，请确认系统已安装融合开发引擎',
	resetTitle: '重置内置 Linux 磁盘',
	resetMsg: '将先安全停止运行中的 Linux，并删除 filesDir/linux-runtime/uml/rootfs.img。下次点击「一键启动」将从随包内置的 Alpine 3.24.4 种子重新生成 128 GiB 稀疏磁盘。',
	logsTitle: '实时控制台日志',
	logsEmpty: '点击「一键启动」后在此实时显示 Linux 6.18 ARM64 控制台输出',
	logsLinesSuffix: '行',
	engineOfflineHint: '当前构建未包含 libmusepi_linux_vm.so，请在真机 arm64-v8a HAP 构建中使用内置 ARM64 Linux。',
	selfCheckLabel: '最近执行输出',
	statusRunning: '运行中',
	statusBootedIdle: '已就绪 · 待启动服务',
	statusBooting: '引导中',
	statusReady: '已就绪 · 未启动',
	statusUninitialized: '未初始化',
	pcEngineNote: '电脑模式推荐优先使用上方官方融合开发引擎 (openEuler / HVM)；本内置 ARM64 Linux 6.18 同样随包就绪，可随时一键启停。',
	btnOpenHishell: '打开 openEuler 终端 (HiShell)',
	gplTitle: '开源组件与 GPL-2.0 许可说明',
	gplSub: '内置 ARM64 UML 6.18 运行时组件来源',
	gplBadge: 'GPL-2.0 / MIT',
	gplBody: 'MusePi 宿主启动器采用 MIT 协议并通过 runtime dlopen()（ABI v19）加载独立二进制运行库。随包内置的 Linux 运行时组件遵守各自开源协议：Linux 6.18.67（GPL-2.0）、uml-ohos（GPL-2.0，https://atomgit.com/realhackeris/uml-ohos）、Kernarium 1.3（GPL-2.0，https://github.com/imxieyi/Kernarium）、HiSH ABI/磁盘辅助协议（MIT，https://github.com/harmoninux/HiSH）。完整说明见安装包内 THIRD-PARTY-NOTICES.txt。',
};

export const BUILTIN_VM_STRINGS_EN: BuiltinVmUiStrings = {
	overlinePc: 'Mode 2 · Built-in ARM64 Linux Sandbox',
	overlineMobile: 'Mode 1 · Phone / Tablet Primary',
	title: 'Built-in ARM64 Linux · Linux 6.18 UML',
	badgeReady: 'Built-in Engine Ready · ARM64 JIT',
	badgeUnavailable: 'Native Engine Unavailable',
	badgeEngine: 'Alpine 3.24.4 ARM64 · GPL-2.0',
	badgePrimary: 'Recommended · Zero External Apps',
	badgeSecondary: 'PC Mode Option · Bundled',
	desc: 'Bundles User-Mode Linux 6.18 (ARM64 A64 JIT with automatic Gadget fallback) and an Alpine 3.24.4 ARM64 sparse extent disk (128 GiB logical). Zero external container apps required — start/stop in one tap and install Node.js & Git inside.',
	factSandboxPath: 'Disk Path',
	factDistro: 'OS & Kernel',
	factSha256: 'Bundled Seed',
	factLoopback: 'Loopback Port',
	shaVerified: 'Verified',
	loopbackOnline: '127.0.0.1:3113 · OK',
	loopbackAwaitingService: 'Booted · Start Service',
	loopbackBooting: 'Booting',
	loopbackOffline: 'Stopped',
	btnStart: 'Start Linux',
	btnStop: 'Stop Linux',
	btnStarting: 'Starting…',
	btnStopping: 'Stopping…',
	btnInstallNode: 'Install & Start MusePi Daemon',
	btnInstallingNode: 'Installing MusePi Daemon…',
	daemonUrlPlaceholder: 'Optional: custom daemon download URL / mirror (blank = GitHub latest)',
	btnSelfCheck: 'Self-Check (uname -a && id && node -v)',
	btnChecking: 'Checking…',
	btnResetDisk: 'Reset Disk',
	toastStarted: 'Built-in ARM64 Linux started',
	toastStopped: 'Built-in ARM64 Linux stopped safely',
	toastReset: 'Disk reset — will re-materialize on next start',
	toastNodeOk: 'MusePi daemon is ready on 127.0.0.1',
	toastNodeFail: 'MusePi daemon setup failed — check console output',
	toastCheckOk: 'Self-check passed',
	toastCheckFail: 'Self-check failed — wait until Linux finishes booting',
	toastHishellFail: 'Could not launch HiShell — ensure Fusion Dev Engine is installed',
	resetTitle: 'Reset Built-in Linux Disk',
	resetMsg: 'Stops the running Linux guest safely and deletes filesDir/linux-runtime/uml/rootfs.img. The next start re-materializes a fresh 128 GiB sparse disk from the bundled Alpine 3.24.4 seed.',
	logsTitle: 'Live Console Output',
	logsEmpty: 'Tap Start Linux to stream live Linux 6.18 ARM64 console output here',
	logsLinesSuffix: 'lines',
	engineOfflineHint: 'libmusepi_linux_vm.so is not present in this build. Use a full arm64-v8a HarmonyOS HAP build.',
	selfCheckLabel: 'Last Command Output',
	statusRunning: 'Running',
	statusBootedIdle: 'Booted · Start Service',
	statusBooting: 'Booting',
	statusReady: 'Ready · Stopped',
	statusUninitialized: 'Not Initialized',
	pcEngineNote: 'PC mode recommends the official Huawei Fusion Dev Engine (openEuler / HVM) above; this bundled ARM64 Linux 6.18 runtime stays ready in one tap.',
	btnOpenHishell: 'Open openEuler Terminal (HiShell)',
	gplTitle: 'Open-Source & GPL-2.0 Notice',
	gplSub: 'Bundled ARM64 UML 6.18 runtime sources',
	gplBadge: 'GPL-2.0 / MIT',
	gplBody: 'The MusePi host launcher is MIT-licensed and dynamically loads the worker via dlopen() (ABI v19). Bundled Linux runtime binaries remain under their respective licenses: Linux 6.18.67 (GPL-2.0), uml-ohos (GPL-2.0, https://atomgit.com/realhackeris/uml-ohos), Kernarium 1.3 (GPL-2.0, https://github.com/imxieyi/Kernarium), and HiSH ABI/disk helpers (MIT, https://github.com/harmoninux/HiSH). Full notices ship in THIRD-PARTY-NOTICES.txt.',
};

/** Resolve localized UI copy for the built-in ARM64 UML 6.18 Linux card. */
export function getBuiltinVmStrings(localeCode: string): BuiltinVmUiStrings {
	const trimmed = typeof localeCode === 'string' ? localeCode.trim().toLowerCase() : '';
	if (trimmed.startsWith('en')) {
		return BUILTIN_VM_STRINGS_EN;
	}
	return BUILTIN_VM_STRINGS_ZH;
}
