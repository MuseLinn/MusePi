/**
 * Update UX domain — 应用内更新的 L-dialog 层与 toast 新相位文案
 * （B 面）。
 * 复用 settings 域既有的 "restart now" / "go to download" / "retry" /
 * "download update" 等键，此处只收新增文案。
 */
export const update = {
	// 待重启确认卡（downloaded ≥10min 且 toast 不可见）。
	"update.updateReadyTitle": "更新已就绪",
	"update.updateReadyBody": "新版本 {version} 已下载完成，重启应用即可完成安装。",
	// 失败决策卡标题（download/install 连续失败 ≥2 次）。
	"update.updateFailedTitleDownload": "更新下载失败",
	"update.updateFailedTitleInstall": "更新安装失败",
	// 失败分类语义文案（kind → 文案，主进程只发稳定枚举）。
	"update.updateErrorCheck": "检查更新失败。",
	"update.updateErrorCheckNetwork": "检查更新失败：网络不可用或无法连接更新服务器。",
	"update.updateErrorDownload": "下载更新失败。",
	"update.updateErrorDownloadNetwork": "下载更新失败：网络中断或不稳定，可稍后重试。",
	"update.updateErrorInstall": "安装更新失败。",
	"update.updateErrorInstallNetwork": "安装更新失败：无法连接更新服务器。",
	// 错误详情折叠（原始 message + 技术栈）。
	"update.technicalDetails": "技术详情",
	// 失败决策卡次按钮（Escape）。
	"update.updateLater": "暂不",
	// quitAndInstall 宽限期内 toast/弹窗的不可点文案（§3.3-3）。
	"update.installingUpdate": "正在安装更新，安装完成后将自动重启",
	// 下载完成后的空闲交接：主进程只发计数与稳定原因 id，
	// 文案归此处。计数是"还要等几个请求"，不是会话总数。
	"update.restartWaitingWithCount": "{count} 个请求进行中，结束后自动重启完成更新",
	"update.restartWaiting": "有任务正在进行，结束后自动重启完成更新",
	"update.restartWaitingUnavailable": "暂时无法确认运行状态，恢复后自动重启",
	"update.restartImminent": "请求已结束，正在重启完成更新…",
	"update.restartBlockedScheduled": "{count} 个例行任务待触发，已暂停自动重启",
	"update.restartBlockedBusy": "有会话刚刚开始运行，已暂停自动重启",
	"update.restartBlockedUnavailable": "无法确认运行状态，已暂停自动重启",
	"update.restartBlockedFailed": "上次重启未完成，可稍后重试",
	"update.restartAttemptsExhausted": "自动更新多次未完成，请点「立即重启」手动更新",
	// 下载末段相位文案（§3.3-1 阶梯语义）。
	"update.preparingUpdate": "正在准备更新…",
	"update.verifyingUpdate": "正在校验安装包…",
	// 手动强制确认卡（在途工作时立即重启）：文案写明代价。
	"update.forceTitle": "停掉当前工作并更新？",
	"update.forceBody": "当前还有 {count} 个请求正在进行。立即更新会停掉它们，未落盘的内容可能丢失。",
	"update.forceConfirm": "停掉任务并更新",
	// Rail 账户菜单更新行 + 手动打开的更新卡（musepi-open-update）。
	"update.updateAvailableTo": "更新到 {version}",
	"update.restartToVersion": "重启并更新到 {version}",
	"update.downloadingPercent": "正在下载更新… {percent}%",
	"update.manualTitle": "软件更新",
	"update.upToDate": "已是最新版本",
	"update.checkingNow": "正在检查更新…",
	"update.updateAvailableBody": "新版本 {version} 已准备好下载。",
	"update.cliAvailableTitle": "更新 {name}",
	"update.cliAvailableBody": "更新以获得最新模型与修复。",
	"update.cliMultiTitle": "{count} 个 CLI 有可用更新",
	"update.cliMultiBody": "本地编程代理 CLI 有新版本可更新。",
	"update.cliActionUpdate": "更新",
	"update.cliActionUpdateAll": "全部更新",
	"update.cliActionUpdating": "正在将 {name} 更新至 {version}…",
	"update.cliActionWaiting": "等待 {reason} 结束后更新…",
	"update.cliActionUpdated": "已更新至 {version}",
	"update.cliActionFailed": "更新失败",
	"update.cliAlreadyInProgress": "后台已有更新任务运行，请稍候重新检查。",
	"update.cliActionRecheck": "重新检查",
	"update.cliPhaseWaitingTurn": "等待当前回合结束…",
	"update.cliPhaseDraining": "正在释放旧进程…",
	"update.cliPhaseRunning": "正在执行更新命令…",
	"update.cliPhaseVerifying": "正在校验新版本…",
	"update.cliMultiUpdatingTitle": "正在更新 {current}/{total} 个 CLI",
	"update.cliHideToBackground": "收起（后台继续更新）",
	"update.cliShowOutput": "查看输出",
	"update.cliHideOutput": "收起输出",
	"update.cliCopiedCommand": "已复制命令",
	"update.cliManualHint": "复制命令手动更新",
	"update.cliSkipVersion": "跳过",
	"update.cliExpandList": "展开列表",
	"update.cliCollapseList": "收起列表",
	"update.cliOverviewTitle": "{count} 个本地代理 CLI 可更新",
	"update.cliOverviewAction": "查看",
	"update.quotaExhaustedTitle": "订阅额度已用尽",
	"update.quotaExpiringTitle": "订阅登录即将过期",
	"update.quotaDisabledTitle": "订阅凭证已停用",
	"update.quotaOverviewAction": "查看额度",
	"update ready title": "更新已就绪",
	"update ready body": "新版本 {version} 已下载完成，重启应用即可完成安装。",
	"update failed title download": "更新下载失败",
	"update failed title install": "更新安装失败",
	"update error check": "检查更新失败。",
	"update error check-network": "检查更新失败：网络不可用或无法连接更新服务器。",
	"update error download": "下载更新失败。",
	"update error download-network": "下载更新失败：网络中断或不稳定，可稍后重试。",
	"update error install": "安装更新失败。",
	"update error install-network": "安装更新失败：无法连接更新服务器。",
	"technical details": "技术详情",
	"update later": "暂不",
	"installing update": "正在安装更新，安装完成后将自动重启",
	"preparing update": "正在准备更新…",
	"verifying update": "正在校验安装包…",
} as const;

/** Key union for the update domain (source of truth). */
export type UpdateKey = keyof typeof update;
