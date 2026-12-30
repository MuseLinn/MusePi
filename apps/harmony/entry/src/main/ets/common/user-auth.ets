import { userAuth } from '@kit.UserAuthenticationKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const TAG: string = 'MuseUserAuth';
const DOMAIN: number = 0x0000;

/** Official `@kit.UserAuthenticationKit` success result code (`UserAuthResultCode.SUCCESS`). */
export const USER_AUTH_SUCCESS_CODE: number = 12500000;
/** Official `@kit.UserAuthenticationKit` unenrolled credential result code. */
export const USER_AUTH_NOT_ENROLLED_CODE: number = 12500010;

export interface SystemAuthAvailability {
	available: boolean;
	types: string[];
	enrolled: boolean;
	errorCode: number;
}

/** Pure helper: returns true when `resultCode` is `UserAuthResultCode.SUCCESS`. */
export function isAuthSuccessCode(resultCode: number): boolean {
	return resultCode === USER_AUTH_SUCCESS_CODE;
}

/** Pure helper: resolve a non-empty prompt title (SDK requires 1..500 chars). */
export function resolveAuthPromptTitle(title?: string, isZh: boolean = true, subtitle?: string): string {
	const cleaned = (title ?? '').trim();
	const extra = (subtitle ?? '').trim();
	let resolved = cleaned;
	if (resolved === '') {
		resolved = isZh ? '验证身份以连接远程电脑' : 'Authenticate to connect';
	}
	if (extra !== '' && extra !== resolved) {
		resolved = `${resolved} — ${extra}`;
	}
	return resolved.length > 200 ? resolved.slice(0, 200) : resolved;
}

/** Pure helper: human-readable summary of enrolled HarmonyOS auth methods. */
export function formatAuthMethodsSummary(types: string[], isZh: boolean): string {
	if (types.length === 0) {
		return isZh ? '设备未设置锁屏或生物识别' : 'No lock screen or biometrics enrolled';
	}
	const labels: string[] = [];
	for (const t of types) {
		if (t === 'face') {
			labels.push(isZh ? '人脸' : 'Face');
		} else if (t === 'fingerprint') {
			labels.push(isZh ? '指纹' : 'Fingerprint');
		} else if (t === 'pin') {
			labels.push(isZh ? '锁屏密码' : 'PIN');
		}
	}
	return labels.join(' / ');
}

function generateAuthChallenge(): Uint8Array {
	try {
		const rand = cryptoFramework.createRandom();
		const blob = rand.generateRandomSync(16);
		if (blob.data.length > 0) {
			return blob.data;
		}
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'random challenge fallback: %{public}s', JSON.stringify(e));
	}
	return new Uint8Array([0x4d, 0x75, 0x73, 0x65, 0x50, 0x69, 0x31, 0x32]);
}

interface ProbedAuthTypes {
	nativeTypes: userAuth.UserAuthType[];
	names: string[];
	lastError: number;
}

function probeAvailableTypesInternal(): ProbedAuthTypes {
	const candidates: userAuth.UserAuthType[] = [
		userAuth.UserAuthType.FACE,
		userAuth.UserAuthType.FINGERPRINT,
		userAuth.UserAuthType.PIN,
	];
	const namesByIdx: string[] = ['face', 'fingerprint', 'pin'];
	const nativeTypes: userAuth.UserAuthType[] = [];
	const names: string[] = [];
	let lastError: number = 0;

	for (let i = 0; i < candidates.length; i++) {
		const candidate = candidates[i]!;
		try {
			userAuth.getAvailableStatus(candidate, userAuth.AuthTrustLevel.ATL1);
			nativeTypes.push(candidate);
			names.push(namesByIdx[i]!);
		} catch (e) {
			const err = e as BusinessError;
			lastError = typeof err.code === 'number' ? err.code : -1;
		}
	}
	return { nativeTypes: nativeTypes, names: names, lastError: lastError };
}

/**
 * Inspect HarmonyOS `@kit.UserAuthenticationKit` availability across
 * Face, Fingerprint, and Screen-Lock PIN without throwing on unenrolled devices.
 */
export function probeSystemAuthAvailability(): SystemAuthAvailability {
	try {
		const probed = probeAvailableTypesInternal();
		const available = probed.nativeTypes.length > 0;
		return {
			available: available,
			types: probed.names,
			enrolled: available,
			errorCode: available ? 0 : probed.lastError,
		};
	} catch (e) {
		const err = e as BusinessError;
		const code = typeof err.code === 'number' ? err.code : -1;
		hilog.warn(DOMAIN, TAG, 'probeSystemAuthAvailability failed: %{public}d', code);
		return {
			available: false,
			types: [],
			enrolled: false,
			errorCode: code,
		};
	}
}

/** Returns true when at least one HarmonyOS biometric or screen-lock PIN credential is enrolled. */
export function isSystemAuthAvailable(): boolean {
	return probeSystemAuthAvailability().available;
}

/**
 * Trigger the native HarmonyOS unified authentication sheet (Face / Fingerprint / PIN).
 *
 * Gracefully resolves to `false` without throwing if the device has no lock screen
 * or biometric credentials enrolled, or if the user cancels the prompt.
 */
export async function authenticateUser(title?: string, isZh: boolean = true, subtitle?: string): Promise<boolean> {
	const probed = probeAvailableTypesInternal();
	if (probed.nativeTypes.length === 0) {
		hilog.info(DOMAIN, TAG, 'system auth unavailable or not enrolled (code=%{public}d)', probed.lastError);
		return false;
	}

	const authParam: userAuth.AuthParam = {
		challenge: generateAuthChallenge(),
		authType: probed.nativeTypes,
		authTrustLevel: userAuth.AuthTrustLevel.ATL1,
		skipLockedBiometricAuth: true,
	};
	const widgetParam: userAuth.WidgetParam = {
		title: resolveAuthPromptTitle(title, isZh, subtitle),
	};

	return new Promise<boolean>((resolve: (ok: boolean) => void) => {
		let settled: boolean = false;
		const finish = (ok: boolean): void => {
			if (settled) {
				return;
			}
			settled = true;
			resolve(ok);
		};

		try {
			const instance = userAuth.getUserAuthInstance(authParam, widgetParam);
			const callback: userAuth.IAuthCallback = {
				onResult: (result: userAuth.UserAuthResult): void => {
					try {
						instance.off('result', callback);
					} catch (_e) {
						// ignore cleanup error
					}
					const ok = isAuthSuccessCode(result.result);
					hilog.info(DOMAIN, TAG, 'userAuth result=%{public}d ok=%{public}s', result.result, ok ? 'true' : 'false');
					finish(ok);
				},
			};
			instance.on('result', callback);
			instance.start();
		} catch (e) {
			const err = e as BusinessError;
			hilog.warn(DOMAIN, TAG, 'userAuth start failed: %{public}d %{public}s',
				err.code ?? -1, err.message ?? String(e));
			finish(false);
		}
	});
}
