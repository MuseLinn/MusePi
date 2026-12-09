/**
 * The MusePi desktop card.
 *
 * Shows the one thing worth reaching without opening the app: which computer
 * this phone is talking to, and whether that link is live. Tapping it opens the
 * app on its connect destination, which is also where a disconnected card
 * wants to send you.
 *
 * Everything here renders in the CARD's process, not the app's — the values
 * arrive as `$state` bindings from `EntryFormAbility`. There is no access to
 * the app's preferences, no `getUIContext()` host context, and no ability
 * lifecycle, so the card stays a pure function of its binding.
 *
 * A card may not use arbitrary components. `Column` / `Row` / `Text` / `Image`
 * / `Divider` are all on the allowed list, which is what this uses.
 */
interface CardData {
	hostLabel: string;
	sessionCount: string;
	statusText: string;
	/** `live` | `offline` — picks the dot colour. */
	status: string;
}

/**
 * One card, one LocalStorage.
 *
 * Form Kit delivers a provider's binding by writing it into the card's
 * LocalStorage and letting `@LocalStorageProp` pull each key out. A plain
 * `@State` never sees it — the card then renders its INITIALISERS and looks
 * fine only for as long as the defaults happen to be right.
 */
const cardStorage: LocalStorage = new LocalStorage();

@Entry(cardStorage)
@Component
struct WidgetCard {
	/**
	 * Binding values, written by `formBindingData` in `EntryFormAbility`.
	 *
	 * `@LocalStorageProp`, not `@State`: the key name is the contract with the
	 * provider's `CardData`, and the default is what a card shows for the one
	 * frame before its first binding lands.
	 */
	@LocalStorageProp('hostLabel') hostLabel: string = '';
	@LocalStorageProp('sessionCount') sessionCount: string = '0';
	@LocalStorageProp('statusText') statusText: string = '';
	@LocalStorageProp('status') status: string = 'offline';

	/** Live/offline dot: the card's only colour, so it reads at a glance. */
	private dotColor(): ResourceColor {
		return this.status === 'live' ? '#34C759' : '#8E8A93';
	}

	/** The headline: the computer's name, or what the reader should do. */
	private headline(): string {
		return this.hostLabel !== '' ? this.hostLabel : '未连接';
	}

	private subline(): string {
		if (this.statusText !== '') {
			return this.statusText;
		}
		if (this.status === 'live') {
			return this.sessionCount !== '0' ? `${this.sessionCount} 个会话` : '已连接';
		}
		return '点击连接电脑';
	}

	build() {
		Column() {
			Row() {
				// The mark: same orb the launcher shows, so the card is
				// recognisable at a glance without reading the title. The
				// layered icon's foreground is transparent by design (the system
				// composes it over `layered_background`), so the card uses the
				// flat brand PNG instead — on a dark plate a transparent orb
				// reads as a hole.
				Image($r('app.media.brand_42'))
					.width(22)
					.height(22)
					.borderRadius(11)
					.objectFit(ImageFit.Contain)
					.margin({ right: 8 })
				Text('MusePi')
					.fontSize(13)
					.fontWeight(FontWeight.Medium)
					.fontColor('#9C9AA1')
					.layoutWeight(1)
				// Status dot, not a word: the label lives on the line below, and
				// a coloured dot is the fastest read at this size.
				Circle()
					.width(8)
					.height(8)
					.fill(this.dotColor())
			}
			.width('100%')
			.alignItems(VerticalAlign.Center)

			Blank()

			Text(this.headline())
				.fontSize(20)
				.fontWeight(FontWeight.Bold)
				.fontColor('#F2F1F3')
				.maxLines(1)
				.textOverflow({ overflow: TextOverflow.Ellipsis })
				.width('100%')

			Text(this.subline())
				.fontSize(12)
				.fontColor('#9C9AA1')
				.maxLines(1)
				.textOverflow({ overflow: TextOverflow.Ellipsis })
				.width('100%')
				.margin({ top: 4 })
		}
		.width('100%')
		.height('100%')
		.padding(16)
		.alignItems(HorizontalAlign.Start)
		// Dark card: the app is dark-first, and a fixed dark plate keeps the
		// card identical over a light or dark wallpaper. The system draws the
		// rounded corners and the shadow.
		.backgroundColor('#1B191F')
		.borderRadius(16)
		// Whole-card tap: a card whose only affordance is a 20px target is a
		// card nobody taps.
		.onClick(() => {
			postCardAction(this, {
				action: 'router',
				abilityName: 'EntryAbility',
				params: { musepiCardTap: '1' },
			});
		})
	}
}
