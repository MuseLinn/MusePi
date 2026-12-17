/**
 * Startup splash (#W491): the real `StartupSplash` in the real stylesheet across
 * its stage / recovery / ready states, so the string geometry, state
 * attributes and recovery controls are measured rather than eyeballed.
 *
 * Run at desktop and narrow widths, light and dark:
 *   bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/w491-splash.tsx --theme dark,light --width 1180 --height 900
 */
import {
	type BootPhase,
	type BootStatus,
	StartupSplash,
} from "@musepi/client-ui-layout/src/client/StartupSplash";
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

function Scene({ phase, status, ready }: { phase?: BootPhase; status?: BootStatus; ready?: boolean }): ReactNode {
	return (
		<div
			style={{
				width: "100vw",
				height: "100vh",
				display: "flex",
				background: "var(--color-bg)",
			}}
		>
			<StartupSplash phase={phase} status={status} ready={ready} />
		</div>
	);
}

function measure(body: ParentNode) {
	const q = (sel: string) => body.querySelector<HTMLElement>(sel);
	const box = (sel: string) => {
		const el = q(sel);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return {
			x: Math.round(r.x * 10) / 10,
			y: Math.round(r.y * 10) / 10,
			w: Math.round(r.width * 10) / 10,
			h: Math.round(r.height * 10) / 10,
		};
	};
	const root = q(".gui-splash");
	const bead = box(".gui-splash-string-bead");
	const trail = box(".gui-splash-string-trail");
	const noteEls = [...body.querySelectorAll<HTMLElement>(".gui-splash-string-note")];
	const noteCenters = noteEls.map(note => {
		const r = note.getBoundingClientRect();
		return Math.round((r.x + r.width / 2) * 10) / 10;
	});
	const beadCenter = bead ? Math.round((bead.x + bead.w / 2) * 10) / 10 : null;
	const stage = root?.getAttribute("data-splash-stage") ?? null;
	const noteForStage = stage !== null ? (noteCenters[Number(stage)] ?? null) : null;
	const trailEnd = trail ? Math.round((trail.x + trail.w) * 10) / 10 : null;
	return {
		stage,
		state: root?.getAttribute("data-splash-state") ?? null,
		phase: root?.getAttribute("data-splash-phase") ?? null,
		noteCount: noteEls.length,
		reached: body.querySelectorAll(".gui-splash-string-note--reached").length,
		recoveryButtons: body.querySelectorAll(".gui-splash-recovery button").length,
		noteCenters,
		bead,
		trail,
		beadCenter,
		noteForStage,
		beadOnNote: beadCenter !== null && noteForStage !== null && Math.abs(beadCenter - noteForStage) < 0.6,
		trailEndsAtBead: trailEnd !== null && beadCenter !== null && Math.abs(trailEnd - beadCenter) < 1.5,
		track: box(".gui-splash-string-track"),
		statusText: [...body.querySelectorAll(".gui-splash-status .gui-status-text-current")]
			.map(node => (node.textContent ?? "").trim())
			.filter(Boolean)
			.join(" | "),
		progressHasValue: q("progress")?.hasAttribute("value") ?? null,
		orbReady: q(".gui-splash-orb--ready") !== null,
		orbBox: box(".gui-splash-orb"),
		wordmark: box(".gui-splash-wordmark"),
		splashBox: box(".gui-splash"),
	};
}

const base = {
	capture: ".gui-splash",
	async render(root: HTMLElement) {
		await mount(<Scene phase="probe" />, root);
		await new Promise(resolve => setTimeout(resolve, 760));
	},
	measure,
};

export default {
	"splash-probe": {
		...base,
		async render(root) {
			await mount(<Scene phase="probe" />, root);
			await new Promise(resolve => setTimeout(resolve, 760));
		},
		expect: {
			stage: "0",
			state: "booting",
			phase: "probe",
			noteCount: 5,
			reached: 1,
			recoveryButtons: 0,
			beadOnNote: true,
			trailEndsAtBead: true,
			progressHasValue: false,
			orbReady: false,
		},
	},
	"splash-gate": {
		...base,
		async render(root) {
			await mount(<Scene phase="gate" />, root);
			await new Promise(resolve => setTimeout(resolve, 760));
		},
		expect: {
			stage: "3",
			state: "booting",
			phase: "gate",
			reached: 4,
			beadOnNote: true,
			trailEndsAtBead: true,
			recoveryButtons: 0,
		},
	},
	"splash-compose": {
		...base,
		async render(root) {
			await mount(<Scene phase="compose" />, root);
			await new Promise(resolve => setTimeout(resolve, 760));
		},
		expect: {
			stage: "4",
			state: "booting",
			phase: "compose",
			reached: 5,
			beadOnNote: true,
			trailEndsAtBead: true,
			recoveryButtons: 0,
		},
	},
	"splash-compose-stalled": {
		...base,
		async render(root) {
			await mount(<Scene phase="compose" status="stalled" />, root);
			await new Promise(resolve => setTimeout(resolve, 760));
		},
		expect: {
			stage: "4",
			state: "stalled",
			reached: 5,
			recoveryButtons: 2,
			beadOnNote: true,
			trailEndsAtBead: true,
		},
	},
	"splash-ready": {
		...base,
		async render(root) {
			await mount(<Scene phase="compose" ready />, root);
			await new Promise(resolve => setTimeout(resolve, 760));
		},
		expect: {
			stage: "4",
			state: "ready",
			reached: 5,
			orbReady: true,
			beadOnNote: true,
			trailEndsAtBead: true,
			recoveryButtons: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
