/**
 * MusePi installer UI controller.
 *
 * The host owns validation, the answers file and the install itself: it starts
 * the installer, polls the phase it publishes (install-status.ini), observes
 * real bytes inside $PLUGINSDIR\7z-out and the target directory, and reports
 * expectedKB from electron-builder when available. When totalBytes is known,
 * the bar shows a real monotonic ratio; otherwise it stays indeterminate.
 * Browser preview mode only demonstrates navigation.
 */

const host = window.chrome?.webview ?? null;
const i18n = window.MusePiInstallerI18n;

/** Post a command to the native host. No-op (logged) in browser preview. */
function send(command, payload) {
	const message = payload === undefined ? command : `${command}:${JSON.stringify(payload)}`;
	if (host) host.postMessage(message);
	else console.info("[preview] ->", message);
}

// ── Page routing ───────────────────────────────────────────────────────
const pages = {
	language: document.getElementById("page-language"),
	location: document.getElementById("page-location"),
	progress: document.getElementById("page-progress"),
	done: document.getElementById("page-done"),
	error: document.getElementById("page-error"),
};

function showPage(name) {
	const content = document.getElementById("content");
	if (content) content.scrollTop = 0;
	for (const [key, node] of Object.entries(pages)) {
		node.classList.toggle("active", key === name);
	}
	document.body.dataset.page = name;
}

// ── Language radio group ───────────────────────────────────────────────
const langOptions = [...document.querySelectorAll('.langs [role="radio"]')];
let selectedLanguage = "en-US";
let locale = i18n.apply(selectedLanguage, document);

function selectLanguage(option, notifyHost = true) {
	selectedLanguage = i18n.normalise(option.dataset.lang);
	locale = i18n.apply(selectedLanguage, document);
	for (const item of langOptions) {
		item.setAttribute("aria-checked", String(item === option));
	}
	applyInstallRelation(currentInstalledVersion, currentRelation, currentBroken);
	if (notifyHost) send(`language:${selectedLanguage}`);
}

for (const option of langOptions) {
	option.addEventListener("click", () => selectLanguage(option));
	option.addEventListener("keydown", event => {
		if (event.key === " " || event.key === "Enter") {
			event.preventDefault();
			selectLanguage(option);
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const index = langOptions.indexOf(option);
		const delta = event.key === "ArrowDown" ? 1 : -1;
		const next = langOptions[(index + delta + langOptions.length) % langOptions.length];
		selectLanguage(next);
		next.focus();
	});
}

// ── Navigation ─────────────────────────────────────────────────────────
for (const button of document.querySelectorAll("[data-next]")) {
	button.addEventListener("click", () => showPage(button.dataset.next));
}
for (const button of document.querySelectorAll("[data-back]")) {
	button.addEventListener("click", () => showPage(button.dataset.back));
}

// ── Window chrome ──────────────────────────────────────────────────────
document.getElementById("btn-min").addEventListener("click", () => send("minimize"));
document.getElementById("btn-close").addEventListener("click", () => send("close"));

const titlebar = document.querySelector(".titlebar");
titlebar.addEventListener("mousedown", event => {
	if (event.button === 0 && !event.target.closest(".wincontrols")) send("drag");
});

// ── Install ────────────────────────────────────────────────────────────
const pathInput = document.getElementById("path");
const desktopCheckbox = document.getElementById("chk-desktop");
const startMenuCheckbox = document.getElementById("chk-startmenu");
const cleanCheckbox = document.getElementById("chk-clean");
const cleanInstallRow = document.getElementById("clean-install-row");
const installStatusBanner = document.getElementById("install-status");
const installButton = document.getElementById("btn-install");
const cleanRetryButton = document.getElementById("btn-clean-retry");
const launchCheckbox = document.getElementById("chk-launch");
const cancelButton = document.getElementById("btn-cancel");
const cancelConfirm = document.getElementById("cancel-confirm");
const cancelConfirmButton = document.getElementById("btn-cancel-confirm");
const cancelKeepButton = document.getElementById("btn-cancel-keep");
let installing = false;
/** Set by the host once the installer accepted the answers. */
let upgradeMode = false;
let currentAppVersion = "";
let currentInstalledVersion = "";
let currentRelation = "fresh";
let currentBroken = false;

function setButtonLabel(button, label) {
	if (!button) return;
	for (const node of button.childNodes) {
		if (node.nodeType === 3 && node.nodeValue.trim()) {
			node.nodeValue = `${label}\n`;
			return;
		}
	}
	button.textContent = label;
}

function applyInstallRelation(installedVersion, relation, broken = false) {
	currentInstalledVersion = installedVersion || "";
	currentRelation = relation || "fresh";
	currentBroken = Boolean(broken);
	if (!installStatusBanner || !cleanInstallRow) return;
	if (!currentBroken && (!currentInstalledVersion || currentRelation === "fresh")) {
		installStatusBanner.hidden = true;
		installStatusBanner.dataset.relation = "fresh";
		cleanInstallRow.hidden = true;
		if (cleanCheckbox) cleanCheckbox.checked = false;
		setButtonLabel(installButton, locale.install);
		return;
	}
	if (currentBroken) {
		installStatusBanner.textContent = locale.statusBroken;
		installStatusBanner.dataset.relation = "broken";
		installStatusBanner.hidden = false;
		cleanInstallRow.hidden = false;
		if (cleanCheckbox) cleanCheckbox.checked = true;
		setButtonLabel(installButton, locale.installRepair);
		return;
	}
	const key =
		currentRelation === "downgrade"
			? "statusDowngrade"
			: currentRelation === "repair"
				? "statusRepair"
				: "statusUpgrade";
	installStatusBanner.textContent = locale[key]
		.replace("{installed}", currentInstalledVersion)
		.replace("{next}", currentAppVersion || "");
	installStatusBanner.dataset.relation = currentRelation;
	installStatusBanner.hidden = false;
	cleanInstallRow.hidden = false;
	if (cleanCheckbox) cleanCheckbox.checked = currentRelation === "downgrade";
	const btnKey =
		currentRelation === "downgrade"
			? "installDowngrade"
			: currentRelation === "repair"
				? "installRepair"
				: "installUpgrade";
	setButtonLabel(installButton, locale[btnKey]);
}

function beginInstall(forceClean = false) {
	if (installing) return;
	installing = true;
	const cleanInstall = forceClean === true || Boolean(cleanCheckbox && cleanCheckbox.checked);
	resetProgress();
	showPage("progress");
	send("install", {
		path: pathInput.value,
		desktopShortcut: desktopCheckbox.checked,
		startMenu: startMenuCheckbox.checked,
		cleanInstall,
		language: selectedLanguage,
	});
	if (!host) {
		// Preview-only demo of the multi-stage flow; no installation is performed.
		setTimeout(() => {
			handleHostMessage({ type: "progress", phase: "extracting", bytes: 42 * 1024 * 1024, totalBytes: 120 * 1024 * 1024, ratio: 0.25 });
		}, 450);
		setTimeout(() => {
			handleHostMessage({ type: "progress", phase: "installing", bytes: 78 * 1024 * 1024, totalBytes: 120 * 1024 * 1024, ratio: 0.89 });
		}, 1100);
		setTimeout(() => handleHostMessage({ type: "installed" }), 1750);
	}
}

installButton.addEventListener("click", () => beginInstall(false));
document.getElementById("btn-retry").addEventListener("click", () => beginInstall(false));
if (cleanRetryButton) cleanRetryButton.addEventListener("click", () => beginInstall(true));
document.getElementById("btn-browse").addEventListener("click", () => send("pick-directory"));
pathInput.addEventListener("change", () => {
	if (pathInput.value.trim()) send(`probe-path:${pathInput.value.trim()}`);
});

document.getElementById("btn-finish").addEventListener("click", () => {
	send(launchCheckbox.checked ? "launch" : "finish");
});

// ── Cancel ─────────────────────────────────────────────────────────────
function openCancelConfirm() {
	if (!installing) return;
	document.getElementById("cancel-hint").textContent = upgradeMode
		? locale.cancelHintUpgrade
		: locale.cancelHint;
	cancelConfirm.hidden = false;
	cancelConfirmButton.focus();
}

function closeCancelConfirm() {
	cancelConfirm.hidden = true;
	cancelButton.focus();
}

cancelButton.addEventListener("click", openCancelConfirm);
cancelKeepButton.addEventListener("click", closeCancelConfirm);
cancelConfirmButton.addEventListener("click", () => {
	cancelConfirm.hidden = true;
	cancelButton.disabled = true;
	setStageState("cancelling");
	send("cancel");
});

// ── Progress rendering ─────────────────────────────────────────────────
const bar = document.getElementById("bar");
const barFill = document.getElementById("bar-fill");
const bytesLabel = document.getElementById("progress-bytes");
const speedLabel = document.getElementById("progress-speed");
const elapsedLabel = document.getElementById("progress-elapsed");
const etaLabel = document.getElementById("progress-eta");
const ratioLabel = document.getElementById("progress-ratio");
const stageTextLabel = document.getElementById("progress-stage-text");
const progressNote = document.getElementById("progress-note");
const progressTitle = document.getElementById("h-progress");
const headingStep = document.getElementById("progress-step");
const stepPrepareLabel = document.getElementById("step-label-prepare");
const stepperNodes = [...document.querySelectorAll("#phase-stepper .step")];
const stepperLines = [...document.querySelectorAll("#phase-stepper .step-line")];

const STEP_INDEX = {
	preparing: 0,
	closing: 0,
	backingUp: 0,
	awaiting: 1,
	unpacking: 1,
	extracting: 1,
	installing: 2,
	cancelling: -1,
	done: 4,
};

let activePhase = "preparing";
let shownBytes = 0;
let lastKnownTotal = 0;
let maxRatio = 0;
let installStartMs = 0;
let phaseStartMs = 0;
let lastSampleMs = 0;
let lastSampleBytes = 0;
let smoothedBytesPerSec = 0;
let elapsedTimerId = null;

function formatElapsed(ms) {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatSize(bytes) {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSec) {
	if (!bytesPerSec || bytesPerSec <= 1024) return "";
	if (bytesPerSec < 1024 * 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
	return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

function updateStepper(phase) {
	const index = Object.prototype.hasOwnProperty.call(STEP_INDEX, phase) ? STEP_INDEX[phase] : 0;
	if (stepPrepareLabel) {
		stepPrepareLabel.textContent = phase === "backingUp" ? locale.stepBackup : locale.stepPrepare;
	}
	if (index < 0) return;
	for (let i = 0; i < stepperNodes.length; i++) {
		const node = stepperNodes[i];
		node.classList.toggle("done", i < index);
		node.classList.toggle("active", i === index);
	}
	for (let i = 0; i < stepperLines.length; i++) {
		stepperLines[i].classList.toggle("done", i < index);
	}
}

function setPhase(text) {
	headingStep.textContent = text;
}

function setStageState(phase) {
	const phaseChanged = phase !== activePhase;
	activePhase = phase;
	if (phaseChanged) {
		shownBytes = 0;
		lastSampleBytes = 0;
		lastSampleMs = 0;
		smoothedBytesPerSec = 0;
		phaseStartMs = Date.now();
		speedLabel.textContent = "";
		etaLabel.textContent = "";
		if (phase === "backingUp") {
			maxRatio = 0;
		}
	}

	progressTitle.textContent = upgradeMode ? locale.progressTitleUpgrade : locale.progressTitle;
	updateStepper(phase);

	switch (phase) {
		case "preparing":
			stageTextLabel.textContent = locale.stagePreparing;
			setPhase(locale.preparing);
			progressNote.textContent = locale.notePreparing;
			break;
		case "closing":
			stageTextLabel.textContent = locale.stageClosing;
			setPhase(locale.closing);
			progressNote.textContent = locale.notePreparing;
			break;
		case "backingUp":
			stageTextLabel.textContent = locale.stageBackingUp;
			setPhase(locale.backingUp);
			progressNote.textContent = locale.noteBackingUp;
			break;
		case "awaiting":
			stageTextLabel.textContent = locale.stagePreparing;
			setPhase(locale.awaitingInstaller);
			progressNote.textContent = locale.notePreparing;
			break;
		case "unpacking":
			stageTextLabel.textContent = locale.stageUnpacking;
			setPhase(locale.unpacking);
			progressNote.textContent = locale.noteExtracting;
			break;
		case "extracting":
			stageTextLabel.textContent = locale.stageExtracting;
			setPhase(locale.extracting);
			progressNote.textContent = locale.noteExtracting;
			break;
		case "installing":
			stageTextLabel.textContent = locale.stageInstalling;
			setPhase(locale.writingFiles);
			progressNote.textContent = locale.noteWriting;
			break;
		case "cancelling":
			stageTextLabel.textContent = locale.stageCancelling;
			setPhase(locale.cancelling);
			progressNote.textContent = "";
			break;
		case "done":
			stageTextLabel.textContent = locale.stageFinishing;
			progressNote.textContent = "";
			break;
	}
}

function setProgressBar(ratio) {
	if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0) {
		bar.setAttribute("aria-busy", "true");
		bar.removeAttribute("aria-valuenow");
		bar.classList.remove("determinate");
		barFill.style.width = "";
		ratioLabel.textContent = "";
		return;
	}
	const clamped = Math.max(0, Math.min(1, ratio));
	if (activePhase !== "backingUp") {
		if (clamped > maxRatio) maxRatio = clamped;
	}
	const effective = activePhase === "backingUp" ? clamped : maxRatio;
	const whole = Math.round(effective * 100);
	bar.setAttribute("aria-busy", "false");
	bar.setAttribute("aria-valuenow", String(whole));
	bar.classList.add("determinate");
	barFill.style.width = `${(effective * 100).toFixed(1)}%`;
	ratioLabel.textContent = `${whole}%`;
}

function updateThroughput(bytes, totalBytes) {
	const now = Date.now();
	if (lastSampleMs > 0 && bytes > lastSampleBytes) {
		const dt = (now - lastSampleMs) / 1000;
		if (dt >= 0.4) {
			const instant = (bytes - lastSampleBytes) / dt;
			smoothedBytesPerSec = smoothedBytesPerSec > 0
				? smoothedBytesPerSec * 0.65 + instant * 0.35
				: instant;
			lastSampleMs = now;
			lastSampleBytes = bytes;
		}
	} else if (lastSampleMs === 0 && bytes > 0) {
		lastSampleMs = now;
		lastSampleBytes = bytes;
	}

	const speedText = formatSpeed(smoothedBytesPerSec);
	speedLabel.textContent = speedText;

	const elapsedInPhase = (now - phaseStartMs) / 1000;
	if (totalBytes > 0 && bytes < totalBytes && smoothedBytesPerSec > 100 * 1024 && elapsedInPhase >= 2.5) {
		const remainingSeconds = Math.ceil((totalBytes - bytes) / smoothedBytesPerSec);
		if (remainingSeconds >= 60) {
			etaLabel.textContent = locale.etaMinutes.replace("{minutes}", String(Math.ceil(remainingSeconds / 60)));
		} else {
			etaLabel.textContent = locale.etaSeconds.replace("{seconds}", String(Math.max(1, remainingSeconds)));
		}
	} else {
		etaLabel.textContent = "";
	}
}

function setBytes(bytes, totalBytes) {
	const value = Number(bytes);
	const total = typeof totalBytes === "number" && totalBytes > 0 ? totalBytes : lastKnownTotal;
	if (typeof totalBytes === "number" && totalBytes > 0) {
		lastKnownTotal = totalBytes;
	}
	if (!value || value <= 0) {
		bytesLabel.textContent = "";
		speedLabel.textContent = "";
		etaLabel.textContent = "";
		shownBytes = 0;
		return;
	}
	if (value > shownBytes) shownBytes = value;

	if (activePhase === "unpacking") {
		bytesLabel.textContent = locale.bytesPackage.replace("{size}", formatSize(shownBytes));
		updateThroughput(shownBytes, 0);
		return;
	}

	if (total > 0 && (activePhase === "extracting" || activePhase === "installing" || activePhase === "backingUp")) {
		const capped = Math.min(shownBytes, total);
		bytesLabel.textContent = locale.bytesOfTotal
			.replace("{written}", formatSize(capped))
			.replace("{total}", formatSize(total));
		updateThroughput(capped, total);
		return;
	}

	if (shownBytes < 1024 * 1024) {
		const kilobytes = Math.max(1, Math.round(shownBytes / 1024));
		const key = activePhase === "extracting"
			? "bytesExtractedKb"
			: activePhase === "backingUp"
				? "bytesBackedUpKb"
				: "bytesWrittenKb";
		bytesLabel.textContent = locale[key].replace("{size}", String(kilobytes));
	} else {
		const key = activePhase === "extracting"
			? "bytesExtracted"
			: activePhase === "backingUp"
				? "bytesBackedUp"
				: "bytesWritten";
		bytesLabel.textContent = locale[key].replace("{size}", formatSize(shownBytes));
	}
	updateThroughput(shownBytes, 0);
}

function startElapsedTicker() {
	stopElapsedTicker();
	installStartMs = Date.now();
	phaseStartMs = installStartMs;
	elapsedLabel.textContent = locale.elapsed.replace("{time}", "0:00");
	elapsedTimerId = setInterval(() => {
		elapsedLabel.textContent = locale.elapsed.replace("{time}", formatElapsed(Date.now() - installStartMs));
	}, 500);
}

function stopElapsedTicker() {
	if (elapsedTimerId !== null) {
		clearInterval(elapsedTimerId);
		elapsedTimerId = null;
	}
}

function resetProgress() {
	// Nothing is written yet, so there is nothing to cancel until the installer
	// accepts the answers (the host then also knows whether this is an upgrade).
	cancelButton.disabled = true;
	cancelConfirm.hidden = true;
	shownBytes = 0;
	lastKnownTotal = 0;
	maxRatio = 0;
	lastSampleMs = 0;
	lastSampleBytes = 0;
	smoothedBytesPerSec = 0;
	bytesLabel.textContent = "";
	speedLabel.textContent = "";
	etaLabel.textContent = "";
	setProgressBar(-1);
	startElapsedTicker();
	setStageState("preparing");
}

// ── Host bridge ────────────────────────────────────────────────────────
function onHostMessage(event) {
	let message = event.data;
	if (typeof message === "string") {
		try {
			message = JSON.parse(message);
		} catch {
			showRetryable(String(event.data));
			return;
		}
	}
	handleHostMessage(message);
}

function handleHostMessage(message) {
	if (!message || typeof message !== "object") return;

	switch (message.type) {
		case "ready": {
			const language = i18n.normalise(message.language || selectedLanguage);
			const option = langOptions.find(item => item.dataset.lang === language) || langOptions[0];
			selectLanguage(option, false);
			if (message.appVersion) {
				currentAppVersion = message.appVersion;
				document.getElementById("app-version").textContent = locale.version.replace("{version}", message.appVersion);
			}
			if (message.defaultPath) pathInput.value = message.defaultPath;
			applyInstallRelation(message.installedVersion || "", message.installRelation || "fresh", message.broken);
			break;
		}
		case "install-info":
			applyInstallRelation(message.installedVersion || "", message.installRelation || "fresh", message.broken);
			break;
		case "progress": {
			if (typeof message.upgrade === "boolean") upgradeMode = message.upgrade;
			if (typeof message.totalBytes === "number" && message.totalBytes > 0) {
				lastKnownTotal = message.totalBytes;
			}
			const phase = message.phase;
			if (phase === "preparing" || phase === "closing" || phase === "cancelling") {
				cancelButton.disabled = true;
				setStageState(phase);
				setProgressBar(-1);
			} else if (phase === "backingUp") {
				cancelButton.disabled = false;
				setStageState("backingUp");
				setProgressBar(typeof message.ratio === "number" ? message.ratio : -1);
			} else if (phase === "awaiting") {
				cancelButton.disabled = false;
				setStageState("awaiting");
				setProgressBar(-1);
			} else if (phase === "unpacking" || phase === "extracting" || phase === "installing") {
				cancelButton.disabled = false;
				setStageState(phase);
				setProgressBar(typeof message.ratio === "number" ? message.ratio : -1);
			}
			if (typeof message.bytes === "number") {
				setBytes(message.bytes, message.totalBytes);
			}
			break;
		}
		case "installed":
			installing = false;
			stopElapsedTicker();
			setStageState("done");
			setProgressBar(1);
			showPage("done");
			break;
		case "cancelled":
			installing = false;
			stopElapsedTicker();
			showFinished(
				locale.cancelledTitle,
				message.restored
					? locale.cancelledUpgradeRestored
					: message.upgrade
						? locale.cancelledUpgrade
						: locale.cancelledFresh,
			);
			break;
		case "failed": {
			installing = false;
			stopElapsedTicker();
			const fallbackHint = message.uninstallFallback
				? locale.failedUninstallFallback.replace("{code}", message.uninstallFallback)
				: "";
			showFinished(
				locale.failedTitle,
				(message.reason === "installerExited"
					? message.restored
						// The previous version was put back, so say what is true:
						// the update failed, the app still works.
						? locale.failedUpgradeRestored
						: message.upgrade
							? locale.failedUpgrade
							: locale.failedFresh
					: locale.failedSilent) + fallbackHint,
			);
			break;
		}
		case "error":
			installing = false;
			stopElapsedTicker();
			showRetryable(message.reason === "clientRunning"
				? locale.clientRunning
				: message.reason === "diskSpace"
					? `${locale.diskSpace}${message.message || ""}`
					: message.message || locale.unknownError);
			break;
		case "directory-picked":
			if (message.path) pathInput.value = message.path;
			break;
		default:
			console.info("[host]", message);
	}
}

/** Pre-install refusal: the user can fix the cause and retry here. */
function showRetryable(text) {
	document.getElementById("h-error").textContent = locale.errorTitle;
	document.getElementById("error-message").textContent = text;
	document.getElementById("error-back").hidden = false;
	document.getElementById("error-close").hidden = true;
	if (cleanRetryButton) cleanRetryButton.hidden = !(currentInstalledVersion || currentBroken);
	document.getElementById("btn-retry").hidden = false;
	showPage("error");
}

/**
 * The install this run started is over and the installer is gone: retrying here
 * would start nothing, so the only action is to close and run setup again.
 */
function showFinished(title, text) {
	document.getElementById("h-error").textContent = title;
	document.getElementById("error-message").textContent = text;
	document.getElementById("error-back").hidden = true;
	document.getElementById("error-close").hidden = false;
	if (cleanRetryButton) cleanRetryButton.hidden = true;
	document.getElementById("btn-retry").hidden = true;
	showPage("error");
}

document.getElementById("error-close").addEventListener("click", () => send("close"));

if (host) {
	host.addEventListener("message", onHostMessage);
	send("ui-ready");
} else {
	handleHostMessage({ type: "ready", language: "zh-CN", appVersion: "0.7.0", defaultPath: "%LOCALAPPDATA%\\Programs\\MusePi" });
	console.info("[preview] no chrome.webview — navigation only; no installation is performed");
}

// Keyboard: Enter advances on non-progress pages, Escape closes.
document.addEventListener("keydown", event => {
	const page = document.body.dataset.page;
	if (event.key === "Enter" && page === "language") {
		event.preventDefault();
		showPage("location");
		return;
	}
	if (event.key === "Enter" && page === "done") {
		event.preventDefault();
		document.getElementById("btn-finish").click();
		return;
	}
	if (event.key === "Escape") {
		event.preventDefault();
		if (!cancelConfirm.hidden) {
			closeCancelConfirm();
			return;
		}
		if (page === "progress" && installing) {
			if (!cancelButton.disabled) openCancelConfirm();
			return;
		}
		send("close");
	}
});