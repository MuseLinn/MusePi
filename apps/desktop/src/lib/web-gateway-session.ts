/**
 * Desktop web-gateway session helpers: auth-loss detection, viewer-scope copy,
 * and owner-only RPC error mapping.
 */

import { t } from "@musepi/client-core";

type WebGatewayScope = "owner" | "viewer";

export function isGatewayAuthLoss(input: { closeCode?: number; closeReason?: string; message?: string }): boolean {
	if (input.closeCode === 4003) return true;
	const text = `${input.closeReason ?? ""} ${input.message ?? ""}`.toLowerCase();
	return text.includes("device revoked") || text.includes("unauthorized") || text.includes("code 4003");
}

export function isOwnerAccessError(message: string): boolean {
	return /requires owner access/i.test(message) || /forbidden:.*owner/i.test(message);
}

export function friendlyGatewayRpcError(message: string): string {
	if (isOwnerAccessError(message)) return t("shell.webGatewayViewerReadOnly");
	if (isGatewayAuthLoss({ message })) return t("shell.webGatewaySessionExpired");
	return message;
}

export function gatewayScopeOf(value: unknown): WebGatewayScope | undefined {
	return value === "owner" || value === "viewer" ? value : undefined;
}
