/**
 * Byte-oriented streaming response redactor for injected proxy responses.
 *
 * Keeps only the longest suffix that could still become a configured secret
 * form; every other byte is emitted immediately, so an SSE chunk with no
 * secret prefix incurs zero extra buffering. Matching operates on UTF-8 bytes
 * (all secret forms are encoded as UTF-8), so a multi-byte character split
 * across chunks is preserved intact.
 */
import { secretForms } from "../forms";

interface RedactionForm {
	bytes: Buffer;
	marker: Buffer;
}

export interface SecretStreamRedactor {
	/** Feed a chunk and return the bytes safe to emit now. */
	push(chunk: Buffer | Uint8Array | string): Buffer;
	/** Flush at end of stream (returns the remaining carried bytes). */
	end(): Buffer;
}

function buildForms(entries: ReadonlyArray<{ name: string; value: string }>): RedactionForm[] {
	const seen = new Set<string>();
	const forms: RedactionForm[] = [];
	for (const { name, value } of entries) {
		if (!value) continue;
		const marker = Buffer.from(`[secret:${name}]`, "utf8");
		for (const form of secretForms(value)) {
			if (form === "") continue;
			const bytes = Buffer.from(form, "utf8");
			const key = bytes.toString("base64");
			if (seen.has(key)) continue;
			seen.add(key);
			forms.push({ bytes, marker });
		}
	}
	return forms.sort((a, b) => b.bytes.length - a.bytes.length);
}

/** Whether `remaining` is a proper prefix of at least one form. */
function isProperPrefix(forms: readonly RedactionForm[], remaining: Buffer): boolean {
	for (const form of forms) {
		if (remaining.length < form.bytes.length && form.bytes.subarray(0, remaining.length).equals(remaining)) {
			return true;
		}
	}
	return false;
}

export function createSecretStreamRedactor(
	entries: ReadonlyArray<{ name: string; value: string }>,
): SecretStreamRedactor {
	const forms = buildForms(entries);
	let carry: Buffer = Buffer.alloc(0);

	return {
		push(chunk) {
			if (forms.length === 0) return typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
			const input = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
			if (input.length === 0) return Buffer.alloc(0);
			const buffer = carry.length > 0 ? Buffer.concat([carry, input]) : input;
			carry = Buffer.alloc(0);
			const out: Buffer[] = [];
			let index = 0;
			while (index < buffer.length) {
				let matched: RedactionForm | undefined;
				for (const form of forms) {
					if (
						buffer.length - index >= form.bytes.length &&
						buffer.compare(form.bytes, 0, form.bytes.length, index, index + form.bytes.length) === 0
					) {
						matched = form;
						break;
					}
				}
				if (matched) {
					out.push(matched.marker);
					index += matched.bytes.length;
					continue;
				}
				const remaining = buffer.subarray(index);
				if (isProperPrefix(forms, remaining)) {
					carry = Buffer.from(remaining);
					return Buffer.concat(out);
				}
				out.push(buffer.subarray(index, index + 1));
				index++;
			}
			return Buffer.concat(out);
		},
		end() {
			const tail = carry;
			carry = Buffer.alloc(0);
			return tail;
		},
	};
}
