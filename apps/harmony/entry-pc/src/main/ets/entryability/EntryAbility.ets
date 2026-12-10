import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';

const TAG: string = 'MusePiPcEntry';
const DOMAIN: number = 0x0000;

/**
 * Dormant HarmonyOS PC entry skeleton.
 *
 * This module is NOT registered in apps/harmony/build-profile.json5, so it
 * never compiles or ships. It exists so the PC work starts from the right
 * shape (deviceTypes 2in1, its own HAP module) instead of retrofitting the
 * phone/tablet entry module under time pressure. See ../README.md.
 */
export default class EntryAbility extends UIAbility {
	onCreate(_want: Want, _launchParam: AbilityConstant.LaunchParam): void {
		hilog.info(DOMAIN, TAG, 'onCreate (dormant PC skeleton)');
	}

	onWindowStageCreate(windowStage: window.WindowStage): void {
		windowStage.loadContent('pages/Index', (err: BusinessError) => {
			if (err.code) {
				hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
			}
		});
	}
}
