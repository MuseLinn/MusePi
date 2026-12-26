#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const RELEASE_TAG = "v26.10.08-a179d3e";
const BASE_URL = `https://github.com/ahmed-alnassif/proot/releases/download/${RELEASE_TAG}`;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const JNI_LIBS_DIR = resolve(SCRIPT_DIR, "../android/app/src/main/jniLibs");

const TARGETS = [
	{ zipName: "proot-aarch64.zip", abi: "arm64-v8a" },
	{ zipName: "proot-x86_64.zip", abi: "x86_64" },
];

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

function sha256Hex(buffer) {
	return createHash("sha256").update(buffer).digest("hex");
}

function parseChecksums(text) {
	const map = new Map();
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
		if (match) {
			map.set(match[2].trim(), match[1].toLowerCase());
		}
	}
	return map;
}

/**
 * Minimal ZIP reader supporting stored (0) and deflate (8) entries.
 * Reads via the End of Central Directory record so data descriptors work reliably.
 */
function readZipEntries(buf) {
	let eocdOffset = -1;
	const minOffset = Math.max(0, buf.length - 65557);
	for (let i = buf.length - 22; i >= minOffset; i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			eocdOffset = i;
			break;
		}
	}
	if (eocdOffset === -1) {
		throw new Error("Invalid ZIP: EOCD record not found");
	}

	const totalEntries = buf.readUInt16LE(eocdOffset + 10);
	let cdOffset = buf.readUInt32LE(eocdOffset + 16);
	const entries = [];

	for (let i = 0; i < totalEntries; i++) {
		if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
			throw new Error(`Invalid ZIP central directory header at offset ${cdOffset}`);
		}
		const method = buf.readUInt16LE(cdOffset + 10);
		const compressedSize = buf.readUInt32LE(cdOffset + 20);
		const uncompressedSize = buf.readUInt32LE(cdOffset + 24);
		const nameLen = buf.readUInt16LE(cdOffset + 28);
		const extraLen = buf.readUInt16LE(cdOffset + 30);
		const commentLen = buf.readUInt16LE(cdOffset + 32);
		const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
		const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
		cdOffset += 46 + nameLen + extraLen + commentLen;

		if (name.endsWith("/")) continue;

		if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
			throw new Error(`Invalid ZIP local header for ${name} at offset ${localHeaderOffset}`);
		}
		const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
		const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
		const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
		const compressedData = buf.subarray(dataStart, dataStart + compressedSize);

		let data;
		if (method === 0) {
			data = Buffer.from(compressedData);
		} else if (method === 8) {
			data = inflateRawSync(compressedData);
		} else {
			throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
		}

		entries.push({ name, method, compressedSize, uncompressedSize, data });
	}
	return entries;
}

function inspectElfMetadata(data) {
	if (data.length < 20 || !data.subarray(0, 4).equals(ELF_MAGIC)) {
		return { isElf: false };
	}
	const elfClass = data[4] === 2 ? "ELF64" : data[4] === 1 ? "ELF32" : `class-${data[4]}`;
	const machine = data.readUInt16LE(18);
	const machineMap = { 0x3e: "x86_64", 0xb7: "aarch64", 0x28: "arm", 0x03: "x86" };
	const isLittle = data[5] === 1;
	const dtNeeded = [];
	let interp = null;

	// Parse ELF64 program headers to find PT_INTERP (3) and PT_DYNAMIC (2) -> DT_NEEDED (1).
	if (data[4] === 2 && isLittle && data.length >= 64) {
		const ePhoff = Number(data.readBigUInt64LE(32));
		const ePhentsize = data.readUInt16LE(54);
		const ePhnum = data.readUInt16LE(56);
		const loadSegs = [];
		let dynOffset = 0;
		let dynSize = 0;

		for (let i = 0; i < ePhnum; i++) {
			const off = ePhoff + i * ePhentsize;
			if (off + 56 > data.length) break;
			const pType = data.readUInt32LE(off);
			const pOffset = Number(data.readBigUInt64LE(off + 8));
			const pVaddr = Number(data.readBigUInt64LE(off + 16));
			const pFilesz = Number(data.readBigUInt64LE(off + 32));
			if (pType === 1) {
				loadSegs.push({ pOffset, pVaddr, pFilesz });
			} else if (pType === 3 && pOffset + pFilesz <= data.length) {
				interp = data.subarray(pOffset, pOffset + pFilesz).toString("utf8").replace(/\0+$/, "");
			} else if (pType === 2) {
				dynOffset = pOffset;
				dynSize = pFilesz;
			}
		}

		const vaddrToOffset = (vaddr) => {
			for (const s of loadSegs) {
				if (vaddr >= s.pVaddr && vaddr < s.pVaddr + s.pFilesz) {
					return s.pOffset + (vaddr - s.pVaddr);
				}
			}
			return -1;
		};

		if (dynOffset > 0 && dynSize > 0 && dynOffset + dynSize <= data.length) {
			let strtabVaddr = -1;
			const neededOffsets = [];
			for (let pos = dynOffset; pos + 16 <= dynOffset + dynSize; pos += 16) {
				const tag = Number(data.readBigInt64LE(pos));
				const val = Number(data.readBigUInt64LE(pos + 8));
				if (tag === 0) break;
				if (tag === 1) neededOffsets.push(val);
				if (tag === 5) strtabVaddr = val;
			}
			const strtabOff = strtabVaddr >= 0 ? vaddrToOffset(strtabVaddr) : -1;
			if (strtabOff >= 0) {
				for (const nameOff of neededOffsets) {
					const start = strtabOff + nameOff;
					if (start >= 0 && start < data.length) {
						const end = data.indexOf(0, start);
						if (end > start) {
							dtNeeded.push(data.subarray(start, end).toString("utf8"));
						}
					}
				}
			}
		}
	}

	return {
		isElf: true,
		elfClass,
		machine: machineMap[machine] ?? `0x${machine.toString(16)}`,
		interp,
		dtNeeded,
	};
}

function mapEntryToLibName(entryName) {
	const base = entryName.split("/").pop();
	if (base === "proot") return "libproot.so";
	if (base === "loader") return "libproot-loader.so";
	if (base === "loader32") return "libproot-loader32.so";
	return null;
}

async function fetchBuffer(url) {
	const res = await fetch(url, {
		headers: { "User-Agent": "MusePi-fetch-android-proot/1.0" },
		redirect: "follow",
	});
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} fetching ${url}`);
	}
	return Buffer.from(await res.arrayBuffer());
}

async function main() {
	console.log(`Fetching checksums.txt from ${BASE_URL}/checksums.txt`);
	const checksumsBuf = await fetchBuffer(`${BASE_URL}/checksums.txt`);
	const checksums = parseChecksums(checksumsBuf.toString("utf8"));

	for (const { zipName, abi } of TARGETS) {
		const expectedSha = checksums.get(zipName);
		if (!expectedSha) {
			throw new Error(`Missing SHA-256 entry for ${zipName} in checksums.txt`);
		}

		const zipUrl = `${BASE_URL}/${zipName}`;
		console.log(`\nDownloading ${zipUrl} ...`);
		const zipBuf = await fetchBuffer(zipUrl);
		const actualSha = sha256Hex(zipBuf);
		if (actualSha !== expectedSha) {
			throw new Error(`SHA-256 mismatch for ${zipName}: expected ${expectedSha}, got ${actualSha}`);
		}
		console.log(`  SHA-256 OK: ${actualSha} (${zipBuf.length} bytes)`);

		const entries = readZipEntries(zipBuf);
		console.log(`  ZIP entries (${entries.length}): ${entries.map((e) => `${e.name} (${e.data.length} B)`).join(", ")}`);

		const outDir = join(JNI_LIBS_DIR, abi);
		mkdirSync(outDir, { recursive: true });

		for (const entry of entries) {
			const targetName = mapEntryToLibName(entry.name);
			if (!targetName) {
				console.log(`  Skipping extra entry: ${entry.name}`);
				continue;
			}
			const meta = inspectElfMetadata(entry.data);
			if (!meta.isElf) {
				throw new Error(`Entry ${entry.name} in ${zipName} is not a valid ELF binary`);
			}
			const outPath = join(outDir, targetName);
			writeFileSync(outPath, entry.data, { mode: 0o755 });
			const written = readFileSync(outPath);
			const verifySha = sha256Hex(written);
			console.log(`  Extracted -> jniLibs/${abi}/${targetName}`);
			console.log(`    Size: ${written.length} B | ${meta.elfClass} ${meta.machine} | SHA-256: ${verifySha}`);
			console.log(`    PT_INTERP: ${meta.interp ?? "(static / none)"}`);
			console.log(`    DT_NEEDED: ${meta.dtNeeded.length > 0 ? meta.dtNeeded.join(", ") : "(none — fully static!)"}`);
		}
	}
	console.log("\nAll PRoot Android binaries fetched and verified.");
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
