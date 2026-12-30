/**
 * Routine editor (W470): the new/edit dialog's visual hierarchy, balanced
 * columns, sticky header/footer, internal scroller, shared Checkbox and the
 * add-trigger menu. Renders the real `CronEditor` against the real desktop
 * stylesheets with a stub RPC (no daemon calls on open).
 *
 * Runs at desktop (>=1100px: two columns) and narrow (<1100px: one column)
 * widths. Layout assertions adapt to the active viewport width instead of
 * hard-coding one form factor.
 */
import { CronEditor } from "../../src/plugins/scheduled-tasks/ScheduledTasksPage";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

const stubRpc = {
	request(method: string): Promise<unknown> {
		if (method === "models.listAvailable") return Promise.resolve([]);
		if (method === "cron.nextRuns") return Promise.resolve({ runs: [] });
		return Promise.resolve({});
	},
};

const mixedTask = {
	id: "cron-1",
	name: "每日检查",
	enabled: true,
	prompt: "检查队列并总结昨日失败的任务。",
	cwd: "/repo",
	triggers: [
		{
			kind: "schedule",
			schedule: { kind: "daily", times: ["09:00", "18:30"], timezone: "Asia/Shanghai" },
		},
		{ kind: "watch", watch: { kind: "files", paths: ["/repo/CHANGELOG.md"] }, everyMinutes: 15 },
	],
	state: { createdAt: 1 },
};

const longTask = {
	id: "cron-2",
	name: "发布前巡检",
	enabled: true,
	prompt: "检查发布分支、依赖与变更日志，整理一份发布前检查清单。",
	cwd: "/repo",
	triggers: [
		{ kind: "schedule", schedule: { kind: "cron", cron: "*/30 9-18 * * 1-5" } },
		{ kind: "watch", watch: { kind: "files", paths: ["/repo/CHANGELOG.md"] }, everyMinutes: 15 },
		{ kind: "chat", fromBotId: "hagen", contains: ["deploy", "release"] },
		{ kind: "webhook", contains: ["push"] },
		{ kind: "git", where: { action: ["opened"] } },
	],
	state: { createdAt: 1 },
};

function editor(task: unknown) {
	return (
		<CronEditor open rpc={stubRpc as never} task={task as never} busy={false} onCancel={() => {}} onSave={() => {}} />
	);
}

function rectOf(
	el: Element | null,
): { top: number; bottom: number; left: number; right: number; w: number; h: number } | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height };
}

function readLayout(): Record<string, unknown> {
	const dialog = document.querySelector<HTMLElement>(".gui-cron-dialog");
	const scroller = document.querySelector<HTMLElement>(".gui-cron-form-scroll");
	const head = document.querySelector<HTMLElement>(".gui-cron-head");
	const foot = document.querySelector<HTMLElement>(".gui-cron-form-foot");
	const title = document.querySelector<HTMLElement>(".gui-cron-title");
	const desc = document.querySelector<HTMLElement>(".gui-cron-desc");
	const left = document.querySelector<HTMLElement>('[data-cron-col="basics"]');
	const right = document.querySelector<HTMLElement>('[data-cron-col="triggers"]');
	const dialogBox = rectOf(dialog);
	const leftBox = rectOf(left);
	const rightBox = rectOf(right);
	const wide = window.innerWidth >= 1100;
	const sideBySide =
		leftBox !== null &&
		rightBox !== null &&
		rightBox.left >= leftBox.right - 1 &&
		Math.abs(leftBox.top - rightBox.top) <= 2;
	const stacked =
		leftBox !== null &&
		rightBox !== null &&
		rightBox.top >= leftBox.bottom - 1 &&
		Math.abs(leftBox.left - rightBox.left) <= 1;
	const checkboxes = [...document.querySelectorAll<HTMLElement>(".gui-cron-dialog [role='checkbox']")];
	// Layout height (offsetHeight), not the transformed rect: the dialog's
	// entrance scales the panel while it settles, and a mid-animation rect
	// read 30px for a 32px target once under load.
	const checkboxBoxes = checkboxes.map(el => ({ height: el.offsetHeight }));
	const minCheckboxHeight = checkboxBoxes.length ? Math.min(...checkboxBoxes.map(b => b.height)) : 0;
	const coarse = window.matchMedia("(pointer: coarse)").matches;
	const scrollerStyle = scroller ? getComputedStyle(scroller) : null;
	const footBox = rectOf(foot);
	const headBox = rectOf(head);
	const titleBox = rectOf(title);
	const dialogStyle = dialog ? getComputedStyle(dialog) : null;
	return {
		viewport: { w: window.innerWidth, h: window.innerHeight },
		dialog: dialogBox,
		head: headBox,
		foot: footBox,
		scroller: scroller
			? {
					box: rectOf(scroller),
					scrollTop: scroller.scrollTop,
					scrollHeight: scroller.scrollHeight,
					clientHeight: scroller.clientHeight,
					clientWidth: scroller.clientWidth,
					scrollWidth: scroller.scrollWidth,
					overflowY: scrollerStyle?.overflowY ?? "",
					overflowX: scrollerStyle?.overflowX ?? "",
				}
			: null,
		title: title ? { text: (title.textContent ?? "").trim(), box: titleBox } : null,
		desc: desc ? { text: (desc.textContent ?? "").trim(), box: rectOf(desc) } : null,
		columns: { sideBySide, stacked, left: leftBox, right: rightBox },
		wide,
		responsiveColumns: wide ? sideBySide : stacked,
		nativeCheckboxes: countAll(document, ".gui-cron-dialog input[type='checkbox']"),
		sharedCheckboxes: checkboxes.length,
		checkboxNames: checkboxes.map(el => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim()),
		checkboxChecked: checkboxes.map(el => el.getAttribute("aria-checked")),
		checkboxMinHeight: Math.round(minCheckboxHeight),
		checkboxTargetOk: minCheckboxHeight >= (coarse ? 44 : 32) - 0.5,
		checkboxStyled: checkboxes[0]
			? (() => {
					const box = checkboxes[0].querySelector<HTMLElement>(".gui-checkbox-box");
					if (!box) return false;
					const s = getComputedStyle(box);
					return parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== "none";
				})()
			: false,
		fitsViewport:
			dialogBox !== null &&
			dialogBox.top >= 0 &&
			dialogBox.left >= 0 &&
			dialogBox.bottom <= window.innerHeight + 1 &&
			dialogBox.right <= window.innerWidth + 1,
		noHorizontalOverflow:
			dialog !== null &&
			dialogBox !== null &&
			scroller !== null &&
			dialog.scrollWidth <= dialog.clientWidth + 1 &&
			scroller.scrollWidth <= scroller.clientWidth + 1,
		footerVisible: footBox !== null && dialogBox !== null && footBox.bottom <= dialogBox.bottom + 1 && footBox.h > 36,
		headerVisible: headBox !== null && titleBox !== null && titleBox.h > 0 && headBox.h > 32,
		titlePresent: title !== null && (title.textContent ?? "").trim().length > 0,
		descPresent: desc !== null && (desc.textContent ?? "").trim().length > 0,
		dialogWidth: dialogBox ? Math.round(dialogBox.w) : 0,
		dialogHeight: dialogBox ? Math.round(dialogBox.h) : 0,
		dialogRadius: dialogStyle?.borderRadius ?? "",
		scrollerFlex: scrollerStyle?.flex ?? "",
		footerInsideDialog:
			footBox !== null &&
			dialogBox !== null &&
			footBox.top > dialogBox.top &&
			footBox.bottom <= dialogBox.bottom + 1,
	};
}

const layoutExpect = {
	responsiveColumns: true,
	nativeCheckboxes: 0,
	sharedCheckboxes: 2,
	checkboxTargetOk: true,
	checkboxStyled: true,
	fitsViewport: true,
	noHorizontalOverflow: true,
	footerVisible: true,
	headerVisible: true,
	titlePresent: true,
	descPresent: true,
	footerInsideDialog: true,
};

const scenarios = {
	"scheduled-editor": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(650);
		},
		async measure() {
			return { ...readLayout() };
		},
		expect: layoutExpect,
	},
	"scheduled-editor-long": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(longTask), root);
			await sleep(650);
			const scroller = document.querySelector<HTMLElement>(".gui-cron-form-scroll");
			if (scroller) {
				scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) * 0.45);
				scroller.dispatchEvent(new Event("scroll"));
			}
			await sleep(120);
		},
		async measure() {
			const base = readLayout();
			const scroller = document.querySelector<HTMLElement>(".gui-cron-form-scroll");
			const head = document.querySelector<HTMLElement>(".gui-cron-head");
			const foot = document.querySelector<HTMLElement>(".gui-cron-form-foot");
			const headBox = rectOf(head);
			const footBox = rectOf(foot);
			const dialogBox = rectOf(document.querySelector(".gui-cron-dialog"));
			return {
				...base,
				scrolled: scroller ? scroller.scrollTop > 0 : false,
				contentScrolls: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
				headStillAtTop:
					headBox !== null &&
					base.head !== null &&
					Math.abs(headBox.top - (base.head as { top: number }).top) <= 1,
				footStillAtBottom:
					footBox !== null &&
					base.foot !== null &&
					Math.abs(footBox.bottom - (base.foot as { bottom: number }).bottom) <= 1 &&
					dialogBox !== null &&
					footBox.bottom <= dialogBox.bottom + 1,
			};
		},
		expect: {
			...layoutExpect,
			scrolled: true,
			contentScrolls: true,
			headStillAtTop: true,
			footStillAtBottom: true,
		},
	},
	"scheduled-editor-addmenu": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(650);
			const add = document.querySelector<HTMLElement>("[data-cron-trigger-add]");
			// At narrow widths the add button sits below the fold (single-column
			// form): bring it into view first, as a user would before clicking.
			add?.scrollIntoView({ block: "center" });
			await sleep(120);
			add?.click();
			await sleep(400);
		},
		async measure() {
			const menu = document.querySelector<HTMLElement>(".gui-cron-trigger-menu");
			const menuBox = rectOf(menu);
			return {
				menuPresent: menu !== null,
				menuPresets: countAll(document, ".gui-cron-trigger-menu .gui-cron-trigger-preset"),
				menuFitsViewport:
					menuBox !== null &&
					menuBox.top >= 0 &&
					menuBox.left >= 0 &&
					menuBox.bottom <= window.innerHeight + 1 &&
					menuBox.right <= window.innerWidth + 1,
				menuScrollable: menu
					? (() => {
							const scroll = menu.querySelector<HTMLElement>(".gui-menu-scroll");
							if (!scroll) return false;
							const s = getComputedStyle(scroll);
							return s.overflowY === "auto" || s.overflowY === "scroll";
						})()
					: false,
				menuBox: menuBox
					? {
							top: Math.round(menuBox.top),
							bottom: Math.round(menuBox.bottom),
							left: Math.round(menuBox.left),
							right: Math.round(menuBox.right),
							w: Math.round(menuBox.w),
							h: Math.round(menuBox.h),
						}
					: null,
				viewport: { w: window.innerWidth, h: window.innerHeight },
			};
		},
		expect: { menuPresent: true, menuPresets: 6, menuFitsViewport: true },
	},
	"scheduled-editor-checkbox": {
		capture: ".gui-cron-dialog",
		async render(root: HTMLElement) {
			await mount(editor(mixedTask), root);
			await sleep(650);
			const box = document.querySelector<HTMLElement>(".gui-cron-form-foot [role='checkbox']");
			box?.click();
			await sleep(100);
			box?.focus();
			await sleep(80);
		},
		async measure() {
			const base = readLayout();
			const first = document.querySelector<HTMLElement>(".gui-cron-form-foot [role='checkbox']");
			const box = first?.querySelector<HTMLElement>(".gui-checkbox-box");
			const s = box ? getComputedStyle(box) : null;
			const b = first ? getComputedStyle(first) : null;
			return {
				...base,
				firstCheckedAfterClick: first?.getAttribute("aria-checked") ?? null,
				focusVisible: first?.matches(":focus-visible") ?? false,
				focusRing:
					(s !== null && (parseFloat(s.outlineWidth) > 0 || s.outlineStyle !== "none")) ||
					(b !== null &&
						(b.boxShadow !== "none" || (parseFloat(b.outlineWidth) > 0 && b.outlineStyle !== "none"))),
			};
		},
		expect: {
			...layoutExpect,
			firstCheckedAfterClick: "false",
			focusVisible: true,
			focusRing: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
