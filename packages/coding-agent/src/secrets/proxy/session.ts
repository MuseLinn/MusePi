/**
 * Per-bash-call / per-async-job grant helpers for the local credential proxy.
 *
 * A grant gets a random opaque token (the server stores only its SHA-256), one
 * random fake `mspp_…` value per included entry (never derived from / carrying
 * the real value's length or prefix), and a private temp dir holding only a
 * `.curlrc` pointing at the public CA PEM. None of these values are persisted
 * in the vault, logs or audit ledger.
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SecretProxyApprovalRequest, SecretProxyApprovalResult } from "./types";

export const PROXY_FAKE_PREFIX = "mspp_";
export const PROXY_GRANT_TTL_MS = 24 * 3600_000;
export const PROXY_APPROVAL_TIMEOUT_DEFAULT_MS = 120_000;

export interface ProxyGrantInit {
	agentDir: string;
	cwd: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	toolCallId?: string;
	entryNames: string[];
	caFilePath: string;
	token: string;
	port: number;
	now?: number;
	expiresAt?: number;
	approvalTimeoutMs?: number;
	denyMode?: "forward" | "reject";
	requestApproval?: (request: SecretProxyApprovalRequest) => Promise<SecretProxyApprovalResult>;
}

export interface ProxyGrantEntry {
	name: string;
	fake: string;
	/** Snapshot used to recognize this grant's fake even if metadata changes mid-run. */
	scheme: "bearer" | "header" | "basic";
	header: string;
	username?: string;
}

export interface ProxyGrant {
	id: string;
	token: string;
	tokenHash: string;
	agentDir: string;
	cwd: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	toolCallId?: string;
	actorKind: "user" | "bot" | "subagent" | "unknown";
	createdAt: number;
	expiresAt: number;
	entries: Map<string, ProxyGrantEntry>;
	/** fake → entry name (unique within the grant). */
	fakeToEntry: Map<string, string>;
	approvalTimeoutMs: number;
	denyMode: "forward" | "reject";
	requestApproval?: (request: SecretProxyApprovalRequest) => Promise<SecretProxyApprovalResult>;
	tokenHashHex: string;
	caFilePath: string;
	proxyUrl: string;
	grantDir: string;
	disposed: boolean;
}

export function sha256Hex(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

export function randomGrantToken(): string {
	return randomBytes(32).toString("base64url");
}

export function randomProxyId(): string {
	return randomBytes(16).toString("hex");
}

export function generateProxyFake(used: Set<string>): string {
	for (let attempt = 0; attempt < 32; attempt++) {
		const fake = `${PROXY_FAKE_PREFIX}${randomBytes(18).toString("base64url")}`;
		if (!used.has(fake)) {
			used.add(fake);
			return fake;
		}
	}
	throw new Error("could not allocate a unique proxy fake value");
}

function posixPath(value: string): string {
	return value.replace(/\\/g, "/");
}

function buildProxyUrl(token: string, port: number): string {
	return `http://${token}@127.0.0.1:${port}`;
}

/** Build the child-only env that points HTTPS clients at the grant's proxy + CA. */
export function buildProxyEnv(options: {
	proxyUrl: string;
	caFilePath: string;
	grantDir: string;
}): Record<string, string> {
	const ca = posixPath(options.caFilePath);
	const env: Record<string, string> = {
		HTTPS_PROXY: options.proxyUrl,
		https_proxy: options.proxyUrl,
		NO_PROXY: "localhost,127.0.0.1,::1",
		no_proxy: "localhost,127.0.0.1,::1",
		NODE_USE_ENV_PROXY: "1",
		NODE_EXTRA_CA_CERTS: ca,
		SSL_CERT_FILE: ca,
		REQUESTS_CA_BUNDLE: ca,
		CURL_CA_BUNDLE: ca,
		GIT_SSL_CAINFO: ca,
		PIP_CERT: ca,
		DENO_CERT: ca,
		AWS_CA_BUNDLE: ca,
		CURL_HOME: options.grantDir,
	};
	return env;
}

/** Create the per-grant 0700 temp dir with a `.curlrc` naming only the CA. */
export function createGrantDirectory(caFilePath: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-"));
	try {
		fs.chmodSync(dir, 0o700);
	} catch {
		// Windows: inherited profile ACL is the boundary
	}
	const ca = posixPath(caFilePath).replace(/"/g, '\\"');
	// Windows curl uses Schannel: it reads .curlrc's cacert, and without
	// ssl-no-revoke it rejects a local ephemeral CA whose revocation status is
	// unknowable. The flag only affects this grant's child process; upstream TLS
	// verification remains strict inside the proxy.
	const extra = process.platform === "win32" ? "ssl-no-revoke\n" : "";
	fs.writeFileSync(path.join(dir, ".curlrc"), `cacert = "${ca}"\n${extra}`, { mode: 0o600 });
	try {
		fs.chmodSync(path.join(dir, ".curlrc"), 0o600);
	} catch {
		// Windows
	}
	return dir;
}

export function removeGrantDirectory(dir: string | undefined): void {
	if (!dir) return;
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	} catch {
		// best effort; dir is only CA config and contains no secret
	}
}

export function createProxyGrant(init: ProxyGrantInit): ProxyGrant {
	const now = init.now ?? Date.now();
	const tokenHashHex = sha256Hex(init.token);
	const grantDir = createGrantDirectory(init.caFilePath);
	const proxyUrl = buildProxyUrl(init.token, init.port);
	const entries = new Map<string, ProxyGrantEntry>();
	const fakeToEntry = new Map<string, string>();
	const usedFakes = new Set<string>();
	// Placeholder entries with fakes; snapshots are attached by the service.
	for (const name of init.entryNames) {
		const fake = generateProxyFake(usedFakes);
		fakeToEntry.set(fake, name);
		entries.set(name, { name, fake, scheme: "bearer", header: "Authorization" });
	}
	return {
		id: randomProxyId(),
		token: init.token,
		tokenHash: tokenHashHex,
		agentDir: path.resolve(init.agentDir),
		cwd: init.cwd,
		sessionId: init.sessionId,
		...(init.botId ? { botId: init.botId } : {}),
		...(init.botName ? { botName: init.botName } : {}),
		...(init.toolCallId ? { toolCallId: init.toolCallId } : {}),
		actorKind: init.botId ? "bot" : "user",
		createdAt: now,
		expiresAt: init.expiresAt ?? now + PROXY_GRANT_TTL_MS,
		entries,
		fakeToEntry,
		approvalTimeoutMs: init.approvalTimeoutMs ?? PROXY_APPROVAL_TIMEOUT_DEFAULT_MS,
		denyMode: init.denyMode ?? "forward",
		...(init.requestApproval ? { requestApproval: init.requestApproval } : {}),
		tokenHashHex,
		caFilePath: init.caFilePath,
		proxyUrl,
		grantDir,
		disposed: false,
	};
}
