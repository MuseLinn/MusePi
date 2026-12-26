import { InsightIntentExecutor, insightIntent } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { windowState } from '../common/window-state';

const TAG: string = 'MuseIntentExec';
const DOMAIN: number = 0x0000;

/**
 * Resolve a Xiaoyi / HarmonyOS Intents Kit invocation into a unified
 * `musepi://intent?...` deep link handled by `Index.ets`.
 *
 * Pure helper exported so Bun contract tests can verify routing without a
 * device runtime.
 */
export function buildIntentDeepLink(name: string, param: Record<string, Object>): string {
	if (name === 'OpenCodeWorkbench') {
		return 'musepi://intent?action=workbench';
	}
	if (name === 'ContinueSession') {
		const rawId = param['sessionId'];
		const sessionId = typeof rawId === 'string' ? rawId.trim() : '';
		if (sessionId !== '') {
			return `musepi://intent?action=continue&sessionId=${encodeURIComponent(sessionId)}`;
		}
		return 'musepi://intent?action=continue';
	}
	if (name === 'AskMusePi') {
		const rawPrompt = param['prompt'] ?? param['query'] ?? param['text'];
		const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
		if (prompt !== '') {
			return `musepi://intent?action=ask&prompt=${encodeURIComponent(prompt)}`;
		}
		return 'musepi://intent?action=ask';
	}
	return '';
}

/**
 * HarmonyOS Intents Kit / Xiaoyi (小艺) foreground intent executor.
 *
 * Registered in `resources/base/profile/insight_intent.json` for:
 *  - `AskMusePi` — launch into chat and optionally prefill a prompt
 *  - `ContinueSession` — resume the most recent or named agent session
 *  - `OpenCodeWorkbench` — jump straight to the native Code Workbench settings
 *
 * Note: Device-side execution is active immediately via `insight_intent.json`,
 * while Xiaoyi cloud voice discovery requires AppGallery Connect intent
 * registration and review for production distribution.
 */
export default class MuseInsightIntentExecutor extends InsightIntentExecutor {
	async onExecuteInUIAbilityForegroundMode(
		name: string,
		param: Record<string, Object>,
		pageLoader: window.WindowStage,
	): Promise<insightIntent.ExecuteResult> {
		hilog.info(DOMAIN, TAG, 'execute foreground intent: %{public}s', name);
		const deepLink = buildIntentDeepLink(name, param);
		if (deepLink === '') {
			const unknownResult: insightIntent.ExecuteResult = {
				code: 10001,
				result: {
					'status': 'unsupported_intent',
					'intent': name,
				},
			};
			return Promise.resolve(unknownResult);
		}

		windowState().pendingDeepLink = deepLink;
		try {
			// Ensure the entry page is attached if cold-launched directly by Intents Kit.
			const mainWin = pageLoader.getMainWindowSync();
			if (mainWin === undefined || mainWin === null) {
				await pageLoader.loadContent('pages/Index');
			}
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'windowStage check skipped: %{public}s', JSON.stringify(e));
		}

		const okResult: insightIntent.ExecuteResult = {
			code: 0,
			result: {
				'status': 'ok',
				'intent': name,
				'route': deepLink,
			},
		};
		return Promise.resolve(okResult);
	}
}
