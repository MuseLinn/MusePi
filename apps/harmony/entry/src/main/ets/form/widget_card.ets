/**
 * The MusePi desktop card (Form Kit — 2x2, 2x4, and 4x4 dimensions).
 *
 * Renders MusePi's refined warm-obsidian / warm-linen aesthetic with:
 *  - Brand mark + live host/session status pill
 *  - Active host headline + current session / running-turn indicator
 *  - 1-tap `postCardAction` deep-link buttons (`musepi://new` & `musepi://sessions`)
 *
 * Everything here renders in the CARD's process, not the app's — values arrive
 * as `@LocalStorageProp` bindings from `EntryFormAbility`.
 */

const cardStorage: LocalStorage = new LocalStorage();

@Entry(cardStorage)
@Component
struct WidgetCard {
	@LocalStorageProp('hostLabel') hostLabel: string = '';
	@LocalStorageProp('sessionCount') sessionCount: string = '0';
	@LocalStorageProp('statusText') statusText: string = '';
	@LocalStorageProp('status') status: string = 'offline';
	@LocalStorageProp('activeSessionTitle') activeSessionTitle: string = '';
	@LocalStorageProp('runningTurn') runningTurn: string = '0';
	@LocalStorageProp('themeMode') themeMode: string = 'dark';
	@LocalStorageProp('locale') locale: string = 'zh-CN';

	private isEnglish(): boolean {
		return this.locale.startsWith('en');
	}

	private isLight(): boolean {
		return this.themeMode === 'light';
	}

	private isLive(): boolean {
		return this.status === 'live';
	}

	private isRunning(): boolean {
		return this.runningTurn === '1';
	}

	private cardBackground(): ResourceColor {
		return this.isLight() ? '#F7F3EB' : '#151419';
	}

	private cardBorderColor(): ResourceColor {
		if (this.isRunning()) {
			return this.isLight() ? '#80D9A441' : '#99D9A441';
		}
		return this.isLight() ? '#241F1A12' : '#26FFFFFF';
	}

	private primaryInk(): ResourceColor {
		return this.isLight() ? '#1B1917' : '#F4F1EA';
	}

	private secondaryInk(): ResourceColor {
		return this.isLight() ? '#6E6960' : '#9E9AA4';
	}

	private chipSurface(): ResourceColor {
		return this.isLight() ? '#EAE4D8' : '#222129';
	}

	private accentColor(): ResourceColor {
		return this.isLight() ? '#C58B2A' : '#D9A441';
	}

	private accentInk(): ResourceColor {
		return this.isLight() ? '#FFFFFF' : '#141318';
	}

	private dotColor(): ResourceColor {
		if (this.isRunning()) {
			return '#F59E0B';
		}
		return this.isLive() ? '#22C55E' : '#8E8A93';
	}

	private statusPillBg(): ResourceColor {
		if (this.isRunning()) {
			return this.isLight() ? '#26F59E0B' : '#2EF59E0B';
		}
		if (this.isLive()) {
			return this.isLight() ? '#1F22C55E' : '#2622C55E';
		}
		return this.chipSurface();
	}

	private statusPillLabel(): string {
		const en = this.isEnglish();
		if (this.isRunning()) {
			return en ? 'Running' : '运行中';
		}
		if (this.isLive()) {
			return this.sessionCount !== '0'
				? (en ? `${this.sessionCount} chats` : `${this.sessionCount} 会话`)
				: (en ? 'Online' : '在线');
		}
		return en ? 'Offline' : '离线';
	}

	private headline(): string {
		const en = this.isEnglish();
		return this.hostLabel !== '' ? this.hostLabel : (en ? 'Not connected' : '未连接电脑');
	}

	private subline(): string {
		const en = this.isEnglish();
		if (this.isRunning() && this.activeSessionTitle !== '') {
			return en ? `Running · ${this.activeSessionTitle}` : `正在运行 · ${this.activeSessionTitle}`;
		}
		if (this.activeSessionTitle !== '') {
			return this.activeSessionTitle;
		}
		if (this.statusText !== '') {
			return this.statusText;
		}
		if (this.isLive()) {
			return this.sessionCount !== '0'
				? (en ? `${this.sessionCount} active sessions` : `${this.sessionCount} 个活跃会话`)
				: (en ? 'Ready · Tap to start' : '已就绪 · 轻点开始');
		}
		return en ? 'Tap to connect a computer or local workbench' : '轻点连接电脑或本机工作台';
	}

	private openDeepLink(uri: string): void {
		postCardAction(this, {
			action: 'router',
			abilityName: 'EntryAbility',
			params: {
				musepiCardTap: '1',
				musepiDeepLink: uri,
			},
		});
	}

	build() {
		Column() {
			// Header: brand mark + active host/session status pill
			Row({ space: 6 }) {
				Image($r('app.media.brand_42'))
					.width(20)
					.height(20)
					.borderRadius(10)
					.objectFit(ImageFit.Contain)
				Text('MusePi')
					.fontSize(12)
					.fontWeight(FontWeight.Medium)
					.fontColor(this.secondaryInk())
					.maxLines(1)
					.layoutWeight(1)

				Row({ space: 5 }) {
					Circle()
						.width(6)
						.height(6)
						.fill(this.dotColor())
					Text(this.statusPillLabel())
						.fontSize(10.5)
						.fontWeight(FontWeight.Medium)
						.fontColor(this.isRunning()
							? '#F59E0B'
							: (this.isLive() ? '#22C55E' : this.secondaryInk()))
						.maxLines(1)
				}
				.padding({ left: 8, right: 8, top: 3, bottom: 3 })
				.borderRadius(999)
				.backgroundColor(this.statusPillBg())
				.alignItems(VerticalAlign.Center)
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Blank()

			// Center: host headline + active session / running-turn subtitle
			Column({ space: 3 }) {
				Text(this.headline())
					.fontSize(17)
					.fontWeight(FontWeight.Bold)
					.fontColor(this.primaryInk())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.width('100%')

				Text(this.subline())
					.fontSize(11.5)
					.fontColor(this.isRunning() ? this.accentColor() : this.secondaryInk())
					.maxLines(1)
					.textOverflow({ overflow: TextOverflow.Ellipsis })
					.width('100%')
			}
			.width('100%')
			.alignItems(HorizontalAlign.Start)

			Blank()

			// Bottom: 1-tap deep-link action pills (musepi://new & musepi://sessions)
			Row({ space: 8 }) {
				Row({ space: 4 }) {
					Text('＋')
						.fontSize(12)
						.fontWeight(FontWeight.Bold)
						.fontColor(this.accentInk())
					Text(this.isEnglish() ? 'New chat' : '新会话')
						.fontSize(11.5)
						.fontWeight(FontWeight.Medium)
						.fontColor(this.accentInk())
						.maxLines(1)
				}
				.layoutWeight(1)
				.height(30)
				.borderRadius(15)
				.backgroundColor(this.accentColor())
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.onClick(() => {
					this.openDeepLink('musepi://new');
				})

				Row() {
					Text(this.isEnglish() ? 'Sessions' : '会话')
						.fontSize(11.5)
						.fontWeight(FontWeight.Medium)
						.fontColor(this.primaryInk())
						.maxLines(1)
				}
				.layoutWeight(1)
				.height(30)
				.borderRadius(15)
				.backgroundColor(this.chipSurface())
				.justifyContent(FlexAlign.Center)
				.alignItems(VerticalAlign.Center)
				.onClick(() => {
					this.openDeepLink('musepi://sessions');
				})
			}
			.width('100%')
		}
		.width('100%')
		.height('100%')
		.padding(14)
		.alignItems(HorizontalAlign.Start)
		.backgroundColor(this.cardBackground())
		.border({ width: 0.8, color: this.cardBorderColor() })
		.borderRadius(16)
		.onClick(() => {
			this.openDeepLink('musepi://sessions');
		})
	}
}
