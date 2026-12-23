/**
 * Parse `git cat-file --batch` stdout. Each record is a header line
 * (`<oid> <type> <size>` or `<name> missing`) followed by exactly `size`
 * content bytes and a trailing newline. Content is returned as UTF-8 text
 * because turn snapshots already treat blobs as text.
 */

export interface CatFileBatchBlob {
	text: string | null;
	size: number;
	missing: boolean;
}

export function parseCatFileBatch(stdout: Uint8Array, expected: number): CatFileBatchBlob[] {
	const out: CatFileBatchBlob[] = [];
	let offset = 0;
	const decoder = new TextDecoder();
	while (out.length < expected && offset < stdout.length) {
		const nl = stdout.indexOf(0x0a, offset);
		if (nl < 0) break;
		const header = decoder.decode(stdout.subarray(offset, nl));
		offset = nl + 1;
		if (header.endsWith(" missing")) {
			out.push({ text: null, size: 0, missing: true });
			continue;
		}
		const sizeRaw = header.slice(header.lastIndexOf(" ") + 1);
		const size = Number.parseInt(sizeRaw, 10);
		if (!Number.isFinite(size) || size < 0) {
			out.push({ text: null, size: 0, missing: true });
			continue;
		}
		const end = Math.min(stdout.length, offset + size);
		const text = decoder.decode(stdout.subarray(offset, end));
		offset = end;
		if (stdout[offset] === 0x0a) offset += 1;
		out.push({ text, size, missing: false });
	}
	while (out.length < expected) out.push({ text: null, size: 0, missing: true });
	return out;
}
