/**
 * "Auto-open the Git panel after a turn that changed files" — a GUI-local
 * preference (KiroCrew `auto_open_git_panel` parity), off by default: the
 * panel opening unbidden mid-work is the kind of surprise a default-off
 * opt-in exists for. The toggle lives in Settings → Chat (PrefToggle over
 * this key); ChatView reads it at turn end, when the session store reports
 * the turn changed files (`musepi-session-files-changed`).
 */

export const AUTO_OPEN_GIT_KEY = "musepi-gui-auto-open-git";
export const AUTO_OPEN_GIT_CHANGED_EVENT = "musepi-gui-auto-open-git-changed";

/** Persisted toggle. Unset means off (the opt-in default). */
export function readAutoOpenGit(): boolean {
	try {
		return localStorage.getItem(AUTO_OPEN_GIT_KEY) === "1";
	} catch {
		return false;
	}
}

export function setAutoOpenGit(enabled: boolean): void {
	try {
		localStorage.setItem(AUTO_OPEN_GIT_KEY, enabled ? "1" : "0");
	} catch {
		// Storage can be unavailable in embedded or restricted contexts.
	}
	if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTO_OPEN_GIT_CHANGED_EVENT));
}
