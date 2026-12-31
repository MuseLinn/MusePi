/**
 * Exact-origin `WebMessagePort` bridge controller for the MusePi HarmonyOS shell.
 *
 * Transfers a single-use `MessagePort` strictly to the shell's normalized origin
 * (never wildcard `*`), rotates the port on every navigation, and dispatches
 * only allowlisted async actions validated by {@link BridgePolicy}.
 */
import { webview } from '@kit.ArkWeb';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import {
	BRIDGE_HANDSHAKE_TYPE,
	BridgeRequestEnvelope,
	MAX_PENDING_REQUESTS,
	buildPagePortAdapterScript,
	formatBridgeEvent,
	formatBridgeReply,
	normalizeExactOrigin,
	parseBridgeRequest,
} from './bridge-policy';

export interface MuseWebBridgeHandlers {
	setClipboard: (text: string) => Promise<boolean>;
	putCredential: (key: string, secret: string) => Promise<boolean>;
	getCredential: (key: string) => Promise<string | null>;
	deleteCredential: (key: string) => Promise<boolean>;
	authenticate: (title?: string, subtitle?: string) => Promise<boolean>;
	reportSettingsAgentResult: (json: string, requestId: string) => void;
}

export class WebBridgeController {
	private readonly controller: webview.WebviewController;
	private readonly handlers: MuseWebBridgeHandlers;
	private activePort: webview.WebMessagePort | null = null;
	private inFlightCount: number = 0;

	constructor(controller: webview.WebviewController, handlers: MuseWebBridgeHandlers) {
		this.controller = controller;
		this.handlers = handlers;
	}

	/** Detach and close the current `WebMessagePort` before navigation or teardown. */
	public detach(): void {
		const port = this.activePort;
		this.activePort = null;
		this.inFlightCount = 0;
		if (port !== null) {
			this.closePortQuietly(port);
		}
	}

	/** Install the page-side one-shot adapter and transfer a fresh `WebMessagePort` to `expectedOrigin`. */
	public attach(expectedOrigin: string): boolean {
		const normalizedOrigin = normalizeExactOrigin(expectedOrigin);
		if (!normalizedOrigin) {
			this.detach();
			return false;
		}
		this.detach();

		const initToken = this.generateInitToken();
		if (initToken.length < 16) {
			return false;
		}

		let ports: webview.WebMessagePort[];
		try {
			ports = this.controller.createWebMessagePorts(false);
		} catch {
			return false;
		}
		if (!ports || ports.length < 2) {
			return false;
		}
		const pagePort: webview.WebMessagePort = ports[0];
		const nativePort: webview.WebMessagePort = ports[1];
		this.activePort = nativePort;

		try {
			nativePort.onMessageEvent((message: webview.WebMessage) => {
				if (typeof message !== 'string') {
					return;
				}
				this.handleIncomingMessage(nativePort, message);
			});
		} catch {
			this.detach();
			return false;
		}

		const adapterScript = buildPagePortAdapterScript(normalizedOrigin, initToken);
		const handshakePayload = JSON.stringify({ type: BRIDGE_HANDSHAKE_TYPE, token: initToken });

		try {
			this.controller.runJavaScript(adapterScript).then(() => {
				if (this.activePort !== nativePort) {
					this.closePortQuietly(pagePort);
					return;
				}
				try {
					this.controller.postMessage(handshakePayload, [pagePort], normalizedOrigin);
				} catch {
					this.detach();
				}
			}).catch(() => {
				if (this.activePort === nativePort) {
					this.detach();
				}
				this.closePortQuietly(pagePort);
			});
		} catch {
			this.detach();
			this.closePortQuietly(pagePort);
			return false;
		}
		return true;
	}

	/** Push a native event over the active `WebMessagePort` if attached. */
	public postEvent(event: string, payloadJson: string): boolean {
		const port = this.activePort;
		if (!port) {
			return false;
		}
		try {
			port.postMessageEvent(formatBridgeEvent(event, payloadJson));
			return true;
		} catch {
			return false;
		}
	}

	private handleIncomingMessage(port: webview.WebMessagePort, raw: string): void {
		if (this.activePort !== port) {
			return;
		}
		const parsed = parseBridgeRequest(raw);
		if (!parsed.ok || !parsed.request) {
			if (parsed.id) {
				this.sendReply(port, formatBridgeReply(parsed.id, false, undefined, parsed.errorCode ?? 'invalid_request'));
			}
			return;
		}
		if (this.inFlightCount >= MAX_PENDING_REQUESTS) {
			this.sendReply(port, formatBridgeReply(parsed.request.id, false, undefined, 'too_many_pending_requests'));
			return;
		}
		this.inFlightCount += 1;
		void this.dispatchRequest(port, parsed.request);
	}

	private async dispatchRequest(port: webview.WebMessagePort, req: BridgeRequestEnvelope): Promise<void> {
		try {
			let resultJson: string = 'null';
			if (req.action === 'clipboard.write') {
				const ok = await this.handlers.setClipboard(req.params.text ?? '');
				resultJson = JSON.stringify(ok);
			} else if (req.action === 'credential.put') {
				const ok = await this.handlers.putCredential(req.params.key ?? '', req.params.secret ?? '');
				resultJson = JSON.stringify(ok);
			} else if (req.action === 'credential.get') {
				const secret = await this.handlers.getCredential(req.params.key ?? '');
				resultJson = JSON.stringify(secret);
			} else if (req.action === 'credential.delete') {
				const ok = await this.handlers.deleteCredential(req.params.key ?? '');
				resultJson = JSON.stringify(ok);
			} else if (req.action === 'auth.authenticate') {
				const ok = await this.handlers.authenticate(req.params.title, req.params.subtitle);
				resultJson = JSON.stringify(ok);
			} else if (req.action === 'settingsAgent.report') {
				this.handlers.reportSettingsAgentResult(req.params.json ?? '', req.params.requestId ?? '');
				resultJson = 'true';
			}
			this.sendReply(port, formatBridgeReply(req.id, true, resultJson));
		} catch {
			this.sendReply(port, formatBridgeReply(req.id, false, undefined, 'handler_error'));
		} finally {
			this.inFlightCount = Math.max(0, this.inFlightCount - 1);
		}
	}

	private sendReply(port: webview.WebMessagePort, serialized: string): void {
		if (this.activePort !== port) {
			return;
		}
		try {
			port.postMessageEvent(serialized);
		} catch {
			// Port closed during reply; ignore.
		}
	}

	private generateInitToken(): string {
		try {
			const rand = cryptoFramework.createRandom();
			const blob = rand.generateRandomSync(16);
			let hex = '';
			for (let i = 0; i < blob.data.length; i++) {
				hex += blob.data[i].toString(16).padStart(2, '0');
			}
			return hex;
		} catch {
			return '';
		}
	}

	private closePortQuietly(port: webview.WebMessagePort): void {
		try {
			port.close();
		} catch {
			// Already closed.
		}
	}
}
