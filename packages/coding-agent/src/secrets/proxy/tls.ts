/**
 * In-memory CA + per-host leaf certificates for the local credential proxy.
 *
 * Zero-dependency X.509 v3 DER encoding (node:crypto supplies ECDSA P-256 keys,
 * SPKI and signatures). The CA private key never leaves process memory; only
 * the public CA PEM is written to the owner-only proxy directory for child
 * processes to trust. Leaves are short-lived, cached per host, and signed for
 * exactly one DNS SAN (never a wildcard).
 */
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface ProxyCertificateAuthority {
	readonly keyPem: string;
	readonly certPem: string;
	readonly subjectDer: Uint8Array;
	readonly createdAt: number;
	readonly id: string;
}

export interface ProxyLeafCertificate {
	readonly keyPem: string;
	readonly certPem: string;
	readonly host: string;
	readonly expiresAt: number;
}

// ── DER primitives ──────────────────────────────────────────────────────────

function derLength(len: number): Uint8Array {
	if (len < 0x80) return Uint8Array.of(len);
	if (len < 0x100) return Uint8Array.of(0x81, len);
	if (len < 0x10000) return Uint8Array.of(0x82, len >> 8, len & 0xff);
	throw new Error("DER length too large");
}

function tlv(tag: number, body: Uint8Array): Uint8Array {
	const len = derLength(body.length);
	const out = new Uint8Array(1 + len.length + body.length);
	out[0] = tag;
	out.set(len, 1);
	out.set(body, 1 + len.length);
	return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	let size = 0;
	for (const part of parts) size += part.length;
	const out = new Uint8Array(size);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

const seq = (...parts: Uint8Array[]) => tlv(0x30, concat(...parts));
const set = (...parts: Uint8Array[]) => tlv(0x31, concat(...parts));
const bitString = (bytes: Uint8Array) => tlv(0x03, concat(Uint8Array.of(0), bytes));
const octetString = (bytes: Uint8Array) => tlv(0x04, bytes);
const derBoolean = (value: boolean) => tlv(0x01, Uint8Array.of(value ? 0xff : 0x00));
const derUtf8 = (value: string) => tlv(0x0c, new TextEncoder().encode(value));

function derInteger(n: bigint): Uint8Array {
	const raw: number[] = [];
	let value = n;
	while (value > 0n) {
		raw.unshift(Number(value & 0xffn));
		value >>= 8n;
	}
	if (raw.length === 0) raw.push(0);
	if (raw[0]! & 0x80) raw.unshift(0);
	return tlv(0x02, Uint8Array.from(raw));
}

function randomSerial(): bigint {
	let value = 0n;
	for (const byte of randomBytes(16)) value = (value << 8n) | BigInt(byte);
	value = value & ((1n << 127n) - 1n);
	return value === 0n ? 1n : value;
}

function derOid(oid: readonly number[]): Uint8Array {
	const parts: number[] = [40 * oid[0]! + oid[1]!];
	for (let i = 2; i < oid.length; i++) {
		let value = oid[i]!;
		const stack: number[] = [value & 0x7f];
		value >>= 7;
		while (value > 0) {
			stack.unshift(0x80 | (value & 0x7f));
			value >>= 7;
		}
		parts.push(...stack);
	}
	return tlv(0x06, Uint8Array.from(parts));
}

function derUtcTime(date: Date): Uint8Array {
	const pad = (n: number) => String(n).padStart(2, "0");
	const s = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
		date.getUTCHours(),
	)}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
	return tlv(0x17, new TextEncoder().encode(s));
}

const OID_ECDSA_SHA256 = derOid([1, 2, 840, 10045, 4, 3, 2]);
const ECDSA_SHA256_ALG = seq(OID_ECDSA_SHA256);
const OID_CN = derOid([2, 5, 4, 3]);
const OID_SAN = derOid([2, 5, 29, 17]);
const OID_BASIC_CONSTRAINTS = derOid([2, 5, 29, 19]);
const OID_KEY_USAGE = derOid([2, 5, 29, 15]);
const OID_EXT_KEY_USAGE = derOid([2, 5, 29, 37]);
const OID_SERVER_AUTH = derOid([1, 3, 6, 1, 5, 5, 7, 3, 1]);

function derName(commonName: string): Uint8Array {
	return seq(set(seq(OID_CN, derUtf8(commonName))));
}

function derExtension(oid: Uint8Array, value: Uint8Array, critical = false): Uint8Array {
	return critical ? seq(oid, derBoolean(true), octetString(value)) : seq(oid, octetString(value));
}

function derToPem(der: Uint8Array, label: string): string {
	const b64 = Buffer.from(der).toString("base64");
	const lines = b64.match(/.{1,64}/g) ?? [];
	return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

function createKeyPair(): {
	publicKeySpki: Uint8Array;
	privateKeyPem: string;
	privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
} {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	return {
		publicKeySpki: new Uint8Array(publicKey.export({ type: "spki", format: "der" })),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
		privateKey,
	};
}

/** Generate a fresh one-time CA (private key memory-only). */
export function createProxyCertificateAuthority(now: number = Date.now()): ProxyCertificateAuthority {
	const { publicKeySpki, privateKeyPem, privateKey } = createKeyPair();
	const id = randomBytes(8).toString("hex");
	const name = derName(`MusePi Local Proxy CA ${id}`);
	const notBefore = new Date(now - 5 * 60_000);
	const notAfter = new Date(now + 7 * 24 * 3600_000);
	const extensions = seq(
		derExtension(OID_BASIC_CONSTRAINTS, seq(derBoolean(true), derInteger(0n)), true),
		derExtension(OID_KEY_USAGE, bitString(Uint8Array.of(0x06)), true), // keyCertSign + cRLSign
	);
	const tbs = seq(
		tlv(0xa0, derInteger(2n)),
		derInteger(randomSerial()),
		ECDSA_SHA256_ALG,
		name,
		seq(derUtcTime(notBefore), derUtcTime(notAfter)),
		name,
		publicKeySpki,
		tlv(0xa3, extensions),
	);
	const signature = new Uint8Array(sign("sha256", tbs, privateKey));
	const certDer = seq(tbs, ECDSA_SHA256_ALG, bitString(signature));
	return {
		keyPem: privateKeyPem,
		certPem: derToPem(certDer, "CERTIFICATE"),
		subjectDer: name,
		createdAt: now,
		id,
	};
}

/** Issue a short-lived leaf certificate for exactly one normalized DNS host. */
export function issueProxyLeafCertificate(
	ca: ProxyCertificateAuthority,
	host: string,
	now: number = Date.now(),
): ProxyLeafCertificate {
	return issueProxyLeafCertificateForHosts(ca, [host], host, now);
}

/** Test helper: one leaf covering several explicit DNS SANs (never a wildcard). */
export function issueProxyLeafCertificateForHosts(
	ca: ProxyCertificateAuthority,
	hosts: readonly string[],
	commonName: string = hosts[0] ?? "",
	now: number = Date.now(),
): ProxyLeafCertificate {
	const unique = [...new Set(hosts.filter(host => host !== ""))];
	if (unique.length === 0) throw new Error("leaf certificate needs at least one host");
	const { publicKeySpki, privateKeyPem } = createKeyPair();
	const leafName = derName(commonName || unique[0]!);
	const notBefore = new Date(now - 5 * 60_000);
	const notAfter = new Date(now + 24 * 3600_000);
	// SAN dNSName is [2] IA5String (context-specific primitive tag 0x82).
	const san = seq(...unique.map(host => tlv(0x82, new TextEncoder().encode(host))));
	const extensions = seq(
		derExtension(OID_SAN, san),
		derExtension(OID_BASIC_CONSTRAINTS, seq(), true),
		derExtension(OID_KEY_USAGE, bitString(Uint8Array.of(0xa0)), true), // digitalSignature + keyEncipherment
		derExtension(OID_EXT_KEY_USAGE, seq(OID_SERVER_AUTH)),
	);
	const tbs = seq(
		tlv(0xa0, derInteger(2n)),
		derInteger(randomSerial()),
		ECDSA_SHA256_ALG,
		ca.subjectDer,
		seq(derUtcTime(notBefore), derUtcTime(notAfter)),
		leafName,
		publicKeySpki,
		tlv(0xa3, extensions),
	);
	const signature = new Uint8Array(sign("sha256", tbs, ca.keyPem));
	const certDer = seq(tbs, ECDSA_SHA256_ALG, bitString(signature));
	return {
		keyPem: privateKeyPem,
		certPem: derToPem(certDer, "CERTIFICATE"),
		host: unique[0]!,
		expiresAt: notAfter.getTime(),
	};
}

/** Write the public CA PEM where child processes can read it (owner-only). */
export function writeProxyCaFile(ca: ProxyCertificateAuthority, filePath: string): string {
	const dir = path.dirname(filePath);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	try {
		fs.chmodSync(dir, 0o700);
	} catch {
		// Windows: inherited user ACL is the boundary
	}
	fs.writeFileSync(filePath, ca.certPem, { mode: 0o600 });
	try {
		fs.chmodSync(filePath, 0o600);
	} catch {
		// Windows: inherited user ACL is the boundary
	}
	return filePath;
}
