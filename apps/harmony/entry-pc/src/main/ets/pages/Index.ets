@Entry
@Component
struct Index {
	build() {
		Column() {
			Text('MusePi PC')
				.fontSize(28)
				.fontWeight(FontWeight.Bold)
			Text('Coming soon — dormant skeleton, not yet registered in build-profile.json5')
				.fontSize(14)
				.margin({ top: 12 })
		}
		.width('100%')
		.height('100%')
		.justifyContent(FlexAlign.Center)
	}
}
