/**
 * Portable wire-protocol policy and page adapter script for the HarmonyOS
 * exact-origin `WebMessagePort` bridge.
 *
 * Kept strictly free of `@kit.*` and `@ohos.*` imports so both the ArkTS
 * toolchain and Bun contract tests can execute the exact same policy logic.
 */

export const BRIDGE_HANDSHAKE_TYPE: string = 'musepi.bridge.init';
export const MAX_BRIDGE_MESSAGE_BYTES: number = 256 * 1024;
export const MAX_PENDING_REQUESTS: number = 32;

export type HarmonyBridgeAction =
	| 'clipboard.write'
	| 'credential.put'
	| 'credential.get'
	| 'credential.delete'
	| 'auth.authenticate'
	| 'settingsAgent.report';

export const HARMONY_BRIDGE_ACTIONS: ReadonlyArray<HarmonyBridgeAction> = [
	'clipboard.write',
	'credential.put',
	'credential.get',
	'credential.delete',
	'auth.authenticate',
	'settingsAgent.report',
];

export interface BridgeRequestParams {
	text?: string;
	key?: string;
	secret?: string;
	title?: string;
	subtitle?: string;
	json?: string;
	requestId?: string;
}

export interface BridgeRequestEnvelope {
	id: string;
	action: HarmonyBridgeAction;
	params: BridgeRequestParams;
}

export interface BridgeParseResult {
	ok: boolean;
	request?: BridgeRequestEnvelope;
	errorCode?: string;
	id?: string;
}

export interface BridgeReplyEnvelope {
	type: 'reply';
	id: string;
	ok: boolean;
	result?: string;
	error?: string;
}

export interface BridgeEventEnvelope {
	type: 'event';
	event: string;
	payload: string;
}

/**
 * Pure UTF-8 byte length calculation (zero Node/Buffer dependency for ArkTS).
 */
export function utf8ByteLength(text: string): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x80) {
			bytes += 1;
		} else if (code < 0x800) {
			bytes += 2;
		} else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
			const next = text.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4;
				i += 1;
			} else {
				bytes += 3;
			}
		} else {
			bytes += 3;
		}
	}
	return bytes;
}

/**
 * Normalize an exact origin (`https://host[:port]` or loopback `http://127.0.0.1|localhost[:port]`).
 * Rejects wildcards (`*`), userinfo, paths/queries/fragments, and non-HTTP(S) schemes.
 */
export function normalizeExactOrigin(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (trimmed.length === 0 || trimmed === '*') {
		return null;
	}
	const match = /^(https?):\/\/([^/?#@\s]+)(\/)?$/i.exec(trimmed);
	if (!match) {
		return null;
	}
	const scheme = match[1].toLowerCase();
	const authority = match[2].toLowerCase();
	if (authority.indexOf('*') >= 0 || authority.indexOf('\\') >= 0) {
		return null;
	}
	const colonIdx = authority.lastIndexOf(':');
	let host = authority;
	let port = '';
	if (colonIdx > 0 && authority.indexOf(']') < colonIdx) {
		host = authority.slice(0, colonIdx);
		port = authority.slice(colonIdx + 1);
		if (!/^\d{1,5}$/.test(port)) {
			return null;
		}
		const portNum = Number(port);
		if (portNum < 1 || portNum > 65535) {
			return null;
		}
	}
	if (host.length === 0 || !/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) {
		return null;
	}
	if (scheme === 'http' && host !== 'localhost' && host !== '127.0.0.1') {
		return null;
	}
	const defaultPort = scheme === 'https' ? '443' : '80';
	const normalizedPort = port.length > 0 && port !== defaultPort ? `:${port}` : '';
	return `${scheme}://${host}${normalizedPort}`;
}

/**
 * Strict exact-origin comparison for `MessageEvent.origin` and `postMessage` targets.
 */
export function isTrustedBridgeOrigin(actualOrigin: string, expectedOrigin: string): boolean {
	const actual = normalizeExactOrigin(actualOrigin);
	const expected = normalizeExactOrigin(expectedOrigin);
	if (!actual || !expected) {
		return false;
	}
	return actual === expected;
}

export function isAllowlistedBridgeAction(action: string): boolean {
	for (let i = 0; i < HARMONY_BRIDGE_ACTIONS.length; i++) {
		if (HARMONY_BRIDGE_ACTIONS[i] === action) {
			return true;
		}
	}
	return false;
}

function readOptionalString(source: Record<string, Object | null | undefined>, key: string): string | undefined {
	const value = source[key];
	return typeof value === 'string' ? value : undefined;
}

/**
 * Validate and parse an incoming `WebMessagePort` JSON request string.
 */
export function parseBridgeRequest(raw: string): BridgeParseResult {
	if (typeof raw !== 'string' || raw.length === 0) {
		return { ok: false, errorCode: 'empty_message' };
	}
	if (utf8ByteLength(raw) > MAX_BRIDGE_MESSAGE_BYTES) {
		return { ok: false, errorCode: 'payload_too_large' };
	}
	let parsed: Object;
	try {
		parsed = JSON.parse(raw) as Object;
	} catch {
		return { ok: false, errorCode: 'invalid_json' };
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { ok: false, errorCode: 'invalid_envelope' };
	}
	const record = parsed as Record<string, Object | null | undefined>;
	const idValue = record['id'];
	if (typeof idValue !== 'string' || idValue.trim().length === 0 || idValue.length > 128) {
		return { ok: false, errorCode: 'invalid_id' };
	}
	const actionValue = record['action'];
	if (typeof actionValue !== 'string' || !isAllowlistedBridgeAction(actionValue)) {
		return { ok: false, id: idValue, errorCode: 'disallowed_action' };
	}
	const rawParams = record['params'];
	const params: BridgeRequestParams = {};
	if (rawParams !== undefined && rawParams !== null) {
		if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
			return { ok: false, id: idValue, errorCode: 'invalid_params' };
		}
		const p = rawParams as Record<string, Object | null | undefined>;
		params.text = readOptionalString(p, 'text');
		params.key = readOptionalString(p, 'key');
		params.secret = readOptionalString(p, 'secret');
		params.title = readOptionalString(p, 'title');
		params.subtitle = readOptionalString(p, 'subtitle');
		params.json = readOptionalString(p, 'json');
		params.requestId = readOptionalString(p, 'requestId');
	}
	return {
		ok: true,
		id: idValue,
		request: {
			id: idValue,
			action: actionValue as HarmonyBridgeAction,
			params,
		},
	};
}

export function formatBridgeReply(id: string, ok: boolean, result?: string, error?: string): string {
	const envelope: BridgeReplyEnvelope = { type: 'reply', id, ok };
	if (result !== undefined) {
		envelope.result = result;
	}
	if (error !== undefined) {
		envelope.error = error;
	}
	return JSON.stringify(envelope);
}

export function formatBridgeEvent(event: string, payload: string): string {
	const envelope: BridgeEventEnvelope = { type: 'event', event, payload };
	return JSON.stringify(envelope);
}

/**
 * Build the page-side one-shot `WebMessagePort` handshake adapter script.
 *
 * Accepts a transferred `MessagePort` strictly when:
 *   1. `event.origin === expectedOrigin` (no wildcard),
 *   2. `event.data` matches `{ type: 'musepi.bridge.init', token: initToken }`,
 *   3. `event.ports.length > 0`,
 * and unregisters the window listener immediately after consuming `initToken`.
 */
export function buildPagePortAdapterScript(expectedOrigin: string, initToken: string): string {
	const normalizedOrigin = normalizeExactOrigin(expectedOrigin);
	if (!normalizedOrigin) {
		throw new Error(`Invalid bridge expectedOrigin: ${expectedOrigin}`);
	}
	if (initToken.trim().length < 16) {
		throw new Error('Bridge initToken must be at least 16 characters');
	}
	const originLiteral = JSON.stringify(normalizedOrigin);
	const tokenLiteral = JSON.stringify(initToken);
	const handshakeTypeLiteral = JSON.stringify(BRIDGE_HANDSHAKE_TYPE);
	return `(function(){
  var expectedOrigin = ${originLiteral};
  var initToken = ${tokenLiteral};
  var maxPending = ${MAX_PENDING_REQUESTS};
  var consumed = false;
  var activePort = null;
  var seq = 0;
  var pending = new Map();
  var listeners = new Set();

  function failAll(reason) {
    pending.forEach(function(entry) { entry.reject(new Error(reason)); });
    pending.clear();
  }

  function handlePortMessage(ev) {
    var data;
    try { data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; } catch (_) { return; }
    if (!data || typeof data !== 'object') return;
    if (data.type === 'reply' && typeof data.id === 'string') {
      var entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error || 'bridge_error'));
    } else if (data.type === 'event' && typeof data.event === 'string') {
      listeners.forEach(function(fn) { try { fn(data.event, data.payload); } catch (_) {} });
    }
  }

  function onInitMessage(ev) {
    if (consumed) return;
    if (ev.origin !== expectedOrigin) return;
    var data = ev.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (_) { return; }
    }
    if (!data || data.type !== ${handshakeTypeLiteral} || data.token !== initToken) return;
    if (!ev.ports || ev.ports.length === 0) return;
    consumed = true;
    window.removeEventListener('message', onInitMessage);
    if (activePort && typeof activePort.close === 'function') {
      try { activePort.close(); } catch (_) {}
    }
    failAll('bridge_rotated');
    activePort = ev.ports[0];
    activePort.onmessage = handlePortMessage;
    if (typeof activePort.start === 'function') activePort.start();
    window.__musepiBridgePort = {
      ready: true,
      origin: expectedOrigin,
      invoke: function(action, params) {
        return new Promise(function(resolve, reject) {
          if (!activePort) { reject(new Error('bridge_detached')); return; }
          if (pending.size >= maxPending) { reject(new Error('too_many_pending_requests')); return; }
          var id = 'mp_' + (++seq);
          pending.set(id, { resolve: resolve, reject: reject });
          try {
            activePort.postMessage(JSON.stringify({ id: id, action: action, params: params || {} }));
          } catch (err) {
            pending.delete(id);
            reject(err);
          }
        });
      },
      onEvent: function(fn) {
        listeners.add(fn);
        return function() { listeners.delete(fn); };
      }
    };
  }

  window.addEventListener('message', onInitMessage);
})();`;
}
