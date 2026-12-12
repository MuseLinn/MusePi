import { useRef, useState } from "react";
import { ImageLightbox, Markdown, unmarkImageOrigin } from "@musepi/client-core";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const DATA =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='520'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%23c8643c'/%3E%3Cstop offset='1' stop-color='%233c6ac8'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='800' height='520' fill='url(%23g)'/%3E%3C/svg%3E";

/** Mirrors the Transcript host wiring: VT open/close around the lightbox,
 *  origin restored in the close transition's `onFinished`. */
function Host() {
	const [open, setOpen] = useState(false);
	const thumbRef = useRef<HTMLImageElement | null>(null);
	const openPreview = (): void => {
		const el = thumbRef.current;
		if (el) morphSurfaceFrom(el, "transcript-image", () => setOpen(true), { surfaceOnly: true });
		else setOpen(true);
	};
	const closePreview = (): void => {
		const stage = document.querySelector<HTMLElement>("[data-image-stage]");
		const el = thumbRef.current;
		if (stage && el) {
			morphSurfaceBack(stage, el, "transcript-image", () => setOpen(false), {
				surfaceOnly: true,
				onFinished: () => unmarkImageOrigin(),
			});
		} else {
			unmarkImageOrigin();
			setOpen(false);
		}
	};
	return (
		<div style={{ padding: 40 }}>
			<img
				ref={thumbRef}
				data-probe-thumb=""
				src={DATA}
				alt="probe"
				onClick={openPreview}
				style={{ width: 220, height: 143, display: "block", cursor: "zoom-in" }}
			/>
			<ImageLightbox
				items={[{ src: DATA, alt: "probe" }]}
				index={open ? 0 : null}
				originEl={thumbRef.current}
				stageName="transcript-image"
				onClose={closePreview}
				onIndexChange={() => {}}
			/>
		</div>
	);
}

type RectLike = { left: number; top: number; width: number; height: number };

/** WAAPI host (no stage name): retained state so the close flight can
 *  play, origin re-measured at close — the composer pattern. */
function WaapiHost() {
	const [state, setState] = useState<{ open: boolean; rect: RectLike | null } | null>(null);
	const thumbRef = useRef<HTMLImageElement | null>(null);
	const openPreview = (): void => {
		const el = thumbRef.current;
		setState({ open: true, rect: el?.getBoundingClientRect() ?? null });
	};
	const closePreview = (): void => {
		const el = thumbRef.current;
		setState(prev => (prev ? { open: false, rect: el?.getBoundingClientRect() ?? prev.rect } : prev));
	};
	return (
		<div style={{ padding: 40 }}>
			<img
				ref={thumbRef}
				data-probe-thumb=""
				src={DATA}
				alt="probe"
				onClick={openPreview}
				style={{ width: 220, height: 220, display: "block", cursor: "zoom-in", objectFit: "cover" }}
			/>
			<ImageLightbox
				items={[{ src: DATA, alt: "probe" }]}
				index={state?.open ? 0 : null}
				originRect={state?.rect ?? null}
				originEl={thumbRef.current}
				onClose={closePreview}
				onIndexChange={() => {}}
			/>
		</div>
	);
}

/** Prose-image host: the assistant-reply wiring (Markdown +
 *  onImagePreview) with the hit recorded in the DOM for measurement. */
function MdPreviewHost() {
	const [hit, setHit] = useState("");
	return (
		<div style={{ padding: 40 }}>
			<Markdown
				text={'```ui\nroot = Stack([Image("https://example.com/a.png", "shot alt", "cap")])\n```'}
				onImagePreview={img => setHit(img.alt)}
			/>
			{hit ? <div data-probe-hit="">{hit}</div> : null}
		</div>
	);
}

function pseudoSample(name: string): { opacity: number; animationName: string } {
	const style = getComputedStyle(document.documentElement, name);
	return { opacity: Number(style.opacity), animationName: style.animationName };
}

export default {
	"image-lightbox-vt": {
		capture: ".tr-img-lb",
		async render(root: HTMLElement) {
			await mount(<Host />, root);
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>("[data-probe-thumb]")!;
			const live = () => {
				const backdrop = body.querySelector<HTMLElement>(".tr-img-lb-backdrop");
				return {
					vtClass: document.documentElement.classList.contains("gui-view-transition"),
					originHidden: thumb.hasAttribute("data-image-origin-hidden"),
					backdropPresent: backdrop !== null,
					backdropStatic: backdrop?.classList.contains("tr-img-lb-backdrop--static") ?? false,
					backdropAnim: backdrop ? getComputedStyle(backdrop).animationName : "gone",
					backdropOpacity: backdrop ? Number(getComputedStyle(backdrop).opacity) : -1,
				};
			};
			const pseudos = () => ({
				backdropNew: pseudoSample("::view-transition-new(transcript-image-backdrop)"),
				chromeNew: pseudoSample("::view-transition-new(transcript-image-chrome)"),
				backdropOld: pseudoSample("::view-transition-old(transcript-image-backdrop)"),
				chromeOld: pseudoSample("::view-transition-old(transcript-image-chrome)"),
			});

			// Snapshot capture delays the VT timeline by an unbounded-feeling
			// margin on a full stylesheet, so fixed sleeps sample the wrong
			// frame: poll the pseudo animations' own clocks instead.
			const waitForPseudoTime = async (needle: string, minMs: number): Promise<void> => {
				const started = performance.now();
				while (performance.now() - started < 4000) {
					const anim = document
						.getAnimations()
						.find(a =>
							(a.effect as unknown as { pseudoElement?: string | null } | null)?.pseudoElement?.includes(
								needle,
							),
						);
					if (anim && anim.currentTime !== null && Number(anim.currentTime) > minMs) return;
					await sleep(16);
				}
			};

			thumb.click();
			await waitForPseudoTime("view-transition-new(transcript-image-backdrop)", 150);
			const mid = pseudos();
			const midLive = live();
			await sleep(500);
			const settled = live();

			const buttons = Array.from(body.querySelectorAll<HTMLElement>(".tr-img-lb-actions button"));
			buttons[buttons.length - 1]?.click();
			await waitForPseudoTime("view-transition-old(transcript-image-backdrop)", 150);
			const closeMid = pseudos();
			const closeMidLive = live();
			await sleep(600);
			const closed = live();

			// Reopen so the screenshot shows the settled preview.
			thumb.click();
			await sleep(500);

			return {
				vtSupported: typeof document.startViewTransition === "function",
				midVtClass: midLive.vtClass,
				midBackdropAnim: mid.backdropNew.animationName,
				midChromeAnim: mid.chromeNew.animationName,
				midBackdropOpacity: mid.backdropNew.opacity,
				midChromeOpacity: mid.chromeNew.opacity,
				midChromeLagging: mid.chromeNew.opacity < mid.backdropNew.opacity - 0.2,
				midOriginHidden: midLive.originHidden,
				midBackdropStatic: midLive.backdropStatic,
				settledOriginHidden: settled.originHidden,
				settledBackdropAnim: settled.backdropAnim,
				settledBackdropOpacity: settled.backdropOpacity,
				closeMidBackdropOpacity: closeMid.backdropOld.opacity,
				closeMidChromeOpacity: closeMid.chromeOld.opacity,
				closeChromeGone: closeMid.chromeOld.opacity < closeMid.backdropOld.opacity,
				closeMidOriginHidden: closeMidLive.originHidden,
				closedOriginHidden: closed.originHidden,
				closedBackdropPresent: closed.backdropPresent,
			};
		},
		expect: {
			vtSupported: true,
			midVtClass: true,
			midBackdropAnim: "tr-img-lb-in",
			midChromeAnim: "tr-img-lb-in",
			midBackdropOpacity: { min: 0.2, max: 0.97 },
			midChromeLagging: true,
			midOriginHidden: true,
			midBackdropStatic: true,
			settledOriginHidden: true,
			settledBackdropAnim: "none",
			settledBackdropOpacity: 1,
			closeMidBackdropOpacity: { min: 0.05, max: 0.97 },
			closeMidChromeOpacity: { min: 0, max: 0.5 },
			closeChromeGone: true,
			closeMidOriginHidden: true,
			closedOriginHidden: false,
			closedBackdropPresent: false,
		},
	},
	"image-lightbox-waapi-flight": {
		capture: ".tr-img-lb",
		async render(root: HTMLElement) {
			await mount(<WaapiHost />, root);
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>("[data-probe-thumb]")!;
			let diag = "not-sampled";
			const frameEl = (): HTMLElement | null => body.querySelector<HTMLElement>(".tr-img-lb-frame");
			// Fixed-time sampling: the flight starts within a frame or two
			// of the click (cached image), so sleeps land mid-flight
			// reliably; polling by animation clock overshot in headless.
			const sampleFlight = () => {
				const frame = frameEl();
				if (!frame) return { scaleX: 0, scaleY: 0, width: 0, aspect: 0, transform: "none", clipPath: "none" };
				const frameAnims = frame.getAnimations();
				diag = frameAnims
					.map(a => `${a.playState}@${String(a.currentTime)}/${a.effect?.getTiming().duration}`)
					.join(",");
				const style = getComputedStyle(frame);
				const matrix = /matrix\(([^)]+)\)/.exec(style.transform)?.[1] ?? "";
				const [a = 0, b = 0, c = 0, d = 0] = matrix.split(",").map(Number);
				const rect = frame.getBoundingClientRect();
				return {
					scaleX: Math.hypot(a, b),
					scaleY: Math.hypot(c, d),
					width: rect.width,
					aspect: rect.height > 0 ? rect.width / rect.height : 0,
					transform: style.transform,
					clipPath: style.clipPath,
				};
			};

			thumb.click();
			await sleep(50);
			await sleep(70);
			const mid = sampleFlight();
			const midDiag = diag;

			// Close mid-open-flight: the reverse must turn around from the
			// current visual rect, uniformly scaled, shrinking homeward.
			const buttons = Array.from(body.querySelectorAll<HTMLElement>(".tr-img-lb-actions button"));
			buttons[buttons.length - 1]?.click();
			await sleep(50);
			const rev1 = sampleFlight();
			await sleep(90);
			const rev2 = sampleFlight();
			await sleep(700);
			const settled = {
				backdropPresent: body.querySelector(".tr-img-lb-backdrop") !== null,
				originHidden: thumb.hasAttribute("data-image-origin-hidden"),
				veilPresent: body.querySelector(".tr-img-lb-veil") !== null,
			};

			thumb.click();
			await sleep(600);

			const uniform = (s: { scaleX: number; scaleY: number }): boolean =>
				Math.abs(s.scaleX - s.scaleY) / Math.max(s.scaleX, s.scaleY) < 0.02;
			return {
				waapiScaleUniform: uniform(mid),
				waapiScaleX: mid.scaleX,
				waapiScaleY: mid.scaleY,
				waapiTransform: mid.transform.slice(0, 120),
				waapiClip: mid.clipPath.slice(0, 120),
				waapiDiag: midDiag.slice(0, 200),
				waapiRectAspect: mid.aspect,
				revScaleUniform: uniform(rev1),
				revShrinking: rev2.width < rev1.width,
				// Restarting from the stage layout would put rev1 near the
				// full layout width (≥1.28× the mid sample); a mid-flight
				// turn stays within the progress made since the sample.
				revFromMidFlight: rev1.width < mid.width * 1.15,
				settledBackdropPresent: settled.backdropPresent,
				settledOriginHidden: settled.originHidden,
				settledVeilPresent: settled.veilPresent,
			};
		},
		expect: {
			waapiScaleUniform: true,
			waapiRectAspect: { min: 1.48, max: 1.6 },
			revScaleUniform: true,
			revShrinking: true,
			revFromMidFlight: true,
			settledBackdropPresent: false,
			settledOriginHidden: false,
			settledVeilPresent: false,
		},
	},
	"markdown-image-preview": {
		capture: ".tr-md",
		async render(root: HTMLElement) {
			await mount(<MdPreviewHost />, root);
		},
		async measure(body: ParentNode) {
			const img = body.querySelector<HTMLElement>(".tr-ui-image-src");
			const cursor = img ? getComputedStyle(img).cursor : "missing";
			img?.click();
			await sleep(80);
			return {
				imgPresent: img !== null,
				cursor,
				hitAlt: body.querySelector("[data-probe-hit]")?.textContent ?? "",
			};
		},
		expect: {
			imgPresent: true,
			cursor: "zoom-in",
			hitAlt: "shot alt",
		},
	},
} satisfies Record<string, GuiScenario>;
