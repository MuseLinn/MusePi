/**
 * Pair-code resolution, on the shell side.
 *
 * Pairing is one WebSocket round trip: open `ws://<host>:8301`, send
 * `pair.resolve` with the six-character code, and the daemon answers with the
 * room link. It ran in the WebView only because the connect page lived there;
 * the native connect page already owns the form, so resolving natively removes
 * a WebView round trip and a JSON hand-off for what is a single socket call.
 *
 * A failed resolution rejects with the same message the web path used, so the
 * sheet's error line keeps reading the same in either implementation.
 */
import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'musepi-pair';
/** Daemon's pair endpoint; matches PAIR_PORT in the web connect screen. */
const PAIR_PORT = '8301';
/** A phone and a computer on the same LAN either answer in a second or never. */
const TIMEOUT_MS = 6000;

/** One frame of the pair handshake. Declared, not inferred: ArkTS rejects
 *  object literals that do not correspond to a named type. */
interface PairRequest {
	method: string;
	params: PairParams;
}

interface PairParams {
	code: string;
}

interface PairErrorBody {
	code?: string;
	message?: string;
}

interface PairReply {
	result?: PairResult;
	error?: PairErrorBody;
}

interface PairResult {
	webLink?: string;
}

function localizedPairText(kind: string, isZh: boolean, detail: string = ''): string {
	switch (kind) {
		case 'unreachable':
			return isZh ? '无法连接到电脑' : 'Cannot reach computer';
		case 'timeout':
			return isZh ? '配对码请求超时' : 'Pair code timed out';
		case 'invalid_response':
			return isZh ? '配对响应无效' : 'Invalid pair response';
		case 'send_failed':
			return isZh ? `配对请求失败（${detail}）` : `Pair request failed (${detail})`;
		default:
			return isZh ? '配对码无效或已过期' : 'Invalid or expired pair code';
	}
}

export function extractPairServerErrorMessage(raw: string): string {
	try {
		const parsed = JSON.parse(raw) as PairReply;
		const msg = parsed.error?.message;
		if (typeof msg === 'string' && msg.trim() !== '') {
			const cleaned = msg.trim();
			return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
		}
	} catch {
		// Ignore malformed JSON; caller reports invalid response.
	}
	return '';
}

export class PairError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PairError';
	}
}

/**
 * `host[:port]` from whatever the user typed.
 *
 * People paste `http://192.168.1.7`, a URL with a path, a trailing slash. Only
 * the host and an explicit port identify the pair endpoint, so the scheme and
 * everything after the first `/`, `?` or `#` is dropped before validating.
 * Mirrors `normalizePairHost` in the web connect screen — the two must agree,
 * because either can be the one that runs.
 */
export function normalizePairHost(raw: string): string | null {
	let value = raw.trim();
	if (value === '') {
		return null;
	}
	value = value.replace(/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//, '');
	const authority = value.split(/[/?#]/)[0];
	if (authority === undefined || authority === '') {
		return null;
	}
	// IPv6 literals keep their brackets; everything else allows one optional port.
	const match = /^(\[[0-9a-fA-F:]+\]|[^:\s]+)(?::(\d{1,5}))?$/.exec(authority);
	if (match === null) {
		return null;
	}
	const host = match[1];
	// `match[2]` is `undefined` when no port was typed; ArkTS will not narrow
	// through `??` into a template literal, so it is assigned explicitly.
	const port: string = match[2] !== undefined ? match[2] : PAIR_PORT;
	return `${host}:${port}`;
}

/**
 * Resolve a six-character code into a room link.
 *
 * Rejects with a PairError carrying the message the UI should show. The caller
 * decides how to present it; nothing here reads or stores the credential.
 */
export function resolvePairCode(code: string, host: string, isZh: boolean = true): Promise<string> {
	const origin = normalizePairHost(host);
	if (origin === null) {
		return Promise.reject(new PairError(localizedPairText('unreachable', isZh)));
	}
	return new Promise<string>((resolve, reject) => {
		const socket = webSocket.createWebSocket();
		let settled = false;
		const finish = (fn: () => void): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			socket.close().catch(() => {});
			fn();
		};
		const timer = setTimeout(() => {
			finish(() => reject(new PairError(localizedPairText('timeout', isZh))));
		}, TIMEOUT_MS);

		socket.on('open', () => {
			const params: PairParams = { code };
			const request: PairRequest = { method: 'pair.resolve', params };
			socket.send(JSON.stringify(request)).catch((e: BusinessError) => {
				finish(() => reject(new PairError(localizedPairText('send_failed', isZh, `${e.code}`))));
			});
		});
		// `message` is an AsyncCallback<string | ArrayBuffer>: the payload is the
		// first argument, not an event object.
		socket.on('message', (err: BusinessError, data: string | ArrayBuffer) => {
			if (err) {
				finish(() => reject(new PairError(localizedPairText('invalid_response', isZh))));
				return;
			}
			const raw = typeof data === 'string' ? data : '';
			let link = '';
			let serverErrorMsg = '';
			try {
				const parsed = JSON.parse(raw) as PairReply;
				const found = parsed.result;
				if (found !== undefined && found.webLink !== undefined) {
					link = found.webLink;
				}
				const errMsg = parsed.error?.message;
				if (typeof errMsg === 'string' && errMsg.trim() !== '') {
					const cleaned = errMsg.trim();
					serverErrorMsg = cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
				}
			} catch {
				finish(() => reject(new PairError(localizedPairText('invalid_response', isZh))));
				return;
			}
			if (link !== '') {
				// Bound to a local so the closure hands a definite string to
				// resolve; ArkTS does not narrow a captured mutable through it.
				const accepted: string = link;
				finish(() => resolve(accepted));
			} else if (serverErrorMsg !== '') {
				const preserved: string = serverErrorMsg;
				finish(() => reject(new PairError(preserved)));
			} else {
				finish(() => reject(new PairError(localizedPairText('invalid_code', isZh))));
			}
		});
		socket.on('error', (e: BusinessError) => {
			hilog.warn(DOMAIN, TAG, 'socket error: %{public}s', JSON.stringify(e));
			finish(() => reject(new PairError(localizedPairText('unreachable', isZh))));
		});
		socket.connect(`ws://${origin}`, (err: BusinessError) => {
			if (err) {
				finish(() => reject(new PairError(localizedPairText('unreachable', isZh))));
			}
		});
	});
}
