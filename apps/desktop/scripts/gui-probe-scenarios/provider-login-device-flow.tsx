/**
 * Settings → 模型与供应商 → 供应商 tab → OpenCode Go 登录: the device-flow
 * dialog a browser sign-in actually drives.
 *
 * The entry point is the provider card's ⋯ menu (登录 lives there, not on
 * the card face). The daemon pushes provider-auth / provider-progress events
 * while its real device flow polls opencode.ai; the stub RPC here plays that
 * part: `providers.login` stays pending until Cancel rejects it, exactly
 * like the daemon abort path. Readings are snapshotted while the dialog
 * waits (measure() runs after render, by when it has closed).
 *
 * The waiting scenario is the screenshot: it must show the instructions —
 * device code included — STILL PRESENT after the progress event lands. The
 * event merge used to drop `instructions` on progress, erasing the code
 * before the user could read it (the TUI dialog appends instead).
 */
import ModelSettingsPage from "../../src/plugins/ui-settings-models/page";
import type { ElementReading, GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readElement, sleep } from "../gui-probe-helpers";

type Listener = (event: never) => void;
const listeners = new Set<Listener>();
let loginCalls = 0;
let cancelCalls = 0;
let rejectLogin: ((error: Error) => void) | null = null;
let menuOpened = false;
let deviceCodePresent = false;
let spinnerRunning = false;
let afterCancelHidden = false;
let dialogWithinViewport = false;
let instructionsVisible = false;
let progressVisible = false;
let dialogButtonTexts: string[] = [];
let snap: {
	dialog: ElementReading | null;
	primaryBtn: ElementReading | null;
	deviceCode: ElementReading | null;
	spinner: ElementReading | null;
	hint: ElementReading | null;
	cancelBtn: ElementReading | null;
} = { dialog: null, primaryBtn: null, deviceCode: null, spinner: null, hint: null, cancelBtn: null };

function emit(kind: string, payload: unknown): void {
	for (const cb of listeners) cb({ kind, payload } as never);
}

const rpc = {
	request: async (method: string) => {
		switch (method) {
			case "providers.list":
				return {
					oauth: [
						{ id: "opencode-go", name: "OpenCode Go", available: true, loginKind: "oauth", loggedIn: false },
						{ id: "opencode-zen", name: "OpenCode Zen", available: true, loginKind: "oauth", loggedIn: false },
					],
					api: [
						{ id: "opencode-go", name: "OpenCode Go", modelCount: 3, models: ["muse-ember-1.1-free"], configured: false },
					],
				};
			case "providers.login":
				loginCalls++;
				return await new Promise<never>((_resolve, reject) => {
					rejectLogin = reject;
				});
			case "providers.loginCancel":
				cancelCalls++;
				rejectLogin?.(new Error("Login cancelled"));
				rejectLogin = null;
				return { ok: true };
			case "providers.loginInput":
				return { ok: true };
			case "settings.schema":
				return { providers: [] };
			case "settings.get":
				return {};
			case "models.listCustom":
				return { providers: {} };
			case "models.list":
			case "models.catalog":
			case "models.listAvailable":
				return [];
			case "providers.credentials":
				return [];
			default:
				return null;
		}
	},
	addEventListener: (cb: Listener) => {
		listeners.add(cb);
		return () => {
			listeners.delete(cb);
		};
	},
} as never;

function findDialogCancel(): HTMLElement | null {
	return (
		[...document.querySelectorAll<HTMLElement>(".gui-provider-flow-dialog button")].find(b =>
			(b.textContent ?? "").includes("取消"),
		) ?? null
	);
}

/** Mount the page, walk ⋯ menu → 登录, then play the daemon's auth+progress events. */
async function driveToWaiting(root: HTMLElement): Promise<void> {
	loginCalls = 0;
	cancelCalls = 0;
	rejectLogin = null;
	listeners.clear();
	snap = { dialog: null, primaryBtn: null, deviceCode: null, spinner: null, hint: null, cancelBtn: null };
	deviceCodePresent = false;
	spinnerRunning = false;
	instructionsVisible = false;
	progressVisible = false;
	await mount(<ModelSettingsPage rpc={rpc} sessionId={null} />, root);
	await sleep(400);

	await clickText(document.body, "button", "供应商");
	await sleep(400);

	// Real entry path: the first card's ⋯ menu (OpenCode Go sorts first),
	// then the 登录 item inside the popup.
	const moreBtn = document.querySelector<HTMLElement>(".gui-provider-card .gui-btn--icon");
	moreBtn?.click();
	await sleep(350);
	menuOpened = document.querySelector(".gui-creds-menu") !== null;
	const loginItem = [...document.querySelectorAll<HTMLElement>(".gui-creds-menu button")].find(b =>
		(b.textContent ?? "").includes("登录"),
	);
	loginItem?.click();
	await sleep(300);

	// Daemon side of the device flow: auth URL + instructions, then progress.
	emit("provider-auth", {
		providerId: "opencode-go",
		url: "https://opencode.ai/console/device?user_code=ABCD-EFGH",
		userCode: "ABCD-EFGH",
		instructions:
			"Open this URL, confirm the code ABCD-EFGH matches, and pick the workspace to sign in to.",
	});
	await sleep(500);
	emit("provider-progress", {
		providerId: "opencode-go",
		message: "Waiting for OpenCode Console approval...",
	});
	await sleep(350);

	// Snapshot the waiting state NOW: measure() runs after render.
	const dialog = document.querySelector<HTMLElement>(".gui-provider-flow-dialog");
	const rect = dialog?.getBoundingClientRect();
	dialogWithinViewport = rect !== undefined && rect.right <= window.innerWidth + 1 && rect.left >= -1;
	dialogButtonTexts = [...document.querySelectorAll<HTMLElement>(".gui-provider-flow-dialog button")].map(b =>
		(b.textContent ?? "").trim(),
	);
	const hintTexts = [...document.querySelectorAll<HTMLElement>(".gui-github-flow-hint")].map(b =>
		(b.textContent ?? "").trim(),
	);
	instructionsVisible = hintTexts.some(t => t.includes("ABCD-EFGH"));
	deviceCodePresent = (document.querySelector(".gui-device-code")?.textContent ?? "").includes("ABCD-EFGH");
	progressVisible = hintTexts.some(t => t.includes("Waiting for OpenCode Console approval"));
	spinnerRunning = document
		.getAnimations()
		.some(a => a.animationName.includes("spin") && a.playState === "running");
	snap = {
		dialog: readElement(dialog),
		primaryBtn: readElement(document.querySelector<HTMLElement>(".gui-provider-flow-dialog .gui-btn-primary")),
		deviceCode: readElement(document.querySelector<HTMLElement>(".gui-device-code")),
		spinner: readElement(document.querySelector<HTMLElement>(".gui-flow-spinner")),
		hint: readElement(document.querySelector<HTMLElement>(".gui-github-flow-hint")),
		cancelBtn: readElement(findDialogCancel()),
	};
}

const waitingExpect = {
	menuOpened: true,
	loginCalls: 1,
	// A provider login dialog: 480px cap, shrink-wrapped to content.
	dialog: { "box.w": { min: 240, max: 520 } },
	dialogWithinViewport: true,
	// The auth actions exist: open-in-browser primary + copy + cancel.
	primaryBtn: { "box.w": { min: 80 }, "box.h": { min: 28 } },
	// The device code renders as its own copy chip (the structured userCode),
	// not only as words inside the instructions sentence.
	deviceCodePresent: true,
	deviceCode: { "box.w": { min: 120 }, "box.h": { min: 30 } },
	// The waiting spinner is a real 12px ring…
	spinner: { "box.w": { min: 10, max: 16 }, "box.h": { min: 10, max: 16 } },
	// …and it is actually spinning while the flow waits.
	spinnerRunning: true,
	// Instructions + progress hint stay compact (no runaway wrapping).
	hint: { "box.h": { max: 90 } },
	cancelBtn: { "box.w": { min: 40 } },
};

export default {
	"provider-login-device-flow": {
		// DialogFrame portals to body as a fixed layer: screenshot the viewport.
		// Render ENDS in the waiting state so the screenshot shows the dialog.
		capture: "viewport",
		async render(root) {
			await driveToWaiting(root);
		},
		measure() {
			return {
				menuOpened,
				loginCalls,
				cancelCalls,
				spinnerRunning,
				dialogWithinViewport,
				dialogButtonTexts,
				deviceCodePresent,
				instructionsVisible,
				progressVisible,
				elements: {
					dialog: snap.dialog,
					primaryBtn: snap.primaryBtn,
					deviceCode: snap.deviceCode,
					spinner: snap.spinner,
					hint: snap.hint,
					cancelBtn: snap.cancelBtn,
				},
			};
		},
		expect: {
			...waitingExpect,
			// The merge regression: progress must not erase the instructions
			// (device code) the auth event showed.
			instructionsVisible: true,
			progressVisible: true,
		},
	},

	"provider-login-device-flow-cancel": {
		capture: "viewport",
		async render(root) {
			await driveToWaiting(root);
			findDialogCancel()?.click();
			await sleep(700);
			const after = document.querySelector<HTMLElement>(".gui-provider-flow-dialog");
			if (after) {
				const style = getComputedStyle(after);
				afterCancelHidden =
					style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0;
			} else {
				afterCancelHidden = true;
			}
		},
		measure() {
			return {
				menuOpened,
				loginCalls,
				cancelCalls,
				spinnerRunning,
				afterCancelHidden,
				instructionsVisible,
				elements: {
					dialog: snap.dialog,
					cancelBtn: snap.cancelBtn,
				},
			};
		},
		expect: {
			menuOpened: true,
			loginCalls: 1,
			// Reached the waiting state first (instructions survived progress)…
			instructionsVisible: true,
			dialog: { "box.w": { min: 240, max: 520 } },
			cancelBtn: { "box.w": { min: 40 } },
			// …then Cancel round-tripped to the daemon abort and closed it.
			cancelCalls: 1,
			afterCancelHidden: true,
		},
	},
} satisfies Record<string, GuiScenario>;
