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
import { clickText, focusAndRead, mount, readElement, sleep, typeInto } from "../gui-probe-helpers";

type Listener = (event: never) => void;
const listeners = new Set<Listener>();
let loginCalls = 0;
let cancelCalls = 0;
let importCalls = 0;
let footerRightAligned = false;
let focusRingClear = false;
let submitDisabledBeforeType = false;
let importFooterRightAligned = false;
let rejectLogin: ((error: Error) => void) | null = null;
let menuOpened = false;
let preAuthSpinner = false;
let deviceCodePresent = false;
let deviceCodeCentered = false;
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
						{
							id: "opencode-go",
							name: "OpenCode Go",
							modelCount: 3,
							models: ["muse-ember-1.1-free"],
							configured: false,
						},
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
			case "providers.importApiKey":
				importCalls++;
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
	importCalls = 0;
	footerRightAligned = false;
	focusRingClear = false;
	submitDisabledBeforeType = false;
	importFooterRightAligned = false;
	rejectLogin = null;
	listeners.clear();
	snap = { dialog: null, primaryBtn: null, deviceCode: null, spinner: null, hint: null, cancelBtn: null };
	deviceCodePresent = false;
	preAuthSpinner = false;
	deviceCodeCentered = false;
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
	// Pre-auth moment: dialog is already open (title + cancel) and must show
	// the waiting spinner, not a blank shell, before the auth event lands.
	preAuthSpinner =
		document.querySelector(".gui-provider-flow-dialog .gui-flow-spinner") !== null &&
		document.querySelector(".gui-provider-flow-dialog .gui-btn-primary") === null;

	// Daemon side of the device flow — emitted BACK-TO-BACK in one tick,
	// exactly like the real login (onAuth then onProgress adjacent calls).
	// The previous latest-event-state consumption lost the auth envelope in
	// this batch, leaving a bare progress line on screen.
	emit("provider-auth", {
		providerId: "opencode-go",
		url: "https://opencode.ai/console/device?user_code=ABCD-EFGH",
		userCode: "ABCD-EFGH",
		instructions: "Open this URL, confirm the code ABCD-EFGH matches, and pick the workspace to sign in to.",
	});
	emit("provider-progress", {
		providerId: "opencode-go",
		message: "Waiting for OpenCode Console approval...",
	});
	await sleep(600);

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
	// The code chip is the dialog's focal object: centered on the dialog's
	// horizontal axis (16px tolerance for rounding), not parked at the left.
	const chipRect = document.querySelector(".gui-device-code")?.getBoundingClientRect();
	deviceCodeCentered =
		chipRect !== undefined &&
		rect !== undefined &&
		Math.abs(chipRect.left + chipRect.width / 2 - (rect.left + rect.width / 2)) <= 16;
	// Progress rides the waiting row now (spinner + message), not a second hint.
	progressVisible = (dialog?.textContent ?? "").includes("Waiting for OpenCode Console approval");
	// Footer contract: Cancel then primary, pinned right with ring clearance
	// inside the dialog padding (the old bottom-left row clipped the ring).
	const cancelEl = findDialogCancel();
	const primaryEl = document.querySelector<HTMLElement>(".gui-provider-flow-dialog .gui-btn-primary");
	const cancelRect = cancelEl?.getBoundingClientRect();
	const primaryRect = primaryEl?.getBoundingClientRect();
	// Right-pinned means the primary's right edge sits at the dialog padding
	// (24px), not merely right of Cancel: a left-aligned footer satisfies
	// the order check but lands ~200px short of the edge.
	footerRightAligned =
		cancelRect !== undefined &&
		primaryRect !== undefined &&
		rect !== undefined &&
		primaryRect.left >= cancelRect.right &&
		primaryRect.right <= rect.right - 12 &&
		primaryRect.right >= rect.right - 40;
	if (cancelEl && rect) {
		await focusAndRead(cancelEl);
		const focused = cancelEl.getBoundingClientRect();
		focusRingClear =
			focused.left >= rect.left + 12 && rect.bottom - focused.bottom >= 12 && focused.right <= rect.right - 12;
	}
	spinnerRunning = document
		.getAnimations()
		.some(
			a =>
				((a as unknown as { animationName?: string }).animationName ?? "").includes("spin") &&
				a.playState === "running",
		);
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
	// The waiting spinner is a real 12px ring (17px incl. border/ring paint)…
	spinner: { "box.w": { min: 10, max: 20 }, "box.h": { min: 10, max: 20 } },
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
				preAuthSpinner,
				loginCalls,
				cancelCalls,
				spinnerRunning,
				dialogWithinViewport,
				dialogButtonTexts,
				deviceCodePresent,
				deviceCodeCentered,
				footerRightAligned,
				focusRingClear,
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
			// No blank shell before the auth event: spinner already showing.
			preAuthSpinner: true,
			// The merge regression: progress must not erase the instructions
			// (device code) the auth event showed.
			instructionsVisible: true,
			progressVisible: true,
			// Footer: Cancel + primary pinned right, focus ring clear of the edges.
			footerRightAligned: true,
			focusRingClear: true,
			deviceCodeCentered: true,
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
				preAuthSpinner,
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

	"provider-api-key-import-flow": {
		capture: "viewport",
		async render(root) {
			loginCalls = 0;
			cancelCalls = 0;
			importCalls = 0;
			listeners.clear();
			await mount(<ModelSettingsPage rpc={rpc} sessionId={null} />, root);
			await sleep(400);
			await clickText(document.body, "button", "供应商");
			await sleep(400);

			const moreBtn = document.querySelector<HTMLElement>(".gui-provider-card .gui-btn--icon");
			moreBtn?.click();
			await sleep(350);
			const importItem = [...document.querySelectorAll<HTMLElement>(".gui-creds-menu button")].find(b =>
				(b.textContent ?? "").includes("API"),
			);
			importItem?.click();
			await sleep(450);

			const input = document.querySelector<HTMLInputElement>('input[type="password"]');
			const dialog = input?.closest<HTMLElement>(".gui-provider-flow-dialog") ?? null;
			const submitBtn = [...(dialog?.querySelectorAll<HTMLElement>("button") ?? [])].find(b =>
				(b.textContent ?? "").includes("导入"),
			);
			submitDisabledBeforeType = submitBtn?.hasAttribute("disabled") ?? false;
			const cancelBtn = [...(dialog?.querySelectorAll<HTMLElement>("button") ?? [])].find(b =>
				(b.textContent ?? "").includes("取消"),
			);
			const sRect = submitBtn?.getBoundingClientRect();
			const cRect = cancelBtn?.getBoundingClientRect();
			const dRect = dialog?.getBoundingClientRect();
			importFooterRightAligned =
				sRect !== undefined &&
				cRect !== undefined &&
				dRect !== undefined &&
				sRect.left >= cRect.right &&
				sRect.right <= dRect.right - 12 &&
				sRect.right >= dRect.right - 40;
			snap = {
				dialog: readElement(dialog),
				primaryBtn: readElement(submitBtn ?? null),
				deviceCode: null,
				spinner: null,
				hint: null,
				cancelBtn: readElement(cancelBtn ?? null),
			};

			if (input) await typeInto(input, "sk-test-key");
			await sleep(200);
			submitBtn?.click();
			await sleep(400);
		},
		measure() {
			return {
				submitDisabledBeforeType,
				importFooterRightAligned,
				importCalls,
				elements: {
					dialog: snap.dialog,
					primaryBtn: snap.primaryBtn,
					cancelBtn: snap.cancelBtn,
				},
			};
		},
		expect: {
			// Footer contract on the import dialog too: submit disabled until a
			// key is typed, Cancel + 导入 pinned right, import round-trips once.
			submitDisabledBeforeType: true,
			importFooterRightAligned: true,
			importCalls: 1,
			dialog: { "box.w": { min: 240, max: 520 } },
			primaryBtn: { "box.w": { min: 44 } },
			cancelBtn: { "box.w": { min: 40 } },
		},
	},
} satisfies Record<string, GuiScenario>;
