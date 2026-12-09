import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract for the desktop card (Form Kit).
 *
 * A card is registered in three places that must agree, and the framework only
 * checks some of them:
 *
 *   module.json5      the extension ability + `ohos.extension.form` metadata
 *   form_config.json  the card's name, source page, and dimensions
 *   widget_card.ets   the page, whose `src` path must match the config
 *
 * A mismatch is a build error at best and a card that never appears at worst,
 * so the three are read here and compared rather than trusted.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const MODULE = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
const FORM_CONFIG = readFileSync(join(HARMONY, "entry/src/main/resources/base/profile/form_config.json"), "utf8");
const CARD_PAGE = readFileSync(join(HARMONY, "entry/src/main/ets/form/widget_card.ets"), "utf8");
const PROVIDER = readFileSync(join(HARMONY, "entry/src/main/ets/form/EntryFormAbility.ets"), "utf8");

describe("the card is registered consistently", () => {
	test("module.json5 declares the form extension with its metadata", () => {
		expect(MODULE).toContain('"name": "EntryFormAbility"');
		expect(MODULE).toContain('"type": "form"');
		// Both the metadata name and a SECOND-level resource reference are
		// build-checked by the framework; a missing resource fails the build.
		expect(MODULE).toContain('"name": "ohos.extension.form"');
		expect(MODULE).toContain('"resource": "$profile:form_config"');
	});

	test("form_config points at the page that exists", () => {
		const config = JSON.parse(FORM_CONFIG) as {
			forms: Array<{ name: string; src: string; isDefault: boolean; updateDuration: number }>;
		};
		expect(config.forms.length).toBeGreaterThan(0);
		const form = config.forms[0]!;
		// `src` is relative to `entry/src/main`, so the leading `./` resolves
		// under `ets/`. A typo here produces a card with no content.
		expect(form.src).toBe("./ets/form/widget_card.ets");
		// Exactly one default card per ability — the framework rejects two.
		expect(config.forms.filter(f => f.isDefault)).toHaveLength(1);
		// `updateDuration` must be present when `updateEnabled` is true.
		expect(form.updateDuration).toBeGreaterThan(0);
	});

	test("the card page declares every field the provider sends", () => {
		// The binding keys and the card's state names are two lists that have to
		// match exactly; a field added on one side and not the other renders as
		// a blank in the card and nothing else warns.
		const dataBlock = /interface CardData \{([\s\S]*?)\n\}/.exec(PROVIDER)?.[1];
		expect(dataBlock).toBeDefined();
		const keys = [...dataBlock!.matchAll(/^\s+(\w+):/gm)].map(m => m[1]!);
		expect(keys.length).toBeGreaterThan(0);
		for (const key of keys) {
			expect(CARD_PAGE, `card is missing a binding for ${key}`).toMatch(
				new RegExp(`@LocalStorageProp\\('${key}'\\)`),
			);
		}
	});

	test("the card receives its binding through LocalStorage, not @State", () => {
		// Form Kit delivers a provider's binding by writing it into the card's
		// LocalStorage, where `@LocalStorageProp` pulls each key out. A plain
		// `@State` never sees it: the card renders its INITIALISERS and looks
		// correct only for as long as the defaults happen to match.
		//
		// This is not hypothetical. The first version of this card used
		// `@State`, and every "offline" screenshot looked right because the
		// defaults WERE the offline state; the defect only appeared when a card
		// was expected to show a connected host, and it showed "未连接" forever.
		expect(CARD_PAGE).toContain("new LocalStorage()");
		expect(CARD_PAGE).toMatch(/@Entry\(/);
		expect(CARD_PAGE).not.toMatch(/@State\s+\w+\s*:/);
	});

	test("the card opens the app, and only through a router action", () => {
		// A card runs in the card service's VM: it cannot import the app's code
		// or call an ability directly, so the only way in is postCardAction.
		expect(CARD_PAGE).toContain("postCardAction");
		expect(CARD_PAGE).toContain("abilityName: 'EntryAbility'");
	});
});
