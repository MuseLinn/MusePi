import { setLocale } from "@musepi/client-core";
import type { BadgecraftElement } from "@musepi/client-core/src/vendor/badgecraft";
import { AchievementBadgeGallery } from "../../src/plugins/ui-companion/achievement-badge-gallery";
import { clickText, type GuiScenario, mount, sleep } from "../gui-probe-helpers";

async function waitForAllBadges(maxWaitMs = 45000): Promise<{ total: number; resolved: number; errors: string[] }> {
	const t0 = Date.now();
	while (document.body.querySelectorAll("badge-craft").length < 14 && Date.now() - t0 < 10000) {
		await sleep(100);
	}
	const els = Array.from(document.body.querySelectorAll<BadgecraftElement>("badge-craft"));
	const errors: string[] = [];
	const listeners = els.map((el, i) => {
		const onErr = (ev: Event) => {
			errors.push(`#${i}:${String((ev as CustomEvent).detail ?? "error")}`);
		};
		el.addEventListener("error", onErr);
		return () => el.removeEventListener("error", onErr);
	});
	const raceTimeout = sleep(maxWaitMs).then(() => "timeout" as const);
	let resolved = 0;
	await Promise.race([
		Promise.all(
			els.map(async el => {
				try {
					await el.ready;
					resolved += 1;
				} catch (err) {
					errors.push(String(err));
				}
			}),
		),
		raceTimeout,
	]);
	for (const off of listeners) off();
	// Wait until the React bakePending indicator clears or brief settle frames paint.
	for (let i = 0; i < 20; i++) {
		const st = document.body.querySelector<HTMLElement>(".gui-ach-stage");
		if (st?.dataset.bakePending === "false") break;
		await sleep(150);
	}
	await sleep(450);
	return { total: els.length, resolved, errors };
}

export default {
	"achievement-gallery-front": {
		capture: ".gui-ach-dialog",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<AchievementBadgeGallery
					open
					onClose={() => {}}
					initialBadgeId="night_owl"
					initialPose={{ pitch: -5, yaw: -8 }}
				/>,
				root,
			);
			const res = await waitForAllBadges();
			root.dataset.badgeProbe = JSON.stringify(res);
		},
		async measure(body) {
			const tiles = Array.from(body.querySelectorAll<HTMLElement>(".gui-ach-tile"));
			const shapes = tiles.reduce<Record<string, number>>((acc, el) => {
				const s = el.dataset.badgeShape ?? "unknown";
				acc[s] = (acc[s] ?? 0) + 1;
				return acc;
			}, {});
			const stage = body.querySelector<HTMLElement>(".gui-ach-stage");
			const dlg = body.querySelector<HTMLElement>(".gui-ach-dialog");
			const root = body.querySelector<HTMLElement>("#root");
			return {
				dialogH: Math.round(dlg?.getBoundingClientRect().height ?? 0),
				tileCount: tiles.length,
				shapes,
				activeFace: stage?.dataset.activeFace ?? "",
				bakePending: stage?.dataset.bakePending ?? "",
				probe: root?.dataset.badgeProbe ? JSON.parse(root.dataset.badgeProbe) : null,
			};
		},
	},
	"achievement-gallery-side": {
		capture: ".gui-ach-stage",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<AchievementBadgeGallery
					open
					onClose={() => {}}
					initialBadgeId="night_owl"
					initialPose={{ pitch: 0, yaw: 76 }}
				/>,
				root,
			);
			const res = await waitForAllBadges();
			root.dataset.badgeProbe = JSON.stringify(res);
		},
		async measure(body) {
			const stage = body.querySelector<HTMLElement>(".gui-ach-stage");
			const root = body.querySelector<HTMLElement>("#root");
			return {
				activeFace: stage?.dataset.activeFace ?? "",
				bakePending: stage?.dataset.bakePending ?? "",
				probe: root?.dataset.badgeProbe ? JSON.parse(root.dataset.badgeProbe) : null,
			};
		},
	},
	"achievement-gallery-back": {
		capture: ".gui-ach-stage",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<AchievementBadgeGallery
					open
					onClose={() => {}}
					initialBadgeId="night_owl"
					initialPose={{ pitch: -5, yaw: 172 }}
				/>,
				root,
			);
			const res = await waitForAllBadges();
			root.dataset.badgeProbe = JSON.stringify(res);
		},
		async measure(body) {
			const stage = body.querySelector<HTMLElement>(".gui-ach-stage");
			const root = body.querySelector<HTMLElement>("#root");
			return {
				activeFace: stage?.dataset.activeFace ?? "",
				bakePending: stage?.dataset.bakePending ?? "",
				probe: root?.dataset.badgeProbe ? JSON.parse(root.dataset.badgeProbe) : null,
			};
		},
	},
	"achievement-gallery-locked": {
		capture: ".gui-ach-dialog",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<AchievementBadgeGallery
					open
					onClose={() => {}}
					initialBadgeId="streak_100"
					initialPose={{ pitch: -5, yaw: -8 }}
				/>,
				root,
			);
			await waitForAllBadges();
			await clickText(document.body, "button", "预览未获得");
			await sleep(2500);
			const res = await waitForAllBadges();
			root.dataset.badgeProbe = JSON.stringify(res);
		},
		async measure(body) {
			const root = body.querySelector<HTMLElement>("#root");
			return {
				lockedTiles: body.querySelectorAll(".gui-ach-tile.is-locked").length,
				progressRings: body.querySelectorAll(".gui-ach-tile__ring").length,
				probe: root?.dataset.badgeProbe ? JSON.parse(root.dataset.badgeProbe) : null,
			};
		},
	},
} satisfies Record<string, GuiScenario>;
