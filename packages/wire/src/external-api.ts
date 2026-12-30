/** Shared wire contracts for MusePi's unified external API gateway (REST + SSE + OpenAI compat + OpenAPI + MCP). */

export const EXTERNAL_API_SCOPES = ["read", "message", "team:manage"] as const;
export type ExternalApiScope = (typeof EXTERNAL_API_SCOPES)[number];

export const EXTERNAL_API_HIGH_RISK_SCOPES: readonly ExternalApiScope[] = ["team:manage"];

export type ExternalApiTargetScope = "selected" | "all_public";

export type ExternalApiRunStatus = "queued" | "running" | "waiting_human" | "completed" | "stopped" | "failed";

export interface ExternalApiConfig {
	enabled: boolean;
	host: string;
	port: number;
	openaiCompat: boolean;
}

export interface ExternalApiTokenMeta {
	id: string;
	name: string;
	prefix: string;
	scopes: ExternalApiScope[];
	targetScope: ExternalApiTargetScope;
	botIds: string[];
	groupIds: string[];
	privateBotIds: string[];
	createdAt: number;
	expiresAt?: number;
	lastUsedAt?: number;
	paused?: boolean;
	rateLimitPerMin?: number;
	maxConcurrentRuns?: number;
}

export interface ExternalApiStatus {
	enabled: boolean;
	running: boolean;
	host: string;
	port: number;
	boundPort: number | null;
	openaiCompat: boolean;
	baseUrl: string | null;
	mcpUrl: string | null;
	openaiUrl: string | null;
	openapiUrl: string | null;
	lanExposed: boolean;
	error?: string;
	tokens: ExternalApiTokenMeta[];
}

export interface ExternalApiCreateTokenInput {
	name: string;
	scopes: ExternalApiScope[];
	targetScope: ExternalApiTargetScope;
	botIds?: string[];
	groupIds?: string[];
	privateBotIds?: string[];
	confirmPrivate?: boolean;
	confirmHighRisk?: boolean;
	expiresAt?: number;
	rateLimitPerMin?: number;
	maxConcurrentRuns?: number;
}

export interface ExternalApiCreateTokenResult {
	token: string;
	meta: ExternalApiTokenMeta;
}

export interface ExternalApiUpdateConfigInput {
	enabled?: boolean;
	host?: string;
	port?: number;
	openaiCompat?: boolean;
	confirmLan?: boolean;
}

export interface ExternalApiAuditEntry {
	time: number;
	tokenId?: string;
	tokenName?: string;
	method: string;
	path: string;
	targetId?: string;
	targetName?: string;
	status: number;
	durationMs: number;
}

export interface ExternalApiAuditResult {
	entries: ExternalApiAuditEntry[];
	total: number;
}

export interface ExternalApiRunRecord {
	id: string;
	status: ExternalApiRunStatus;
	kind: "bot" | "group" | "delegation";
	targetId: string;
	targetName: string;
	input: string;
	output?: string;
	error?: string;
	workId?: string;
	tokenId: string;
	createdAt: number;
	updatedAt: number;
	idempotencyKey?: string;
	requestDigest?: string;
}

export interface ExternalApiDiscoveryRecord {
	baseUrl: string;
	mcpUrl: string;
	openaiUrl: string | null;
	openapiUrl: string;
	pid: number;
	instanceId: string;
	startedAt: number;
}
