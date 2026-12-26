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
 * Bilingual UI copy contract for the built-in TinyEMU RISC-V 64 Linux VM card
 * on the HarmonyOS Code Workbench settings page (`zh-CN` / `en-US` 1:1 parity).
 */
export interface BuiltinVmUiStrings {
	overlinePc: string;
	overlineMobile: string;
	title: string;
	badgeReady: string;
	badgeUnavailable: string;
	badgeWx: string;
	badgePrimary: string;
	badgeSecondary: string;
	desc: string;
	factSandboxPath: string;
	factImageSize: string;
	factSha256: string;
	factLoopback: string;
	shaVerified: string;
	shaPending: string;
	loopbackOnline: string;
	loopbackWaiting: string;
	loopbackOffline: string;
	imageInstalled: string;
	imageMissing: string;
	btnDownload: string;
	btnRedownload: string;
	btnCancel: string;
	btnStart: string;
	btnStop: string;
	btnStarting: string;
	btnStopping: string;
	btnSelfCheck: string;
	btnChecking: string;
	btnUninstall: string;
	stageDownloading: string;
	stageVerifying: string;
	stageExtracting: string;
	stageReady: string;
	stageCancelled: string;
	stageBooting: string;
	stageBooted: string;
	toastReady: string;
	toastStarted: string;
	toastStopped: string;
	toastRemoved: string;
	toastCheckOk: string;
	toastCheckFail: string;
	uninstallTitle: string;
	uninstallMsg: string;
	logsTitle: string;
	logsEmpty: string;
	logsLinesSuffix: string;
	engineOfflineHint: string;
	selfCheckLabel: string;
	statusRunning: string;
	statusBooting: string;
	statusInstalled: string;
	statusNotInstalled: string;
	pcEngineNote: string;
}

export const BUILTIN_VM_STRINGS_ZH: BuiltinVmUiStrings = {
	overlinePc: '版型 2 · 内置 Linux 虚拟机 (W^X 沙箱)',
	overlineMobile: '版型 1 · 鸿蒙手机 / 平板首选',
	title: '内置 Linux VM · TinyEMU RISC-V 64',
	badgeReady: '内置 Linux VM 引擎已就绪 · TinyEMU RISC-V 64',
	badgeUnavailable: '原生 VM 引擎未加载',
	badgeWx: 'W^X 沙箱 · 纯用户态解释执行',
	badgePrimary: '手机 / 平板默认推荐',
	badgeSecondary: '电脑模式备选 · 无需外部容器',
	desc: '内嵌 MIT 协议 TinyEMU RISC-V 64 虚拟机与 SLiRP 用户态网络，零 Root、零特权指令，按需下载 Bellard 官方镜像 (~7.6 MB) 并在应用沙箱内一键启动 Linux。',
	factSandboxPath: '沙箱路径',
	factImageSize: '镜像体积',
	factSha256: 'SHA-256 校验',
	factLoopback: '回环端口',
	shaVerified: 'SHA-256 已验证',
	shaPending: '未验证',
	loopbackOnline: '127.0.0.1:3113 在线',
	loopbackWaiting: '转发就绪 · 启动中',
	loopbackOffline: '未监听',
	imageInstalled: '镜像已就绪',
	imageMissing: '未下载镜像',
	btnDownload: '下载并准备 Linux 镜像 (~7.6 MB)',
	btnRedownload: '重新下载镜像',
	btnCancel: '取消下载',
	btnStart: '一键启动虚拟机',
	btnStop: '停止虚拟机',
	btnStarting: '正在启动…',
	btnStopping: '正在停止…',
	btnSelfCheck: '环境自检 (uname -a && id)',
	btnChecking: '自检中…',
	btnUninstall: '卸载镜像',
	stageDownloading: '正在流式下载 Linux 镜像…',
	stageVerifying: '正在校验 SHA-256…',
	stageExtracting: '正在解压 bbl64 / kernel / rootfs…',
	stageReady: 'Linux 镜像已准备就绪',
	stageCancelled: '已取消下载',
	stageBooting: '正在引导 RISC-V 64 内核…',
	stageBooted: 'Linux 控制台已就绪',
	toastReady: '内置 Linux 镜像下载并解压完成',
	toastStarted: '内置 Linux VM 已启动',
	toastStopped: '内置 Linux VM 已安全停止',
	toastRemoved: '已停止 VM 并卸载镜像',
	toastCheckOk: '环境自检通过',
	toastCheckFail: '环境自检失败，请确认虚拟机已完成引导',
	uninstallTitle: '卸载内置 Linux 镜像',
	uninstallMsg: '若虚拟机正在运行将先安全停止，随后删除 filesDir/linux-runtime/vm 下的镜像文件，可随时重新下载。',
	logsTitle: '实时控制台日志',
	logsEmpty: '启动虚拟机后将在此实时显示 Linux 控制台输出',
	logsLinesSuffix: '行',
	engineOfflineHint: '当前构建未包含 libmusepi_linux_vm.so，请在真机 / 完整 HAP 构建中使用内置 Linux VM。',
	selfCheckLabel: '最近自检输出',
	statusRunning: '运行中',
	statusBooting: '引导中',
	statusInstalled: '已就绪 · 未启动',
	statusNotInstalled: '未安装镜像',
	pcEngineNote: '电脑模式优先使用上方官方融合开发引擎 (openEuler / HVM)；亦可随时启用本内置 TinyEMU 沙箱 VM。',
};

export const BUILTIN_VM_STRINGS_EN: BuiltinVmUiStrings = {
	overlinePc: 'Edition 2 · Built-in Linux VM (W^X Sandbox)',
	overlineMobile: 'Edition 1 · Phone / Tablet Primary',
	title: 'Built-in Linux VM · TinyEMU RISC-V 64',
	badgeReady: 'Built-in Linux VM Engine Ready · TinyEMU RISC-V 64',
	badgeUnavailable: 'Native VM Engine Unavailable',
	badgeWx: 'W^X Sandbox · Pure Userspace',
	badgePrimary: 'Recommended for Phone / Tablet',
	badgeSecondary: 'PC Mode Fallback · No External Container',
	desc: 'Bundles the MIT TinyEMU RISC-V 64 VM and SLiRP user-mode networking with zero root or privileged instructions. Download the Bellard image (~7.6 MB) into the app sandbox and boot Linux in one tap.',
	factSandboxPath: 'Sandbox Path',
	factImageSize: 'Image Size',
	factSha256: 'SHA-256 Check',
	factLoopback: 'Loopback Port',
	shaVerified: 'SHA-256 Verified',
	shaPending: 'Unverified',
	loopbackOnline: '127.0.0.1:3113 Online',
	loopbackWaiting: 'Forward Ready · Booting',
	loopbackOffline: 'Offline',
	imageInstalled: 'Image Ready',
	imageMissing: 'Not Downloaded',
	btnDownload: 'Download & Prepare Linux Image (~7.6 MB)',
	btnRedownload: 'Re-download Image',
	btnCancel: 'Cancel Download',
	btnStart: 'Start VM',
	btnStop: 'Stop VM',
	btnStarting: 'Starting…',
	btnStopping: 'Stopping…',
	btnSelfCheck: 'Self-Check (uname -a && id)',
	btnChecking: 'Checking…',
	btnUninstall: 'Uninstall Image',
	stageDownloading: 'Streaming Linux image…',
	stageVerifying: 'Verifying SHA-256…',
	stageExtracting: 'Extracting bbl64 / kernel / rootfs…',
	stageReady: 'Linux image is ready',
	stageCancelled: 'Download cancelled',
	stageBooting: 'Booting RISC-V 64 kernel…',
	stageBooted: 'Linux console ready',
	toastReady: 'Built-in Linux image verified and extracted',
	toastStarted: 'Built-in Linux VM started',
	toastStopped: 'Built-in Linux VM stopped safely',
	toastRemoved: 'VM stopped and image removed',
	toastCheckOk: 'Self-check passed',
	toastCheckFail: 'Self-check failed — wait until the VM finishes booting',
	uninstallTitle: 'Uninstall Built-in Linux Image',
	uninstallMsg: 'Any running VM will be stopped safely before deleting filesDir/linux-runtime/vm. You can re-download anytime.',
	logsTitle: 'Live Console Output',
	logsEmpty: 'Start the VM to stream live Linux console logs here',
	logsLinesSuffix: 'lines',
	engineOfflineHint: 'libmusepi_linux_vm.so is not present in this build. Use a full HarmonyOS HAP build to run the built-in VM.',
	selfCheckLabel: 'Last Self-Check Output',
	statusRunning: 'Running',
	statusBooting: 'Booting',
	statusInstalled: 'Ready · Stopped',
	statusNotInstalled: 'Image Missing',
	pcEngineNote: 'PC mode prioritizes the official Huawei Fusion Dev Engine (openEuler / HVM) above; this sandboxed TinyEMU VM stays available anytime.',
};

/** Resolve localized UI copy for the built-in TinyEMU RISC-V 64 VM card. */
export function getBuiltinVmStrings(localeCode: string): BuiltinVmUiStrings {
	const trimmed = typeof localeCode === 'string' ? localeCode.trim().toLowerCase() : '';
	if (trimmed.startsWith('en')) {
		return BUILTIN_VM_STRINGS_EN;
	}
	return BUILTIN_VM_STRINGS_ZH;
}
