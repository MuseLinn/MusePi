import type { UpdateKey } from "../zh-CN/update.js";

export const update = {
	// 待重启确认卡（downloaded ≥10min 且 toast 不可见）。
	"update.updateReadyTitle": "Update ready",
	"update.updateReadyBody": "Version {version} has been downloaded — restart the app to finish installing.",
	// 失败决策卡标题（download/install 连续失败 ≥2 次）。
	"update.updateFailedTitleDownload": "Update download failed",
	"update.updateFailedTitleInstall": "Update install failed",
	// 失败分类语义文案（kind → 文案，主进程只发稳定枚举）。
	"update.updateErrorCheck": "Checking for updates failed.",
	"update.updateErrorCheckNetwork":
		"Checking for updates failed — the network is unavailable or the update server cannot be reached.",
	"update.updateErrorDownload": "Downloading the update failed.",
	"update.updateErrorDownloadNetwork":
		"Downloading the update failed — the network dropped or is unstable. Try again later.",
	"update.updateErrorInstall": "Installing the update failed.",
	"update.updateErrorInstallNetwork": "Installing the update failed — the update server cannot be reached.",
	// 错误详情折叠（原始 message + 技术栈）。
	"update.technicalDetails": "Technical details",
	// 失败决策卡次按钮（Escape）。
	"update.updateLater": "Later",
	// quitAndInstall 宽限期内 toast/弹窗的不可点文案（§3.3-3）。
	"update.installingUpdate": "Installing the update — the app will restart automatically when done",
	// Idle handoff after the download: the main process ships counts and stable
	// reason ids only; wording lives here.
	"update.restartWaitingWithCount": "{count} request(s) still running — restarting when they complete",
	"update.restartWaiting": "Work is still running — restarting when it completes",
	"update.restartWaitingUnavailable": "Temporarily unable to confirm the app is idle — restarting once it can",
	"update.restartImminent": "No work left — restarting to finish the update…",
	"update.restartBlockedScheduled": "{count} routine(s) armed — automatic restart paused",
	"update.restartBlockedBusy": "A session started running again — automatic restart paused",
	"update.restartBlockedUnavailable": "Could not confirm the app is idle — automatic restart paused",
	"update.restartBlockedFailed": "The last restart did not complete — try again",
	"update.restartAttemptsExhausted":
		"Automatic update did not complete after several tries — use Restart now to update manually",
	// 下载末段相位文案（§3.3-1 阶梯语义）。
	"update.preparingUpdate": "Preparing update…",
	"update.verifyingUpdate": "Verifying package…",
	// 手动强制确认卡（在途工作时立即重启）：文案写明代价。
	"update.forceTitle": "Stop current work and update?",
	"update.forceBody":
		"{count} request(s) are still running. Updating now stops them — work that has not been saved yet will be lost.",
	"update.forceConfirm": "Stop tasks and update",
	// Rail account-menu update row + manually opened update card.
	"update.updateAvailableTo": "Update to {version}",
	"update.restartToVersion": "Restart and update to {version}",
	"update.downloadingPercent": "Downloading update… {percent}%",
	"update.manualTitle": "Software update",
	"update.upToDate": "You're up to date",
	"update.checkingNow": "Checking for updates…",
	"update.updateAvailableBody": "Version {version} is available to download.",
	"update.cliAvailableTitle": "Update {name}",
	"update.cliAvailableBody": "Update so your agents get the newest models and fixes.",
	"update.cliMultiTitle": "{count} CLI updates available",
	"update.cliMultiBody": "Local coding-agent CLIs have newer releases ready.",
	"update.cliActionUpdate": "Update",
	"update.cliActionUpdateAll": "Update all",
	"update.cliActionUpdating": "Updating {name} to {version}…",
	"update.cliActionWaiting": "Waiting for {reason}…",
	"update.cliActionUpdated": "Updated to {version}",
	"update.cliActionFailed": "Update failed",
	"update.cliAlreadyInProgress": "Another update is already running in the background. Wait a moment and check again.",
	"update.cliActionRecheck": "Check again",
	"update.cliPhaseWaitingTurn": "Waiting for active turn…",
	"update.cliPhaseDraining": "Stopping idle CLI session…",
	"update.cliPhaseRunning": "Running update command…",
	"update.cliPhaseVerifying": "Verifying installed version…",
	"update.cliMultiUpdatingTitle": "Updating {current} of {total} CLIs",
	"update.cliHideToBackground": "Hide (continues in background)",
	"update.cliShowOutput": "Show output",
	"update.cliHideOutput": "Hide output",
	"update.cliCopiedCommand": "Command copied",
	"update.cliManualHint": "Copy command to update manually",
	"update.cliSkipVersion": "Skip",
	"update.cliExpandList": "Show updates",
	"update.cliCollapseList": "Hide updates",
	"update.cliOverviewTitle": "{count} CLI update(s) available",
	"update.cliOverviewAction": "Review",
	"update.quotaExhaustedTitle": "Subscription quota exhausted",
	"update.quotaExpiringTitle": "Subscription sign-in expiring soon",
	"update.quotaDisabledTitle": "Subscription credential disabled",
	"update.quotaOverviewAction": "View quotas",
	"update ready title": "update ready title",
	"update ready body": "update ready body",
	"update failed title download": "update failed title download",
	"update failed title install": "update failed title install",
	"update error check": "update error check",
	"update error check-network": "update error check-network",
	"update error download": "update error download",
	"update error download-network": "update error download-network",
	"update error install": "update error install",
	"update error install-network": "update error install-network",
	"technical details": "technical details",
	"update later": "update later",
	"installing update": "installing update",
	"preparing update": "preparing update",
	"verifying update": "verifying update",
} as const satisfies Record<UpdateKey, string>;
