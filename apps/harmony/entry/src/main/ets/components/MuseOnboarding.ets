import { uiMaterial } from '@kit.ArkUI';
import { accessibility } from '@kit.AccessibilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { triggerHaptic } from '../common/haptics';
import { motionSpatialDefault } from '../common/motion-tokens';
import { inkOn } from '../common/contrast';
import { scaledFontSize } from '../common/font-scale';

const SLIDE_COUNT: number = 3;

/**
 * Native 3-slide animated immersive onboarding for HarmonyOS (ArkUI V2).
 *
 * Matches MusePi's AGY-inspired mobile onboarding quality natively with:
 *  - `Swiper` + `animateTo` / `TransitionEffect` floating mockup choreography
 *    (zero continuous rAF timers; animations trigger only on mount/slide change)
 *  - HarmonyOS immersive light-sense `uiMaterial.ImmersiveMaterial` glass cards
 *  - Preset tactile haptics (`tick`, `select`, `toggle`, `confirm`)
 *  - `geometryTransition` anchor on the brand emblem / CTA card for seamless
 *    "一镜到底" handoff into the Connect hero on dismissal
 *  - Adaptive phone + wide tablet/2in1 MatePad Edge layout respecting
 *    `titleButtonsReserve` and light/dark themes
 */
@ComponentV2
export struct MuseOnboarding {
	@Param themeDark: boolean = true;
	@Param accentHex: string = '#D9A441';
	@Param insetTop: number = 0;
	@Param insetBottom: number = 0;
	@Param titleButtonsReserve: number = 0;
	@Param fontScaleStep: number = 15;
	@Param wide: boolean = false;
	@Param materialStyle: number = 0;
	@Param heroGeometryId: string = 'muse_onboarding_hero';
	@Event onComplete: (workMode: string, notificationsEnabled: boolean) => void = () => {};
	@Event onSkip: () => void = () => {};

	@Local currentSlide: number = 0;
	@Local workMode: string = 'remote';
	@Local alertsEnabled: boolean = true;
	@Local cardLift: number = 18;
	@Local cardOpacity: number = 0;
	@Local orbScale: number = 0.88;
	/** Continuous native compositor floating phase (0 <-> 1) while onboarding is visible. */
	@Local floatPhase: number = 0;
	@Local orbBreath: number = 1.0;

	private swiperController: SwiperController = new SwiperController();

	aboutToAppear(): void {
		this.animateSlideEntrance();
		this.startAmbientFloat();
	}

	aboutToDisappear(): void {
		this.floatPhase = 0;
		this.orbBreath = 1.0;
	}

	private isReducedMotionEnabled(): boolean {
		try {
			if (deviceInfo.sdkApiVersion >= 23) {
				return accessibility.isAnimationReduceEnabledSync();
			}
		} catch (_e) {
			// Ignore when accessibility service is unavailable
		}
		return false;
	}

	/** Continuous gentle floating/bobbing motion driven by ArkUI's native compositor. */
	private startAmbientFloat(): void {
		if (this.isReducedMotionEnabled()) {
			this.floatPhase = 0;
			this.orbBreath = 1.0;
			return;
		}
		this.getUIContext().animateTo({
			duration: 2800,
			curve: Curve.EaseInOut,
			iterations: -1,
			playMode: PlayMode.Alternate,
		}, () => {
			this.floatPhase = 1;
			this.orbBreath = 1.07;
		});
	}

	private fs(base: number): number {
		return scaledFontSize(base, this.fontScaleStep);
	}

	private textPrimary(): ResourceColor {
		return this.themeDark ? '#F5F4F7' : '#19181C';
	}

	private textSecondary(): ResourceColor {
		return this.themeDark ? '#A5A2AC' : '#65626C';
	}

	private cardBg(): ResourceColor {
		return this.themeDark ? '#CC181A20' : '#E6FFFFFF';
	}

	private subtlePanelBg(): ResourceColor {
		return this.themeDark ? '#9912141A' : '#CCF4F1EC';
	}

	private hairline(): ResourceColor {
		return this.themeDark ? '#28FFFFFF' : '#18000000';
	}

	private chipBg(): ResourceColor {
		return this.themeDark ? '#24FFFFFF' : '#12000000';
	}

	private accentTint(alpha: number): string {
		const rgb = this.accentHex.replace('#', '');
		const val = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
		return `#${val.toString(16).padStart(2, '0')}${rgb}`;
	}

	private ctaInk(): string {
		return inkOn(this.accentHex);
	}

	private backdropColors(): Array<[ResourceColor, number]> {
		const stops: Array<[ResourceColor, number]> = [];
		if (this.themeDark) {
			stops.push(['#0D0F14', 0]);
			stops.push(['#15131B', 0.55]);
			stops.push(['#0F1218', 1]);
		} else {
			stops.push(['#F8F6F2', 0]);
			stops.push(['#EFEAE2', 0.6]);
			stops.push(['#F5F2EC', 1]);
		}
		return stops;
	}

	private immersiveStyleForTier(): uiMaterial.ImmersiveStyle {
		const styles: uiMaterial.ImmersiveStyle[] = [
			uiMaterial.ImmersiveStyle.REGULAR,
			uiMaterial.ImmersiveStyle.THICK,
			uiMaterial.ImmersiveStyle.THIN,
			uiMaterial.ImmersiveStyle.ULTRA_THIN,
		];
		return styles[this.materialStyle >= 0 && this.materialStyle < styles.length ? this.materialStyle : 0];
	}

	private surfaceMaterial(): SystemUiMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		const tintsDark: string[] = ['#22FFFFFF', '#36FFFFFF', '#14FFFFFF', '#0AFFFFFF'];
		const tintsLight: string[] = ['#24FFFFFF', '#46FFFFFF', '#12FFFFFF', '#08FFFFFF'];
		const safeIdx = this.materialStyle >= 0 && this.materialStyle < 4 ? this.materialStyle : 0;
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.themeDark ? tintsDark[safeIdx] : tintsLight[safeIdx],
			interactive: true,
			lightEffect: { color: this.accentHex },
			applyShadow: true,
			colorInvert: safeIdx >= 2,
		});
	}

	private chipButtonMaterial(): uiMaterial.ImmersiveMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: this.immersiveStyleForTier(),
			materialColor: this.themeDark ? '#24FFFFFF' : '#14000000',
			interactive: true,
			lightEffect: { color: this.accentHex },
			applyShadow: false,
		});
	}

	private accentButtonMaterial(hex: string): uiMaterial.ImmersiveMaterial | undefined {
		if (deviceInfo.sdkApiVersion < 26) {
			return undefined;
		}
		return new uiMaterial.ImmersiveMaterial({
			style: uiMaterial.ImmersiveStyle.REGULAR,
			materialColor: hex,
			interactive: true,
			lightEffect: { color: '#FFFFFF' },
			applyShadow: true,
		});
	}

	/** Subtle ArkUI native Particle ambient starlight layer (zero JS timers, touch-transparent). */
	@Builder
	ambientStarlight() {
		Particle({
			particles: [
				{
					emitter: {
						particle: {
							type: ParticleType.POINT,
							config: {
								radius: 2.2,
							},
							count: 28,
							lifetime: 5600,
							lifetimeRange: 1800,
						},
						emitRate: 5,
						position: [0, 0],
						size: ['100%', '100%'],
						shape: ParticleEmitterShape.RECTANGLE,
					},
					color: {
						range: this.themeDark
							? ['#E8C070', '#F5E6C8']
							: ['#C49234', '#E2C27A'],
						distributionType: DistributionType.GAUSSIAN,
					},
					opacity: {
						range: [0.0, 0.0],
						updater: {
							type: ParticleUpdater.CURVE,
							config: [
								{
									from: 0.0,
									to: this.themeDark ? 0.55 : 0.35,
									startMillis: 0,
									endMillis: 1800,
									curve: Curve.EaseIn,
								},
								{
									from: this.themeDark ? 0.55 : 0.35,
									to: 0.0,
									startMillis: 3400,
									endMillis: 5600,
									curve: Curve.EaseOut,
								},
							],
						},
					},
					scale: {
						range: [0.55, 1.15],
					},
					velocity: {
						speed: [6, 18],
						angle: [-125, -55],
					},
				},
			],
		})
			.width('100%')
			.height('100%')
			.hitTestBehavior(HitTestMode.None)
	}

	/** One-shot spring choreography triggered on mount and whenever the slide index changes. */
	private animateSlideEntrance(): void {
		if (this.isReducedMotionEnabled()) {
			this.cardLift = 0;
			this.cardOpacity = 1;
			this.orbScale = 1;
			return;
		}
		this.cardLift = 16;
		this.cardOpacity = 0.2;
		this.orbScale = 0.9;
		this.getUIContext().animateTo({
			curve: motionSpatialDefault(),
		}, () => {
			this.cardLift = 0;
			this.cardOpacity = 1;
			this.orbScale = 1;
		});
	}

	private goToSlide(next: number): void {
		const clamped = Math.max(0, Math.min(SLIDE_COUNT - 1, next));
		if (clamped === this.currentSlide) {
			triggerHaptic('tick');
			return;
		}
		triggerHaptic('tick');
		this.currentSlide = clamped;
		this.swiperController.changeIndex(clamped, true);
		this.animateSlideEntrance();
	}

	private selectMode(mode: string): void {
		if (this.workMode === mode) {
			triggerHaptic('tick');
			return;
		}
		triggerHaptic('select');
		this.getUIContext().animateTo({ curve: motionSpatialDefault() }, () => {
			this.workMode = mode;
		});
	}

	private finishOnboarding(): void {
		triggerHaptic('confirm');
		this.onComplete(this.workMode, this.alertsEnabled);
	}

	private skipOnboarding(): void {
		triggerHaptic('tap');
		this.onSkip();
	}

	/* ---- Slide 1: Floating chat & code diff mockup ---------------------- */

	@Builder
	slideOneVisual() {
		Column({ space: 12 }) {
			// Card 1: Floating user prompt with glowing brand orb.
			Row({ space: 10 }) {
				Row() {
					Image($r('app.media.brand_42'))
						.width(28)
						.height(28)
				}
				.width(42)
				.height(42)
				.borderRadius(14)
				.backgroundColor(this.accentTint(this.themeDark ? 0.24 : 0.16))
				.border({ width: 0.5, color: this.accentTint(this.themeDark ? 0.48 : 0.30) })
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.flexShrink(0)
				.scale({ x: this.orbScale * this.orbBreath, y: this.orbScale * this.orbBreath })

				Text($r('app.string.onboarding_s1_prompt'))
					.fontSize(this.fs(13.5))
					.minFontSize(this.fs(11.5))
					.maxFontSize(this.fs(13.5))
					.fontWeight(FontWeight.Medium)
					.fontColor(this.textPrimary())
					.maxLines(2)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.layoutWeight(1)

				Row() {
					SymbolGlyph($r('sys.symbol.arrow_up'))
						.fontSize(this.fs(14))
						.fontColor([this.ctaInk()])
				}
				.width(30)
				.height(30)
				.borderRadius(15)
				.backgroundColor(this.accentHex)
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.flexShrink(0)
			}
			.width('100%')
			.padding({ left: 12, right: 12, top: 12, bottom: 12 })
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.rotate({ angle: -1.2 })
			.translate({ y: this.cardLift - this.floatPhase * 5 })
			.opacity(this.cardOpacity)

			// Card 2: Agent live working status pill.
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.bolt_1'))
						.fontSize(this.fs(18))
						.fontColor([this.accentHex])
				}
				.width(38)
				.height(38)
				.borderRadius(12)
				.backgroundColor(this.accentTint(this.themeDark ? 0.20 : 0.14))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 4 }) {
					Text($r('app.string.onboarding_s1_working'))
						.fontSize(this.fs(13.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
					Row({ space: 6 }) {
						Row()
							.width(72)
							.height(5)
							.borderRadius(3)
							.backgroundColor(this.accentHex)
						Row()
							.layoutWeight(1)
							.height(5)
							.borderRadius(3)
							.backgroundColor(this.chipBg())
					}
					.width('100%')
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.rotate({ angle: 1.0 })
			.translate({ y: this.cardLift * 1.4 + this.floatPhase * 4 })
			.opacity(this.cardOpacity)

			// Card 3: Code diff card with +12 / -3 pills.
			Row({ space: 10 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.doc_text_fill'))
						.fontSize(this.fs(18))
						.fontColor(['#10B981'])
				}
				.width(38)
				.height(38)
				.borderRadius(12)
				.backgroundColor(this.themeDark ? '#2410B981' : '#1810B981')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.flexShrink(0)

				Column({ space: 2 }) {
					Text('login_test.ts')
						.fontSize(this.fs(14))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
					Text($r('app.string.onboarding_s1_diff_sub'))
						.fontSize(this.fs(11.5))
						.minFontSize(this.fs(10.5))
						.maxFontSize(this.fs(11.5))
						.fontColor(this.textSecondary())
						.maxLines(2)
						.textOverflow({ overflow: TextOverflow.Ellipsis })
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Row({ space: 5 }) {
					Text('+12')
						.fontSize(this.fs(11.5))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor('#10B981')
					Text('-3')
						.fontSize(this.fs(11.5))
						.fontFamily('monospace')
						.fontWeight(FontWeight.Bold)
						.fontColor('#F43F5E')
				}
				.padding({ left: 8, right: 8, top: 4, bottom: 4 })
				.borderRadius(999)
				.backgroundColor(this.subtlePanelBg())
				.flexShrink(0)
			}
			.width('100%')
			.padding({ left: 12, right: 12, top: 12, bottom: 12 })
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.translate({ y: this.cardLift * 1.8 - this.floatPhase * 3.5 })
			.opacity(this.cardOpacity)
		}
		.width('100%')
		.constraintSize({ maxWidth: 420 })
		.padding(16)
		.borderRadius(28)
		.clip(true)
		.linearGradient({
			angle: 145,
			colors: this.themeDark
				? [[this.accentTint(0.20), 0], ['#CC15171D', 0.6], ['#CC101217', 1]]
				: [[this.accentTint(0.14), 0], ['#F2FFFFFF', 0.6], ['#F2F7F4EE', 1]],
		})
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.accentTint(this.themeDark ? 0.34 : 0.24) })
	}

	/* ---- Slide 2: Multi-device + Local Linux 127.0.0.1 mockup ----------- */

	@Builder
	slideTwoVisual() {
		Column({ space: 12 }) {
			// Card 1: On-device Local Linux 127.0.0.1 loopback runtime.
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.pc_fill'))
						.fontSize(this.fs(19))
						.fontColor([Color.White])
				}
				.width(42)
				.height(42)
				.borderRadius(13)
				.backgroundColor('#16A34A')
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Row({ space: 6 }) {
						Text($r('app.string.onboarding_s2_local_title'))
							.fontSize(this.fs(14.5))
							.fontWeight(FontWeight.Bold)
							.fontColor(this.textPrimary())
						Row()
							.width(6)
							.height(6)
							.borderRadius(3)
							.backgroundColor('#10B981')
					}
					.alignItems(VerticalAlign.Center)
					Text($r('app.string.onboarding_s2_local_sub'))
						.fontSize(this.fs(12))
						.fontFamily('monospace')
						.fontColor('#10B981')
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: '#6616A34A' })
			.systemMaterial(this.surfaceMaterial())
			.rotate({ angle: 1.0 })
			.translate({ y: this.cardLift - this.floatPhase * 4.5 })
			.opacity(this.cardOpacity)

			// Card 2: Encrypted multi-device LAN / Remote bridge.
			Column({ space: 10 }) {
				Row({ space: 12 }) {
					Row() {
						SymbolGlyph($r('sys.symbol.desktop_fill'))
							.fontSize(this.fs(18))
							.fontColor([this.accentHex])
					}
					.width(38)
					.height(38)
					.borderRadius(12)
					.backgroundColor(this.accentTint(this.themeDark ? 0.22 : 0.14))
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)

					Column({ space: 2 }) {
						Text($r('app.string.onboarding_s2_remote_title'))
							.fontSize(this.fs(14))
							.fontWeight(FontWeight.Medium)
							.fontColor(this.textPrimary())
						Text($r('app.string.onboarding_s2_remote_sub'))
							.fontSize(this.fs(12))
							.fontColor(this.textSecondary())
					}
					.alignItems(HorizontalAlign.Start)
					.layoutWeight(1)

					SymbolGlyph($r('sys.symbol.lock_fill'))
						.fontSize(this.fs(15))
						.fontColor([this.accentHex])
				}
				.width('100%')
				.alignItems(VerticalAlign.Center)

				Row() {
					Row()
						.width('78%')
						.height(5)
						.borderRadius(3)
						.backgroundColor(this.accentHex)
				}
				.width('100%')
				.height(5)
				.borderRadius(3)
				.backgroundColor(this.chipBg())
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.rotate({ angle: -1.0 })
			.translate({ y: this.cardLift * 1.4 + this.floatPhase * 4 })
			.opacity(this.cardOpacity)

			// Card 3: Verified local/remote run result strip.
			Row({ space: 10 }) {
				SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
					.fontSize(this.fs(18))
					.fontColor(['#10B981'])
				Text('$ musepi --listen 127.0.0.1:3113')
					.fontSize(this.fs(12))
					.fontFamily('monospace')
					.fontColor(this.textPrimary())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.layoutWeight(1)
				Text($r('app.string.onboarding_s2_done_badge'))
					.fontSize(this.fs(11))
					.fontWeight(FontWeight.Medium)
					.fontColor('#10B981')
					.padding({ left: 8, right: 8, top: 3, bottom: 3 })
					.borderRadius(999)
					.backgroundColor(this.themeDark ? '#2410B981' : '#1810B981')
			}
			.width('100%')
			.padding({ left: 14, right: 14, top: 12, bottom: 12 })
			.borderRadius(18)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.translate({ y: this.cardLift * 1.8 - this.floatPhase * 3.5 })
			.opacity(this.cardOpacity)
		}
		.width('100%')
		.constraintSize({ maxWidth: 420 })
		.padding(16)
		.borderRadius(28)
		.clip(true)
		.linearGradient({
			angle: 145,
			colors: this.themeDark
				? [['#2416A34A', 0], ['#CC15171D', 0.6], ['#CC101217', 1]]
				: [['#1816A34A', 0], ['#F2FFFFFF', 0.6], ['#F2F7F4EE', 1]],
		})
		.systemMaterial(this.surfaceMaterial())
		.border({ width: 0.5, color: this.themeDark ? '#4416A34A' : '#3016A34A' })
	}

	/* ---- Slide 3: Work Mode Selector + Notifications Toggle ------------- */

	@Builder
	slideThreeInteractive() {
		Column({ space: 12 }) {
			// Compact live notification preview banner.
			Row({ space: 12 }) {
				Row() {
					Image($r('app.media.brand_32'))
						.width(24)
						.height(24)
				}
				.width(38)
				.height(38)
				.borderRadius(12)
				.backgroundColor(this.accentTint(this.themeDark ? 0.22 : 0.14))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 2 }) {
					Text($r('app.string.onboarding_s3_notif_title'))
						.fontSize(this.fs(13.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
					Text($r('app.string.onboarding_s3_notif_sub'))
						.fontSize(this.fs(11.5))
						.fontColor(this.textSecondary())
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				SymbolGlyph($r('sys.symbol.bell_fill'))
					.fontSize(this.fs(16))
					.fontColor([this.alertsEnabled ? this.accentHex : this.textSecondary()])
			}
			.width('100%')
			.padding(13)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.translate({ y: this.cardLift * 0.7 - this.floatPhase * 3 })
			.opacity(this.cardOpacity)

			// Work mode option 1: Remote desktop connection (default).
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.desktop_fill'))
						.fontSize(this.fs(18))
						.fontColor([this.workMode === 'remote' ? this.ctaInk() : this.textPrimary()])
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor(this.workMode === 'remote' ? this.accentHex : this.chipBg())
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text($r('app.string.onboarding_mode_remote_title'))
						.fontSize(this.fs(14.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
					Text($r('app.string.onboarding_mode_remote_desc'))
						.fontSize(this.fs(12))
						.fontColor(this.textSecondary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				SymbolGlyph(this.workMode === 'remote'
					? $r('sys.symbol.checkmark_circle_fill')
					: $r('sys.symbol.circle'))
					.fontSize(this.fs(21))
					.fontColor([this.workMode === 'remote' ? this.accentHex : this.textSecondary()])
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.workMode === 'remote'
				? this.accentTint(this.themeDark ? 0.16 : 0.10)
				: this.cardBg())
			.border(this.workMode === 'remote'
				? { width: 1.5, color: this.accentHex }
				: { width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.hoverEffect(HoverEffect.Highlight)
			.stateStyles({
				pressed: { .scale({ x: 0.98, y: 0.98 }) },
			})
			.animation({ curve: motionSpatialDefault() })
			.onClick(() => this.selectMode('remote'))

			// Work mode option 2: On-demand Local Linux Workbench.
			Row({ space: 12 }) {
				Row() {
					SymbolGlyph($r('sys.symbol.pc_fill'))
						.fontSize(this.fs(18))
						.fontColor([this.workMode === 'local-workbench' ? Color.White : '#16A34A'])
				}
				.width(40)
				.height(40)
				.borderRadius(12)
				.backgroundColor(this.workMode === 'local-workbench'
					? '#16A34A'
					: (this.themeDark ? '#2416A34A' : '#1816A34A'))
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)

				Column({ space: 3 }) {
					Text($r('app.string.onboarding_mode_local_title'))
						.fontSize(this.fs(14.5))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
					Text($r('app.string.onboarding_mode_local_desc'))
						.fontSize(this.fs(12))
						.fontColor(this.textSecondary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				SymbolGlyph(this.workMode === 'local-workbench'
					? $r('sys.symbol.checkmark_circle_fill')
					: $r('sys.symbol.circle'))
					.fontSize(this.fs(21))
					.fontColor([this.workMode === 'local-workbench' ? '#16A34A' : this.textSecondary()])
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.workMode === 'local-workbench'
				? (this.themeDark ? '#2216A34A' : '#1416A34A')
				: this.cardBg())
			.border(this.workMode === 'local-workbench'
				? { width: 1.5, color: '#16A34A' }
				: { width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
			.hoverEffect(HoverEffect.Highlight)
			.stateStyles({
				pressed: { .scale({ x: 0.98, y: 0.98 }) },
			})
			.animation({ curve: motionSpatialDefault() })
			.onClick(() => this.selectMode('local-workbench'))

			// System Notifications Toggle Card.
			Row({ space: 12 }) {
				Column({ space: 2 }) {
					Text($r('app.string.onboarding_alerts_title'))
						.fontSize(this.fs(14.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textPrimary())
					Text($r('app.string.onboarding_alerts_desc'))
						.fontSize(this.fs(12))
						.fontColor(this.textSecondary())
						.maxLines(2)
				}
				.alignItems(HorizontalAlign.Start)
				.layoutWeight(1)

				Toggle({ type: ToggleType.Switch, isOn: this.alertsEnabled })
					.selectedColor(this.accentHex)
					.onChange((isOn: boolean) => {
						if (isOn !== this.alertsEnabled) {
							triggerHaptic('toggle');
							this.alertsEnabled = isOn;
						}
					})
			}
			.width('100%')
			.padding(14)
			.borderRadius(20)
			.clip(true)
			.backgroundColor(this.cardBg())
			.border({ width: 0.5, color: this.hairline() })
			.systemMaterial(this.surfaceMaterial())
		}
		.width('100%')
		.constraintSize({ maxWidth: 460 })
	}

	@Builder
	slideCopy(badge: Resource, title: Resource, subtitle: Resource, accentColor: ResourceColor) {
		Column({ space: 10 }) {
			Text(badge)
				.fontSize(this.fs(12))
				.fontWeight(FontWeight.Medium)
				.fontColor(accentColor)
				.padding({ left: 10, right: 10, top: 4, bottom: 4 })
				.borderRadius(999)
				.backgroundColor(this.chipBg())

			Text(title)
				.fontSize(this.fs(this.wide ? 30 : 25))
				.fontWeight(FontWeight.Bold)
				.fontColor(this.textPrimary())
				.textAlign(this.wide ? TextAlign.Start : TextAlign.Center)

			Text(subtitle)
				.fontSize(this.fs(14))
				.lineHeight(Math.round(this.fs(14) * 1.5))
				.fontColor(this.textSecondary())
				.textAlign(this.wide ? TextAlign.Start : TextAlign.Center)
		}
		.width('100%')
		.constraintSize({ maxWidth: 440 })
		.alignItems(this.wide ? HorizontalAlign.Start : HorizontalAlign.Center)
	}

	@Builder
	slideContainer(index: number) {
		Scroll() {
			if (this.wide) {
				Row({ space: 36 }) {
					Column() {
						if (index === 0) {
							this.slideCopy(
								$r('app.string.onboarding_s1_badge'),
								$r('app.string.onboarding_s1_title'),
								$r('app.string.onboarding_s1_sub'),
								this.accentHex,
							)
						} else if (index === 1) {
							this.slideCopy(
								$r('app.string.onboarding_s2_badge'),
								$r('app.string.onboarding_s2_title'),
								$r('app.string.onboarding_s2_sub'),
								'#10B981',
							)
						} else {
							this.slideCopy(
								$r('app.string.onboarding_s3_badge'),
								$r('app.string.onboarding_s3_title'),
								$r('app.string.onboarding_s3_sub'),
								this.accentHex,
							)
						}
					}
					.layoutWeight(1)
					.alignItems(HorizontalAlign.Start)
					.justifyContent(FlexAlign.Center)

					Column() {
						if (index === 0) {
							this.slideOneVisual()
						} else if (index === 1) {
							this.slideTwoVisual()
						} else {
							this.slideThreeInteractive()
						}
					}
					.layoutWeight(1.1)
					.alignItems(HorizontalAlign.Center)
					.justifyContent(FlexAlign.Center)
				}
				.width('100%')
				.constraintSize({ maxWidth: 940, minHeight: 420 })
				.padding({ left: 36, right: 36, top: 12, bottom: 16 })
				.alignItems(VerticalAlign.Center)
			} else {
				Column({ space: 24 }) {
					if (index === 0) {
						this.slideOneVisual()
						this.slideCopy(
							$r('app.string.onboarding_s1_badge'),
							$r('app.string.onboarding_s1_title'),
							$r('app.string.onboarding_s1_sub'),
							this.accentHex,
						)
					} else if (index === 1) {
						this.slideTwoVisual()
						this.slideCopy(
							$r('app.string.onboarding_s2_badge'),
							$r('app.string.onboarding_s2_title'),
							$r('app.string.onboarding_s2_sub'),
							'#10B981',
						)
					} else {
						this.slideCopy(
							$r('app.string.onboarding_s3_badge'),
							$r('app.string.onboarding_s3_title'),
							$r('app.string.onboarding_s3_sub'),
							this.accentHex,
						)
						this.slideThreeInteractive()
					}
				}
				.width('100%')
				.padding({ left: 22, right: 22, top: 12, bottom: 20 })
				.alignItems(HorizontalAlign.Center)
				.justifyContent(FlexAlign.Center)
			}
		}
		.width('100%')
		.height('100%')
		.scrollBar(BarState.Off)
		.align(Alignment.Center)
	}

	build() {
		Stack({ alignContent: Alignment.Center }) {
			if (!this.isReducedMotionEnabled()) {
				this.ambientStarlight()
			}

			Column() {
			// Top bar: brand mark with geometryTransition anchor + Skip button (clears PC titlebar buttons).
			Row({ space: 10 }) {
				Row({ space: 8 }) {
					Row() {
						Image($r('app.media.brand_32'))
							.width(24)
							.height(24)
					}
					.width(36)
					.height(36)
					.borderRadius(11)
					.backgroundColor(this.accentTint(this.themeDark ? 0.22 : 0.14))
					.border({ width: 0.5, color: this.accentTint(this.themeDark ? 0.36 : 0.24) })
					.justifyContent(FlexAlign.Center)
					.alignItems(VerticalAlign.Center)
					.geometryTransition(this.heroGeometryId)

					Text($r('app.string.app_name'))
						.fontSize(this.fs(17))
						.fontWeight(FontWeight.Bold)
						.fontColor(this.textPrimary())
				}
				.alignItems(VerticalAlign.Center)

				Blank()

				Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
					Text(this.currentSlide === SLIDE_COUNT - 1
						? $r('app.string.onboarding_maybe_later')
						: $r('app.string.onboarding_skip'))
						.fontSize(this.fs(13.5))
						.fontWeight(FontWeight.Medium)
						.fontColor(this.textSecondary())
				}
				.height(34)
				.padding({ left: 14, right: 14 })
				.backgroundColor(this.chipBg())
				.systemMaterial(this.chipButtonMaterial())
				.hoverEffect(HoverEffect.Highlight)
				.onClick(() => this.skipOnboarding())
			}
			.width('100%')
			.height(52)
			.padding({ left: 20, right: 20 + this.titleButtonsReserve })
			.alignItems(VerticalAlign.Center)

			// 3-slide swipeable stage.
			Swiper(this.swiperController) {
				this.slideContainer(0)
				this.slideContainer(1)
				this.slideContainer(2)
			}
			.index(this.currentSlide)
			.loop(false)
			.indicator(false)
			.curve(motionSpatialDefault())
			.layoutWeight(1)
			.width('100%')
			.onChange((index: number) => {
				if (index !== this.currentSlide) {
					this.currentSlide = index;
					triggerHaptic('tick');
					this.animateSlideEntrance();
				}
			})

			// Footer: animated capsule progress dots + spring primary CTA.
			Row({ space: 16 }) {
				Row({ space: 8 }) {
					ForEach([0, 1, 2], (idx: number) => {
						Row()
							.width(this.currentSlide === idx ? 28 : 8)
							.height(8)
							.borderRadius(4)
							.backgroundColor(this.currentSlide === idx
								? this.accentHex
								: (this.themeDark ? '#40FFFFFF' : '#28000000'))
							.animation({ curve: motionSpatialDefault() })
							.onClick(() => this.goToSlide(idx))
					}, (idx: number): string => `ob-dot-${idx}`)
				}
				.alignItems(VerticalAlign.Center)

				Blank()

				if (this.currentSlide < SLIDE_COUNT - 1) {
					Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
						Row({ space: 8 }) {
							Text($r('app.string.onboarding_next'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Medium)
								.fontColor(this.ctaInk())
							SymbolGlyph($r('sys.symbol.arrow_right'))
								.fontSize(this.fs(16))
								.fontColor([this.ctaInk()])
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(48)
					.padding({ left: 22, right: 20 })
					.backgroundColor(this.accentHex)
					.systemMaterial(this.accentButtonMaterial(this.accentHex))
					.hoverEffect(HoverEffect.Highlight)
					.stateStyles({
						pressed: {
							.scale({ x: 0.96, y: 0.96 })
							.opacity(0.92)
						},
					})
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => this.goToSlide(this.currentSlide + 1))
				} else {
					Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
						Row({ space: 8 }) {
							Text(this.workMode === 'local-workbench'
								? $r('app.string.onboarding_cta_workbench')
								: $r('app.string.onboarding_cta_start'))
								.fontSize(this.fs(15))
								.fontWeight(FontWeight.Bold)
								.fontColor(this.workMode === 'local-workbench' ? Color.White : this.ctaInk())
							SymbolGlyph($r('sys.symbol.arrow_right'))
								.fontSize(this.fs(16))
								.fontColor([this.workMode === 'local-workbench' ? Color.White : this.ctaInk()])
						}
						.alignItems(VerticalAlign.Center)
					}
					.height(48)
					.padding({ left: 24, right: 22 })
					.backgroundColor(this.workMode === 'local-workbench' ? '#16A34A' : this.accentHex)
					.systemMaterial(this.accentButtonMaterial(this.workMode === 'local-workbench' ? '#16A34A' : this.accentHex))
					.hoverEffect(HoverEffect.Highlight)
					.stateStyles({
						pressed: {
							.scale({ x: 0.96, y: 0.96 })
							.opacity(0.92)
						},
					})
					.animation({ curve: motionSpatialDefault() })
					.onClick(() => this.finishOnboarding())
				}
			}
			.width('100%')
			.constraintSize({ maxWidth: this.wide ? 940 : 600 })
			.padding({ left: 24, right: 24, top: 10, bottom: 20 + this.insetBottom })
			.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.height('100%')
			.padding({ top: this.insetTop })
			.alignItems(HorizontalAlign.Center)
		}
		.width('100%')
		.height('100%')
		.linearGradient({ angle: 165, colors: this.backdropColors() })
		.transition(TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: 0.98, y: 0.98 })))
	}
}
