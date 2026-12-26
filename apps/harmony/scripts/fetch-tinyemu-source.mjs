#!/usr/bin/env node
/**
 * Download, verify, and vendor Bellard's MIT TinyEMU (headless RISC-V 64 +
 * VirtIO + SLiRP subset) into apps/harmony/entry/src/main/cpp/third_party/tinyemu.
 *
 * License discipline: strictly MIT (TinyEMU) + BSD (SLiRP). Zero GPL-2.0 files.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CPP_DIR = path.resolve(SCRIPT_DIR, '../entry/src/main/cpp');
const DEST_DIR = path.join(CPP_DIR, 'third_party/tinyemu');
const NOTICES_PATH = path.join(CPP_DIR, 'THIRD-PARTY-NOTICES.txt');

const TINYEMU_VERSION = '2019-12-21';
const TINYEMU_URL = `https://bellard.org/tinyemu/tinyemu-${TINYEMU_VERSION}.tar.gz`;
const TINYEMU_SHA256 = 'be8351f2121819b3172fcedce5cb1826fa12c87da1b7ed98f269d3e802a05555';
const ARCHIVE_ROOT = `tinyemu-${TINYEMU_VERSION}`;

// Headless RISC-V 64 + VirtIO + SLiRP allowlist (no SDL, X11, curl, fs_net, x86).
const ROOT_FILES = [
	'cutils.c',
	'cutils.h',
	'fs.c',
	'fs.h',
	'fs_disk.c',
	'fs_utils.h',
	'iomem.c',
	'iomem.h',
	'json.c',
	'json.h',
	'list.h',
	'machine.c',
	'machine.h',
	'pci.c',
	'pci.h',
	'riscv_cpu.c',
	'riscv_cpu.h',
	'riscv_cpu_fp_template.h',
	'riscv_cpu_priv.h',
	'riscv_cpu_template.h',
	'riscv_machine.c',
	'simplefb.c',
	'softfp.c',
	'softfp.h',
	'softfp_template.h',
	'softfp_template_icvt.h',
	'virtio.c',
	'virtio.h',
];

const SLIRP_FILES = [
	'bootp.c',
	'bootp.h',
	'cksum.c',
	'debug.h',
	'if.c',
	'if.h',
	'ip.h',
	'ip_icmp.c',
	'ip_icmp.h',
	'ip_input.c',
	'ip_output.c',
	'libslirp.h',
	'main.h',
	'mbuf.c',
	'mbuf.h',
	'misc.c',
	'misc.h',
	'sbuf.c',
	'sbuf.h',
	'slirp.c',
	'slirp.h',
	'slirp_config.h',
	'socket.c',
	'socket.h',
	'tcp.h',
	'tcp_input.c',
	'tcp_output.c',
	'tcp_subr.c',
	'tcp_timer.c',
	'tcp_timer.h',
	'tcp_var.h',
	'tcpip.h',
	'tftp.h',
	'udp.c',
	'udp.h',
];

// Read upstream MIT notice or copyright headers for THIRD-PARTY-NOTICES.txt.
const TINYEMU_MIT_FALLBACK = `TinyEMU (${TINYEMU_VERSION})
Source: ${TINYEMU_URL}
SHA-256: ${TINYEMU_SHA256}
License: MIT (see copyright headers in extracted source files)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`;

function sha256File(filePath) {
	const hash = createHash('sha256');
	hash.update(fs.readFileSync(filePath));
	return hash.digest('hex');
}

function parseArgs(argv) {
	let archivePath = null;
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === '--archive' && argv[i + 1]) {
			archivePath = path.resolve(argv[i + 1]);
			i += 1;
		}
	}
	return { archivePath };
}

function downloadArchive(destFile, url = TINYEMU_URL, redirectsLeft = 5) {
	return new Promise((resolve, reject) => {
		console.log(`Downloading ${url} ...`);
		const req = https.get(url, { headers: { 'Accept-Encoding': 'identity' } }, (res) => {
			if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
				res.resume();
				if (redirectsLeft <= 0) {
					reject(new Error(`Too many redirects downloading ${TINYEMU_URL}`));
					return;
				}
				const nextUrl = new URL(res.headers.location, url).toString();
				downloadArchive(destFile, nextUrl, redirectsLeft - 1).then(resolve, reject);
				return;
			}
			if (res.statusCode !== 200) {
				res.resume();
				reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
				return;
			}
			const out = fs.createWriteStream(destFile);
			let bytes = 0;
			res.on('data', (chunk) => {
				bytes += chunk.length;
			});
			res.pipe(out);
			out.on('finish', () => {
				out.close(() => resolve(bytes));
			});
			out.on('error', reject);
			res.on('error', reject);
		});
		req.on('error', reject);
	});
}

function collectSlirpCopyrights(extractedRoot) {
	const copyrightPath = path.join(extractedRoot, 'slirp', 'COPYRIGHT');
	if (fs.existsSync(copyrightPath)) {
		return fs.readFileSync(copyrightPath, 'utf8').trim();
	}
	return `SLiRP user-mode TCP/IP stack (as bundled with TinyEMU ${TINYEMU_VERSION})
Copyright (c) 1995,1996 Danny Gasparovski and others.
Licensed under the 3-clause BSD license. See individual source file headers.`;
}

function mainHeaderComment(filePath) {
	const text = fs.readFileSync(filePath, 'utf8');
	const match = text.match(/\/\*[\s\S]*?\*\//);
	return match ? match[0].trim() : '';
}

async function main() {
	const { archivePath } = parseArgs(process.argv.slice(2));
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musepi-tinyemu-'));
	try {
		const tarball = archivePath ?? path.join(tmpDir, `tinyemu-${TINYEMU_VERSION}.tar.gz`);
		if (!archivePath) {
			const bytes = await downloadArchive(tarball);
			console.log(`Downloaded ${bytes} bytes`);
		} else if (!fs.existsSync(tarball)) {
			throw new Error(`Archive not found: ${tarball}`);
		}

		const actualSha = sha256File(tarball);
		if (actualSha !== TINYEMU_SHA256) {
			throw new Error(`SHA-256 mismatch: expected ${TINYEMU_SHA256}, got ${actualSha}`);
		}
		console.log(`SHA-256 verified: ${actualSha}`);

		const extractDir = path.join(tmpDir, 'extract');
		fs.mkdirSync(extractDir, { recursive: true });
		execFileSync('tar', ['-xzf', tarball, '-C', extractDir], { stdio: 'inherit' });

		const extractedRoot = path.join(extractDir, ARCHIVE_ROOT);
		if (!fs.existsSync(extractedRoot)) {
			throw new Error(`Unexpected archive layout: missing ${ARCHIVE_ROOT}`);
		}

		// Recreate destination cleanly with only the headless allowlist.
		fs.rmSync(DEST_DIR, { recursive: true, force: true });
		fs.mkdirSync(path.join(DEST_DIR, 'slirp'), { recursive: true });

		const copied = [];
		for (const rel of ROOT_FILES) {
			const src = path.join(extractedRoot, rel);
			if (!fs.existsSync(src)) {
				throw new Error(`Missing expected TinyEMU file: ${rel}`);
			}
			fs.copyFileSync(src, path.join(DEST_DIR, rel));
			copied.push(rel);
		}
		for (const name of SLIRP_FILES) {
			const rel = path.join('slirp', name);
			const src = path.join(extractedRoot, rel);
			if (!fs.existsSync(src)) {
				throw new Error(`Missing expected SLiRP file: ${rel}`);
			}
			fs.copyFileSync(src, path.join(DEST_DIR, rel));
			copied.push(`slirp/${name}`);
		}

		// Double-check no forbidden GPL/GUI/network-fs files leaked in.
		const forbidden = ['sdl.c', 'x86_cpu.c', 'x86_machine.c', 'fs_net.c', 'fs_wget.c', 'fs_wget.h', 'temu.c', 'jsemu.c'];
		for (const bad of forbidden) {
			if (fs.existsSync(path.join(DEST_DIR, bad))) {
				throw new Error(`Forbidden file present: ${bad}`);
			}
		}

		// Build THIRD-PARTY-NOTICES.txt from upstream license headers.
		const riscvHeader = mainHeaderComment(path.join(extractedRoot, 'riscv_machine.c'));
		const slirpCopyright = collectSlirpCopyrights(extractedRoot);
		const notices = [
			'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
			'=============================================',
			'',
			'libmusepi_linux_vm embeds a headless RISC-V 64 + VirtIO + SLiRP subset of',
			`Fabrice Bellard's TinyEMU (${TINYEMU_VERSION}). Zero GPL-2.0 files are included.`,
			'',
			'1. TinyEMU (MIT License)',
			'------------------------',
			TINYEMU_MIT_FALLBACK,
			'',
			'Representative upstream copyright notice (riscv_machine.c):',
			riscvHeader,
			'',
			'2. SLiRP (BSD License)',
			'----------------------',
			slirpCopyright,
			'',
			'3. Vendored Files',
			'-----------------',
			...copied.map((f) => `- third_party/tinyemu/${f}`),
			'',
		].join('\n');
		fs.writeFileSync(NOTICES_PATH, notices, 'utf8');

		console.log(`Extracted ${copied.length} files into ${DEST_DIR}`);
		console.log(`Wrote ${NOTICES_PATH}`);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
