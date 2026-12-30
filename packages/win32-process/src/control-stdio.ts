/** Windows CRT startup descriptors for a payload with optional inherited pipe channels. */

import type { NativePtr, Win32ProcessBindings } from "./ffi.ts";

/** Native stdio handles plus optional pipe descriptors forwarded by the launcher. */
export interface InheritedControlStdio {
	stdin: NativePtr;
	stdout: NativePtr;
	stderr: NativePtr;
	control?: { fileDescriptor: 7; handle: NativePtr };
	ipc?: { fileDescriptor: 3; handle: NativePtr };
}

const HANDLE_BYTES = 8;
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
const FOPEN = 0x01;
const FPIPE = 0x08;
const FDEV = 0x40;
const FILE_TYPE_CHAR = 2;
const FILE_TYPE_PIPE = 3;

/**
 * Encode the CRT's descriptor table before the child runtime allocates descriptors.
 * Supported Windows targets use 64-bit handles. Empty slots remain closed, and the
 * backing Buffer must remain alive until CreateProcess returns.
 * @param api - native file-type inspection for inherited handles.
 * @param stdio - standard handles plus optional fd-3 IPC and fd-7 control pipes.
 * @returns descriptor count, flag bytes, and handle values for STARTUPINFO's reserved CRT fields.
 */
export function inheritedControlStdio(
	api: Pick<Win32ProcessBindings, "getFileType">,
	stdio: InheritedControlStdio,
): Buffer {
	const extras: Array<readonly [number, NativePtr, string]> = [];
	if (stdio.ipc !== undefined) extras.push([stdio.ipc.fileDescriptor, stdio.ipc.handle, "IPC"]);
	if (stdio.control !== undefined) extras.push([stdio.control.fileDescriptor, stdio.control.handle, "control"]);
	const maxExtraFd = extras.reduce((max, [fd]) => (fd > max ? fd : max), 2);
	const count = maxExtraFd + 1;
	const handleOffset = 4 + count;
	const bytes = Buffer.alloc(handleOffset + count * HANDLE_BYTES);
	bytes.writeUInt32LE(count, 0);
	for (let index = 0; index < count; index++) {
		bytes.writeBigUInt64LE(INVALID_HANDLE, handleOffset + index * HANDLE_BYTES);
	}
	const entries: Array<readonly [number, NativePtr, string | undefined]> = [
		[0, stdio.stdin, undefined],
		[1, stdio.stdout, undefined],
		[2, stdio.stderr, undefined],
		...extras,
	];
	for (const [fd, handle, pipeLabel] of entries) {
		const kind = api.getFileType(handle);
		if (pipeLabel !== undefined && kind !== FILE_TYPE_PIPE) {
			throw new Error(`subprocess ${pipeLabel} descriptor is not a Windows pipe`);
		}
		bytes[4 + fd] = FOPEN | (kind === FILE_TYPE_PIPE ? FPIPE : kind === FILE_TYPE_CHAR ? FDEV : 0);
		bytes.writeBigUInt64LE(handle, handleOffset + fd * HANDLE_BYTES);
	}
	return bytes;
}
